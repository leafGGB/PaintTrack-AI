'use strict';

// S4（#124）：**接线等价**的「收费 + 数据库目录」端到端验收。
//
// 为什么是「接线等价」而不是字面走 `app/api/tasks/route.js`：
// 路由文件是 Next 的 ESM 模块，`scripts/accept-database-local.js`（CommonJS）require 不进来
// ——S2 已经因此把开关判据抽到 `chargedRouteGate`。所以这里在**同一组环境变量**下复刻路由的
// 两条判定与构造，逐字对应 route.js 的分支：
//
//     const gate = resolveChargedRouteGate(env);
//     if (gate.errorCode) return 503 gate.errorCode;      // 不做免费回落
//     return createChargedTaskHandler({
//         catalogFactory: ({ pool }) => createDbModelCatalog({ pool }),
//     })(request);
//
// 与真实分支的**唯一**差别是「谁来读 env、谁来写那条 503」。判定函数、处理器工厂、
// 目录实现、服务实现全部是产品代码本身。因此本 fixture 的证据等级是
// 「分支接线等价 + 真实数据库行为」，**不是**端到端路由验收，报告与执行卡必须照此措辞。
//
// 另一处刻意保留的真实性：目录来自 `createDbModelCatalog`（走运行身份列级 SELECT），
// 而不是合成目录。S1 之前的缺口正是「收费路径结构上接不进数据库目录」，用合成目录验它没有意义。
//
// 两条来自真实库的硬约束（沿用 charged-submission 夹具的结论）：
//   A. 隔离验收库被全部 fixture 共用，`generation_tasks` 里有其他夹具留下的行，
//      所有断言必须按 owner 过滤到自己造的数据，绝不写「全库只有 N 条」。
//   B. 账务流水归独立 owner 角色且带不可变触发器，收尾不能 DELETE，只能靠结算扫描收敛冻结；
//      排队任务必须置 cancelled，否则会被后续 worker 夹具领取。

const assert = require('node:assert/strict');
const { randomBytes, randomUUID } = require('node:crypto');
const { once } = require('node:events');
const { createServer } = require('node:http');
const { drizzle } = require('drizzle-orm/node-postgres');
const { Pool } = require('pg');
const { createChargedTaskHandler } = require('../../lib/server/tasks/taskHttp');
const { resolveChargedRouteGate, CHARGED_DB_CATALOG_DISABLED } = require('../../lib/server/tasks/chargedRouteGate');
const { createDbModelCatalog } = require('../../lib/server/tasks/modelCatalogDb');
const { createInternalPricingStore } = require('../../lib/server/tasks/pricingPersistence');
const { createCreditSettlementStore } = require('../../lib/server/tasks/creditSettlement');
const { ledgerOwnerRole } = require('../../lib/server/db/migrate');
const { grantChargedSubmissionPermissions } = require('../../lib/server/db/runtimePermissions');
const { assertChargedAcceptanceSettled } = require('../../scripts/local-registration');
const { tokenDigest } = require('../../lib/server/registration');
const { COOKIE_NAME } = require('../../lib/server/session');

const TASKS_PATH = '/api/tasks';
const PASSWORD = `scrypt:32768:8:3:${'a'.repeat(32)}:${'b'.repeat(128)}`;
const SNAPSHOT_COLUMNS = 'logical_model_pk,route_snapshot,route_snapshot_version,route_snapshot_hash';

// 四个逻辑模型各验一道门：正价、零价、禁用、operation 不支持。旧快照另用一个。
const modelIds = {
    charged: 's4-api-charged-model',
    free: 's4-api-free-model',
    disabled: 's4-api-disabled-model',
    editOnly: 's4-api-editonly-model',
    stale: 's4-api-stale-model',
};
const pks = {
    charged: randomUUID(), free: randomUUID(), disabled: randomUUID(),
    editOnly: randomUUID(), stale: randomUUID(),
};

const requestFor = (logicalModelId, prompt = 'S4 接线等价验收') => ({
    taskType: 'image.generate',
    payload: { logicalModelId, prompt, aspectRatio: '1:1', qualityTier: '1k', size: '1024x1024', outputCount: 1 },
});

function priceConfig(logicalModelId, pricingVersion, unitPriceTenths) {
    return {
        modelId: logicalModelId, modelVersion: 1, pricingVersion, enabled: true,
        templateType: 'image_resolution_quantity', currencyUnit: 'credit_tenths',
        roundingMode: 'ceil_to_atom', precisionVersion: 'integer_rational_ms_v1',
        roundingModeVersion: 'ceil_to_atom_v1', quantityMode: 'per_unit', maxOutputCount: 1,
        resolutions: [{ resolutionKey: '1024x1024', enabled: true, unitPriceTenths }],
    };
}

// capabilities 必须显式声明 adapterVersion / operations / qualityTiers：
// 目录缺 adapterVersion 会让解析器抛 MODEL_ROUTE_INVALID，缺档位声明会拒掉 qualityTier=1k。
const capabilities = (operation) => JSON.stringify({
    operations: [operation], qualityTiers: ['1k'], adapterVersion: '1',
});

async function publishAndWait(admin, ownerPool, { config }) {
    const effectiveFromUs = (await admin.query(
        `SELECT ((floor(extract(epoch FROM clock_timestamp()))+2)*1000000)::text AS us`)).rows[0].us;
    await createInternalPricingStore({ pool: ownerPool }).publishScheduled({ config, effectiveFromUs });
    await admin.query(`SELECT pg_sleep(greatest(0,$1::numeric/1000000-extract(epoch FROM clock_timestamp())+0.05))`, [effectiveFromUs]);
}

async function createUser(admin, tag) {
    const id = randomUUID();
    await admin.query(`INSERT INTO public.users(id,email,password_hash,email_verified_at,role)
        VALUES ($1,$2,$3,now(),'user')`, [id, `s4-${tag}-${id.slice(0, 8)}@example.test`, PASSWORD]);
    const token = randomBytes(32).toString('base64url');
    await admin.query(`INSERT INTO public.auth_sessions(user_id,token_hash,created_at,expires_at,revoked_at,auth_level)
        VALUES ($1,$2,now()-interval '2 minutes',now()+interval '1 hour',NULL,'password')`,
    [id, tokenDigest(token)]);
    return { id, cookie: `${COOKIE_NAME}=${token}`, tokenHash: tokenDigest(token) };
}

// G8 的判据：任一门失败后，任务/报价/冻结/账本四张表对本人必须是零行。
async function residue(admin, userId) {
    return (await admin.query(`SELECT
        (SELECT count(*)::int FROM public.generation_tasks WHERE owner_id=$1) AS tasks,
        (SELECT count(*)::int FROM public.pricing_quotes WHERE owner_id=$1) AS quotes,
        (SELECT count(*)::int FROM public.credit_reservations WHERE user_id=$1) AS reservations,
        (SELECT count(*)::int FROM public.credit_ledger_events WHERE user_id=$1) AS ledger_events`,
    [userId])).rows[0];
}

const NO_ROWS = { tasks: 0, quotes: 0, reservations: 0, ledger_events: 0 };

async function checkChargedCatalogApi(admin, adminUrl, urls, record) {
    const backing = new Pool({ connectionString: adminUrl, max: 8, connectionTimeoutMillis: 3000 });
    const runtime = new Pool({ connectionString: urls.runtimeUrl, max: 4, connectionTimeoutMillis: 3000 });
    const users = [];
    const sessions = [];
    let temporarySnapshotColumns = [];
    let server;
    try {
        const database = (await admin.query('SELECT current_database() AS db')).rows[0].db;
        assert.match(database, /^pt_acceptance_[a-z0-9]+_[a-f0-9]{6}$/);
        const ownerRole = ledgerOwnerRole(database);
        assert.ok((await admin.query('SELECT 1 FROM pg_roles WHERE rolname=$1', [ownerRole])).rowCount === 1);

        const missing = (await admin.query(`SELECT col FROM unnest($2::text[]) AS c(col)
            WHERE NOT has_column_privilege($1,'public.generation_tasks',col,'INSERT')`,
        [urls.runtimeRole, SNAPSHOT_COLUMNS.split(',')])).rows;
        await grantChargedSubmissionPermissions(admin, urls.runtimeRole, ownerRole);
        temporarySnapshotColumns = missing.map(row => row.col);

        // S5 D3.2：启动器每次重启都会再授权一次。重复执行必须不报错，且执行权集合与首次一致
        // （verified 函数可执行、未验签的 credit_charge_task 仍不可执行）。
        await grantChargedSubmissionPermissions(admin, urls.runtimeRole, ownerRole);
        const privilege = async (signature) => (await admin.query(
            'SELECT has_function_privilege($1, $2, \'EXECUTE\') AS ok', [urls.runtimeRole, signature])).rows[0].ok;
        assert.equal(await privilege('public.credit_charge_task_verified(uuid,uuid,uuid,jsonb,text,numeric,numeric,numeric)'), true);
        assert.equal(await privilege('public.credit_charge_task(uuid,uuid,uuid,jsonb,text,numeric,numeric,numeric)'), false);
        record('S5 D3.2：收费授权可重复执行（重启二次授权不报错），执行权集合与首次一致', 'passed');

        // S5 D3.1：启动前核对在真实库上能跑通，且判定严格跟随库内计数（不是恒真/恒假的分支）。
        const ledgerScope = { database, scope: 'declared', declared: true };
        const ledgerCounts = async () => (await admin.query(`SELECT
            (SELECT count(*) FROM public.credit_reservations r
               LEFT JOIN public.credit_settlements s ON s.task_id = r.task_id
              WHERE s.task_id IS NULL)::int AS open_reservations,
            (SELECT count(*) FROM public.credit_accounts WHERE reserved_tenths > 0)::int AS frozen_accounts`)).rows[0];
        const before = await ledgerCounts();
        if (before.open_reservations > 0 || before.frozen_accounts > 0) {
            await assert.rejects(assertChargedAcceptanceSettled(admin, ledgerScope), (error) => {
                assert.equal(error.message, 'CHARGED_ACCEPTANCE_DATABASE_HAS_OPEN_LEDGER');
                assert.deepEqual(error.chargedLedger, {
                    openReservations: before.open_reservations, frozenAccounts: before.frozen_accounts,
                });
                return true;
            });
        } else {
            assert.deepEqual(await assertChargedAcceptanceSettled(admin, ledgerScope),
                { openReservations: 0, frozenAccounts: 0 });
        }
        record('S5 D3.1：未结清核对在真实库上按实际计数判定（干净库放行 / 有冻结即拒绝）', 'passed');

        // 业务入口只接受专用 owner 身份：BEGIN 后立即 SET LOCAL ROLE，不把管理员权限带进事务。
        const ownerSession = { async connect() {
            const client = await backing.connect();
            return { async query(sql, values) {
                const result = await client.query(sql, values);
                if (sql.startsWith('BEGIN')) await client.query(`SET LOCAL ROLE "${ownerRole}"`);
                return result;
            }, release() { client.release(); } };
        } };

        // ---- 播种：Provider 链 + 五个逻辑模型 + 三份价格 ----
        const provider = randomUUID();
        await admin.query(`INSERT INTO public.provider_instances(id,slug,display_name,adapter_type,base_url,credential_ref,enabled,config_version,credential_version)
            VALUES ($1,$2,'S4 接线等价验收','synthetic','https://s4.invalid/v1','s4-fixture-ref',true,1,1)`,
        [provider, `s4-api-${provider}`]);
        const providerModel = async (tag, operation) => {
            const id = randomUUID();
            await admin.query(`INSERT INTO public.provider_models(id,provider_instance_id,upstream_model_name,media_type,operation_profile,
                capabilities,parameter_mapping,request_mapping_version,response_mapping_version,validation_state,enabled)
                VALUES ($1,$2,$3,'image','image.generate',$4::jsonb,'{}',1,1,'verified',true)`,
            [id, provider, `s4-${tag}`, capabilities(operation)]);
            return id;
        };
        const bind = async (logicalModelPk, providerModelId) => admin.query(
            `INSERT INTO public.model_provider_bindings(id,logical_model_pk,provider_model_id,priority,is_primary,enabled,binding_version)
             VALUES ($1,$2,$3,1,true,true,1)`, [randomUUID(), logicalModelPk, providerModelId]);

        const seedModel = async (pk, logicalModelId, operations, enabled, tag) => {
            await admin.query(`INSERT INTO public.logical_models(id,logical_model_id,display_name,media_type,supported_operations,enabled,sort_order,catalog_version)
                VALUES ($1,$2,$3,'image',$4::jsonb,$5,1,1)`,
            [pk, logicalModelId, `S4 ${tag}`, JSON.stringify(operations), enabled]);
            await bind(pk, await providerModel(tag, 'image.generate'));
        };
        await seedModel(pks.charged, modelIds.charged, ['image.generate'], true, 'charged');
        await seedModel(pks.free, modelIds.free, ['image.generate'], true, 'free');
        await seedModel(pks.disabled, modelIds.disabled, ['image.generate'], false, 'disabled');
        // operation 不支持：模型存在且启用、绑定可用，但 supported_operations 不含 image.generate。
        await seedModel(pks.editOnly, modelIds.editOnly, ['image.edit'], true, 'edit-only');
        await seedModel(pks.stale, modelIds.stale, ['image.generate'], true, 'stale');
        await publishAndWait(admin, ownerSession, { config: priceConfig(modelIds.charged, 's4-v1', '7') });
        await publishAndWait(admin, ownerSession, { config: priceConfig(modelIds.stale, 's4-stale-v1', '7') });
        await publishAndWait(admin, ownerSession, { config: priceConfig(modelIds.free, 's4-free-v1', '0') });

        // ---- 接线：与 route.js 同一组环境变量、同一条判定、同一个处理器构造 ----
        const sink = { info() {}, warn() {}, error() {} };
        const environment = { NODE_ENV: 'development', AUTH_ALLOW_LOCAL_HTTP: '1' };
        const runtimeDb = drizzle(runtime);

        let gate = resolveChargedRouteGate({ PAINTTRACK_CHARGED_SUBMISSION: '1', PAINTTRACK_CHARGED_DB_CATALOG: '1' });
        assert.equal(gate.charged, true);
        assert.equal(gate.databaseCatalog, true);
        assert.equal(gate.errorCode, null);
        const handler = createChargedTaskHandler({
            database: runtimeDb,
            environment,
            sink,
            catalogFactory: ({ pool }) => createDbModelCatalog({ pool }),
        });

        let origin;
        // 请求体先收齐再构造 Web `Request`：直接把 `IncomingMessage` 当 body 依赖 undici 的
        // async-iterable 扩展，且会与已复制的 content-length 打架。收齐后行为与浏览器一致。
        const readBody = (incoming) => new Promise((resolve, reject) => {
            const chunks = [];
            incoming.on('data', (chunk) => chunks.push(chunk));
            incoming.on('end', () => resolve(Buffer.concat(chunks)));
            incoming.on('error', reject);
        });
        server = createServer(async (incoming, outgoing) => {
            try {
                const url = new URL(incoming.url, origin);
                if (url.pathname !== TASKS_PATH) { outgoing.writeHead(404).end(); return; }
                const body = incoming.method === 'POST' ? await readBody(incoming) : undefined;
                const response = await handler(new Request(url, { method: incoming.method, headers: incoming.headers, body }));
                outgoing.writeHead(response.status, Object.fromEntries(response.headers));
                outgoing.end(await response.text());
            } catch {
                if (!outgoing.headersSent) outgoing.writeHead(500).end(); else outgoing.destroy();
            }
        });
        server.listen(0, '127.0.0.1');
        await once(server, 'listening');
        origin = `http://127.0.0.1:${server.address().port}`;
        // authPolicy 在 handler 内部按 environment 求站点 origin，必须与真实监听端口一致。
        environment.APP_BASE_URL = origin;

        const post = async (cookie, body, idempotencyKey, { sendOrigin = true } = {}) => {
            const headers = { 'content-type': 'application/json', 'idempotency-key': idempotencyKey, cookie };
            // 变更请求必须带同源 Origin：漏了会被 ORIGIN_REJECTED 挡掉，不是业务失败。
            if (sendOrigin) headers.origin = origin;
            return fetch(origin + TASKS_PATH, {
                method: 'POST', headers, body: JSON.stringify(body), redirect: 'error', signal: AbortSignal.timeout(20000),
            });
        };
        const json = async (response) => ({ status: response.status, body: await response.json(), headers: response.headers });

        // ---- G1 双开关：只开收费开关必须给出独立的固定码，且不构成收费入口 ----
        // 这里的判据来自产品代码 `resolveChargedRouteGate`；route.js 在收到 errorCode 时直接写 503，
        // 不经过任何提交服务，因此「零写入」由「根本没构造服务」保证，而不是由断言保证。
        const onlyCharged = resolveChargedRouteGate({ PAINTTRACK_CHARGED_SUBMISSION: '1' });
        assert.equal(onlyCharged.charged, true);
        assert.equal(onlyCharged.databaseCatalog, false);
        assert.equal(onlyCharged.errorCode, CHARGED_DB_CATALOG_DISABLED);
        assert.equal(CHARGED_DB_CATALOG_DISABLED, 'CHARGED_DB_CATALOG_DISABLED');
        // 目录开关单独打开不构成收费入口：不能靠「顺手开了目录」把收费带起来。
        const onlyCatalog = resolveChargedRouteGate({ PAINTTRACK_CHARGED_DB_CATALOG: '1' });
        assert.equal(onlyCatalog.charged, false);
        assert.equal(onlyCatalog.errorCode, null);
        record('S4 G1：双开关取「与」，只开收费开关返回 CHARGED_DB_CATALOG_DISABLED，单独开目录开关不构成收费入口', 'passed');

        // ---- 正面路径：真实数据库目录 + 收费事务 + 真实 HTTP ----
        const payer = await createUser(admin, 'payer');
        users.push(payer.id); sessions.push(payer.tokenHash);
        await admin.query('INSERT INTO public.credit_accounts(user_id,available_tenths,reserved_tenths) VALUES ($1,14,0)', [payer.id]);

        const created = await json(await post(payer.cookie, requestFor(modelIds.charged), 's4-charged-1'));
        assert.equal(created.status, 201, JSON.stringify(created.body));
        assert.equal(created.headers.get('idempotency-replayed'), 'false');
        assert.match(created.body.task.id, /^[0-9a-f-]{36}$/);
        assert.deepEqual(created.body.credit, {
            tenths: '7', quoteId: created.body.credit.quoteId, reserved: true,
        });
        // 公开任务对象刻意不带 routeSnapshot（不能把上游路由暴露给浏览器），所以快照必须回库核对。
        assert.equal(Object.hasOwn(created.body.task, 'routeSnapshot'), false);
        const persisted = (await admin.query(`SELECT logical_model_pk,route_snapshot,route_snapshot_version,route_snapshot_hash,status
            FROM public.generation_tasks WHERE id=$1`, [created.body.task.id])).rows[0];
        assert.equal(persisted.logical_model_pk, pks.charged);
        assert.equal(persisted.route_snapshot.logicalModelId, modelIds.charged);
        assert.equal(persisted.route_snapshot.logicalModelVersion, 1);
        assert.equal(persisted.route_snapshot_version, 1);
        assert.match(persisted.route_snapshot_hash, /^[0-9a-f]{64}$/);
        assert.equal(persisted.status, 'queued');
        assert.deepEqual((await admin.query(
            'SELECT available_tenths,reserved_tenths FROM public.credit_accounts WHERE user_id=$1', [payer.id])).rows[0],
        { available_tenths: '7', reserved_tenths: '7' });
        assert.equal((await admin.query('SELECT credit_tenths::text AS t FROM public.pricing_quotes WHERE task_id=$1',
            [created.body.task.id])).rows[0].t, '7');
        assert.equal((await admin.query('SELECT count(*)::int AS n FROM public.credit_reservations WHERE task_id=$1',
            [created.body.task.id])).rows[0].n, 1);
        assert.equal((await admin.query(`SELECT count(*)::int AS n FROM public.credit_ledger_events
            WHERE task_id=$1 AND kind='reserve' AND credit_tenths=7`, [created.body.task.id])).rows[0].n, 1);
        record('S4 正面：双开关 + 真实数据库目录 + 真实 HTTP 建单，快照非空、报价/冻结/账本各一条、余额 14→7/7', 'passed');

        // S5 D3.1 反向证据：这单收费刚建成、任务仍是 queued（未终态），冻结尚未结算，
        // 所以「启动前核对」此刻必须拒绝启动。这条不依赖夹具初始状态，是确定性的。
        await assert.rejects(assertChargedAcceptanceSettled(admin, ledgerScope), (error) => {
            assert.equal(error.message, 'CHARGED_ACCEPTANCE_DATABASE_HAS_OPEN_LEDGER');
            assert.ok(error.chargedLedger.openReservations >= 1, JSON.stringify(error.chargedLedger));
            assert.ok(error.chargedLedger.frozenAccounts >= 1, JSON.stringify(error.chargedLedger));
            return true;
        });
        record('S5 D3.1：存在未结清冻结时启动前核对拒绝启动（CHARGED_ACCEPTANCE_DATABASE_HAS_OPEN_LEDGER）', 'passed');

        // ---- 同键重放（目录可用）：200 + 原单 + 原冻结，不重算价格 ----
        const replayed = await json(await post(payer.cookie, requestFor(modelIds.charged), 's4-charged-1'));
        assert.equal(replayed.status, 200);
        assert.equal(replayed.headers.get('idempotency-replayed'), 'true');
        assert.equal(replayed.body.task.id, created.body.task.id);
        assert.deepEqual(replayed.body.credit, created.body.credit);
        assert.deepEqual((await admin.query(
            'SELECT available_tenths,reserved_tenths FROM public.credit_accounts WHERE user_id=$1', [payer.id])).rows[0],
        { available_tenths: '7', reserved_tenths: '7' });
        assert.equal((await admin.query('SELECT count(*)::int AS n FROM public.pricing_quotes WHERE owner_id=$1',
            [payer.id])).rows[0].n, 1);
        record('S4 重放：同幂等键返回 200 与原单，余额与报价行数不变（不重算价格、不重复冻结）', 'passed');

        // ---- G2 目录不可用：503 CATALOG_UNAVAILABLE，且**不回落**免费提交 ----
        // 用已关闭的池构造真实的「目录连不上」：createDbModelCatalog 把查询异常包成
        // CATALOG_UNAVAILABLE，处理器按白名单码输出 503。这是产品代码路径，不是自造的 503。
        const deadPool = new Pool({ connectionString: urls.runtimeUrl, max: 1, connectionTimeoutMillis: 2000 });
        await deadPool.end();
        const brokenHandler = createChargedTaskHandler({
            database: runtimeDb, environment, sink,
            catalogFactory: () => createDbModelCatalog({ pool: deadPool }),
        });
        const catalogDown = await brokenHandler(new Request(new URL(TASKS_PATH, origin), {
            method: 'POST',
            headers: { 'content-type': 'application/json', 'idempotency-key': 's4-catalog-down', origin, cookie: payer.cookie },
            body: JSON.stringify(requestFor(modelIds.charged)),
        }));
        const catalogDownBody = await catalogDown.json();
        assert.equal(catalogDown.status, 503);
        assert.equal(catalogDownBody.error.code, 'CATALOG_UNAVAILABLE');
        assert.deepEqual(await residue(admin, payer.id), { tasks: 1, quotes: 1, reservations: 1, ledger_events: 1 });
        record('S4 G2：目录连接不可用按 503 CATALOG_UNAVAILABLE 失败关闭，不回落免费提交、无新增行', 'passed');

        // ---- G3 模型禁用 ----
        const disabledUser = await createUser(admin, 'disabled');
        users.push(disabledUser.id); sessions.push(disabledUser.tokenHash);
        await admin.query('INSERT INTO public.credit_accounts(user_id,available_tenths,reserved_tenths) VALUES ($1,14,0)', [disabledUser.id]);
        const disabled = await json(await post(disabledUser.cookie, requestFor(modelIds.disabled), 's4-disabled-1'));
        assert.equal(disabled.status, 409);
        assert.equal(disabled.body.error.code, 'MODEL_UNAVAILABLE');
        assert.deepEqual(await residue(admin, disabledUser.id), NO_ROWS);
        record('S4 G3：逻辑模型禁用按 409 MODEL_UNAVAILABLE 拒绝，任务/报价/冻结/账本零行', 'passed');

        // ---- G3 operation 不支持 ----
        const unsupported = await json(await post(disabledUser.cookie, requestFor(modelIds.editOnly), 's4-op-unsupported'));
        assert.equal(unsupported.status, 409);
        assert.equal(unsupported.body.error.code, 'MODEL_OPERATION_UNSUPPORTED');
        assert.deepEqual(await residue(admin, disabledUser.id), NO_ROWS);
        record('S4 G3：模型不支持本次 operation 按 409 MODEL_OPERATION_UNSUPPORTED 拒绝且零写入', 'passed');

        // ---- G6 无账户 / 余额不足 ----
        const noAccountUser = await createUser(admin, 'no-account');
        users.push(noAccountUser.id); sessions.push(noAccountUser.tokenHash);
        const noAccount = await json(await post(noAccountUser.cookie, requestFor(modelIds.charged), 's4-no-account'));
        assert.equal(noAccount.status, 402);
        assert.equal(noAccount.body.error.code, 'CREDIT_ACCOUNT_NOT_FOUND');
        assert.deepEqual(await residue(admin, noAccountUser.id), NO_ROWS);

        const poorUser = await createUser(admin, 'poor');
        users.push(poorUser.id); sessions.push(poorUser.tokenHash);
        await admin.query('INSERT INTO public.credit_accounts(user_id,available_tenths,reserved_tenths) VALUES ($1,6,0)', [poorUser.id]);
        const insufficient = await json(await post(poorUser.cookie, requestFor(modelIds.charged), 's4-insufficient'));
        assert.equal(insufficient.status, 402);
        assert.equal(insufficient.body.error.code, 'CREDIT_INSUFFICIENT');
        assert.deepEqual(await residue(admin, poorUser.id), NO_ROWS);
        assert.deepEqual((await admin.query(
            'SELECT available_tenths,reserved_tenths FROM public.credit_accounts WHERE user_id=$1', [poorUser.id])).rows[0],
        { available_tenths: '6', reserved_tenths: '0' });
        record('S4 G6：无账户与余额不足分别按 402 CREDIT_ACCOUNT_NOT_FOUND / CREDIT_INSUFFICIENT 拒绝且零写入', 'passed');

        // ---- 零价档：有任务与报价，但不建账户、不冻结、不写账本 ----
        const freeUser = await createUser(admin, 'free');
        users.push(freeUser.id); sessions.push(freeUser.tokenHash);
        const free = await json(await post(freeUser.cookie, requestFor(modelIds.free), 's4-free-1'));
        assert.equal(free.status, 201);
        assert.deepEqual({ tenths: free.body.credit.tenths, reserved: free.body.credit.reserved }, { tenths: '0', reserved: false });
        assert.equal((await admin.query('SELECT count(*)::int AS n FROM public.credit_accounts WHERE user_id=$1',
            [freeUser.id])).rows[0].n, 0);
        assert.equal((await admin.query('SELECT credit_tenths::text AS t FROM public.pricing_quotes WHERE task_id=$1',
            [free.body.task.id])).rows[0].t, '0');
        assert.deepEqual(await residue(admin, freeUser.id), { tasks: 1, quotes: 1, reservations: 0, ledger_events: 0 });
        record('S4 零价档：正价模型旁的零价模型照常建单与落报价，但不建账户、不冻结、不写账本', 'passed');

        // ---- G4 目录版本在解析与提交之间被更新：旧快照必须失败关闭 ----
        // 不用定时闸门，而是把「读目录」和「更新版本」串在同一个 catalogFactory 里：
        // 解析器拿到的是版本 1 的快照，事务里读到的是版本 2，断言一定落在 MODEL_ROUTE_INVALID。
        const bumpCatalogVersion = () => backing.query(
            'UPDATE public.logical_models SET catalog_version = catalog_version + 1 WHERE id=$1', [pks.stale]);
        const staleHandler = createChargedTaskHandler({
            database: runtimeDb, environment, sink,
            catalogFactory: ({ pool }) => {
                const inner = createDbModelCatalog({ pool });
                return {
                    async getLogicalModel(id) {
                        const entry = await inner.getLogicalModel(id);
                        // 只对 stale 模型制造「解析之后、提交之前目录版本前进」的时序。
                        if (entry && entry.logicalModelId === modelIds.stale) await bumpCatalogVersion();
                        return entry;
                    },
                };
            },
        });
        const staleUser = await createUser(admin, 'stale');
        users.push(staleUser.id); sessions.push(staleUser.tokenHash);
        await admin.query('INSERT INTO public.credit_accounts(user_id,available_tenths,reserved_tenths) VALUES ($1,14,0)', [staleUser.id]);
        const stale = await staleHandler(new Request(new URL(TASKS_PATH, origin), {
            method: 'POST',
            headers: { 'content-type': 'application/json', 'idempotency-key': 's4-stale-1', origin, cookie: staleUser.cookie },
            body: JSON.stringify(requestFor(modelIds.stale)),
        }));
        const staleBody = await stale.json();
        assert.equal(stale.status, 409);
        assert.equal(staleBody.error.code, 'MODEL_ROUTE_INVALID');
        assert.deepEqual(await residue(admin, staleUser.id), NO_ROWS);
        assert.deepEqual((await admin.query(
            'SELECT available_tenths,reserved_tenths FROM public.credit_accounts WHERE user_id=$1', [staleUser.id])).rows[0],
        { available_tenths: '14', reserved_tenths: '0' });
        assert.equal((await admin.query('SELECT catalog_version FROM public.logical_models WHERE id=$1', [pks.stale])).rows[0].catalog_version, 2);
        record('S4 G4：解析后目录版本前进时旧快照按 409 MODEL_ROUTE_INVALID 拒绝，任务/报价/冻结/账本与余额零残留', 'passed');

        // ---- G7 运行身份边界（本夹具自己复核一遍，不依赖另一个夹具的结论）----
        const forbidden = async (sql, values = []) => (await runtime.query(sql, values).then(() => null, (error) => error?.code));
        assert.equal(await forbidden('SELECT count(*) FROM public.pricing_quotes'), '42501');
        assert.equal(await forbidden('SELECT count(*) FROM public.pricing_versions'), '42501');
        assert.equal(await forbidden(`INSERT INTO public.pricing_quotes
            (owner_id,idempotency_key,request_fingerprint,pricing_version_id,snapshot,snapshot_hash,credit_tenths,created_at_us,expires_at_us)
            VALUES ($1,'s4-direct','${'a'.repeat(64)}',gen_random_uuid(),'{}'::jsonb,'${'a'.repeat(64)}',1,1,1)`, [payer.id]), '42501');
        assert.equal(await forbidden('SELECT * FROM public.credit_charge_task($1,$2)', [payer.id, created.body.task.id]), '42501');
        // 运行身份能读到自己那份报价所需的时间轴，但读不到配置内容以外的列——这条同时证明
        // 「可以定价」与「不能改价」是两件事。
        const timeline = (await runtime.query(
            'SELECT pricing_version FROM public.pricing_versions_for_submission($1)', [pks.charged])).rows;
        assert.deepEqual(timeline.map((row) => row.pricing_version), ['s4-v1']);
        record('S4 G7：运行身份对定价表零直接读写、无账本 owner 函数执行权，仅能经投影函数读报价时间轴', 'passed');
    } finally {
        if (server) await new Promise((resolve) => server.close(() => resolve()));
        // 排队任务必须撤掉：共用隔离库里遗留的 queued 行会被后续 worker 夹具领取。
        if (users.length) {
            await admin.query(`UPDATE public.generation_tasks SET status='cancelled', completed_at=clock_timestamp()
                WHERE owner_id = ANY($1::uuid[]) AND status='queued'`, [users]).catch(() => {});
        }
        // 只撤本夹具新增的快照列授权，不撤通用 Web 提交已有的 INSERT。
        if (temporarySnapshotColumns.length) {
            await admin.query(`REVOKE INSERT(${temporarySnapshotColumns.join(',')}) ON public.generation_tasks FROM "${urls.runtimeRole}"`);
        }
        // 会话是集群级共享资源：本夹具自建的会话必须删掉，否则会移动 session 夹具的基线。
        if (sessions.length) {
            await admin.query('DELETE FROM public.auth_sessions WHERE token_hash = ANY($1::text[])', [sessions]).catch(() => {});
        }
        const database = (await admin.query('SELECT current_database() AS db')).rows[0].db;
        const ownerRole = ledgerOwnerRole(database);
        const ownerSession = { async connect() {
            const client = await backing.connect();
            return { async query(sql, values) {
                const result = await client.query(sql, values);
                if (sql.startsWith('BEGIN')) await client.query(`SET LOCAL ROLE "${ownerRole}"`);
                return result;
            }, release() { client.release(); } };
        } };
        // 冻结也要收敛干净：终态扫描是全局的，遗留候选会被下一个夹具看到。
        await createCreditSettlementStore({ pool: ownerSession }).sweep({ limit: 50 }).catch(() => {});
        await runtime.end();
        await backing.end();
    }
}

module.exports = { checkChargedCatalogApi };
