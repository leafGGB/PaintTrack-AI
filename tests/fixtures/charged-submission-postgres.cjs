const assert = require('node:assert/strict');
const { randomUUID } = require('node:crypto');
const { Pool } = require('pg');
const { createChargedSubmissionService } = require('../../lib/server/tasks/chargedSubmission');
const { createInternalPricingStore } = require('../../lib/server/tasks/pricingPersistence');
const { createModelRouteResolver, ModelRouteError } = require('../../lib/server/tasks/modelRouteResolver');
const { createCreditSettlementStore } = require('../../lib/server/tasks/creditSettlement');
const { ledgerOwnerRole } = require('../../lib/server/db/migrate');
const { grantChargedSubmissionPermissions, ROUTE_SNAPSHOT_COLUMNS } = require('../../lib/server/db/runtimePermissions');

const PASSWORD = `scrypt:32768:8:3:${'a'.repeat(32)}:${'b'.repeat(128)}`;
const modelPk = '33333333-3333-4333-8333-333333333333';
const modelId = 'charged-acceptance-model';
const freeModelPk = '44444444-4444-4444-8444-444444444444';
const freeModelId = 'charged-free-model';

// 合成目录只服务隔离库验收：路由标识与库内模型一致，Provider绑定不落库。
function catalogEntry(id, logicalModelId) {
    return {
        id, logicalModelId, catalogVersion: 1, enabled: true,
        mediaType: 'image', supportedOperations: ['image.generate'],
        bindings: [{
            id: `charged-${logicalModelId}-binding`, enabled: true, isPrimary: true, bindingVersion: 1,
            providerInstance: { id: 'charged-provider', enabled: true, configVersion: 1, credentialVersion: 1, adapterType: 'synthetic' },
            providerModel: { id: `charged-${logicalModelId}-upstream`, enabled: true, validationState: 'verified', mediaType: 'image',
                capabilities: { operations: ['image.generate'], qualityTiers: ['1k'] }, upstreamModelName: logicalModelId,
                adapterVersion: '1', operationProfile: 'image.generate', requestMappingVersion: 1, responseMappingVersion: 1 },
        }],
    };
}

const requestFor = (logicalModelId, prompt = '收费入口PG验收') => ({ taskType: 'image.generate', payload: {
    logicalModelId, prompt, aspectRatio: '1:1', qualityTier: '1k', size: '1024x1024', outputCount: 1 } });

function priceConfig(logicalModelId, pricingVersion, unitPriceTenths) {
    return {
        modelId: logicalModelId, modelVersion: 1, pricingVersion, enabled: true,
        templateType: 'image_resolution_quantity', currencyUnit: 'credit_tenths',
        roundingMode: 'ceil_to_atom', precisionVersion: 'integer_rational_ms_v1',
        roundingModeVersion: 'ceil_to_atom_v1', quantityMode: 'per_unit', maxOutputCount: 1,
        resolutions: [{ resolutionKey: '1024x1024', enabled: true, unitPriceTenths }],
    };
}

async function createUser(admin, tag) {
    const id = randomUUID();
    await admin.query('INSERT INTO public.users(id,email,password_hash) VALUES ($1,$2,$3)',
        [id, `charged-${tag}-${id}@example.test`, PASSWORD]);
    return id;
}

const accountRow = async (admin, userId) => (await admin.query(
    'SELECT available_tenths, reserved_tenths FROM public.credit_accounts WHERE user_id=$1', [userId])).rows[0];

async function publishAndWait(admin, ownerPool, { config, label }) {
    const effectiveFromUs = (await admin.query(
        `SELECT ((floor(extract(epoch FROM clock_timestamp()))+2)*1000000)::text AS us`)).rows[0].us;
    await createInternalPricingStore({ pool: ownerPool }).publishScheduled({ config, effectiveFromUs });
    await admin.query(`SELECT pg_sleep(greatest(0,$1::numeric/1000000-extract(epoch FROM clock_timestamp())+0.05))`, [effectiveFromUs]);
    return effectiveFromUs;
}

// Pause the real transaction before COMMIT, then observe the second backend blocked by it.
async function checkPriceLockOrder(admin, firstPool, secondPool, startFirst, startSecond) {
    let reachedCommit;
    let resumeCommit;
    let waitingPid;
    const commitReached = new Promise(resolve => { reachedCommit = resolve; });
    const commitGate = new Promise(resolve => { resumeCommit = resolve; });
    const wrap = (pool, { onConnect, beforeCommit }) => ({
        query: (...args) => pool.query(...args),
        async connect() {
            const client = await pool.connect();
            onConnect?.(client.processID);
            return {
                async query(sql, values) {
                    if (sql === 'COMMIT') await beforeCommit?.(client.processID);
                    return client.query(sql, values);
                },
                release() { client.release(); },
            };
        },
    });
    const first = startFirst(wrap(firstPool, { async beforeCommit(pid) {
        reachedCommit(pid);
        await commitGate;
    } }));
    let second;
    let timer;
    try {
        const blockerPid = await Promise.race([
            commitReached,
            first.then(() => { throw new Error('first transaction completed before the commit gate'); }),
            new Promise((_, reject) => {
                timer = setTimeout(() => reject(new Error('first transaction did not reach the commit gate')), 5000);
            }),
        ]);
        second = startSecond(wrap(secondPool, { onConnect(pid) { waitingPid = pid; } }));
        // Preserve the rejection for the final await without an unhandled rejection during polling.
        second.catch(() => {});
        const deadline = Date.now() + 5000;
        let blocked = false;
        while (Date.now() < deadline && !blocked) {
            if (waitingPid) {
                blocked = (await admin.query(`SELECT EXISTS(SELECT 1 FROM pg_catalog.pg_stat_activity
                    WHERE pid=$1 AND datname=current_database() AND wait_event_type='Lock' AND wait_event='advisory'
                      AND $2::int=ANY(pg_catalog.pg_blocking_pids(pid))) AS blocked`, [waitingPid, blockerPid])).rows[0].blocked;
            }
            if (!blocked) await new Promise(resolve => setTimeout(resolve, 20));
        }
        assert.equal(blocked, true, 'second transaction must wait on the first backend advisory lock');
        resumeCommit();
        return await Promise.all([first, second]);
    } finally {
        clearTimeout(timer);
        resumeCommit();
        await Promise.allSettled(second ? [first, second] : [first]);
    }
}

// 端到端跑真实 HTTP 处理器所装配的同一个服务：运行身份只经 owner 函数收费。
async function checkChargedSubmission(admin, adminUrl, urls, record) {
    const backing = new Pool({ connectionString: adminUrl, max: 8, connectionTimeoutMillis: 3000 });
    const runtime = new Pool({ connectionString: urls.runtimeUrl, max: 4, connectionTimeoutMillis: 3000 });
    const worker = new Pool({ connectionString: urls.workerUrl, max: 2, connectionTimeoutMillis: 3000 });
    const users = [];
    let temporarySnapshotColumns = [];
    try {
        const database = (await admin.query('SELECT current_database() AS db')).rows[0].db;
        assert.match(database, /^pt_acceptance_[a-z0-9]+_[a-f0-9]{6}$/);
        // owner 名字必须由库名派生：pg_roles 是集群级的，LIKE 查询会命中其他验收库的同名角色。
        const ownerRole = ledgerOwnerRole(database);
        assert.ok((await admin.query('SELECT 1 FROM pg_roles WHERE rolname=$1', [ownerRole])).rowCount === 1);
        // 收费入口的授权与迁移分离：运行角色在迁移之后创建，只能由能切换为 owner 的身份追加。
        // 授权中的任一语句失败都必须回滚此前列权限，避免留下半授权状态。
        const grantCalls = [];
        const failingGrantClient = { async query(sql) {
            grantCalls.push(sql);
            if (sql.startsWith('GRANT EXECUTE ON FUNCTION public.credit_charge_task_verified')) {
                throw Object.assign(new Error('synthetic grant failure'), { code: '42501' });
            }
            return { rows: sql === 'SELECT current_user AS role' ? [{ role: ownerRole }] : [] };
        } };
        await assert.rejects(grantChargedSubmissionPermissions(failingGrantClient, urls.runtimeRole, ownerRole), /synthetic grant failure/);
        assert.equal(grantCalls[0], 'BEGIN');
        assert.equal(grantCalls.at(-1), 'ROLLBACK');
        assert.ok(grantCalls.some(sql => sql.startsWith('GRANT INSERT(')));
        assert.ok(grantCalls.indexOf('SET LOCAL ROLE "' + ownerRole + '"') < grantCalls.findIndex(sql => sql.startsWith('REVOKE EXECUTE ON FUNCTION public.credit_charge_task(')));

        const missing = (await admin.query(`SELECT col FROM unnest($2::text[]) AS c(col)
            WHERE NOT has_column_privilege($1,'public.generation_tasks',col,'INSERT')`,
        [urls.runtimeRole, ROUTE_SNAPSHOT_COLUMNS.split(',')])).rows;
        await grantChargedSubmissionPermissions(admin, urls.runtimeRole, ownerRole);
        temporarySnapshotColumns = missing.map(row => row.col);
        // 业务入口只接受专用owner身份：BEGIN后立即SET LOCAL ROLE，不把管理员权限带进事务。
        const ownerSession = { async connect() {
            const client = await backing.connect();
            return { processID: client.processID, async query(sql, values) {
                const result = await client.query(sql, values);
                if (sql.startsWith('BEGIN')) await client.query(`SET LOCAL ROLE "${ownerRole}"`);
                return result;
            }, release() { client.release(); } };
        } };

        const payer = await createUser(admin, 'payer');
        const freeUser = await createUser(admin, 'free');
        users.push(payer, freeUser);
        await admin.query(`INSERT INTO public.logical_models(id,logical_model_id,display_name,media_type,supported_operations,enabled)
            VALUES ($1,$2,'收费入口模型','image',$3::jsonb,true)`, [modelPk, modelId, JSON.stringify(['image.generate'])]);
        await admin.query(`INSERT INTO public.logical_models(id,logical_model_id,display_name,media_type,supported_operations,enabled)
            VALUES ($1,$2,'免费档模型','image',$3::jsonb,true)`, [freeModelPk, freeModelId, JSON.stringify(['image.generate'])]);
        await publishAndWait(admin, ownerSession, { config: priceConfig(modelId, 'charged-v1', '7'), label: 'charged' });
        await publishAndWait(admin, ownerSession, { config: priceConfig(freeModelId, 'charged-free-v1', '0'), label: 'free' });

        const catalog = { async getLogicalModel(id) {
            if (id === modelId) return catalogEntry(modelPk, modelId);
            if (id === freeModelId) return catalogEntry(freeModelPk, freeModelId);
            return null;
        } };
        const service = createChargedSubmissionService({
            pool: runtime, routeResolver: createModelRouteResolver({ catalog }),
        });

        // 一、没有账户时不得建任务：整笔回滚，库里不留半成品。
        const noAccount = await service.submit({ ownerId: payer, idempotencyKey: 'charged-no-account', ...requestFor(modelId) })
            .then(() => null, (error) => error);
        assert.equal(noAccount?.code, 'CREDIT_ACCOUNT_NOT_FOUND');
        assert.equal(noAccount.status, 402);
        assert.equal((await admin.query('SELECT count(*)::int AS n FROM public.generation_tasks WHERE owner_id=$1', [payer])).rows[0].n, 0);
        assert.equal((await admin.query('SELECT count(*)::int AS n FROM public.pricing_quotes WHERE owner_id=$1', [payer])).rows[0].n, 0);
        record('收费入口：账户缺失时整笔回滚，不留下任务行或报价行', 'passed');

        // 二、正常收费：任务、报价、冻结同事务落库，余额从 14 变 7/7。
        await admin.query('INSERT INTO public.credit_accounts(user_id,available_tenths,reserved_tenths) VALUES ($1,14,0)', [payer]);
        const charged = await service.submit({ ownerId: payer, idempotencyKey: 'charged-accept-1', ...requestFor(modelId) });
        assert.equal(charged.replayed, false);
        assert.deepEqual(charged.credit, { tenths: '7', quoteId: charged.credit.quoteId, reserved: true });
        assert.match(charged.credit.quoteId, /^[0-9a-f-]{36}$/);
        const taskRow = (await admin.query(`SELECT logical_model_pk,route_snapshot,route_snapshot_version,route_snapshot_hash,status
            FROM public.generation_tasks WHERE id=$1`, [charged.task.id])).rows[0];
        assert.equal(taskRow.logical_model_pk, modelPk);
        assert.equal(taskRow.route_snapshot.logicalModelId, modelId);
        assert.equal(taskRow.route_snapshot_version, 1);
        assert.match(taskRow.route_snapshot_hash, /^[0-9a-f]{64}$/);
        assert.deepEqual(await accountRow(admin, payer), { available_tenths: '7', reserved_tenths: '7' });
        const quote = (await admin.query(`SELECT task_id,credit_tenths::text,snapshot->>'credit_tenths' AS snapshot_amount
            FROM public.pricing_quotes WHERE task_id=$1`, [charged.task.id])).rows[0];
        assert.deepEqual(quote, { task_id: charged.task.id, credit_tenths: '7', snapshot_amount: '7' });
        assert.equal((await admin.query('SELECT count(*)::int AS n FROM public.credit_reservations WHERE task_id=$1', [charged.task.id])).rows[0].n, 1);
        assert.equal((await admin.query(`SELECT count(*)::int AS n FROM public.credit_ledger_events
            WHERE task_id=$1 AND kind='reserve' AND credit_tenths=7`, [charged.task.id])).rows[0].n, 1);
        record('收费入口：运行身份经 owner 函数完成报价、建任务与冻结，余额与账本同步收敛', 'passed');

        // 三、重放不重复扣费，换内容按冲突拒绝。
        const replay = await service.submit({ ownerId: payer.toUpperCase(), idempotencyKey: 'charged-accept-1', ...requestFor(modelId) });
        assert.equal(replay.replayed, true);
        assert.equal(replay.task.id, charged.task.id);
        assert.deepEqual(replay.credit, { tenths: '7', quoteId: charged.credit.quoteId, reserved: true });
        assert.deepEqual(await accountRow(admin, payer), { available_tenths: '7', reserved_tenths: '7' });
        assert.equal((await admin.query('SELECT count(*)::int AS n FROM public.pricing_quotes WHERE owner_id=$1', [payer])).rows[0].n, 1);
        const reused = await service.submit({
            ownerId: payer, idempotencyKey: 'charged-accept-1', ...requestFor(modelId, '换内容的同一幂等键'),
        }).then(() => null, (error) => error);
        assert.equal(reused?.code, 'IDEMPOTENCY_KEY_REUSED');
        assert.equal(reused.status, 409);
        record('收费入口：同幂等键重放不重复扣费，换请求内容按 409 拒绝', 'passed');

        // 三之二、目录不可用时重放既有任务（#124 S3 / D4）：路由解析必须被短路。
        // 这条是本片要修的缺陷本身——用户能看到任务，却因为目录抖了一下取不回来。
        const brokenCatalogService = createChargedSubmissionService({
            pool: runtime,
            routeResolver: createModelRouteResolver({
                catalog: { async getLogicalModel() { throw new ModelRouteError('CATALOG_UNAVAILABLE', 'catalog unavailable', 503); } },
            }),
        });
        const offlineReplay = await brokenCatalogService.submit({
            ownerId: payer, idempotencyKey: 'charged-accept-1', ...requestFor(modelId),
        });
        assert.equal(offlineReplay.replayed, true);
        assert.equal(offlineReplay.task.id, charged.task.id);
        assert.deepEqual(offlineReplay.credit, { tenths: '7', quoteId: charged.credit.quoteId, reserved: true });
        assert.deepEqual(await accountRow(admin, payer), { available_tenths: '7', reserved_tenths: '7' });
        assert.equal((await admin.query('SELECT count(*)::int AS n FROM public.pricing_quotes WHERE owner_id=$1', [payer])).rows[0].n, 1);
        // 短路只救重放：目录不可用时新任务仍然必须失败，别把它放宽成「没有目录也能建单」。
        const offlineNew = await brokenCatalogService.submit({
            ownerId: payer, idempotencyKey: 'charged-offline-new', ...requestFor(modelId),
        }).then(() => null, (error) => error);
        assert.equal(offlineNew?.code, 'CATALOG_UNAVAILABLE');
        assert.equal(offlineNew.status, 503);
        assert.equal((await admin.query('SELECT count(*)::int AS n FROM public.generation_tasks WHERE owner_id=$1', [payer])).rows[0].n, 1);
        assert.deepEqual(await accountRow(admin, payer), { available_tenths: '7', reserved_tenths: '7' });
        record('收费入口：目录不可用时重放既有任务返回原单，新单仍以 CATALOG_UNAVAILABLE 失败', 'passed');

        // 四、余额不足由数据库裁决：不建任务、不写报价、余额不变。
        // 付款人此时 7 可用 / 7 冻结，恰好够再买一单，所以另起一个余额不足的用户来验负例。
        const poorUser = await createUser(admin, 'poor');
        users.push(poorUser);
        await admin.query('INSERT INTO public.credit_accounts(user_id,available_tenths,reserved_tenths) VALUES ($1,6,0)', [poorUser]);
        const insufficient = await service.submit({ ownerId: poorUser, idempotencyKey: 'charged-accept-2', ...requestFor(modelId) })
            .then(() => null, (error) => error);
        assert.equal(insufficient?.code, 'CREDIT_INSUFFICIENT');
        assert.equal(insufficient.status, 402);
        assert.equal((await admin.query('SELECT count(*)::int AS n FROM public.generation_tasks WHERE owner_id=$1', [poorUser])).rows[0].n, 0);
        assert.equal((await admin.query('SELECT count(*)::int AS n FROM public.pricing_quotes WHERE owner_id=$1', [poorUser])).rows[0].n, 0);
        assert.deepEqual(await accountRow(admin, poorUser), { available_tenths: '6', reserved_tenths: '0' });
        record('收费入口：余额不足按 402 拒绝，且不留下任务或报价', 'passed');

        // 五、免费档位：不需要账户，落不可变报价但不冻结、不写账本。
        const free = await service.submit({ ownerId: freeUser, idempotencyKey: 'charged-free-1', ...requestFor(freeModelId) });
        assert.deepEqual({ tenths: free.credit.tenths, reserved: free.credit.reserved }, { tenths: '0', reserved: false });
        assert.equal(await accountRow(admin, freeUser), undefined);
        assert.equal((await admin.query('SELECT credit_tenths::text FROM public.pricing_quotes WHERE task_id=$1', [free.task.id])).rows[0].credit_tenths, '0');
        assert.equal((await admin.query('SELECT count(*)::int AS n FROM public.credit_reservations WHERE task_id=$1', [free.task.id])).rows[0].n, 0);
        assert.equal((await admin.query('SELECT count(*)::int AS n FROM public.credit_ledger_events WHERE user_id=$1', [freeUser])).rows[0].n, 0);
        record('收费入口：免费档位照常落报价，但不建账户、不冻结、不写账本', 'passed');

        // 七、运行身份不能将正价版本篡改成零价或其他金额；函数级复算必须拒绝且不留任何行。
        const forgedUser = await createUser(admin, 'forged');
        users.push(forgedUser);
        await admin.query('INSERT INTO public.credit_accounts(user_id,available_tenths,reserved_tenths) VALUES ($1,14,0)', [forgedUser]);
        const forgedTask = (await admin.query(`INSERT INTO public.generation_tasks
            (owner_id,idempotency_key,request_fingerprint,task_type,payload,max_attempts,logical_model_pk,route_snapshot,route_snapshot_version,route_snapshot_hash)
            VALUES ($1,'charged-forged-zero','${'f'.repeat(64)}','image.generate',$2::jsonb,3,$3,$4::jsonb,1,$5) RETURNING id`,
        [forgedUser, JSON.stringify({ ...requestFor(modelId).payload }), modelPk,
            JSON.stringify({ fake: true }), 'a'.repeat(64)])).rows[0];
        const chargedVersion = (await admin.query('SELECT id FROM public.pricing_versions WHERE logical_model_pk=$1', [modelPk])).rows[0].id;
        const forgedSnapshot = { pricingVersion: 'charged-v1', configHash: (await admin.query('SELECT config_hash FROM public.pricing_versions WHERE id=$1', [chargedVersion])).rows[0].config_hash,
            credit_tenths: '0', snapshotHash: 'b'.repeat(64) };
        const forgedZero = await runtime.query(`SELECT * FROM public.credit_charge_task_verified($1,$2,$3,$4::jsonb,$5,$6,1,9999999999999999)` ,
            [forgedUser, forgedTask.id, chargedVersion, JSON.stringify(forgedSnapshot), 'b'.repeat(64), '0'])
            .then(() => null, error => error);
        assert.equal(forgedZero?.code, '23514');
        assert.equal((await admin.query('SELECT count(*)::int AS n FROM public.pricing_quotes WHERE task_id=$1', [forgedTask.id])).rows[0].n, 0);
        assert.deepEqual(await accountRow(admin, forgedUser), { available_tenths: '14', reserved_tenths: '0' });
        record('收费入口：运行身份伪造正价版本零价被数据库拒绝且无报价或冻结', 'passed');

        // 六、身份边界：运行身份可读取用户账单投影，但没有定价表直接读写、账务写入或账务 owner 函数执行权。
        const forbidden = async (pool, sql, values = []) => (await pool.query(sql, values).then(() => null, (error) => error?.code));
        assert.equal(await forbidden(runtime, 'SELECT count(*) FROM public.pricing_quotes'), '42501');
        assert.equal(await forbidden(runtime, 'SELECT count(*) FROM public.pricing_versions'), '42501');
        assert.equal(await forbidden(runtime, 'SELECT count(*) FROM public.credit_ledger_events'), null);
        assert.equal(await forbidden(runtime, `INSERT INTO public.pricing_quotes
            (owner_id,idempotency_key,request_fingerprint,pricing_version_id,snapshot,snapshot_hash,credit_tenths,created_at_us,expires_at_us)
            VALUES ($1,'charged-direct','${'a'.repeat(64)}',gen_random_uuid(),'{}'::jsonb,'${'a'.repeat(64)}',1,1,1)`, [payer]), '42501');
        assert.equal(await forbidden(runtime, 'SELECT * FROM public.credit_charge_task($1,$2)', [payer, charged.task.id]), '42501');
        assert.equal(await forbidden(worker, 'SELECT * FROM public.credit_charge_task_verified($1,$2)', [payer, charged.task.id]), '42501');
        assert.equal(await forbidden(worker, 'SELECT * FROM public.pricing_versions_for_submission($1)', [modelPk]), '42501');
        // 运行身份经函数读到的时间轴只含报价所需列，不能借此改价。
        const timeline = (await runtime.query('SELECT pricing_version,config_hash FROM public.pricing_versions_for_submission($1)', [modelPk])).rows;
        assert.equal(timeline.length, 1);
        assert.equal(timeline[0].pricing_version, 'charged-v1');
        assert.match(timeline[0].config_hash, /^[0-9a-f]{64}$/);
        record('收费入口：运行身份对定价表与账本零直接读写，Worker 也不能执行收费函数', 'passed');

        // 真实收费事务先取得模型锁时，目录版本更新必须等待；更新提交后旧快照必须失败关闭。
        const racingUser = await createUser(admin, 'route-lock-race');
        users.push(racingUser);
        await admin.query('INSERT INTO public.credit_accounts(user_id,available_tenths,reserved_tenths) VALUES ($1,14,0)', [racingUser]);
        let reachedModelRead;
        let releaseModelRead;
        const modelReadReached = new Promise(resolve => { reachedModelRead = resolve; });
        const modelReadGate = new Promise(resolve => { releaseModelRead = resolve; });
        const gatedPool = {
            async connect() {
                const client = await runtime.connect();
                return {
                    async query(sql, values) {
                        if (sql.startsWith('SELECT id, logical_model_id, catalog_version, enabled,') && values?.[1] === modelId) {
                            reachedModelRead();
                            await modelReadGate;
                        }
                        return client.query(sql, values);
                    },
                    release() { client.release(); },
                };
            },
            // 重放预查询（#124 S3）走池级只读查询，不经过模型读取闸门。
            // 包装池必须与真 Pool 同形状，否则构造期检查会把这里变成假绿/假红。
            query(sql, values) { return runtime.query(sql, values); },
        };
        const gatedService = createChargedSubmissionService({
            pool: gatedPool, routeResolver: createModelRouteResolver({ catalog }),
        });
        const racingSubmit = gatedService.submit({
            ownerId: racingUser, idempotencyKey: 'charged-route-lock-race', ...requestFor(modelId),
        });
        let timeout;
        let reached = false;
        try {
            await Promise.race([modelReadReached, new Promise((_, reject) => {
                timeout = setTimeout(() => reject(new Error('charged transaction did not reach the locked model read')), 3000);
            })]);
            reached = true;
        } finally {
            clearTimeout(timeout);
            if (!reached) {
                releaseModelRead();
                await racingSubmit.catch(() => {});
            }
        }
        const catalogUpdate = backing.query('UPDATE public.logical_models SET catalog_version=2 WHERE id=$1', [modelPk]);
        try {
            const deadline = Date.now() + 3000;
            let waiting = false;
            while (Date.now() < deadline) {
                const probe = await admin.query(`SELECT count(*)::int AS n FROM pg_catalog.pg_stat_activity
                    WHERE datname=current_database() AND pid<>pg_backend_pid() AND wait_event_type='Lock'
                      AND wait_event='advisory' AND query LIKE 'UPDATE public.logical_models SET catalog_version=2%'`);
                if (probe.rows[0].n > 0) { waiting = true; break; }
                await new Promise(resolve => setTimeout(resolve, 10));
            }
            assert.equal(waiting, true, 'catalog version update must wait while charged submission holds the model lock');
            releaseModelRead();
            const racedCharge = await racingSubmit;
            await catalogUpdate;
            assert.equal(racedCharge.replayed, false);
            const persistedRoute = (await admin.query('SELECT route_snapshot FROM public.generation_tasks WHERE id=$1', [racedCharge.task.id])).rows[0];
            assert.equal(persistedRoute.route_snapshot.logicalModelVersion, 1);
            assert.deepEqual(await accountRow(admin, racingUser), { available_tenths: '7', reserved_tenths: '7' });
            assert.equal((await admin.query('SELECT count(*)::int AS n FROM public.credit_ledger_events WHERE user_id=$1 AND kind=\'reserve\'', [racingUser])).rows[0].n, 1);
            record('收费入口：真实收费事务先持模型锁，目录版本更新等待并在收费提交后生效', 'passed');
        } catch (error) {
            releaseModelRead();
            await racingSubmit.catch(() => {});
            await catalogUpdate.catch(() => {});
            throw error;
        }

        // 目录更新后，resolver 仍返回版本 1 的旧快照；必须在建单前拒绝且没有账务残留。
        const staleUser = await createUser(admin, 'stale-route');
        users.push(staleUser);
        await admin.query('INSERT INTO public.credit_accounts(user_id,available_tenths,reserved_tenths) VALUES ($1,14,0)', [staleUser]);
        const staleRoute = await service.submit({ ownerId: staleUser, idempotencyKey: 'charged-stale-route', ...requestFor(modelId) })
            .then(() => null, (error) => error);
        assert.equal(staleRoute?.code, 'MODEL_ROUTE_INVALID');
        assert.deepEqual(await accountRow(admin, staleUser), { available_tenths: '14', reserved_tenths: '0' });
        const staleRows = (await admin.query(`SELECT
            (SELECT count(*)::int FROM public.generation_tasks WHERE owner_id=$1) AS tasks,
            (SELECT count(*)::int FROM public.pricing_quotes WHERE owner_id=$1) AS quotes,
            (SELECT count(*)::int FROM public.credit_reservations WHERE user_id=$1) AS reservations,
            (SELECT count(*)::int FROM public.credit_ledger_events WHERE user_id=$1) AS ledger_events`, [staleUser])).rows[0];
        assert.deepEqual(staleRows, { tasks: 0, quotes: 0, reservations: 0, ledger_events: 0 });
        record('收费入口：目录版本变化后旧快照真实PG拒绝且任务/报价/冻结/账本零残留', 'passed');

        // A saved task keeps its original price. A fresh request uses the price published since that task.
        await createInternalPricingStore({ pool: ownerSession }).publishImmediate({
            config: priceConfig(freeModelId, 'charged-free-v2', '9'), reason: 'Isolated current-price acceptance',
        });
        await admin.query('INSERT INTO public.credit_accounts(user_id,available_tenths,reserved_tenths) VALUES ($1,20,0)', [freeUser]);
        const oldReplay = await service.submit({ ownerId: freeUser, idempotencyKey: 'charged-free-1', ...requestFor(freeModelId) });
        assert.equal(oldReplay.replayed, true);
        assert.deepEqual(oldReplay.credit, free.credit);
        const updated = await service.submit({ ownerId: freeUser, idempotencyKey: 'charged-free-2', ...requestFor(freeModelId) });
        assert.equal(updated.replayed, false);
        assert.equal(updated.credit.tenths, '9');
        assert.equal(updated.credit.reserved, true);
        assert.equal((await admin.query('SELECT credit_tenths::text FROM public.pricing_quotes WHERE task_id=$1', [updated.task.id])).rows[0].credit_tenths, '9');
        assert.deepEqual(await accountRow(admin, freeUser), { available_tenths: '11', reserved_tenths: '9' });
        record('立即调价后新任务一次提交按新价保存与冻结，旧键重放仍返回原价', 'passed');

        // B3: both transactions use the real pricing store and charged submission service.
        const publish = (pool, version, amount) => createInternalPricingStore({ pool }).publishImmediate({
            config: priceConfig(freeModelId, version, amount), reason: 'Isolated B3 lock-order acceptance',
        });
        const submit = (pool, request) => createChargedSubmissionService({
            pool, routeResolver: createModelRouteResolver({ catalog }),
        }).submit(request);
        for (const pool of [runtime, worker]) {
            const { rows: [acl] } = await pool.query(`SELECT has_function_privilege(current_user,
                'public.pricing_publish_immediate(uuid,jsonb,text,jsonb)', 'EXECUTE') AS can_publish`);
            assert.equal(acl.can_publish, false);
        }
        record('B3 权限：Web 运行角色及 Worker 均无立即发布函数执行权', 'passed');

        const storedCharges = async ownerId => (await admin.query(`SELECT t.id AS task_id, q.id AS quote_id,
            p.pricing_version, q.credit_tenths::text AS quote_amount, r.credit_tenths::text AS reserved_amount,
            e.kind AS ledger_kind, e.credit_tenths::text AS ledger_amount
            FROM public.generation_tasks t
            LEFT JOIN public.pricing_quotes q ON q.task_id=t.id
            LEFT JOIN public.pricing_versions p ON p.id=q.pricing_version_id
            LEFT JOIN public.credit_reservations r ON r.task_id=t.id
            LEFT JOIN public.credit_ledger_events e ON e.task_id=t.id
            WHERE t.owner_id=$1 ORDER BY t.id, e.id`, [ownerId])).rows;
        const expectedCharge = (result, pricingVersion, amount) => {
            assert.equal(result.replayed, false);
            assert.deepEqual(result.credit, { tenths: amount, quoteId: result.credit.quoteId, reserved: true });
            return { task_id: result.task.id, quote_id: result.credit.quoteId, pricing_version: pricingVersion,
                quote_amount: amount, reserved_amount: amount, ledger_kind: 'reserve', ledger_amount: amount };
        };
        const makeRequest = async tag => {
            const ownerId = await createUser(admin, tag);
            users.push(ownerId);
            await admin.query('INSERT INTO public.credit_accounts(user_id,available_tenths,reserved_tenths) VALUES ($1,40,0)', [ownerId]);
            return { ownerId, idempotencyKey: tag, ...requestFor(freeModelId) };
        };

        const publishFirst = await makeRequest('b3-publish-first');
        const [v3, newCharge] = await checkPriceLockOrder(admin, ownerSession, runtime,
            pool => publish(pool, 'charged-b3-v3', '11'), pool => submit(pool, publishFirst));
        assert.equal(v3.replayed, false);
        const newRow = expectedCharge(newCharge, 'charged-b3-v3', '11');
        assert.deepEqual(await storedCharges(publishFirst.ownerId), [newRow]);
        assert.deepEqual(await accountRow(admin, publishFirst.ownerId), { available_tenths: '29', reserved_tenths: '11' });
        record('B3 发布先持锁：收费提交等待后采用新价，报价与冻结各写一次', 'passed', { creditTenths: '11' });

        const submitFirst = await makeRequest('b3-submit-first');
        const [oldCharge, v4] = await checkPriceLockOrder(admin, runtime, ownerSession,
            pool => submit(pool, submitFirst), pool => publish(pool, 'charged-b3-v4', '13'));
        assert.equal(v4.replayed, false);
        const oldRow = expectedCharge(oldCharge, 'charged-b3-v3', '11');
        assert.deepEqual(await storedCharges(submitFirst.ownerId), [oldRow]);
        assert.deepEqual(await accountRow(admin, submitFirst.ownerId), { available_tenths: '29', reserved_tenths: '11' });
        record('B3 提交先持锁：立即发布等待，已受理任务保留原价', 'passed', { creditTenths: '11' });

        const replays = await Promise.all([service.submit(submitFirst), service.submit(submitFirst)]);
        for (const result of replays) {
            assert.equal(result.replayed, true);
            assert.equal(result.task.id, oldCharge.task.id);
            assert.deepEqual(result.credit, oldCharge.credit);
        }
        assert.deepEqual(await storedCharges(submitFirst.ownerId), [oldRow]);
        assert.deepEqual(await accountRow(admin, submitFirst.ownerId), { available_tenths: '29', reserved_tenths: '11' });
        const afterPublish = await service.submit({ ...submitFirst, idempotencyKey: 'b3-after-publish' });
        const updatedRow = expectedCharge(afterPublish, 'charged-b3-v4', '13');
        assert.deepEqual(await storedCharges(submitFirst.ownerId), [oldRow, updatedRow].sort((a, b) => a.task_id.localeCompare(b.task_id)));
        assert.deepEqual(await accountRow(admin, submitFirst.ownerId), { available_tenths: '16', reserved_tenths: '24' });
        record('B3 改价后同键并发重放零增量，新键按新价保存', 'passed', { originalTenths: '11', newTenths: '13' });

        const settlement = createCreditSettlementStore({ pool: ownerSession });
        for (const request of [publishFirst, submitFirst]) {
            const tasks = await admin.query(`UPDATE public.generation_tasks SET status='cancelled', completed_at=clock_timestamp()
                WHERE owner_id=$1 AND status='queued' RETURNING id`, [request.ownerId]);
            assert.equal(tasks.rowCount, request === publishFirst ? 1 : 2);
            for (const { id } of tasks.rows) await settlement.finalize({ ownerId: request.ownerId, taskId: id, outcome: 'release' });
            assert.deepEqual(await accountRow(admin, request.ownerId), { available_tenths: '40', reserved_tenths: '0' });
        }
        record('B3 隔离收尾：三笔任务取消，两账户冻结归零', 'passed');
    } finally {
        // 共享验收库里不得留下可被后续 worker 夹具领取的排队任务。
        if (users.length) {
            await admin.query(`UPDATE public.generation_tasks SET status='cancelled', completed_at=clock_timestamp()
                WHERE owner_id = ANY($1::uuid[]) AND status='queued'`, [users]).catch(() => {});
        }
        const database = (await admin.query('SELECT current_database() AS db')).rows[0].db;
        const ownerRole = ledgerOwnerRole(database);
        // 只撤本夹具新增的快照列授权，不撤通用 Web 提交已有的 INSERT。
        if (temporarySnapshotColumns.length) {
            await admin.query(`REVOKE INSERT(${temporarySnapshotColumns.join(',')})
                ON public.generation_tasks FROM "${urls.runtimeRole}"`);
        }
        const ownerSession = { async connect() {
            const client = await backing.connect();
            return { processID: client.processID, async query(sql, values) {
                const result = await client.query(sql, values);
                if (sql.startsWith('BEGIN')) await client.query(`SET LOCAL ROLE "${ownerRole}"`);
                return result;
            }, release() { client.release(); } };
        } };
        // 冻结也要收敛干净：终态扫描是全局的，遗留候选会被下一个夹具看到。
        await createCreditSettlementStore({ pool: ownerSession }).sweep({ limit: 50 }).catch(() => {});
        await runtime.end();
        await worker.end();
        await backing.end();
    }
}

module.exports = { checkChargedSubmission };
