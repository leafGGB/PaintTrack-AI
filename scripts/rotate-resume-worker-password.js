'use strict';

const crypto = require('node:crypto');
const { Client } = require('pg');
const { parseDatabaseTarget } = require('../lib/server/db/testIsolation');

const TASK_ID = '50780f58-d3d6-46db-840a-d576b4880cac';
const DATABASE_PATTERN = /^pt_local_auth_ci_[0-9a-f]{12}$/;

function fail(code) {
    process.stderr.write(`${code}\n`);
    process.exitCode = 2;
}

function adminConnection(raw, database) {
    const target = parseDatabaseTarget(raw);
    if (!target.loopback || target.port !== 5433 || target.database !== 'postgres' || target.username !== 'postgres') {
        throw new Error('LOCAL_DATABASE_ADMIN_URL_INVALID');
    }
    const url = new URL(raw);
    url.pathname = `/${database}`;
    url.search = '';
    url.hash = '';
    return url.href;
}

async function connect(connectionString) {
    const client = new Client({ connectionString, connectionTimeoutMillis: 5000 });
    await client.connect();
    return client;
}

async function main() {
    let stage = 'ADMIN_CONNECT';
    const adminRaw = process.env.LOCAL_DATABASE_ADMIN_URL;
    if (!adminRaw) return fail('LOCAL_DATABASE_ADMIN_URL_REQUIRED');

    let admin;
    try {
        admin = await connect(adminConnection(adminRaw, 'postgres'));
    } catch (error) {
        return fail(error.message === 'LOCAL_DATABASE_ADMIN_URL_INVALID'
            ? error.message
            : `ADMIN_CONNECTION_FAILED ${/^[0-9A-Z]{5}$/.test(error.code || '') ? error.code : 'CONNECTION_ERROR'}`);
    }

    let database;
    let task;
    try {
        stage = 'DATABASE_SCAN';
        const result = await admin.query(
            "SELECT datname FROM pg_database WHERE datname ~ '^pt_local_auth_ci_[0-9a-f]{12}$' ORDER BY datname",
        );
        const matches = [];
        for (const row of result.rows) {
            if (!DATABASE_PATTERN.test(row.datname)) continue;
            let client;
            try {
                stage = `TASK_SCAN_${row.datname}`;
                client = await connect(adminConnection(adminRaw, row.datname));
                const candidateTask = (await client.query(
                    'SELECT id, status, task_type, lease_token FROM generation_tasks WHERE id = $1',
                    [TASK_ID],
                )).rows[0];
                if (!candidateTask) continue;
                task = candidateTask;
                const call = (await client.query(
                    `SELECT status, provider_job_id, lease_token FROM provider_calls
                      WHERE task_id = $1 ORDER BY attempt_no DESC LIMIT 1`,
                    [TASK_ID],
                )).rows[0];
                matches.push({ database: row.datname, task, call });
            } catch (error) {
                if (error.code !== '42703' && error.code !== '42P01') throw error;
            } finally {
                if (client) await client.end().catch(() => {});
            }
        }
        if (matches.length !== 1) return fail(matches.length === 0 ? 'TARGET_TASK_NOT_FOUND' : 'TARGET_TASK_AMBIGUOUS');
        ({ database, task } = matches[0]);
        const { call } = matches[0];
        if (task.task_type !== 'video.generate' || task.status !== 'queued' || task.lease_token) {
            return fail('TASK_STATE_CHANGED_OR_LEASED');
        }
        if (!call || call.status !== 'accepted' || !call.provider_job_id || call.lease_token) {
            return fail('PROVIDER_CALL_NOT_RESUMABLE');
        }
        stage = 'WORKER_ROLE_CHECK';
        const suffix = database.slice(-12);
        const roleName = `pt_local_worker_ci_${suffix}`;
        const role = (await admin.query(
            'SELECT rolname, rolcanlogin FROM pg_roles WHERE rolname = $1', [roleName],
        )).rows[0];
        if (!role || !role.rolcanlogin) return fail('WORKER_ROLE_MISSING_OR_CANNOT_LOGIN');

        const permissionProbe = await admin.query(
            'SELECT has_database_privilege($1, $2, \'CONNECT\') AS can_connect', [roleName, database],
        );
        if (!permissionProbe.rows[0]?.can_connect) return fail('WORKER_DATABASE_CONNECT_PRIVILEGE_MISSING');

        const password = crypto.randomBytes(32).toString('hex');
        if (!/^[0-9a-f]{64}$/.test(password)) return fail('WORKER_PASSWORD_GENERATION_FAILED');
        stage = 'PASSWORD_ROTATE';
        await admin.query(`ALTER ROLE "${roleName}" WITH PASSWORD '${password}'`);

        stage = 'WORKER_LOGIN_VERIFY';
        const workerUrl = new URL(adminRaw);
        workerUrl.username = roleName;
        workerUrl.password = password;
        workerUrl.pathname = `/${database}`;
        workerUrl.search = '';
        workerUrl.hash = '';
        const worker = await connect(workerUrl.href);
        try {
            const identity = (await worker.query('SELECT current_user AS username, current_database() AS database')).rows[0];
            if (identity.username !== roleName || identity.database !== database) {
                return fail('WORKER_CONNECTION_IDENTITY_MISMATCH');
            }
        } finally {
            await worker.end().catch(() => {});
        }
        process.stdout.write(`WORKER_PASSWORD_ROTATED_AND_CONNECTION_VERIFIED task=${TASK_ID} database=${database} role=${roleName}\n`);
        process.stdout.write('WORKER_NOT_STARTED provider_requests=0 password_not_printed=1\n');
    } catch (error) {
        const code = /^[0-9A-Z]{5}$/.test(error.code || '') ? error.code : 'UNEXPECTED_ERROR';
        process.stderr.write(`ROTATION_FAILED stage=${stage} code=${code}\n`);
        process.exitCode = 2;
    } finally {
        await admin.end().catch(() => {});
    }
}

main().catch((error) => {
    const code = /^[0-9A-Z]{5}$/.test(error.code || '') ? error.code : 'UNEXPECTED_ERROR';
    process.stderr.write(`ROTATION_FAILED stage=INITIALIZATION code=${code}\n`);
    process.exitCode = 2;
});
