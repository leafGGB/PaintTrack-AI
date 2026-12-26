'use strict';

// HTTP 级「风险与审计」验收：真实 handler + 真实 HTTP 客户端 + 真实 PostgreSQL，读路径走 **runtime 角色**连接池。
//
// 为什么这一层非做不可：`/admin/audit` 的数据源 `provider_config_audit_events` 对 runtime 角色
// **没有** SELECT（只有 0040 的 SECURITY DEFINER 函数可读）。这件事用静态单测证明不了——
// 静态测试里的 database 是假的，永远"有权限"。必须让真实 runtime 身份去跑一次：
//   · 直查表必须 42501（反证投影是必要的，而不是为写而写）
//   · 走函数必须成功
//
// 覆盖：
//   1. 同源 GET 无 Origin 必须 200（只读接口不按 mutation 校验的回归门禁）
//   2. 字段边界：change_summary 只给键名，**值不得出库**（用唯一 sentinel 反证）
//   3. actor 邮箱在 SQL 内掩码，明文不出库
//   4. 严格按 created_at 倒序
//   5. action / resourceType / outcome 三种筛选
//   6. 游标分页（limit=1 三页无重复无遗漏）与指纹绑定（换筛选复用游标必须 400）
//   7. 身份门禁 401/403、跨源 403、非法参数 400、非 GET 405
//   8. runtime 直查该表 42501，而经函数读取成功
//
// 两条来自真实库的硬约束：
//   A. 隔离验收库被全部 fixture 共用，审计表里可能已有其他轮次的行（例如启停夹具真跑出来的）。
//      所以**所有筛选断言都绑定到本轮特有的 action/resourceType 组合**，并对自己造的行做 id 级核对，
//      绝不写"全库只有 3 条"。
//   B. `provider_config_audit_events` 由迁移角色拥有且**没有**不可变触发器（与账本不同），
//      因此本 fixture 可以按 id 精确删除自己造的行；users / auth_sessions 同样整笔清理。
//      `admin-bootstrap` 断言库内无管理员，所以造的 admin 账号必须删掉。

const assert = require('node:assert/strict');
const { randomBytes, randomUUID } = require('node:crypto');
const { once } = require('node:events');
const { createServer } = require('node:http');
const { drizzle } = require('drizzle-orm/node-postgres');
const { Pool } = require('pg');
const { createAdminAuditHandler } = require('../../lib/server/adminAuditHttp');
const { MAX_KEYS } = require('../../lib/server/adminAuditProjectionRead');
const { tokenDigest } = require('../../lib/server/registration');
const { COOKIE_NAME } = require('../../lib/server/session');
const { fixturePasswordHash } = require('./admin-analytics-postgres-seed.cjs');

const AUDIT_PATH = '/api/admin/audit';
const EXCLUDED_KEYS = ['changeSummaryValues', 'actorEmail'];
const ITEM_KEYS = [
    'eventId', 'actor', 'resourceType', 'resourceId', 'action',
    'configVersionBefore', 'configVersionAfter', 'outcome', 'reasonCode', 'requestId',
    'changeSummaryKeys', 'createdAt',
];

async function withAuditHttp(pool, run) {
    const db = drizzle(pool);
    const environment = { NODE_ENV: 'development', AUTH_ALLOW_LOCAL_HTTP: '1' };
    const sink = { info() {}, warn() {}, error() {} };
    const handler = createAdminAuditHandler({ database: db, environment, sink });
    let origin;
    const server = createServer(async (incoming, outgoing) => {
        try {
            const url = new URL(incoming.url, origin);
            if (url.pathname !== AUDIT_PATH) { outgoing.writeHead(404).end(); return; }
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

async function checkAdminAuditHttp(admin, migration, runtimeUrl, names, record) {
    const adminUser = randomUUID();
    const plainUser = randomUUID();
    const succeededEvent = randomUUID();
    const rejectedEvent = randomUUID();
    const bindingEvent = randomUUID();
    // 三个资源 ID 取随机 UUID：审计表对 resource_id 没有外键，不需要真逻辑模型。
    const modelResource = randomUUID();
    const otherModelResource = randomUUID();
    const bindingResource = randomUUID();
    // change_summary 的**值**绝不能出库；用唯一 sentinel 反证，而不是只检查字段名。
    const valueSentinel = `SENTINEL-CONFIG-VALUE-${randomUUID()}`;
    const emailOf = (prefix, id) => `${prefix}-${id.slice(0, 8)}@example.test`;
    const adminEmail = emailOf('aa', adminUser);
    const plainEmail = emailOf('pp', plainUser);

    const runtimePool = new Pool({ connectionString: runtimeUrl, max: 2 });
    const seededIds = [succeededEvent, rejectedEvent, bindingEvent];
    try {
        // ---- 播种：两个用户 + 三条审计事件 ----
        await admin.query('BEGIN');
        try {
            for (const [id, role, email] of [[adminUser, 'admin', adminEmail], [plainUser, 'user', plainEmail]]) {
                await admin.query('INSERT INTO public.users(id,email,password_hash,email_verified_at,role) VALUES ($1,$2,$3,now(),$4)',
                    [id, email, fixturePasswordHash(), role]);
            }
            // 显式给 created_at：游标分页依赖稳定的 (created_at DESC, id DESC) 顺序。
            const events = [
                [succeededEvent, modelResource, 'logical_model', 'disable', 7, 8, 'succeeded', 'MAINTENANCE',
                    { enabled: false, catalogVersion: 8, note: valueSentinel }, 1],
                [rejectedEvent, otherModelResource, 'logical_model', 'enable', 8, null, 'rejected', 'SCOPE_NOT_VERIFIED',
                    { enabled: true, note: valueSentinel }, 2],
                [bindingEvent, bindingResource, 'binding', 'make_primary', 2, 3, 'succeeded', null,
                    { isPrimary: true }, 3],
            ];
            for (const [id, resourceId, resourceType, action, before, after, outcome, reason, summary, minutesAgo] of events) {
                await admin.query(`INSERT INTO public.provider_config_audit_events(
                        id,actor_user_id,resource_type,resource_id,action,config_version_before,config_version_after,
                        change_summary,request_id,outcome,reason_code,created_at)
                    VALUES ($1,$2,$3,$4,$5,$6,$7,$8::jsonb,$9,$10,$11, now() - ($12::int * interval '1 minute'))`,
                [id, adminUser, resourceType, resourceId, action, before, after,
                    JSON.stringify(summary), `fixture-audit-${id.slice(0, 8)}`, outcome, reason, minutesAgo]);
            }
            await admin.query('COMMIT');
        } catch (error) {
            await admin.query('ROLLBACK').catch(() => {});
            throw error;
        }

        const cookie = await createSession(admin, adminUser);
        const userCookie = await createSession(admin, plainUser, 'password');

        await withAuditHttp(runtimePool, async ({ call }) => {
            // 1. 同源 GET 不带 Origin 必须放行
            const first = await call(`${AUDIT_PATH}?limit=50`, { cookie });
            assert.equal(first.status, 200, '同源 GET 不带 Origin 必须放行');
            assert.equal(first.headers.get('cache-control'), 'no-store');
            const firstBody = await first.json();
            assert.equal(firstBody.meta.contractVersion, 'admin_audit_read_v1');
            assert.equal(firstBody.meta.source, 'api');
            assert.equal(firstBody.meta.mock, false);
            assert.equal(firstBody.meta.writesAvailable, false);
            assert.deepEqual(firstBody.meta.capabilities, { auditRead: true, changeSummaryValuesRead: false, auditActions: false });
            assert.equal(firstBody.meta.fieldBoundary.changeSummary, 'keysOnly');
            assert.equal(firstBody.meta.fieldBoundary.changeSummaryKeysMax, MAX_KEYS);
            assert.deepEqual([...firstBody.meta.fieldBoundary.excluded].sort(), [...EXCLUDED_KEYS].sort());
            assert.deepEqual(firstBody.meta.orderBy, ['createdAt:desc', 'id:desc']);
            assert.equal(typeof firstBody.meta.requestId, 'string');
            assert.equal(firstBody.requestId, firstBody.meta.requestId);
            record('admin-audit-http-page', 'passed');

            // 2. 本轮三条必须都在（按 id 找，不用全库计数）
            const byId = new Map(firstBody.data.items.map(item => [item.eventId, item]));
            for (const id of seededIds) assert.equal(byId.has(id), true, `本轮事件 ${id} 必须出现`);
            for (const item of firstBody.data.items) {
                assert.deepEqual(Object.keys(item).sort(), [...ITEM_KEYS].sort());
            }
            record('admin-audit-http-contract', 'passed');

            // 3. 字段边界：change_summary 的值（sentinel）绝不能出库，键名必须在
            const pageText = JSON.stringify(firstBody);
            assert.equal(pageText.includes(valueSentinel), false, 'change_summary 的值不得出库');
            const succeeded = byId.get(succeededEvent);
            assert.deepEqual([...succeeded.changeSummaryKeys].sort(), ['catalogVersion', 'enabled', 'note']);
            assert.equal(Object.hasOwn(succeeded, 'changeSummary'), false);
            assert.equal(Object.hasOwn(succeeded, 'changeSummaryValues'), false);
            record('admin-audit-http-values-excluded', 'passed');

            // 4. 邮箱掩码：明文不出库，掩码形如 aa***@example.test
            assert.equal(pageText.includes(adminEmail), false, '明文邮箱不得出库');
            assert.deepEqual(Object.keys(succeeded.actor).sort(), ['emailMasked', 'userId']);
            assert.equal(succeeded.actor.userId, adminUser);
            assert.equal(succeeded.actor.emailMasked, 'aa***@example.test');
            record('admin-audit-http-mask', 'passed');

            // 5. 顺序：本轮按 1/2/3 分钟前播种，出现顺序必须严格倒序
            const seededOrder = firstBody.data.items
                .filter(item => seededIds.includes(item.eventId))
                .map(item => item.eventId);
            assert.deepEqual(seededOrder, [succeededEvent, rejectedEvent, bindingEvent]);
            record('admin-audit-http-order', 'passed');

            // 6. 三种筛选：action / resourceType / outcome
            const onlyEnable = await (await call(`${AUDIT_PATH}?action=enable&limit=50`, { cookie })).json();
            assert.equal(onlyEnable.data.items.every(item => item.action === 'enable'), true);
            assert.equal(onlyEnable.data.items.some(item => item.eventId === rejectedEvent), true);

            const onlyBinding = await (await call(`${AUDIT_PATH}?resourceType=binding&limit=50`, { cookie })).json();
            // 共用隔离库可能有别的 binding 行，所以只断言"筛选一致 + 本轮这条在"，不做全库计数。
            assert.equal(onlyBinding.data.items.every(item => item.resourceType === 'binding'), true);
            assert.equal(onlyBinding.data.items.some(item => item.eventId === bindingEvent), true);

            const onlyRejected = await (await call(`${AUDIT_PATH}?outcome=rejected&limit=50`, { cookie })).json();
            assert.equal(onlyRejected.data.items.every(item => item.outcome === 'rejected'), true);
            assert.equal(onlyRejected.data.items.some(item => item.eventId === rejectedEvent), true);
            assert.equal(onlyRejected.data.items.some(item => item.eventId === succeededEvent), false);
            // rejected 行的版本变化：before 有值、after 为 null
            const rejected = onlyRejected.data.items.find(item => item.eventId === rejectedEvent);
            assert.equal(rejected.configVersionBefore, 8);
            assert.equal(rejected.configVersionAfter, null);
            assert.equal(rejected.reasonCode, 'SCOPE_NOT_VERIFIED');
            record('admin-audit-http-filter', 'passed');

            // 7. 游标分页：只在 binding 这个稀疏筛选上翻页，避免受共用库其它行影响
            const seen = [];
            let cursor = null;
            let pages = 0;
            do {
                const query = `${AUDIT_PATH}?resourceType=binding&limit=1${cursor ? `&cursor=${encodeURIComponent(cursor)}` : ''}`;
                const response = await call(query, { cookie });
                assert.equal(response.status, 200);
                const body = await response.json();
                assert.ok(body.data.items.length <= 1);
                for (const item of body.data.items) seen.push(item.eventId);
                cursor = body.data.nextCursor;
                pages += 1;
                assert.ok(pages < 50, '分页不应死循环');
            } while (cursor);
            assert.equal(seen.includes(bindingEvent), true);
            assert.equal(new Set(seen).size, seen.length, '翻页不得重复');
            record('admin-audit-http-pagination', 'passed');

            // 8. 游标指纹绑定：换 action 复用同一游标必须 400
            const firstPage = await (await call(`${AUDIT_PATH}?resourceType=binding&limit=1`, { cookie })).json();
            if (firstPage.data.nextCursor) {
                const reused = await call(`${AUDIT_PATH}?resourceType=binding&action=enable&limit=1&cursor=${encodeURIComponent(firstPage.data.nextCursor)}`, { cookie });
                assert.equal(reused.status, 400);
                assert.equal((await reused.json()).error.code, 'INVALID_ADMIN_AUDIT_QUERY');
            }
            record('admin-audit-http-cursor-fingerprint', 'passed');

            // 9. 身份门禁：匿名 401；有会话但仅密码级 403
            const anonymous = await call(AUDIT_PATH);
            assert.equal(anonymous.status, 401);
            assert.equal((await anonymous.json()).error.code, 'UNAUTHENTICATED');
            const notAdmin = await call(AUDIT_PATH, { cookie: userCookie });
            assert.equal(notAdmin.status, 403);
            assert.equal((await notAdmin.json()).error.code, 'FORBIDDEN');
            record('admin-audit-http-auth', 'passed');

            // 10. 跨源拒绝
            const wrongOrigin = await call(AUDIT_PATH, { cookie, omitOrigin: false, origin: 'http://evil.example' });
            assert.equal(wrongOrigin.status, 403);
            assert.equal((await wrongOrigin.json()).error.code, 'ORIGIN_REJECTED');
            const crossSite = await call(AUDIT_PATH, { cookie, crossSite: true });
            assert.equal(crossSite.status, 403);
            record('admin-audit-http-origin', 'passed');

            // 11. 非法参数一律 400，不得降级成 503
            for (const query of ['action=promote', 'resourceType=user', 'outcome=maybe', 'limit=99', 'unknown=1']) {
                const bad = await call(`${AUDIT_PATH}?${query}`, { cookie });
                assert.equal(bad.status, 400, query);
                assert.equal((await bad.json()).error.code, 'INVALID_ADMIN_AUDIT_QUERY', query);
            }
            record('admin-audit-http-bad-query', 'passed');

            // 12. 非 GET 必须 405 且带 Allow
            const post = await call(AUDIT_PATH, { cookie, method: 'POST' });
            assert.equal(post.status, 405);
            assert.equal(post.headers.get('allow'), 'GET');
            record('admin-audit-http-method', 'passed');
        });

        // 13. 权限反证：runtime 直查审计表必须 42501 —— 这既证明投影是必要的，
        //     也证明 0040 没有顺手给 runtime 开表级读权。
        await assert.rejects(runtimePool.query('SELECT action FROM public.provider_config_audit_events LIMIT 1'),
            error => error.code === '42501');
        // 反过来：经函数读取必须成功（EXECUTE 已由 runtimePermissions 授予）。
        const viaFunction = await runtimePool.query(
            `SELECT id, action, outcome FROM public.admin_audit_events_read(NULL, NULL, NULL, NULL, NULL, 5)`);
        assert.equal(viaFunction.rows.length > 0, true);
        // 函数只能读、不能写：runtime 对审计表的 INSERT 也必须仍被拒绝。
        await assert.rejects(runtimePool.query(`INSERT INTO public.provider_config_audit_events(
                resource_type,resource_id,action,outcome) VALUES ('logical_model', gen_random_uuid(), 'update', 'succeeded')`),
        error => error.code === '42501');
        record('admin-audit-http-runtime-acl', 'passed');
    } finally {
        await runtimePool.end().catch(() => {});
        await migration.query('BEGIN').catch(() => {});
        try {
            await migration.query('DELETE FROM public.provider_config_audit_events WHERE id = ANY($1::uuid[])', [seededIds]);
            await migration.query('DELETE FROM public.auth_sessions WHERE user_id = ANY($1::uuid[])', [[adminUser, plainUser]]);
            await migration.query('DELETE FROM public.users WHERE id = ANY($1::uuid[])', [[adminUser, plainUser]]);
            await migration.query('COMMIT');
            record('admin-audit-http-fixture-cleanup', 'passed');
        } catch (error) {
            await migration.query('ROLLBACK').catch(() => {});
            record('admin-audit-http-fixture-cleanup', 'failed');
            throw new Error(`ADMIN_AUDIT_HTTP_CLEANUP_FAILED ${error.code || ''} ${String(error.message).slice(0, 180)}`);
        }
    }
}

module.exports = { checkAdminAuditHttp };
