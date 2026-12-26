'use strict';
const assert = require('node:assert/strict');
const { randomBytes, randomUUID } = require('node:crypto');
const { createServer } = require('node:http');
const { drizzle } = require('drizzle-orm/node-postgres');
const { createAdminAnalyticsHandler } = require('../../lib/server/adminAnalyticsHttp');
const { createAdminAnalyticsReadService } = require('../../lib/server/adminAnalyticsRead');
const { tokenDigest } = require('../../lib/server/registration');
const { COOKIE_NAME } = require('../../lib/server/session');
const { fixturePasswordHash, seedCorrectness } = require('./admin-analytics-postgres-seed.cjs');

async function createTestSessions(owner) {
    const users = { admin: randomUUID(), user: randomUUID() };
    const sessions = {};
    await owner.query('BEGIN');
    try {
        for (const [role, id] of Object.entries(users)) {
            await owner.query('INSERT INTO public.users(id,email,password_hash,email_verified_at,role) VALUES ($1,$2,$3,now(),$4)',
                [id, `${id}@example.test`, fixturePasswordHash(), role]);
        }
        for (const [name, role, level, expiry, revoked] of [
            ['mfa', 'admin', 'mfa', 3600, false], ['password', 'admin', 'password', 3600, false],
            ['user', 'user', 'password', 3600, false], ['expired', 'admin', 'mfa', -1, false], ['revoked', 'admin', 'mfa', 3600, true],
        ]) {
            const token = randomBytes(32).toString('base64url');
            await owner.query(`INSERT INTO public.auth_sessions(user_id,token_hash,created_at,expires_at,revoked_at,auth_level,mfa_verified_at)
                VALUES ($1,$2,now()-interval '2 hours',now()+$3::int*interval '1 second',CASE WHEN $4 THEN now() END,$5,
                    CASE WHEN $5='mfa' THEN now()-interval '1 hour' END)`,
            [users[role], tokenDigest(token), expiry, revoked, level]);
            sessions[name] = `${COOKIE_NAME}=${token}`;
        }
        await owner.query('COMMIT');
    } catch (error) { await owner.query('ROLLBACK'); throw error; }
    return sessions;
}

async function withAnalyticsHttp(pool, run) {
    const db = drizzle(pool);
    let origin;
    let handler;
    let probe;
    const server = createServer(async (incoming, outgoing) => {
        try {
            if (!probe || incoming.headers['x-request-id'] !== probe.requestId || incoming.method !== 'GET'
                || new URL(incoming.url, origin).pathname !== '/api/admin/analytics') {
                outgoing.writeHead(404).end(); return;
            }
            const response = await handler(new Request(origin + incoming.url, { headers: incoming.headers }));
            outgoing.writeHead(response.status, Object.fromEntries(response.headers));
            outgoing.end(await response.text());
        } catch { outgoing.writeHead(500).end(); }
    });
    await new Promise((resolve, reject) => {
        server.once('error', reject);
        server.listen(0, '127.0.0.1', () => { server.removeListener('error', reject); resolve(); });
    });
    origin = `http://127.0.0.1:${server.address().port}`;
    handler = createAdminAnalyticsHandler({ database: db,
        environment: { APP_BASE_URL: origin, NODE_ENV: 'development', AUTH_ALLOW_LOCAL_HTTP: '1' },
        analytics(options) {
            const current = probe;
            current.reads++;
            const service = createAdminAnalyticsReadService(options);
            return { async read(params) {
                try { return await service.read(params); }
                catch (error) { current.sqlstate = error?.cause?.code || error?.code; throw error; }
            } };
        },
        sink: { warn: msg => probe.logs.push(JSON.parse(msg)), error: msg => probe.logs.push(JSON.parse(msg)) },
    });
    try {
        return await run(async ({ query = new URLSearchParams(), cookie, headers = {} } = {}) => {
            assert.ok(!probe, 'fixture requests are sequential');
            probe = { requestId: randomUUID(), reads: 0, logs: [] };
            try {
                const response = await fetch(`${origin}/api/admin/analytics?${query}`, { redirect: 'error', signal: AbortSignal.timeout(18000),
                    headers: { origin, 'x-request-id': probe.requestId, ...(cookie && { cookie }), ...headers } });
                const body = await response.json();
                assert.equal(response.headers.get('cache-control'), 'no-store');
                assert.equal(response.headers.get('x-request-id'), probe.requestId);
                return { status: response.status, body, ...probe };
            } finally { probe = null; }
        });
    } finally { await new Promise(resolve => { server.close(resolve); server.closeAllConnections(); }); }
}

const identity = `SELECT current_database() AS db, current_user AS role, session_user AS login,
    host(inet_server_addr()) AS ip, inet_server_port() AS port, pg_backend_pid() AS pid,
    current_setting('statement_timeout') AS timeout, current_setting('transaction_isolation') AS isolation,
    current_setting('transaction_read_only') AS readonly`;

async function checkWeb(owner, pool, { database, runtimeRole }) {
    const suffix = /^pt_acceptance_([a-z0-9]+_[a-f0-9]{6})$/.exec(database)?.[1];
    assert.ok(suffix && runtimeRole === `pt_runtime_${suffix}`);
    const { rows: [prep] } = await owner.query(identity);
    const client = await pool.connect();
    try {
        const { rows: [web] } = await client.query(identity);
        assert.equal(prep.db, database);
        assert.equal(prep.login, `pt_migrate_${suffix}`);
        assert.equal(prep.role, prep.login);
        assert.equal(web.db, database);
        assert.equal(web.role, runtimeRole);
        assert.equal(web.login, runtimeRole);
        assert.equal(web.port, 5433);
        assert.ok(web.ip === '::1' || /^127\./.test(web.ip));
        assert.equal(prep.ip, web.ip);
        assert.equal(prep.port, web.port);
        for (const sql of [
            'SELECT id,email,email_verified_at,role,created_at FROM public.users LIMIT 0',
            'SELECT user_id,token_hash,expires_at,revoked_at,auth_level,mfa_verified_at,step_up_verified_at FROM public.auth_sessions LIMIT 0',
            'SELECT id,owner_id,status,task_type,created_at,logical_model_pk,route_snapshot,route_snapshot_version,route_snapshot_hash FROM public.generation_tasks LIMIT 0',
            'SELECT user_id,task_id,kind,credit_tenths,created_at FROM public.credit_ledger_events LIMIT 0',
        ]) await client.query(sql);
        for (const sql of [
            ...['provider_calls', 'provider_instances', 'provider_models', 'model_provider_bindings', 'credit_settlements', 'credit_reservations']
                .map(table => `SELECT * FROM public.${table} LIMIT 0`),
            ...['unit_version', 'source_id', 'actor', 'idempotency_key'].map(column => `SELECT ${column} FROM public.credit_ledger_events LIMIT 0`),
            'UPDATE public.credit_accounts SET available_tenths=0 WHERE false',
            'DELETE FROM public.credit_ledger_events WHERE false',
            "INSERT INTO public.credit_ledger_events(kind) SELECT 'settle' WHERE false",
        ]) {
            await client.query('BEGIN READ WRITE');
            try { await assert.rejects(client.query(sql), { code: '42501' }); }
            finally { await client.query('ROLLBACK'); }
        }
        return web;
    } finally { client.release(); }
}

function assertError(result, status, code, reads) {
    assert.equal(result.status, status);
    assert.equal(result.reads, reads);
    assert.deepEqual(result.body, { error: { code, message: 'Request failed', requestId: result.requestId } });
    assert.equal(result.logs.length, 1);
    const { timestamp, environment, ...log } = result.logs[0];
    assert.ok(timestamp && environment);
    assert.deepEqual(log, { service: 'admin-analytics', event: 'request.rejected', errorCode: code, status, requestId: result.requestId });
}

async function checkAnalyticsHttp(owner, pool, target, record) {
    const initial = await checkWeb(owner, pool, target);
    record('web-acl', 'passed');
    const sessions = await createTestSessions(owner);
    await withAnalyticsHttp(pool, async request => {
        const good = { cookie: sessions.mfa };
        const blank = await request(good);
        assert.equal(blank.status, 200);
        assert.equal(blank.reads, 1);
        assert.deepEqual(blank.body.data.models, []);
        assert.deepEqual(blank.body.data.users, []);
        assert.equal(blank.body.data.totals.settledTenths, '0');
        for (const [cookie, status, code] of [[undefined, 401, 'UNAUTHENTICATED'], [sessions.expired, 401, 'UNAUTHENTICATED'],
            [sessions.revoked, 401, 'UNAUTHENTICATED'], [sessions.user, 403, 'FORBIDDEN'], [sessions.password, 403, 'MFA_REQUIRED']]) {
            assertError(await request({ cookie }), status, code, 0);
        }
        assertError(await request({ ...good, headers: { 'sec-fetch-site': 'cross-site' } }), 403, 'ORIGIN_REJECTED', 0);
        assertError(await request({ ...good, headers: { origin: 'https://fixture.invalid' } }), 403, 'ORIGIN_REJECTED', 0);
        await owner.query('BEGIN');
        try {
            await owner.query("SET LOCAL lock_timeout = '2s'");
            await owner.query('LOCK TABLE public.generation_tasks IN ACCESS EXCLUSIVE MODE');
            const timeout = await request(good);
            assertError(timeout, 503, 'ADMIN_ANALYTICS_UNAVAILABLE', 1);
            assert.equal(timeout.sqlstate, '57014');
        } finally { await owner.query('ROLLBACK'); }
        const { rows: [after] } = await pool.query(identity);
        assert.deepEqual(after, initial);
        assert.equal((await request(good)).status, 200);
        record('timeout-recovery', 'passed');
        const { query, expected, settlementOnlyQuery, settlementOnlyUser } = await seedCorrectness(owner);
        const billingOnly = await request({ ...good, query: settlementOnlyQuery });
        assert.equal(billingOnly.status, 200);
        assert.deepEqual(billingOnly.body.data.users, [settlementOnlyUser]);
        const result = await request({ ...good, query });
        if (result.status !== 200) {
            const error = new Error('ANALYTICS_CORRECTNESS_HTTP_STATUS');
            error.fixtureHttp = { status: result.status, code: result.body?.error?.code };
            throw error;
        }
        assert.equal(result.reads, 1);
        assert.equal(result.body.requestId, result.requestId);
        assert.deepEqual(Object.fromEntries(Object.keys(expected).map(key => [key, result.body.data[key]])), expected);
        record('analytics-http', 'passed');
    });
    return sessions.mfa;
}
module.exports = { checkAnalyticsHttp, withAnalyticsHttp, createTestSessions };
