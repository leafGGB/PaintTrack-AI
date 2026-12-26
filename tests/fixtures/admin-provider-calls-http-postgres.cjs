'use strict';

// HTTP 级「任务运营 · 上游调用明细」验收：真实 handler + 真实 HTTP 客户端 + 真实 PostgreSQL，
// 读路径走 **runtime 角色**连接池。
//
// 为什么这一层非做不可：`provider_calls` 对 runtime 角色**没有** SELECT（只有 Worker 有）。
// 静态单测里的 database 是假的，永远"有权限"；必须让真实 runtime 身份跑一次：
//   · 直查表必须 42501（反证 0041 投影是必要的，且没有顺手开表级读权）
//   · 走函数必须成功
//
// 覆盖：
//   1. 同源 GET 无 Origin 必须 200（只读接口不按 mutation 校验的回归门禁）
//   2. 只返回该任务的调用，按 attempt_no 升序
//   3. `unknown` 保持为 unknown，**不得**被降级成 failed（冻结态的语义门禁）
//   4. 字段边界：idempotency_key / worker_id / lease_token 的值用 sentinel 反证不出库
//   5. 超过 limit 时 truncated=true（不静默少给）
//   6. 身份门禁 401/403、跨源 403、非法参数 400、非 GET 405
//   7. runtime 直查 provider_calls 42501、直插 42501，而经函数读取成功
//
// 隔离验收库被全部 fixture 共用：所有断言都绑定到本轮自造的 task_id，不写"全库计数"。
// provider_calls / auth_sessions / users 都可以按 id 精确删除（该表没有不可变触发器）。

const assert = require('node:assert/strict');
const { randomBytes, randomUUID } = require('node:crypto');
const { once } = require('node:events');
const { createServer } = require('node:http');
const { drizzle } = require('drizzle-orm/node-postgres');
const { Pool } = require('pg');
const { createAdminProviderCallsHandler } = require('../../lib/server/adminProviderCallsHttp');
const { tokenDigest } = require('../../lib/server/registration');
const { COOKIE_NAME } = require('../../lib/server/session');
const { fixturePasswordHash } = require('./admin-analytics-postgres-seed.cjs');

const CALLS_PATH = '/api/admin/tasks/calls';
const ITEM_KEYS = [
    'callId', 'taskId', 'attemptNo', 'providerName', 'providerJobId', 'status', 'recoveryAttempts',
    'lastErrorCode', 'adapterType', 'adapterVersion', 'upstreamModelName', 'operationProfile',
    'logicalModelId', 'bindingVersion', 'credentialRefVersion', 'providerConfigVersion',
    'leaseExpiresAt', 'availableAt', 'createdAt', 'updatedAt',
];

async function withCallsHttp(pool, run) {
    const db = drizzle(pool);
    const environment = { NODE_ENV: 'development', AUTH_ALLOW_LOCAL_HTTP: '1' };
    const sink = { info() {}, warn() {}, error() {} };
    const handler = createAdminProviderCallsHandler({ database: db, environment, sink });
    let origin;
    const server = createServer(async (incoming, outgoing) => {
        try {
            const url = new URL(incoming.url, origin);
            if (url.pathname !== CALLS_PATH) { outgoing.writeHead(404).end(); return; }
            const response = await handler(new Request(url, { method: incoming.method, headers: incoming.headers }));
            outgoing.writeHead(response.status, Object.fromEntries(response.headers));
            outgoing.end(await response.text());
        } catch {
            if (!outgoing.headersSent) outgoing.writeHead(500).end();
            else outgoing.destroy();
        }
    });
    server.listen(0, '127.0.0.1');
    await once(server, 'listening');
    origin = `http://127.0.0.1:${server.address().port}`;
    environment.APP_BASE_URL = origin;
    try {
        return await run({
            call(path, { cookie, omitOrigin = true, origin: originOverride, crossSite = false, method = 'GET' } = {}) {
                const headers = {};
                if (cookie) headers.cookie = cookie;
                if (crossSite) headers['sec-fetch-site'] = 'cross-site';
                // 默认不发 Origin：这才是浏览器同源 GET 的真实行为。
                if (!omitOrigin) headers.origin = originOverride ?? origin;
                return fetch(origin + path, { method, headers, redirect: 'error', signal: AbortSignal.timeout(15000) });
            },
        });
    } finally {
        await new Promise((resolve, reject) => { server.close(error => (error ? reject(error) : resolve())); });
    }
}

async function createSession(admin, userId, level = 'mfa') {
    const token = randomBytes(32).toString('base64url');
    await admin.query(`INSERT INTO public.auth_sessions(user_id,token_hash,created_at,expires_at,revoked_at,auth_level,mfa_verified_at)
        VALUES ($1,$2,now()-interval '2 hours',now()+interval '1 hour',NULL,$3,
            CASE WHEN $3='mfa' THEN now()-interval '1 hour' END)`,
    [userId, tokenDigest(token), level]);
    return `${COOKIE_NAME}=${token}`;
}

async function checkAdminProviderCallsHttp(admin, migration, runtimeUrl, names, record) {
    const adminUser = randomUUID();
    const plainUser = randomUUID();
    const taskId = randomUUID();
    const otherTaskId = randomUUID();
    const leaseToken = randomUUID();
    const calls = [
        { id: randomUUID(), attempt: 1, status: 'failed', jobId: null, error: 'UPSTREAM_TIMEOUT', recovery: 2, lease: null },
        { id: randomUUID(), attempt: 2, status: 'unknown', jobId: null, error: null, recovery: 0, lease: null },
        { id: randomUUID(), attempt: 3, status: 'succeeded', jobId: `job-${randomUUID().slice(0, 8)}`, error: null, recovery: 0, lease: null },
        { id: randomUUID(), attempt: 4, status: 'submitting', jobId: null, error: null, recovery: 0, lease: 'held' },
    ];
    const foreignCall = randomUUID();
    // 三个 sentinel：这些列不是"省略显示"，而是整列不出库。用唯一值反证。
    const idempotencySentinel = `SENTINEL-IDEMPOTENCY-${randomUUID()}`;
    const workerSentinel = `SENTINEL-WORKER-HOST-${randomUUID().slice(0, 8)}`;
    const emailOf = (prefix, id) => `${prefix}-${id.slice(0, 8)}@example.test`;

    const runtimePool = new Pool({ connectionString: runtimeUrl, max: 2 });
    const seededIds = calls.map(call => call.id);
    try {
        // ---- 播种：两个用户 + 四条本任务调用 + 一条别的任务的调用（反证按 task_id 过滤） ----
        await admin.query('BEGIN');
        try {
            for (const [id, role, email] of [[adminUser, 'admin', emailOf('aa', adminUser)], [plainUser, 'user', emailOf('pp', plainUser)]]) {
                await admin.query('INSERT INTO public.users(id,email,password_hash,email_verified_at,role) VALUES ($1,$2,$3,now(),$4)',
                    [id, email, fixturePasswordHash(), role]);
            }
            const seed = async (id, ownerTaskId, entry, idempotencyKey, workerId = null, lease = null) => {
                await admin.query(`INSERT INTO public.provider_calls(
                        id,task_id,attempt_no,provider_name,idempotency_key,provider_job_id,status,recovery_attempts,
                        worker_id,lease_token,lease_expires_at,available_at,last_error_code,created_at,updated_at,
                        adapter_type,adapter_version,upstream_model_name,operation_profile,logical_model_id,
                        binding_version,credential_ref_version,provider_config_version)
                    VALUES ($1,$2,$3,'myvigna',$4,$5,$6,$7,$8,$9,
                        CASE WHEN $9::uuid IS NULL THEN NULL ELSE now() + interval '5 minutes' END,
                        now(),$10,now(),now(),'myvigna-image','1.2.0','gpt-image-2.6-flare','image.generate',
                        'image.generate',3,0,2)`,
                [id, ownerTaskId, entry.attempt, idempotencyKey, entry.jobId, entry.status, entry.recovery,
                    workerId, lease, entry.error]);
            };
            for (const entry of calls) {
                // 幂等键上有唯一索引，所以每行必须不同；但都带同一个 sentinel 前缀，
                // 任何一行泄漏都会被 `text.includes(sentinel)` 抓到。
                await seed(entry.id, taskId, entry, `${idempotencySentinel}-${entry.attempt}`,
                    entry.lease ? workerSentinel : null, entry.lease ? leaseToken : null);
            }
            await seed(foreignCall, otherTaskId, { attempt: 1, status: 'succeeded', jobId: 'job-foreign', error: null, recovery: 0 },
                `fixture-calls-foreign-${foreignCall.slice(0, 8)}`);
            await admin.query('COMMIT');
        } catch (error) {
            await admin.query('ROLLBACK').catch(() => {});
            throw error;
        }

        const cookie = await createSession(admin, adminUser);
        const userCookie = await createSession(admin, plainUser, 'password');

        await withCallsHttp(runtimePool, async ({ call }) => {
            // 1. 同源 GET 不带 Origin 必须放行 + 契约与能力位精确匹配
            const first = await call(`${CALLS_PATH}?taskId=${taskId}&limit=50`, { cookie });
            assert.equal(first.status, 200, '同源 GET 不带 Origin 必须放行');
            assert.equal(first.headers.get('cache-control'), 'no-store');
            const body = await first.json();
            assert.equal(body.meta.contractVersion, 'admin_provider_calls_read_v1');
            assert.equal(body.meta.source, 'api');
            assert.equal(body.meta.mock, false);
            assert.equal(body.meta.writesAvailable, false);
            assert.deepEqual(body.meta.capabilities, { providerCallsRead: true, taskActions: false });
            assert.deepEqual(body.meta.orderBy, ['attemptNo:asc']);
            assert.equal(body.data.taskId, taskId);
            assert.equal(typeof body.meta.requestId, 'string');
            assert.equal(body.requestId, body.meta.requestId);
            record('admin-provider-calls-http-page', 'passed');

            // 2. 只给本任务的调用，按尝试序号升序；字段集合精确
            assert.deepEqual(body.data.items.map(item => item.attemptNo), [1, 2, 3, 4]);
            assert.equal(body.data.items.every(item => item.taskId === taskId), true);
            assert.equal(body.data.items.some(item => item.callId === foreignCall), false, '别的任务的调用不得出现');
            for (const item of body.data.items) assert.deepEqual(Object.keys(item).sort(), [...ITEM_KEYS].sort());
            record('admin-provider-calls-http-contract', 'passed');

            // 3. unknown 必须保持 unknown：冻结态不能被渲染成可重试的失败
            const statuses = body.data.items.map(item => item.status);
            assert.deepEqual(statuses, ['failed', 'unknown', 'succeeded', 'submitting']);
            const unknown = body.data.items.find(item => item.status === 'unknown');
            assert.equal(unknown.lastErrorCode, null);
            assert.equal(body.data.items.find(item => item.attemptNo === 1).lastErrorCode, 'UPSTREAM_TIMEOUT');
            record('admin-provider-calls-http-unknown-preserved', 'passed');

            // 4. 字段边界：幂等键、宿主机身份、租约令牌的值一律不出库
            const text = JSON.stringify(body);
            assert.equal(text.includes(idempotencySentinel), false, '幂等键值不得出库');
            assert.equal(text.includes(workerSentinel), false, '宿主机身份不得出库');
            assert.equal(text.includes(leaseToken), false, '租约令牌不得出库');
            for (const key of ['idempotencyKey', 'workerId', 'leaseToken']) {
                assert.equal(Object.hasOwn(body.data.items[0], key), false, `${key} 不应作为字段出现`);
                assert.ok(body.meta.fieldBoundary.excluded.includes(key), `字段边界必须声明排除 ${key}`);
            }
            // 允许出现的关联信息：适配器与版本号（配置身份用版本表达，不用 id）
            assert.equal(body.data.items[0].adapterType, 'myvigna-image');
            assert.equal(body.data.items[0].bindingVersion, 3);
            assert.equal(body.data.items[0].providerConfigVersion, 2);
            record('admin-provider-calls-http-field-boundary', 'passed');

            // 5. 截断：limit=2 时给 2 条并明说 truncated
            const limited = await (await call(`${CALLS_PATH}?taskId=${taskId}&limit=2`, { cookie })).json();
            assert.equal(limited.data.items.length, 2);
            assert.equal(limited.data.truncated, true);
            assert.deepEqual(limited.data.items.map(item => item.attemptNo), [1, 2]);
            const whole = await (await call(`${CALLS_PATH}?taskId=${taskId}&limit=10`, { cookie })).json();
            assert.equal(whole.data.items.length, 4);
            assert.equal(whole.data.truncated, false);
            record('admin-provider-calls-http-truncation', 'passed');

            // 6. 没有调用的任务返回空列表而不是错误（"尚未派发"是正常形态）
            const empty = await call(`${CALLS_PATH}?taskId=${randomUUID()}`, { cookie });
            assert.equal(empty.status, 200);
            const emptyBody = await empty.json();
            assert.deepEqual(emptyBody.data.items, []);
            assert.equal(emptyBody.data.truncated, false);
            record('admin-provider-calls-http-empty', 'passed');

            // 7. 身份门禁：匿名 401；有会话但仅密码级 403
            const anonymous = await call(`${CALLS_PATH}?taskId=${taskId}`);
            assert.equal(anonymous.status, 401);
            assert.equal((await anonymous.json()).error.code, 'UNAUTHENTICATED');
            const notAdmin = await call(`${CALLS_PATH}?taskId=${taskId}`, { cookie: userCookie });
            assert.equal(notAdmin.status, 403);
            assert.equal((await notAdmin.json()).error.code, 'FORBIDDEN');
            record('admin-provider-calls-http-auth', 'passed');

            // 8. 跨源拒绝
            const wrongOrigin = await call(`${CALLS_PATH}?taskId=${taskId}`, { cookie, omitOrigin: false, origin: 'http://evil.example' });
            assert.equal(wrongOrigin.status, 403);
            assert.equal((await wrongOrigin.json()).error.code, 'ORIGIN_REJECTED');
            assert.equal((await call(`${CALLS_PATH}?taskId=${taskId}`, { cookie, crossSite: true })).status, 403);
            record('admin-provider-calls-http-origin', 'passed');

            // 9. 非法参数一律 400，不得降级成 503（缺少 taskId 尤其重要：不允许全表遍历）
            for (const query of ['', 'taskId=all', `taskId=${taskId}&limit=0`, `taskId=${taskId}&limit=51`, `taskId=${taskId}&unknown=1`]) {
                const bad = await call(`${CALLS_PATH}?${query}`, { cookie });
                assert.equal(bad.status, 400, query);
                assert.equal((await bad.json()).error.code, 'INVALID_ADMIN_PROVIDER_CALLS_QUERY', query);
            }
            record('admin-provider-calls-http-bad-query', 'passed');

            // 10. 非 GET 必须 405 且带 Allow
            const post = await call(`${CALLS_PATH}?taskId=${taskId}`, { cookie, method: 'POST' });
            assert.equal(post.status, 405);
            assert.equal(post.headers.get('allow'), 'GET');
            record('admin-provider-calls-http-method', 'passed');
        });

        // 11. 权限反证：runtime 直查 provider_calls 必须 42501；经函数可读；直插仍被拒。
        await assert.rejects(runtimePool.query('SELECT status FROM public.provider_calls LIMIT 1'),
            error => error.code === '42501');
        const viaFunction = await runtimePool.query(
            'SELECT id, status FROM public.admin_provider_calls_read($1::uuid, 10)', [taskId]);
        assert.equal(viaFunction.rows.length, 4);
        await assert.rejects(runtimePool.query(`INSERT INTO public.provider_calls(
                task_id,attempt_no,provider_name,idempotency_key) VALUES (gen_random_uuid(), 1, 'myvigna', 'x')`),
        error => error.code === '42501');
        record('admin-provider-calls-http-runtime-acl', 'passed');
    } finally {
        await runtimePool.end().catch(() => {});
        await migration.query('BEGIN').catch(() => {});
        try {
            await migration.query('DELETE FROM public.provider_calls WHERE id = ANY($1::uuid[])', [[...seededIds, foreignCall]]);
            await migration.query('DELETE FROM public.auth_sessions WHERE user_id = ANY($1::uuid[])', [[adminUser, plainUser]]);
            await migration.query('DELETE FROM public.users WHERE id = ANY($1::uuid[])', [[adminUser, plainUser]]);
            await migration.query('COMMIT');
            record('admin-provider-calls-http-fixture-cleanup', 'passed');
        } catch (error) {
            await migration.query('ROLLBACK').catch(() => {});
            record('admin-provider-calls-http-fixture-cleanup', 'failed');
            throw new Error(`ADMIN_PROVIDER_CALLS_HTTP_CLEANUP_FAILED ${error.code || ''} ${String(error.message).slice(0, 180)}`);
        }
    }
}

module.exports = { checkAdminProviderCallsHttp };
