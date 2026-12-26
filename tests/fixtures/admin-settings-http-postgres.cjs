'use strict';

// HTTP 级「系统设置只读自检」验收：真实 handler + 真实 HTTP 客户端 + 真实 PostgreSQL，
// 自检查询走 **runtime 角色**连接池。
//
// 这一层非做不可的理由与审计页相同，但方向相反：审计页证明"投影是必要的"，
// 这里证明"页面上那几条权限结论是真的"——如果 runtime.checks 是硬编码的，
// 下面的断言会全部通过而毫无意义；所以必须让真实 runtime 身份去问数据库：
//   · 运行角色名必须等于本轮隔离库真实的 runtime 角色（证明取自 current_user）
//   · 0040 的审计投影必须 granted（证明迁移与 EXECUTE 授权真的落库）
//   · 上游调用明细 / 审计原始表 / 迁移账本必须 denied（最小权限没有被顺手放大）
//
// 覆盖：
//   1. 同源 GET 无 Origin 必须 200（只读接口不按 mutation 校验的回归门禁）
//   2. 只读契约与能力位（settingsRead / environmentValuesRead=false / settingsWrite=false）
//   3. 权限自检矩阵与真实库一致；角色权限矩阵取自全库 ACL（反硬编码：worker 的 provider_calls 写权限只可能来自 ACL）
//   4. 开关只回布尔；注入的哨兵密钥绝不出现
//   5. 身份门禁 401/403、跨源 403、查询参数 400、非 GET 405
//
// 清理：只删本 fixture 造的 admin 用户与会话（`admin-bootstrap` 断言库内无管理员）。

const assert = require('node:assert/strict');
const { randomBytes, randomUUID } = require('node:crypto');
const { once } = require('node:events');
const { createServer } = require('node:http');
const { drizzle } = require('drizzle-orm/node-postgres');
const { Pool } = require('pg');
const { createAdminSettingsHandler } = require('../../lib/server/adminSettingsHttp');
const { tokenDigest } = require('../../lib/server/registration');
const { COOKIE_NAME } = require('../../lib/server/session');
const { fixturePasswordHash } = require('./admin-analytics-postgres-seed.cjs');

const SETTINGS_PATH = '/api/admin/settings';
const SENTINEL_SECRET = randomBytes(32).toString('hex');

async function withSettingsHttp(pool, environment, run) {
    const db = drizzle(pool);
    const sink = { info() {}, warn() {}, error() {} };
    const handler = createAdminSettingsHandler({ database: db, environment, sink });
    let origin;
    const server = createServer(async (incoming, outgoing) => {
        try {
            const url = new URL(incoming.url, origin);
            if (url.pathname !== SETTINGS_PATH) { outgoing.writeHead(404).end(); return; }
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

async function checkAdminSettingsHttp(admin, migration, runtimeUrl, names, record) {
    const adminUser = randomUUID();
    const plainUser = randomUUID();
    const adminEmail = `st-${adminUser.slice(0, 8)}@example.test`;
    const plainEmail = `su-${plainUser.slice(0, 8)}@example.test`;

    const runtimePool = new Pool({ connectionString: runtimeUrl, max: 2 });
    // 环境里放一个哨兵密钥：它绝不允许出现在响应里（开关只回布尔，配置只回是否存在）。
    const environment = {
        NODE_ENV: 'development',
        AUTH_ALLOW_LOCAL_HTTP: '1',
        PAINTTRACK_CHARGED_SUBMISSION: '0',
        PAINTTRACK_LOCAL_DIAGNOSTICS: '1',
        PAINTTRACK_WORKER_DATABASE_URL: `postgresql://worker:${SENTINEL_SECRET}@127.0.0.1:5433/unused`,
    };
    try {
        await admin.query('BEGIN');
        try {
            for (const [id, role, email] of [[adminUser, 'admin', adminEmail], [plainUser, 'user', plainEmail]]) {
                await admin.query('INSERT INTO public.users(id,email,password_hash,email_verified_at,role) VALUES ($1,$2,$3,now(),$4)',
                    [id, email, fixturePasswordHash(), role]);
            }
            await admin.query('COMMIT');
        } catch (error) {
            await admin.query('ROLLBACK').catch(() => {});
            throw error;
        }

        const cookie = await createSession(admin, adminUser);
        const userCookie = await createSession(admin, plainUser, 'password');

        await withSettingsHttp(runtimePool, environment, async ({ call }) => {
            // 1. 同源 GET 不带 Origin 必须放行
            const first = await call(SETTINGS_PATH, { cookie });
            assert.equal(first.status, 200, '同源 GET 不带 Origin 必须放行');
            assert.equal(first.headers.get('cache-control'), 'no-store');
            const body = await first.json();
            record('admin-settings-http-page', 'passed');

            // 2. 只读契约与能力位
            assert.equal(body.ok, true);
            assert.equal(body.meta.contractVersion, 'admin_settings_read_v1');
            assert.equal(body.meta.source, 'api');
            assert.equal(body.meta.mock, false);
            assert.equal(body.meta.writesAvailable, false);
            assert.deepEqual(body.meta.capabilities, { settingsRead: true, environmentValuesRead: false, settingsWrite: false });
            assert.equal(body.meta.requestId, body.requestId);
            assert.equal(body.data.session.role, 'admin');
            assert.equal(body.data.session.authLevel, 'mfa');
            assert.equal(body.data.session.stepUpEnforced, false);
            record('admin-settings-http-contract', 'passed');

            // 3. 权限自检必须是真实询问数据库的结果
            assert.equal(body.data.runtime.roleName, names.runtimeRole, '运行角色名必须来自 current_user');
            assert.equal(body.data.runtime.databaseName, names.database);
            assert.equal(typeof body.data.runtime.serverVersion, 'string');
            const byKey = new Map(body.data.runtime.checks.map(check => [check.key, check]));
            // 0040 的审计投影必须已授权（迁移 + EXECUTE 授权真的落库了）
            assert.equal(byKey.get('projection.audit').present, true, '0040 投影函数必须存在');
            assert.equal(byKey.get('projection.audit').granted, true, 'runtime 必须持有审计投影 EXECUTE');
            // 其余投影同理由 runtimePermissions 授予
            for (const key of ['projection.models', 'projection.providers', 'projection.pricing', 'projection.modelToggle']) {
                assert.equal(byKey.get(key).granted, true, `${key} 必须已授予`);
            }
            // 最小权限：这几项必须仍然拒绝
            for (const key of ['direct.auditEvents', 'direct.providerCalls', 'direct.migrationLedger']) {
                assert.equal(byKey.get(key).granted, false, `${key} 必须仍然被拒绝`);
                assert.equal(byKey.get(key).matchesExpectation, true, `${key} 未偏离预期`);
            }
            // 后台只读页真实依赖的直读必须可用
            assert.equal(byKey.get('direct.generationTasks').granted, true);
            assert.equal(byKey.get('direct.users').granted, true);
            assert.equal(byKey.get('direct.ledgerCreditTenths').granted, true);
            assert.equal(body.data.runtime.checks.every(check => check.matchesExpectation), true, '本轮不应有任何权限漂移');
            record('admin-settings-http-acl-matrix', 'passed');

            // 3b. 角色权限矩阵：必须是从本库 ACL 真读出来的，而不是页面上写死的清单。
            // 反证方式：worker 对 provider_calls 的 INSERT 只可能来自真实 ACL；
            // 同时运行身份在明细表/审计表上必须一格都没有（最小权限没有被顺手放大）。
            const matrix = body.data.roles;
            assert.ok(matrix && Array.isArray(matrix.roles), '必须返回角色权限矩阵');
            assert.equal(matrix.scope.checkedBy, 'acl');
            assert.equal(matrix.objects.length, 13);
            assert.equal(matrix.objects.every(object => object.present), true, '本轮所有被检对象都应存在');

            const runtimeEntry = matrix.roles.find(role => role.name === names.runtimeRole);
            assert.ok(runtimeEntry, '矩阵里必须出现运行角色');
            assert.equal(runtimeEntry.family, 'runtime');
            for (const key of ['providerCalls', 'auditEvents', 'creditLedger']) {
                assert.equal(runtimeEntry.grants.some(grant => grant.key === key), false,
                    `运行身份不得在 ${key} 上持有任何权限`);
            }
            assert.equal(runtimeEntry.grants.find(grant => grant.key === 'projectionCalls').privileges.join('/'), 'EXECUTE');

            const workerEntry = matrix.roles.find(role => role.name === names.workerRole);
            assert.ok(workerEntry, '矩阵里必须出现 Worker 角色（证明查询读的是全库 ACL，不只是 current_user）');
            assert.equal(workerEntry.family, 'worker');
            assert.deepEqual(workerEntry.grants.find(grant => grant.key === 'providerCalls').privileges, ['SELECT', 'INSERT']);

            const ledgerOwner = matrix.roles.find(role => role.name === names.ledgerOwnerRole);
            assert.ok(ledgerOwner, '账本属主角色必须在矩阵里可见');
            assert.equal(ledgerOwner.family, 'ledger');
            assert.equal(ledgerOwner.grants.some(grant => grant.key === 'creditLedger'
                && grant.privileges.some(privilege => ['INSERT', 'UPDATE', 'DELETE', 'TRUNCATE'].includes(privilege))), false,
                '账本属主家族对账本的写权限不升级为漂移，但这里断言的是它本来就没有');

            for (const code of ['PUBLIC_GRANT', 'RUNTIME_DIRECT_READ', 'LEDGER_MUTATION', 'MISSING_OBJECT']) {
                assert.equal(matrix.flags.some(flag => flag.code === code), false, `本轮不应出现 ${code}`);
            }
            assert.equal(matrix.roles.some(role => role.family === 'public'), false, 'PUBLIC 不应持有任何被检对象权限');
            record('admin-settings-http-role-matrix', 'passed');

            // 4. 开关只回布尔；哨兵密钥绝不出现
            const charged = body.data.switches.find(item => item.key === 'PAINTTRACK_CHARGED_SUBMISSION');
            assert.equal(charged.enabled, false);
            const diagnostics = body.data.switches.find(item => item.key === 'PAINTTRACK_LOCAL_DIAGNOSTICS');
            assert.equal(diagnostics.enabled, true);
            const worker = body.data.configurations.find(item => item.key === 'workerDatabase');
            assert.equal(worker.configured, true);
            const text = JSON.stringify(body);
            assert.equal(text.includes(SENTINEL_SECRET), false, '环境变量取值不得出库');
            assert.equal(text.includes('postgresql://'), false, '连接串不得出库');
            record('admin-settings-http-no-secrets', 'passed');

            // 5. 身份门禁：匿名 401；有会话但非管理员 403
            const anonymous = await call(SETTINGS_PATH);
            assert.equal(anonymous.status, 401);
            assert.equal((await anonymous.json()).error.code, 'UNAUTHENTICATED');
            const notAdmin = await call(SETTINGS_PATH, { cookie: userCookie });
            assert.equal(notAdmin.status, 403);
            assert.equal((await notAdmin.json()).error.code, 'FORBIDDEN');
            record('admin-settings-http-auth', 'passed');

            // 6. 跨源拒绝；非法参数 400；非 GET 405
            const wrongOrigin = await call(SETTINGS_PATH, { cookie, omitOrigin: false, origin: 'http://evil.example' });
            assert.equal(wrongOrigin.status, 403);
            assert.equal((await wrongOrigin.json()).error.code, 'ORIGIN_REJECTED');
            const crossSite = await call(SETTINGS_PATH, { cookie, crossSite: true });
            assert.equal(crossSite.status, 403);

            const withQuery = await call(`${SETTINGS_PATH}?nodeEnv=production`, { cookie });
            assert.equal(withQuery.status, 400);
            assert.equal((await withQuery.json()).error.code, 'INVALID_QUERY');

            const post = await call(SETTINGS_PATH, { cookie, method: 'POST' });
            assert.equal(post.status, 405);
            assert.equal(post.headers.get('allow'), 'GET');
            record('admin-settings-http-guards', 'passed');
        });
    } finally {
        await runtimePool.end().catch(() => {});
        await migration.query('BEGIN').catch(() => {});
        try {
            await migration.query('DELETE FROM public.auth_sessions WHERE user_id = ANY($1::uuid[])', [[adminUser, plainUser]]);
            await migration.query('DELETE FROM public.users WHERE id = ANY($1::uuid[])', [[adminUser, plainUser]]);
            await migration.query('COMMIT');
            record('admin-settings-http-fixture-cleanup', 'passed');
        } catch (error) {
            await migration.query('ROLLBACK').catch(() => {});
            record('admin-settings-http-fixture-cleanup', 'failed');
            throw new Error(`ADMIN_SETTINGS_HTTP_CLEANUP_FAILED ${error.code || ''} ${String(error.message).slice(0, 180)}`);
        }
    }
}

module.exports = { checkAdminSettingsHttp };
