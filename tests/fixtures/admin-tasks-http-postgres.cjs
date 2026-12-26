'use strict';

// HTTP 级任务运营验收：真实 handler + 真实 HTTP 客户端 + 真实 PostgreSQL，取数走 **runtime 角色**连接池。
//
// 为什么需要这一层：`/admin/tasks` 此前只有静态单测，端点从未被真实会话调用过。
// 上一轮已经因此漏掉过一个真实缺陷——浏览器对同源 GET 不发送 Origin 头，
// 而 HTTP fixture 只要默认补上 origin 就永远是绿的（假绿）。
// 本 fixture 因此**默认不发送 Origin**，只在专门的门禁用例里显式构造跨源。
//
// 覆盖：
//   1. 同源 GET 无 Origin 必须 200（回归门禁，防该缺陷复发）
//   2. 字段边界：payload / 幂等键 / 请求指纹 / 租约令牌 / 路由快照全文一律不出现在响应里
//   3. 邮箱在库内掩码，明文不出库（用唯一 sentinel 反证）
//   4. last_error 截断到 200 字符并标记 truncated
//   5. 结果摘要（mediaType/sizeBytes/assetId/archive）与租约只出现在 running 行
//   6. status / taskType / ownerEmail 筛选，以及 §4.3.10 核对范围（review=frozen 只捞冻结态，普通 failed 不混入）
//   7. 游标分页（limit=1 三页，无重复无遗漏）与指纹绑定（换筛选条件复用必须 400）
//   8. 身份门禁 401/403、跨源 403、非法参数 400
//   9. runtime 角色读 provider_calls 必须 42501 —— 这正是本页刻意不 join 该表的原因
//
// 两条来自真实库的硬约束：
//   A. 隔离验收库被全部 fixture 共用，`generation_tasks` 里有其他 fixture 留下的任务。
//      所以**所有断言都按 ownerEmail 过滤到自己造的行**，绝不写"全库只有 3 条"。
//   B. `generation_tasks`/`users`/`auth_sessions` 由迁移角色创建并拥有，因此本 fixture **可以整笔清理**
//      （账务夹具做不到，是因为那边流水归独立 owner 角色且带不可变触发器）。
//      清理必须做全：共用隔离库里多出来的用户与任务会移动其他 fixture 的聚合断言。
//      删除顺序按外键：会话与任务先于用户。`admin-bootstrap` 还断言"库内无管理员"，admin 账号必须删。

const assert = require('node:assert/strict');
const { randomBytes, randomUUID } = require('node:crypto');
const { once } = require('node:events');
const { createServer } = require('node:http');
const { drizzle } = require('drizzle-orm/node-postgres');
const { Pool } = require('pg');
const { createAdminTasksHandler } = require('../../lib/server/adminTasksHttp');
const { MAX_ERROR_CHARS } = require('../../lib/server/adminTasksProjectionRead');
const { tokenDigest } = require('../../lib/server/registration');
const { COOKIE_NAME } = require('../../lib/server/session');
const { fixturePasswordHash } = require('./admin-analytics-postgres-seed.cjs');

const TASKS_PATH = '/api/admin/tasks';
// 投影层显式声明不返回的字段名（与 meta.fieldBoundary.excluded 保持一致）。
const EXCLUDED_KEYS = ['payload', 'idempotencyKey', 'requestFingerprint', 'leaseToken', 'routeSnapshot'];
const ITEM_KEYS = [
    'taskId', 'taskType', 'status', 'attempts', 'maxAttempts', 'resumeCount',
    'createdAt', 'updatedAt', 'completedAt', 'cancelRequestedAt', 'leaseExpiresAt',
    'logicalModelId', 'routeSnapshotVersion', 'owner', 'result', 'lastError',
];

async function withTasksHttp(pool, run) {
    const db = drizzle(pool);
    const environment = { NODE_ENV: 'development', AUTH_ALLOW_LOCAL_HTTP: '1' };
    const sink = { info() {}, warn() {}, error() {} };
    const handler = createAdminTasksHandler({ database: db, environment, sink });
    let origin;
    const server = createServer(async (incoming, outgoing) => {
        try {
            const url = new URL(incoming.url, origin);
            if (url.pathname !== TASKS_PATH) { outgoing.writeHead(404).end(); return; }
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
    // authPolicy 在 handler 内按 environment 求站点 origin，必须与真实监听端口一致。
    environment.APP_BASE_URL = origin;
    try {
        return await run({
            call(path, { cookie, omitOrigin = true, origin: originOverride, crossSite = false, method = 'GET' } = {}) {
                const headers = {};
                if (cookie) headers.cookie = cookie;
                if (crossSite) headers['sec-fetch-site'] = 'cross-site';
                // 默认不发送 Origin：这才是浏览器同源 GET 的真实行为。
                // 需要覆盖跨源拒绝时显式传 origin / crossSite。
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

async function checkAdminTasksHttp(admin, migration, runtimeUrl, names, record) {
    const adminUser = randomUUID();
    const userA = randomUUID();
    const userB = randomUUID();
    const userC = randomUUID();
    const taskSucceeded = randomUUID();
    const taskFailed = randomUUID();
    const taskRunning = randomUUID();
    const taskQueuedB = randomUUID();
    // §4.3.10 冻结态：一个冻结（上游结果未知）、一个普通失败，用于反证筛选不误配。
    const taskFrozen = randomUUID();
    const taskOtherFailed = randomUUID();
    const assetId = randomUUID();
    const leaseToken = randomUUID();
    // 掩码只保留 local part 前两位，所以两个用户的邮箱前两位必须不同才可区分。
    const emailOf = (prefix, id) => `${prefix}-${id.slice(0, 8)}@example.test`;
    const emailA = emailOf('ta', userA);
    const emailB = emailOf('tb', userB);
    const emailC = emailOf('tcz', userC);
    // 提示词 sentinel：payload 绝不能经由本接口出库，用唯一串反证而不是只看字段名。
    const payloadSentinel = `SENTINEL-PROMPT-${randomUUID()}`;
    // 超长错误：超过 200 字符才可能触发截断，尾部的 TAIL 标记必须被截掉。
    const longError = `${'E'.repeat(MAX_ERROR_CHARS)}TAIL-MUST-BE-TRUNCATED`;

    const runtimePool = new Pool({ connectionString: runtimeUrl, max: 2 });
    try {
        // ---- 播种：真实用户 + 覆盖四种状态的真实任务 ----
        await admin.query('BEGIN');
        try {
            for (const [id, role, prefix] of [[adminUser, 'admin', 'tc'], [userA, 'user', 'ta'], [userB, 'user', 'tb'], [userC, 'user', 'tcz']]) {
                await admin.query('INSERT INTO public.users(id,email,password_hash,email_verified_at,role) VALUES ($1,$2,$3,now(),$4)',
                    [id, emailOf(prefix, id), fixturePasswordHash(), role]);
            }
            // 每行都显式给 created_at，游标分页依赖稳定的 (created_at DESC, id DESC) 顺序。
            const tasks = [
                [taskSucceeded, 'image.generate', 'succeeded', userA, 1, null, null, 1,
                    JSON.stringify({ mediaType: 'image', sizeBytes: 1234, archive: 'object', assetId })],
                [taskFailed, 'video.generate', 'failed', userA, 2, null, null, 2, null],
                [taskRunning, 'image.generate', 'running', userA, 1, leaseToken, 1, 3, null],
                [taskQueuedB, 'image.generate', 'queued', userB, 0, null, null, 4, null],
                // 冻结态与普通失败各一条：筛选必须只捞冻结那条，不能按"failed"一刀切。
                [taskFrozen, 'image.generate', 'failed', userC, 3, null, null, 5, null, 'PROVIDER_SUBMISSION_UNKNOWN'],
                [taskOtherFailed, 'image.generate', 'failed', userC, 1, null, null, 6, null, 'PROVIDER_TIMEOUT'],
            ];
            for (const [id, taskType, status, owner, attempts, lease, leaseMinutesFromNow, minutesAgo, resultJson, lastErrorOverride] of tasks) {
                await admin.query(`INSERT INTO public.generation_tasks(
                        id,task_type,payload,status,attempts,max_attempts,owner_id,idempotency_key,request_fingerprint,
                        result,last_error,lease_token,lease_expires_at,created_at,updated_at,completed_at)
                    VALUES ($1,$2,$3::jsonb,$4,$5,3,$6,$7,$8,$9::jsonb,$10,$11,
                        CASE WHEN $12::int IS NULL THEN NULL ELSE now() + ($12::int * interval '1 minute') END,
                        now() - ($13::int * interval '1 minute'),
                        now() - ($13::int * interval '1 minute'),
                        CASE WHEN $4 IN ('succeeded','failed','cancelled') THEN now() - ($13::int * interval '1 minute') END)`,
                [id, taskType, JSON.stringify({ prompt: payloadSentinel }), status, attempts, owner,
                    `fixture-tasks-${id.slice(0, 8)}`, 'b'.repeat(64), resultJson,
                    lastErrorOverride ?? (status === 'failed' ? longError : null), lease, leaseMinutesFromNow, minutesAgo]);
            }
            await admin.query('COMMIT');
        } catch (error) {
            await admin.query('ROLLBACK').catch(() => {});
            throw error;
        }
        const cookie = await createSession(admin, adminUser);
        const userCookie = await createSession(admin, userA, 'password');

        await withTasksHttp(runtimePool, async ({ call }) => {
            // 1. 同源 GET 不带 Origin 必须放行；默认无筛选时字段形状与契约声明一致
            const first = await call(`${TASKS_PATH}?ownerEmail=${emailA}`, { cookie });
            assert.equal(first.status, 200, '同源 GET 不带 Origin 必须放行');
            assert.equal(first.headers.get('cache-control'), 'no-store');
            const firstBody = await first.json();
            assert.equal(firstBody.meta.contractVersion, 'admin_tasks_read_v1');
            assert.equal(firstBody.meta.mock, false);
            assert.equal(firstBody.meta.writesAvailable, false);
            assert.deepEqual(firstBody.meta.capabilities, { tasksRead: true, providerCallsRead: false, taskActions: false });
            assert.equal(firstBody.meta.fieldBoundary.ownerEmailMasked, true);
            assert.equal(firstBody.meta.fieldBoundary.lastErrorTruncatedAt, MAX_ERROR_CHARS);
            assert.deepEqual([...firstBody.meta.fieldBoundary.excluded].sort(), [...EXCLUDED_KEYS].sort());
            assert.deepEqual(firstBody.meta.orderBy, ['createdAt:desc', 'id:desc']);
            assert.equal(typeof firstBody.meta.requestId, 'string');
            assert.equal(firstBody.meta.requestId.length > 0, true, '响应必须带 requestId 便于对日志');
            record('admin-tasks-http-page', 'passed');

            // 2. 字段边界：只出现约定字段，且 payload sentinel 与排除字段一个都不能有。
            //    注意检查范围是 data.items —— meta.fieldBoundary.excluded 本来就要列出这些字段名，
            //    那是"声明排除了什么"，不是泄漏；对这一处做全文匹配会误判。
            const pageText = JSON.stringify(firstBody);
            const itemsText = JSON.stringify(firstBody.data.items);
            assert.equal(pageText.includes(payloadSentinel), false, 'payload 不得出库');
            for (const key of EXCLUDED_KEYS) {
                assert.equal(itemsText.includes(`"${key}"`), false, `不得返回 ${key}`);
            }
            for (const item of firstBody.data.items) {
                assert.deepEqual(Object.keys(item).sort(), [...ITEM_KEYS].sort());
                assert.deepEqual(Object.keys(item.owner).sort(), ['emailMasked', 'userId']);
            }
            record('admin-tasks-http-field-boundary', 'passed');

            // 3. 邮箱掩码：响应里不能出现明文，掩码形如 ta***@example.test
            assert.equal(pageText.includes(emailA), false, '明文邮箱不得出库');
            assert.equal(firstBody.data.items.length, 3);
            for (const item of firstBody.data.items) {
                assert.equal(item.owner.userId, userA);
                assert.equal(item.owner.emailMasked, 'ta***@example.test');
            }
            record('admin-tasks-http-mask', 'passed');

            // 4. 顺序严格按 created_at 倒序：播种时 1/2/3 分钟前各一条
            assert.deepEqual(firstBody.data.items.map(item => item.taskId),
                [taskSucceeded, taskFailed, taskRunning]);
            record('admin-tasks-http-order', 'passed');

            // 5. 结果摘要只出现在 succeeded 行
            const succeeded = firstBody.data.items[0];
            assert.equal(succeeded.status, 'succeeded');
            assert.deepEqual(succeeded.result, { mediaType: 'image', sizeBytes: 1234, archive: 'object', assetId });
            assert.equal(succeeded.lastError, null);
            assert.equal(succeeded.completedAt !== null, true);
            assert.equal(succeeded.logicalModelId, null, '无路由快照的任务不应凭空得到模型 ID');
            // 快照版本是"无快照即 null"，不是 0：0 属损坏行，会被投影层判为无效数据。
            assert.equal(succeeded.routeSnapshotVersion, null);
            record('admin-tasks-http-result', 'passed');

            // 6. last_error 在 SQL 内截断到 200 字符并标记 truncated
            const failed = firstBody.data.items[1];
            assert.equal(failed.status, 'failed');
            assert.equal(failed.result, null);
            assert.equal(failed.lastError.truncated, true);
            assert.equal(failed.lastError.text.length, MAX_ERROR_CHARS);
            assert.equal(failed.lastError.text, 'E'.repeat(MAX_ERROR_CHARS));
            assert.equal(pageText.includes('TAIL-MUST-BE-TRUNCATED'), false, '超长错误尾部不得出库');
            record('admin-tasks-http-last-error', 'passed');

            // 7. 租约只在 running 行出现
            const running = firstBody.data.items[2];
            assert.equal(running.status, 'running');
            assert.equal(typeof running.leaseExpiresAt, 'string');
            assert.equal(Number.isFinite(Date.parse(running.leaseExpiresAt)), true);
            assert.equal(running.completedAt, null);
            assert.equal(succeeded.leaseExpiresAt, null);
            assert.equal(failed.leaseExpiresAt, null);
            record('admin-tasks-http-lease', 'passed');

            // 8. 三种筛选：status / taskType（image→image.generate）/ ownerEmail
            const onlyFailed = await (await call(`${TASKS_PATH}?ownerEmail=${emailA}&status=failed`, { cookie })).json();
            assert.deepEqual(onlyFailed.data.items.map(item => item.taskId), [taskFailed]);
            const onlyVideo = await (await call(`${TASKS_PATH}?ownerEmail=${emailA}&taskType=video`, { cookie })).json();
            assert.deepEqual(onlyVideo.data.items.map(item => item.taskId), [taskFailed]);
            assert.equal(onlyVideo.data.items[0].taskType, 'video.generate');
            const onlyImages = await (await call(`${TASKS_PATH}?ownerEmail=${emailA}&taskType=image`, { cookie })).json();
            assert.deepEqual(onlyImages.data.items.map(item => item.taskId), [taskSucceeded, taskRunning]);
            const userBOnly = await (await call(`${TASKS_PATH}?ownerEmail=${emailB}`, { cookie })).json();
            assert.deepEqual(userBOnly.data.items.map(item => item.taskId), [taskQueuedB]);
            assert.equal(userBOnly.data.items[0].owner.emailMasked, 'tb***@example.test');
            record('admin-tasks-http-filter', 'passed');

            // 8b. §4.3.10 核对范围：只捞冻结态（不按 failed 一刀切）、非法值 400、游标指纹绑定
            const cAll = await (await call(`${TASKS_PATH}?ownerEmail=${emailC}`, { cookie })).json();
            assert.deepEqual(cAll.data.items.map(item => item.taskId), [taskFrozen, taskOtherFailed]);
            const cFrozen = await (await call(`${TASKS_PATH}?ownerEmail=${emailC}&review=frozen`, { cookie })).json();
            assert.deepEqual(cFrozen.data.items.map(item => item.taskId), [taskFrozen],
                '只返回上游结果未知的冻结任务，普通失败不得混入');
            assert.equal(cFrozen.data.items[0].lastError.text, 'PROVIDER_SUBMISSION_UNKNOWN');
            const cConflict = await (await call(`${TASKS_PATH}?ownerEmail=${emailC}&review=frozen&status=succeeded`, { cookie })).json();
            assert.equal(cConflict.data.items.length, 0, '核对范围与状态筛选是「与」关系');
            for (const query of ['review=all', 'review=frozenx', 'review=']) {
                const bad = await call(`${TASKS_PATH}?${query}`, { cookie });
                assert.equal(bad.status, 400, query);
                assert.equal((await bad.json()).error.code, 'INVALID_ADMIN_TASK_QUERY', query);
            }
            const plainFirst = await (await call(`${TASKS_PATH}?ownerEmail=${emailC}&limit=1`, { cookie })).json();
            assert.equal(typeof plainFirst.data.nextCursor, 'string');
            const crossReview = await call(
                `${TASKS_PATH}?ownerEmail=${emailC}&limit=1&review=frozen&cursor=${encodeURIComponent(plainFirst.data.nextCursor)}`, { cookie });
            assert.equal(crossReview.status, 400, '换核对范围复用同一游标必须拒绝');
            record('admin-tasks-http-review', 'passed');

            // 9. 游标分页：limit=1 逐页取完 3 条，无重复无遗漏，末页 nextCursor 为 null
            const seen = [];
            let cursor = null;
            for (let page = 0; page < 3; page += 1) {
                const query = `${TASKS_PATH}?ownerEmail=${emailA}&limit=1${cursor ? `&cursor=${encodeURIComponent(cursor)}` : ''}`;
                const response = await call(query, { cookie });
                assert.equal(response.status, 200, `第 ${page + 1} 页应 200`);
                const body = await response.json();
                assert.equal(body.data.items.length, 1);
                seen.push(body.data.items[0].taskId);
                cursor = body.data.nextCursor;
            }
            assert.deepEqual(seen, [taskSucceeded, taskFailed, taskRunning]);
            assert.equal(cursor, null, '最后一页不应再给游标');
            record('admin-tasks-http-pagination', 'passed');

            // 10. 游标指纹绑定筛选条件：换 status 复用同一游标必须 400
            const firstPage = await (await call(`${TASKS_PATH}?ownerEmail=${emailA}&limit=1`, { cookie })).json();
            const reusedCursor = firstPage.data.nextCursor;
            assert.equal(typeof reusedCursor, 'string');
            const reused = await call(`${TASKS_PATH}?ownerEmail=${emailA}&status=failed&limit=1&cursor=${encodeURIComponent(reusedCursor)}`, { cookie });
            assert.equal(reused.status, 400);
            assert.equal((await reused.json()).error.code, 'INVALID_ADMIN_TASK_QUERY');
            // 同一游标在相同筛选下必须继续可用（上一步已证），此处只反证"换条件即失效"。
            record('admin-tasks-http-cursor-fingerprint', 'passed');

            // 11. 身份门禁：匿名 401；有会话但仅密码级 403
            const anonymous = await call(TASKS_PATH);
            assert.equal(anonymous.status, 401);
            assert.equal((await anonymous.json()).error.code, 'UNAUTHENTICATED');
            const notAdmin = await call(TASKS_PATH, { cookie: userCookie });
            assert.equal(notAdmin.status, 403);
            assert.equal((await notAdmin.json()).error.code, 'FORBIDDEN');
            record('admin-tasks-http-auth', 'passed');

            // 12. 跨源拒绝：错误 Origin 403，cross-site 标记 403
            const wrongOrigin = await call(TASKS_PATH, { cookie, omitOrigin: false, origin: 'http://evil.example' });
            assert.equal(wrongOrigin.status, 403);
            assert.equal((await wrongOrigin.json()).error.code, 'ORIGIN_REJECTED');
            const crossSite = await call(TASKS_PATH, { cookie, omitOrigin: true, crossSite: true });
            assert.equal(crossSite.status, 403);
            record('admin-tasks-http-origin', 'passed');

            // 13. 非法参数：越界 limit、未知状态、未声明参数一律 400（不得降级成 503）
            for (const query of ['limit=99', 'status=bogus', 'taskType=audio', 'unknown=1']) {
                const bad = await call(`${TASKS_PATH}?${query}`, { cookie });
                assert.equal(bad.status, 400, query);
                assert.equal((await bad.json()).error.code, 'INVALID_ADMIN_TASK_QUERY', query);
            }
            record('admin-tasks-http-bad-query', 'passed');

            // 14. 非 GET 方法必须 405，且带 Allow 头
            const post = await call(TASKS_PATH, { cookie, method: 'POST' });
            assert.equal(post.status, 405);
            assert.equal(post.headers.get('allow'), 'GET');
            record('admin-tasks-http-method', 'passed');
        });

        // 15. 权限反证：runtime 读不到 provider_calls（这正是本页刻意不 join 该表的原因）
        await assert.rejects(runtimePool.query('SELECT status FROM public.provider_calls LIMIT 1'),
            error => error.code === '42501');
        // 反过来：本页真正用到的两张表必须可读，否则页面根本无法成立。
        const readable = await runtimePool.query(
            `SELECT t.id, t.status, u.email, lm.logical_model_id
             FROM public.generation_tasks t
             JOIN public.users u ON u.id = t.owner_id
             LEFT JOIN public.logical_models lm ON lm.id = t.logical_model_pk
             WHERE t.id = $1`, [taskSucceeded]);
        assert.equal(readable.rows.length, 1);
        record('admin-tasks-http-runtime-acl', 'passed');
    } finally {
        await runtimePool.end().catch(() => {});
        // 与账务夹具不同：`generation_tasks`/`users`/`auth_sessions` 由迁移角色自己创建并拥有，
        // 因此可以整笔删干净（账务流水删不掉是因为它归独立 owner 角色且带不可变触发器）。
        // 全量清理是必要的：共用隔离库里多出来的用户与任务会移动其他 fixture 的聚合断言。
        // 删除顺序按外键：会话/任务先于用户。
        await migration.query('BEGIN').catch(() => {});
        try {
            await migration.query('DELETE FROM public.auth_sessions WHERE user_id = ANY($1::uuid[])', [[adminUser, userA, userB, userC]]);
            await migration.query('DELETE FROM public.generation_tasks WHERE id = ANY($1::uuid[])',
                [[taskSucceeded, taskFailed, taskRunning, taskQueuedB, taskFrozen, taskOtherFailed]]);
            await migration.query('DELETE FROM public.users WHERE id = ANY($1::uuid[])', [[adminUser, userA, userB, userC]]);
            await migration.query('COMMIT');
            record('admin-tasks-http-fixture-cleanup', 'passed');
        } catch (error) {
            await migration.query('ROLLBACK').catch(() => {});
            record('admin-tasks-http-fixture-cleanup', 'failed');
            throw new Error(`ADMIN_TASKS_HTTP_CLEANUP_FAILED ${error.code || ''} ${String(error.message).slice(0, 180)}`);
        }
    }
}

module.exports = { checkAdminTasksHttp };
