'use strict';

// HTTP 级启停验收：真实 handler + 真实客户端 + 真实 PostgreSQL，只有会话身份是注入的
// （认证与 MFA 因子本身由 admin-mfa/session fixture 覆盖）。
// 关键回归：drizzle 的 db.execute 会把驱动异常包成 DrizzleQueryError，业务 SQLSTATE 只在
// cause 链上。若命令层不做链式解析，这里的 409/404 会全部退化成 503，用户界面上只能看到
// "启停未能完成"。本 fixture 就是为了守住这条端到端链路。

const assert = require('node:assert/strict');
const { randomUUID } = require('node:crypto');
const { once } = require('node:events');
const { createServer } = require('node:http');
const { Readable } = require('node:stream');
const { drizzle } = require('drizzle-orm/node-postgres');
const { Pool } = require('pg');
const { createAdminModelToggleHandler } = require('../../lib/server/adminModelToggleHttp');

const TOGGLE_PATH = '/api/admin/models/toggle';

async function withToggleHttp({ database, sessionUser, run }) {
    const environment = { NODE_ENV: 'development', AUTH_ALLOW_LOCAL_HTTP: '1' };
    const sink = { info() {}, warn() {}, error() {} };
    const holder = { user: null };
    const handler = createAdminModelToggleHandler({
        database,
        environment,
        sink,
        session: () => ({ async me() { return { user: holder.user }; } }),
    });
    let origin;
    const server = createServer(async (incoming, outgoing) => {
        try {
            const url = new URL(origin + incoming.url);
            const request = new Request(url, {
                method: incoming.method,
                headers: incoming.headers,
                ...(['GET', 'HEAD'].includes(incoming.method) ? {} : { body: Readable.toWeb(incoming), duplex: 'half' }),
            });
            const response = await handler(request);
            outgoing.writeHead(response.status, Object.fromEntries(response.headers));
            outgoing.end(Buffer.from(await response.arrayBuffer()));
        } catch {
            if (!outgoing.headersSent) outgoing.writeHead(500).end();
            else outgoing.destroy();
        }
    });
    server.listen(0, '127.0.0.1');
    await once(server, 'listening');
    origin = `http://127.0.0.1:${server.address().port}`;
    // authPolicy 在 handler 内按 environment 求 origin，必须与监听端口一致。
    environment.APP_BASE_URL = origin;
    holder.user = sessionUser;
    try {
        return await run({
            setUser(user) { holder.user = user; },
            call(path, options = {}) {
                // 浏览器对同源 GET 不发送 Origin 头，omitOrigin 用于复现真实的同源预览请求；
                // 默认仍带 Origin，以覆盖写入和跨源拒绝。
                const { omitOrigin = false, headers = {}, ...rest } = options;
                return fetch(origin + path, {
                    ...rest,
                    headers: omitOrigin ? headers : { origin, ...headers },
                    redirect: 'error',
                    signal: AbortSignal.timeout(15000),
                });
            },
        });
    } finally {
        await new Promise((resolve, reject) => {
            server.close(error => error ? reject(error) : resolve());
            server.closeAllConnections();
        });
    }
}

async function checkAdminModelToggleHttp(admin, migration, runtimeUrl, names, record) {
    const databaseName = names.database;
    assert.ok(/^pt_acceptance_[a-z0-9]+_[a-f0-9]{6}$/.test(databaseName), 'fresh acceptance database required');
    assert.equal((await admin.query('SELECT current_database() AS db')).rows[0].db, databaseName);

    const webPool = new Pool({ connectionString: runtimeUrl, max: 4, connectionTimeoutMillis: 3000 });
    assert.deepEqual((await webPool.query('SELECT current_database() AS db, current_user AS role')).rows[0],
        { db: databaseName, role: names.runtimeRole });
    const database = drizzle(webPool);

    const actor = randomUUID();
    const provider = randomUUID();
    const providerModel = randomUUID();
    const routable = randomUUID();   // 有可用主路由，可启用
    const orphan = randomUUID();     // 无任何绑定，启用必须被明确拒绝
    // 2026-11-30 起启停不再要求 step-up：会话刻意不带 stepUpVerifiedAt，
    // 使下面每一次预览与写入都在"没有 step-up"的前提下跑通。
    const sessionUser = { id: actor, role: 'admin', authLevel: 'mfa', stepUpVerifiedAt: null };
    const key = randomUUID().replaceAll('-', '_');

    try {
        await migration.query('BEGIN');
        try {
            await migration.query("INSERT INTO public.users(id,email,password_hash,email_verified_at,role) VALUES($1,$2,$3,clock_timestamp(),'admin')",
                [actor, `toggle-http-${actor}@example.test`, `scrypt:32768:8:3:${'a'.repeat(32)}:${'b'.repeat(128)}`]);
            await migration.query(`INSERT INTO public.provider_instances(id,slug,display_name,adapter_type,base_url,credential_ref,enabled)
                VALUES($1,$2,'Toggle HTTP fixture','openai-compatible','https://toggle-http.invalid/v1','toggle-http-fixture',true)`,
            [provider, `toggle-http-${provider}`]);
            await migration.query(`INSERT INTO public.provider_models(id,provider_instance_id,upstream_model_name,media_type,operation_profile,
                capabilities,parameter_mapping,request_mapping_version,response_mapping_version,validation_state,enabled)
                VALUES($1,$2,'fixture-model','image','image.generate','{}','{}',1,1,'verified',true)`, [providerModel, provider]);
            await migration.query(`INSERT INTO public.logical_models(id,logical_model_id,display_name,provider_display_name,media_type,
                supported_operations,enabled,sort_order,catalog_version,disabled_at)
                VALUES($1,$2,'HTTP Fixture Routable','Synthetic','image','["image.generate"]'::jsonb,true,10,1,NULL)`,
            [routable, `toggle-http-routable-${routable.slice(0, 8)}`]);
            await migration.query(`INSERT INTO public.logical_models(id,logical_model_id,display_name,provider_display_name,media_type,
                supported_operations,enabled,sort_order,catalog_version,disabled_at)
                VALUES($1,$2,'HTTP Fixture Orphan','Synthetic','image','["image.generate"]'::jsonb,false,11,1,clock_timestamp())`,
            [orphan, `toggle-http-orphan-${orphan.slice(0, 8)}`]);
            await migration.query(`INSERT INTO public.model_provider_bindings(logical_model_pk,provider_model_id,priority,is_primary,enabled,binding_version)
                VALUES($1,$2,1,true,true,1)`, [routable, providerModel]);
            await migration.query('COMMIT');
        } catch (error) {
            await migration.query('ROLLBACK').catch(() => {});
            throw error;
        }

        await withToggleHttp({ database, sessionUser, async run({ setUser, call }) {
            const post = (body, { idempotencyKey = key, headers = {} } = {}) => call(TOGGLE_PATH, {
                method: 'POST',
                headers: { 'content-type': 'application/json', ...(idempotencyKey ? { 'idempotency-key': idempotencyKey } : {}), ...headers },
                body: JSON.stringify(body),
            });
            const expectCode = async (response, status, code, label) => {
                assert.equal(response.status, status, `${label}: 期望 HTTP ${status}，实际 ${response.status}`);
                const payload = await response.json();
                assert.equal(payload?.error?.code, code, `${label}: 期望 ${code}，实际 ${payload?.error?.code}`);
                assert.equal(response.headers.get('cache-control'), 'no-store', label);
                assert.ok(response.headers.get('x-request-id'), label);
                const text = JSON.stringify(payload);
                // 任何拒绝都不得把 SQL、参数、业务理由或连接信息带回客户端。
                for (const leak of ['admin_model_toggle', 'Failed query', 'params:', 'ECONNREFUSED', 'postgresql://', 'maintenance-window']) {
                    assert.equal(text.includes(leak), false, `${label}: 响应泄露 ${leak}`);
                }
                return payload;
            };

            // 1. 身份与 MFA 门禁。step-up 已于 2026-11-30 取消：缺失或过期都不得导致拒绝。
            setUser(null);
            await expectCode(await call(`${TOGGLE_PATH}?modelPk=${orphan}`), 401, 'UNAUTHENTICATED', '无会话');
            setUser({ ...sessionUser, role: 'user' });
            await expectCode(await call(`${TOGGLE_PATH}?modelPk=${orphan}`), 403, 'FORBIDDEN', '非管理员');
            setUser({ ...sessionUser, authLevel: 'password' });
            await expectCode(await call(`${TOGGLE_PATH}?modelPk=${orphan}`), 403, 'MFA_REQUIRED', '未完成 MFA');
            for (const stepUpVerifiedAt of [null, new Date(Date.now() - 301000)]) {
                setUser({ ...sessionUser, stepUpVerifiedAt });
                const allowed = await call(`${TOGGLE_PATH}?modelPk=${orphan}`);
                assert.equal(allowed.status, 200, 'step-up 已取消：缺失或过期的 step-up 不得拒绝预览');
            }
            setUser(sessionUser);
            record('admin-toggle-http-session-mfa-gates', 'passed');

            // 2. 预览：真实读取，经固定投影函数，不需要 provider/绑定表 SELECT
            const orphanPreview = await call(`${TOGGLE_PATH}?modelPk=${orphan}`);
            assert.equal(orphanPreview.status, 200);
            const orphanBody = (await orphanPreview.json()).data;
            assert.deepEqual({ enabled: orphanBody.enabled, routeAvailable: orphanBody.routeAvailable, canEnable: orphanBody.canEnable },
                { enabled: false, routeAvailable: false, canEnable: false });
            const routablePreview = await call(`${TOGGLE_PATH}?modelPk=${routable}`);
            const routableBody = (await routablePreview.json()).data;
            assert.deepEqual({ enabled: routableBody.enabled, routeAvailable: routableBody.routeAvailable, canEnable: routableBody.canEnable },
                { enabled: true, routeAvailable: true, canEnable: true });
            // 真实浏览器同源 GET 不带 Origin：预览必须放行，否则界面只会落到通用 503 文案。
            const browserLike = await call(`${TOGGLE_PATH}?modelPk=${routable}`,
                { omitOrigin: true, headers: { 'sec-fetch-site': 'same-origin' } });
            assert.equal(browserLike.status, 200, '同源 GET 不带 Origin 必须放行');
            assert.equal((await browserLike.json()).data.canEnable, true);
            record('admin-toggle-http-preview-route-projection', 'passed');

            // 3. 核心回归：启用无主路由模型必须得到 409 明确原因，而不是 503 通用失败
            await expectCode(await post({ modelPk: orphan, enabled: true, expectedVersion: 1, reason: 'maintenance-window' }),
                409, 'ADMIN_MODEL_PRIMARY_ROUTE_REQUIRED', '无主路由启用');
            record('admin-toggle-http-no-route-returns-409', 'passed');

            // 4. 参数与协议校验
            await expectCode(await post({ modelPk: routable, enabled: false, expectedVersion: 1, reason: 'x' }, { idempotencyKey: null }),
                400, 'INVALID_ADMIN_MODEL_TOGGLE', '缺幂等键');
            await expectCode(await post({ modelPk: routable, enabled: false, expectedVersion: 0, reason: 'x' }),
                400, 'INVALID_ADMIN_MODEL_TOGGLE', '非法版本');
            await expectCode(await post({ modelPk: routable, enabled: false, expectedVersion: 1, reason: '  ' }),
                400, 'INVALID_ADMIN_MODEL_TOGGLE', '空理由');
            await expectCode(await call(TOGGLE_PATH, { method: 'POST', headers: { 'content-type': 'text/plain', 'idempotency-key': key }, body: 'x' }),
                400, 'INVALID_ADMIN_MODEL_TOGGLE', '非 JSON');
            await expectCode(await call(`${TOGGLE_PATH}?modelPk=${orphan}&extra=1`), 400, 'INVALID_ADMIN_MODEL_TOGGLE', '多余查询参数');
            await expectCode(await call(TOGGLE_PATH, { method: 'DELETE' }), 405, 'METHOD_NOT_ALLOWED', '不支持的方法');
            await expectCode(await post({ modelPk: routable, enabled: false, expectedVersion: 1, reason: 'x' }, { headers: { 'sec-fetch-site': 'cross-site' } }),
                403, 'ORIGIN_REJECTED', '跨站写入');
            record('admin-toggle-http-protocol-validation', 'passed');

            // 5. 停用只递增启停版本；重放返回原始版本和审计回执。
            const first = await post({ modelPk: routable, enabled: false, expectedVersion: 1, reason: 'Scheduled maintenance' });
            assert.equal(first.status, 200);
            const firstBody = (await first.json()).data;
            assert.equal(firstBody.enabled, false);
            assert.equal(firstBody.catalogVersion, 1);
            assert.equal(firstBody.availabilityVersion, 2);
            assert.equal(firstBody.replayed, false);
            assert.equal(typeof firstBody.auditEventId, 'string');

            const replay = await post({ modelPk: routable, enabled: false, expectedVersion: 1, reason: 'Scheduled maintenance' });
            assert.equal(replay.status, 200);
            assert.deepEqual((await replay.json()).data, { ...firstBody, replayed: true });

            await expectCode(await post({ modelPk: routable, enabled: true, expectedVersion: 2, reason: 'Scheduled maintenance' }),
                409, 'IDEMPOTENCY_KEY_REUSED', '同键异内容');
            record('admin-toggle-http-disable-idempotent-replay', 'passed');

            // 6. 版本冲突不写入
            const conflictKey = randomUUID().replaceAll('-', '_');
            await expectCode(await post({ modelPk: routable, enabled: true, expectedVersion: 1, reason: 'stale' }, { idempotencyKey: conflictKey }),
                409, 'ADMIN_MODEL_VERSION_CONFLICT', '过期版本');
            record('admin-toggle-http-version-conflict', 'passed');

            // 7. 真实落库：审计保留目录版本，摘要记录启停版本变化；重放不新增任何行。
            const auditRows = await admin.query(`SELECT id,action,config_version_before,config_version_after,outcome,request_id,change_summary
                FROM public.provider_config_audit_events WHERE resource_type='logical_model' AND resource_id=$1 ORDER BY created_at`, [routable]);
            assert.equal(auditRows.rows.length, 1);
            const { id, action, config_version_before, config_version_after, outcome, request_id, change_summary } = auditRows.rows[0];
            assert.deepEqual({ id, action, config_version_before, config_version_after, outcome, request_id },
                { id: firstBody.auditEventId, action: 'disable', config_version_before: 1, config_version_after: 1, outcome: 'succeeded', request_id: firstBody.requestId });
            assert.equal(change_summary.availabilityVersionBefore, 1);
            assert.equal(change_summary.availabilityVersionAfter, 2);
            const stored = (await admin.query('SELECT enabled,catalog_version,availability_version FROM public.logical_models WHERE id=$1', [routable])).rows[0];
            assert.deepEqual(stored, { enabled: false, catalog_version: 1, availability_version: 2 });
            const requests = (await admin.query('SELECT catalog_version,availability_version,audit_event_id FROM public.admin_model_toggle_requests WHERE model_id=$1', [routable])).rows;
            assert.deepEqual(requests, [{ catalog_version: 1, availability_version: 2, audit_event_id: firstBody.auditEventId }]);
            record('admin-toggle-http-audit-and-idempotency-persisted', 'passed');

            // 8. Web 仍然不能绕过固定函数直写
            await assert.rejects(webPool.query('UPDATE public.logical_models SET enabled=true WHERE id=$1', [orphan]),
                error => error.code === '42501');
            record('admin-toggle-http-web-direct-write-denied', 'passed');
        } });
    } finally {
        // 必须按外键顺序清理自造数据：actor 是 role='admin'，遗留会污染依赖"库内无管理员"的 bootstrap fixture。
        await migration.query('BEGIN').catch(() => {});
        try {
            await migration.query('DELETE FROM public.admin_model_toggle_requests WHERE model_id = ANY($1::uuid[])', [[routable, orphan]]);
            await migration.query("DELETE FROM public.provider_config_audit_events WHERE resource_type='logical_model' AND resource_id = ANY($1::uuid[])", [[routable, orphan]]);
            await migration.query('DELETE FROM public.model_provider_bindings WHERE logical_model_pk = ANY($1::uuid[])', [[routable, orphan]]);
            await migration.query('DELETE FROM public.logical_models WHERE id = ANY($1::uuid[])', [[routable, orphan]]);
            await migration.query('DELETE FROM public.provider_models WHERE id=$1', [providerModel]);
            await migration.query('DELETE FROM public.provider_instances WHERE id=$1', [provider]);
            await migration.query('DELETE FROM public.users WHERE id=$1', [actor]);
            await migration.query('COMMIT');
        } catch (error) {
            await migration.query('ROLLBACK').catch(() => {});
            record('admin-toggle-http-fixture-cleanup', 'failed');
            throw new Error(`ADMIN_TOGGLE_HTTP_CLEANUP_FAILED ${String(error.message).slice(0, 180)}`);
        } finally {
            await webPool.end().catch(() => {});
        }
    }
}

module.exports = { checkAdminModelToggleHttp };
