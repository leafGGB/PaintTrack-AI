'use strict';

// HTTP 级账务验收：真实 handler + 真实 HTTP 客户端 + 真实 PostgreSQL，取数走 **runtime 角色**连接池。
// 目的不是重复单元测试，而是证明「有数据时」这条链路成立：
//   1. 账户余额/掩码/合计来自真实账本行；
//   2. 流水按 kind/邮箱筛选与游标分页都正确；
//   3. runtime 角色确实读不到 credit_reservations / credit_settlements / actor（42501 反证）；
//   4. 浏览器同源 GET 不带 Origin 必须放行（该缺陷曾在启停页导致"整页无法加载"）。
//
// 两条来自真实库的硬约束，决定了本 fixture 的写法：
//   A. 隔离验收库被全部 fixture 共用，账本里已有其他 fixture 的残留账户与流水。
//      因此**所有断言都按 ownerEmail 过滤到自己造的数据**，不假设全库只有本次的数据。
//   B. `credit_ledger_events_immutable` 是 FOR EACH STATEMENT 的 BEFORE DELETE/TRUNCATE 触发器，
//      连迁移角色也删不掉流水（实测 42501 CREDIT_HISTORY_IMMUTABLE）。
//      账户被流水外键引用，任务被流水外键引用，因此这三类数据**无法清理**，属账本 append-only 的
//      设计使然。唯一必须清理的是本 fixture 造的 admin 账号：`admin-bootstrap` 断言"库内无管理员"，
//      留下它会直接让后续验收失败。

const assert = require('node:assert/strict');
const { randomBytes, randomUUID } = require('node:crypto');
const { once } = require('node:events');
const { createServer } = require('node:http');
const { drizzle } = require('drizzle-orm/node-postgres');
const { Pool } = require('pg');
const { createAdminBillingAccountsHandler, createAdminBillingEventsHandler } = require('../../lib/server/adminBillingHttp');
const { tokenDigest } = require('../../lib/server/registration');
const { COOKIE_NAME } = require('../../lib/server/session');
const { fixturePasswordHash } = require('./admin-analytics-postgres-seed.cjs');

const ACCOUNTS_PATH = '/api/admin/billing/accounts';
const EVENTS_PATH = '/api/admin/billing/events';

async function withBillingHttp(pool, run) {
    const db = drizzle(pool);
    const environment = { NODE_ENV: 'development', AUTH_ALLOW_LOCAL_HTTP: '1' };
    const sink = { info() {}, warn() {}, error() {} };
    const handlers = {
        [ACCOUNTS_PATH]: createAdminBillingAccountsHandler({ database: db, environment, sink }),
        [EVENTS_PATH]: createAdminBillingEventsHandler({ database: db, environment, sink }),
    };
    let origin;
    const server = createServer(async (incoming, outgoing) => {
        try {
            const url = new URL(incoming.url, origin);
            const handler = handlers[url.pathname];
            if (!handler) { outgoing.writeHead(404).end(); return; }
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
            call(path, { cookie, omitOrigin = false, origin: originOverride, crossSite = false } = {}) {
                const headers = {};
                if (cookie) headers.cookie = cookie;
                if (crossSite) headers['sec-fetch-site'] = 'cross-site';
                // 浏览器对同源 GET 不发送 Origin；omitOrigin 复现该行为，默认带 Origin 覆盖跨源拒绝。
                if (!omitOrigin) headers.origin = originOverride ?? origin;
                return fetch(origin + path, { headers, redirect: 'error', signal: AbortSignal.timeout(15000) });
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

async function checkAdminBillingHttp(admin, migration, runtimeUrl, names, record) {
    const adminUser = randomUUID();
    const userA = randomUUID();
    const userB = randomUUID();
    const taskA = randomUUID();
    const grantA = randomUUID();
    const grantB = randomUUID();
    const reserveA = randomUUID();
    // 邮箱前两位各不相同，掩码才可区分（掩码只保留 local part 前两位）。
    const emailOf = (prefix, id) => `${prefix}-${id.slice(0, 8)}@example.test`;
    const emailA = emailOf('bb', userA);
    const emailB = emailOf('bc', userB);

    const runtimePool = new Pool({ connectionString: runtimeUrl, max: 2 });
    try {
        // ---- 播种：真实账户、真实任务、真实流水（金额口径 tenths）----
        await admin.query('BEGIN');
        try {
            for (const [id, role, prefix] of [[adminUser, 'admin', 'ba'], [userA, 'user', 'bb'], [userB, 'user', 'bc']]) {
                await admin.query('INSERT INTO public.users(id,email,password_hash,email_verified_at,role) VALUES ($1,$2,$3,now(),$4)',
                    [id, emailOf(prefix, id), fixturePasswordHash(), role]);
            }
            // userA 停在"已冻结未结算"（reserved=200），userB 只有发放（reserved=0）。
            await admin.query('INSERT INTO public.credit_accounts(user_id,available_tenths,reserved_tenths) VALUES ($1,$2,$3),($4,$5,$6)',
                [userA, '1000', '200', userB, '50', '0']);
            await admin.query(`INSERT INTO public.generation_tasks(id,task_type,payload,status,owner_id,idempotency_key,request_fingerprint,result,completed_at)
                VALUES ($1,'image.generate','{}'::jsonb,'succeeded',$2,$3,$4,'{"mediaType":"image","sizeBytes":1234}'::jsonb,now()-interval '1 minute')`,
            [taskA, userA, `fixture-billing-${taskA.slice(0, 8)}`, 'a'.repeat(64)]);
            const events = [
                [grantB, userB, null, 'grant', '50', 'signup', userB, `grant:signup:${userB}`, 3],
                [grantA, userA, null, 'grant', '1200', 'signup', userA, `grant:signup:${userA}`, 2],
                [reserveA, userA, taskA, 'reserve', '200', 'task', taskA, `reserve:${taskA}`, 1],
            ];
            for (const [id, userId, taskId, kind, amount, sourceType, sourceId, key, minutesAgo] of events) {
                await admin.query(`INSERT INTO public.credit_ledger_events(id,user_id,task_id,kind,credit_tenths,source_type,source_id,idempotency_key,actor,created_at)
                    VALUES ($1,$2,$3,$4,$5,$6,$7,$8,'system',now() - ($9::int * interval '1 minute'))`,
                [id, userId, taskId, kind, amount, sourceType, sourceId, key, minutesAgo]);
            }
            await admin.query('COMMIT');
        } catch (error) {
            await admin.query('ROLLBACK').catch(() => {});
            throw error;
        }
        const cookie = await createSession(admin, adminUser);
        const userCookie = await createSession(admin, userA, 'password');

        await withBillingHttp(runtimePool, async ({ call }) => {
            // 1. 账户：按邮箱定位到自己造的行，余额与合计必须与播种值一致
            const one = await call(`${ACCOUNTS_PATH}?ownerEmail=${emailA}`, { cookie, omitOrigin: true });
            assert.equal(one.status, 200, '同源 GET 不带 Origin 必须放行');
            const oneBody = await one.json();
            assert.equal(oneBody.meta.contractVersion, 'admin_billing_read_v1');
            assert.equal(oneBody.meta.unitVersion, 'credit_tenths_v1');
            assert.equal(oneBody.meta.capabilities.reservationsRead, false);
            assert.equal(oneBody.meta.capabilities.settlementsRead, false);
            assert.equal(oneBody.meta.capabilities.billingActions, false);
            assert.equal(oneBody.data.accounts.length, 1);
            const accountA = oneBody.data.accounts[0];
            assert.equal(accountA.userId, userA);
            assert.deepEqual(
                { available: accountA.availableTenths, reserved: accountA.reservedTenths, total: accountA.totalTenths },
                { available: '1000', reserved: '200', total: '1200' });
            // 掩码只保留 local part 前两位。
            assert.equal(accountA.emailMasked, `bb***@example.test`);
            record('admin-billing-http-accounts', 'passed');

            // 2. 全库汇总：只验证内部一致性，不假设库里只有本次的数据（其他 fixture 会留下账户）
            const summary = oneBody.data.summary;
            assert.ok(summary.accountCount >= 2, `accountCount=${summary.accountCount}`);
            assert.equal(BigInt(summary.totalTenths), BigInt(summary.totalAvailableTenths) + BigInt(summary.totalReservedTenths));
            // 列表不筛选时按冻结额降序，且确实包含自己造的两个账户。
            const all = await call(ACCOUNTS_PATH, { cookie });
            const allBody = await all.json();
            const ids = allBody.data.accounts.map(item => item.userId);
            assert.ok(ids.includes(userA) && ids.includes(userB), '列表应包含本次造的两个账户');
            const reserved = allBody.data.accounts.map(item => BigInt(item.reservedTenths));
            for (let index = 1; index < reserved.length; index += 1) {
                assert.ok(reserved[index - 1] >= reserved[index], '账户应按冻结额降序');
            }
            record('admin-billing-http-accounts-summary', 'passed');

            // 3. 流水：按 userA 过滤，只应看到 grant + reserve 两条，且 reserve 携带任务上下文
            const eventsA = await call(`${EVENTS_PATH}?ownerEmail=${emailA}`, { cookie });
            assert.equal(eventsA.status, 200);
            const eventsABody = await eventsA.json();
            assert.equal(eventsABody.data.items.length, 2);
            assert.deepEqual(eventsABody.data.items.map(item => item.eventId), [reserveA, grantA]);
            // 汇总口径是"当前筛选后的全量"，因此可以精确断言。
            assert.deepEqual(eventsABody.data.summary, { eventCount: 2, totalTenths: '1400' });
            const reserveItem = eventsABody.data.items[0];
            assert.equal(reserveItem.kind, 'reserve');
            assert.equal(reserveItem.creditTenths, '200');
            assert.equal(reserveItem.task.taskId, taskA);
            assert.equal(reserveItem.task.taskType, 'image.generate');
            assert.equal(reserveItem.task.status, 'succeeded');
            assert.equal(reserveItem.user.emailMasked, 'bb***@example.test');
            // 发放类不绑定任务。
            assert.equal(eventsABody.data.items[1].task, null);
            assert.equal(eventsABody.data.items[1].sourceType, 'signup');
            record('admin-billing-http-events', 'passed');

            // 4. kind 与用户筛选
            const grants = await call(`${EVENTS_PATH}?ownerEmail=${emailA}&kind=grant`, { cookie });
            const grantsBody = await grants.json();
            assert.equal(grantsBody.data.items.length, 1);
            assert.equal(grantsBody.data.items[0].kind, 'grant');
            assert.equal(grantsBody.data.summary.totalTenths, '1200');
            const userBOnly = await call(`${EVENTS_PATH}?ownerEmail=${emailB}`, { cookie });
            const userBBody = await userBOnly.json();
            assert.equal(userBBody.data.items.length, 1);
            assert.equal(userBBody.data.items[0].eventId, grantB);
            assert.equal(userBBody.data.items[0].user.userId, userB);
            assert.deepEqual(userBBody.data.summary, { eventCount: 1, totalTenths: '50' });
            record('admin-billing-http-events-filter', 'passed');

            // 5. 游标分页：limit=1 两页，无重复无遗漏，汇总不随分页缩小
            const first = await call(`${EVENTS_PATH}?ownerEmail=${emailA}&limit=1`, { cookie });
            const firstBody = await first.json();
            assert.equal(firstBody.data.items.length, 1);
            assert.equal(typeof firstBody.data.nextCursor, 'string');
            assert.deepEqual(firstBody.data.summary, { eventCount: 2, totalTenths: '1400' });
            const second = await call(`${EVENTS_PATH}?ownerEmail=${emailA}&limit=1&cursor=${encodeURIComponent(firstBody.data.nextCursor)}`, { cookie });
            assert.equal(second.status, 200);
            const secondBody = await second.json();
            assert.equal(secondBody.data.items.length, 1);
            assert.equal(secondBody.data.nextCursor, null);
            assert.deepEqual(
                [firstBody.data.items[0].eventId, secondBody.data.items[0].eventId],
                [reserveA, grantA]);
            record('admin-billing-http-events-pagination', 'passed');

            // 6. 游标换筛选条件复用必须 400（指纹绑定 kind/email/limit）
            const reused = await call(`${EVENTS_PATH}?ownerEmail=${emailA}&kind=grant&limit=1&cursor=${encodeURIComponent(firstBody.data.nextCursor)}`, { cookie });
            assert.equal(reused.status, 400);
            assert.equal((await reused.json()).error.code, 'INVALID_ADMIN_BILLING_QUERY');
            record('admin-billing-http-cursor-fingerprint', 'passed');

            // 7. 身份门禁：匿名 401，非 admin（即使有 MFA 级会话）拒绝
            const anonymous = await call(ACCOUNTS_PATH, { omitOrigin: true });
            assert.equal(anonymous.status, 401);
            const notAdmin = await call(EVENTS_PATH, { cookie: userCookie });
            assert.ok([401, 403].includes(notAdmin.status), `普通用户应被拒绝，实际 ${notAdmin.status}`);
            assert.ok(['UNAUTHENTICATED', 'FORBIDDEN', 'MFA_REQUIRED'].includes((await notAdmin.json()).error.code));
            record('admin-billing-http-auth', 'passed');

            // 8. 跨源请求被拒：错误 Origin 与 cross-site 标记都必须 403
            const wrongOrigin = await call(ACCOUNTS_PATH, { cookie, origin: 'http://evil.example' });
            assert.equal(wrongOrigin.status, 403);
            assert.equal((await wrongOrigin.json()).error.code, 'ORIGIN_REJECTED');
            const crossSite = await call(EVENTS_PATH, { cookie, crossSite: true });
            assert.equal(crossSite.status, 403);
            record('admin-billing-http-origin', 'passed');

            // 9. 非法参数在读库前即 400
            for (const query of ['limit=99', 'ownerEmail=nope']) {
                const bad = await call(`${ACCOUNTS_PATH}?${query}`, { cookie });
                assert.equal(bad.status, 400, query);
            }
            record('admin-billing-http-bad-query', 'passed');
        });

        // 10. 权限反证：runtime 角色读不到未授权列/表（这正是本切片的上界）
        await assert.rejects(runtimePool.query('SELECT task_id FROM public.credit_reservations LIMIT 1'),
            error => error.code === '42501');
        await assert.rejects(runtimePool.query('SELECT task_id FROM public.credit_settlements LIMIT 1'),
            error => error.code === '42501');
        await assert.rejects(runtimePool.query('SELECT actor FROM public.credit_ledger_events LIMIT 1'),
            error => error.code === '42501');
        await assert.rejects(runtimePool.query('SELECT created_at FROM public.credit_accounts LIMIT 1'),
            error => error.code === '42501');
        // 反过来：本切片用到的列必须可读，否则页面根本无法成立。
        const readable = await runtimePool.query(
            `SELECT a.user_id, a.available_tenths, a.reserved_tenths, a.unit_version, e.kind, e.credit_tenths
             FROM public.credit_accounts a JOIN public.credit_ledger_events e ON e.user_id = a.user_id WHERE e.id = $1`,
            [reserveA]);
        assert.equal(readable.rows.length, 1);
        record('admin-billing-http-runtime-acl', 'passed');
    } finally {
        await runtimePool.end().catch(() => {});
        // 账本 append-only：流水删不掉（trigger 拒绝），账户与任务被流水外键引用也删不掉，
        // 因此本次造的业务数据会留在隔离库里 —— 这是设计使然，不是清理遗漏。
        // 但 admin 账号必须删掉：admin-bootstrap fixture 断言"库内无管理员"。
        await migration.query('BEGIN').catch(() => {});
        try {
            await migration.query('DELETE FROM public.auth_sessions WHERE user_id = ANY($1::uuid[])', [[adminUser, userA, userB]]);
            await migration.query('DELETE FROM public.users WHERE id = $1', [adminUser]);
            await migration.query('COMMIT');
        } catch (error) {
            await migration.query('ROLLBACK').catch(() => {});
            record('admin-billing-http-fixture-cleanup', 'failed');
            throw new Error(`ADMIN_BILLING_HTTP_CLEANUP_FAILED ${error.code || ''} ${String(error.message).slice(0, 180)}`);
        }
    }
}

module.exports = { checkAdminBillingHttp };
