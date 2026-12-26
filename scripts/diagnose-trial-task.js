'use strict';

// Read-only locator for an isolated controlled-trial task. Never prints URLs or credentials.
const { Client } = require('pg');
const { parseDatabaseTarget } = require('../lib/server/db/testIsolation');

const TASK_ID = '50780f58-d3d6-46db-840a-d576b4880cac';
const DATABASE_PATTERN = /^pt_local_auth_ci_[0-9a-f]{12}$/;
const ADMIN_URL_PATTERN = /^postgres(?:ql)?:\/\/postgres(?::[^@\s]*)?@(?:127\.0\.0\.1|localhost|\[::1\]):5433\/postgres(?:\?application_name=[A-Za-z0-9._-]{1,64})?$/;
const TASK_ID_PATTERN = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;

// 点名任务：缺省沿用历史上那个已受理视频任务的 ID，保持既有用法不变；
// 显式 `--task <uuid>` 可查任意一条任务（本轮新提交的任务需要这个入口）。
function parseTaskId(argv, fallback = TASK_ID) {
    for (let index = 0; index < argv.length; index += 1) {
        if (argv[index] !== '--task') continue;
        const value = typeof argv[index + 1] === 'string' ? argv[index + 1].trim() : '';
        if (!TASK_ID_PATTERN.test(value)) throw new Error('TASK_ID_INVALID');
        return value;
    }
    return fallback;
}

function adminTarget(value) {
    if (typeof value !== 'string' || value.trim() === '') throw new Error('LOCAL_DATABASE_ADMIN_URL_REQUIRED');
    if (!ADMIN_URL_PATTERN.test(value)) throw new Error('LOCAL_DATABASE_ADMIN_URL_INVALID');
    let parsed;
    try {
        const target = parseDatabaseTarget(value);
        parsed = new URL(value);
        if (!target.loopback || target.port !== 5433 || target.database !== 'postgres'
            || !/^postgres$/.test(target.username)) throw new Error();
    } catch {
        throw new Error('LOCAL_DATABASE_ADMIN_URL_INVALID');
    }
    return { hostname: parsed.hostname, port: Number(parsed.port), username: decodeURIComponent(parsed.username) };
}

async function main() {
    const targetTaskId = parseTaskId(process.argv.slice(2));
    const target = adminTarget(process.env.LOCAL_DATABASE_ADMIN_URL);
    const adminConnection = new URL(process.env.LOCAL_DATABASE_ADMIN_URL);
    adminConnection.pathname = '/postgres';
    adminConnection.username = target.username;
    adminConnection.search = '';
    adminConnection.hash = '';
    const admin = new Client({ connectionString: adminConnection.href, connectionTimeoutMillis: 5000 });
    await admin.connect();
    let databases;
    try {
        databases = (await admin.query(
            `SELECT datname FROM pg_database
              WHERE datname ~ '^pt_local_auth_ci_[0-9a-f]{12}$'
              ORDER BY datname`,
        )).rows.map((row) => row.datname).filter((name) => DATABASE_PATTERN.test(name));
    } finally {
        await admin.end().catch(() => {});
    }

    const matches = [];
    for (const database of databases) {
        const connection = new URL(process.env.LOCAL_DATABASE_ADMIN_URL);
        connection.pathname = `/${database}`;
        connection.search = '';
        connection.hash = '';
        const client = new Client({ connectionString: connection.href, connectionTimeoutMillis: 5000 });
        try {
            await client.connect();
            const exists = await client.query("SELECT to_regclass('public.generation_tasks') AS tasks");
            if (!exists.rows[0]?.tasks) continue;
            const task = (await client.query(
                `SELECT id, status, task_type, payload, attempts, resume_count, max_attempts,
                        last_error, lease_token, lease_expires_at
                   FROM generation_tasks WHERE id = $1`,
                [targetTaskId],
            )).rows[0];
            if (!task) continue;
            const call = (await client.query(
                `SELECT id, status, provider_job_id, lease_token, lease_expires_at, last_error_code
                   FROM provider_calls WHERE task_id = $1 ORDER BY attempt_no DESC LIMIT 1`,
                [targetTaskId],
            )).rows[0] || null;
            matches.push({ database, task, call });
        } catch (error) {
            process.stderr.write(`DATABASE_SKIPPED database=${database} code=${/^[0-9A-Z]{5}$/.test(error.code || '') ? error.code : 'CONNECTION_ERROR'}\n`);
        } finally {
            await client.end().catch(() => {});
        }
    }

    process.stdout.write(`ADMIN_IDENTITY user=${target.username} host=${target.hostname}:${target.port}\n`);
    if (matches.length === 0) {
        process.stdout.write(`TASK_NOT_FOUND task=${targetTaskId} isolated_databases_checked=${databases.length}\n`);
        return;
    }
    for (const { database, task, call } of matches) {
        process.stdout.write(`TASK_MATCH database=${database} task=${task.id} type=${task.task_type} status=${task.status}`
            + ` attempts=${task.attempts} resume_count=${task.resume_count} max_attempts=${task.max_attempts}`
            + ` task_lease=${task.lease_token ? 'held' : 'none'} task_lease_expires=${task.lease_expires_at || '-'}\n`);
        const payload = task.payload && typeof task.payload === 'object' ? task.payload : {};
        const safeParameters = Object.fromEntries(['durationMs', 'fps', 'resolution', 'aspectRatio']
            .filter((key) => Object.hasOwn(payload, key)).map((key) => [key, payload[key]]));
        process.stdout.write(`TASK_VIDEO_PARAMETERS ${JSON.stringify(safeParameters)}\n`);
        process.stdout.write(`TASK_ERROR_PRESENT ${task.last_error ? 'yes' : 'no'}\n`);
        if (!call) {
            process.stdout.write('PROVIDER_CALL none\n');
            continue;
        }
        process.stdout.write(`PROVIDER_CALL id=${call.id} status=${call.status}`
            + ` provider_job_id=${call.provider_job_id || '-'} lease=${call.lease_token ? 'held' : 'none'}`
            + ` lease_expires=${call.lease_expires_at || '-'} error=${call.last_error_code || '-'}\n`);
    }
    if (matches.length > 1) process.stdout.write('WARNING_TASK_ID_MATCHED_MULTIPLE_DATABASES\n');
}

if (require.main === module) {
    main().catch((error) => {
        process.stderr.write(`TRIAL_TASK_DIAGNOSTIC_FAILED ${/^[A-Z0-9_]+$/.test(error.message) ? error.message : 'DATABASE_CONNECTION_FAILED'}\n`);
        process.exitCode = 2;
    });
}

module.exports = { parseTaskId, TASK_ID, TASK_ID_PATTERN };
