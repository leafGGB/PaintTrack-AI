const assert = require('node:assert/strict');
const { randomUUID } = require('node:crypto');
const { grantImagePriceHeadReadPermission } = require('../../lib/server/db/runtimePermissions');
const { preparePricingVersion } = require('../../lib/server/tasks/pricingQuote');
const { createImagePriceHeadReader } = require('../../lib/server/tasks/imagePriceHeadRead');
const { createLocalMockCatalog, models } = require('../../lib/server/tasks/localMockCatalog');

async function checkImagePriceHead(admin, runtime, worker, cleanup, migration, record) {
    const { db } = (await admin.query('SELECT current_database() AS db')).rows[0];
    assert.match(db, /^pt_acceptance_[a-z0-9]+_[a-f0-9]{6}$/);
    // 价格头夹具独占标识，不能占用后续 Mock 路由夹具的固定逻辑模型 ID。
    const pk = randomUUID();
    const modelId = `price-head-fixture-${pk}`;
    const operation = 'image.generate';
    const context = { modelId, taskType: operation };
    const signature = 'public.image_price_head_read(uuid,text,integer,text)';
    const select = 'SELECT * FROM public.image_price_head_read($1,$2,$3,$4)';
    const args = [pk, modelId, 1, operation];
    const { role } = (await runtime.query('SELECT current_user AS role')).rows[0];
    for (const client of [runtime, worker, cleanup, migration]) {
        await assert.rejects(client.query(select, args), { code: '42501' });
    }
    await grantImagePriceHeadReadPermission(admin, role);
    try {
        for (const client of [worker, cleanup, migration]) await assert.rejects(client.query(select, args), { code: '42501' });
        await assert.rejects(runtime.query('SELECT config FROM public.pricing_versions LIMIT 1'), { code: '42501' });
        const acl = (await admin.query(`SELECT prosecdef, has_schema_privilege(proowner,'public','CREATE') AS owner_create,
            EXISTS(SELECT 1 FROM aclexplode(proacl) WHERE grantee=0 AND privilege_type='EXECUTE') AS public_execute,
            has_function_privilege($2,oid,'EXECUTE WITH GRANT OPTION') AS grantable
            FROM pg_proc WHERE oid=$1::regprocedure`, [signature, role])).rows[0];
        assert.deepEqual(acl, { prosecdef: true, owner_create: false, public_execute: false, grantable: false });
        record('0050 安装与权限：默认拒绝，具名运行角色可读，价格表直读及转授权拒绝', 'passed');
        await admin.query(`INSERT INTO public.logical_models(id,logical_model_id,display_name,media_type,supported_operations,enabled)
            VALUES ($1,$2,'Price head fixture','image','["image.generate"]',true)`, [pk, modelId]);
        const mock = createLocalMockCatalog({ NODE_ENV: 'development', PAINTTRACK_LOCAL_INTERNAL_GUARD: '1', PAINTTRACK_LOCAL_MOCK_ROUTING: '1' });
        const base = await mock.getLogicalModel(models.find(model => model.operation === operation).logicalModelId);
        const reader = createImagePriceHeadReader({ pool: runtime, catalog: {
            getLogicalModel: async id => id === modelId ? { ...base, id: pk, logicalModelId: modelId } : null,
        } });
        const config = (pricingVersion, unitPriceTenths) => ({ modelId, modelVersion: 1, pricingVersion, enabled: true,
            templateType: 'image_unit_quantity', currencyUnit: 'credit_tenths', roundingMode: 'ceil_to_atom',
            precisionVersion: 'integer_rational_ms_v1', roundingModeVersion: 'ceil_to_atom_v1', maxOutputCount: 1, unitPriceTenths });
        const hash = value => preparePricingVersion({ config: value, publishedAtUs: null, effectiveFromUs: '0',
            revokedAtUs: null, cancelledAtUs: null }).configHash;
        const current = async () => (await runtime.query(select, args)).rows[0];
        const count = async () => (await admin.query(`SELECT (SELECT count(*) FROM public.generation_tasks) AS tasks,
            (SELECT count(*) FROM public.pricing_quotes) AS quotes, (SELECT count(*) FROM public.credit_ledger_events) AS ledger`)).rows[0];
        const baseline = await count();
        await assert.rejects(reader.summarizeImagePrice(context), { reason: 'NO_ACTIVE_VERSION' });
        const v1 = config('head-v1', '1');
        const scheduled = (await admin.query(`INSERT INTO public.pricing_versions
            (logical_model_pk, pricing_version, config, config_hash, effective_from_us, published_at_us)
            SELECT $1,$2,$3::jsonb,$4,(floor(extract(epoch FROM clock_timestamp()))+3)*1000000,0 RETURNING effective_from_us`,
        [pk, v1.pricingVersion, JSON.stringify(v1), hash(v1)])).rows[0];
        assert.equal((await current()).pricing_version, null);
        await admin.query(`SELECT pg_sleep(greatest(0, $1::numeric / 1000000 - extract(epoch FROM clock_timestamp()) + 0.02)::double precision)`, [scheduled.effective_from_us]);
        const visible = await current();
        assert.equal(visible.pricing_version, 'head-v1');
        assert.ok(BigInt(visible.sampled_at_us) >= BigInt(scheduled.effective_from_us));
        assert.equal((await reader.summarizeImagePrice(context)).unitCreditTenths, '1');
        record('0050 预约边界：未生效隐藏，到点数据库微秒采样选中', 'passed');
        const v2 = config('head-v2', '2');
        const publish = 'SELECT * FROM public.pricing_publish_immediate($1,$2::jsonb,$3,$4::jsonb)';
        await admin.query('BEGIN');
        let applied;
        try {
            applied = (await admin.query(publish, [pk, JSON.stringify(v2), hash(v2), JSON.stringify({ reason: 'isolated 0050 fixture', cancelScheduledVersions: [] })])).rows[0];
            assert.equal((await current()).pricing_version, 'head-v1');
            await admin.query('COMMIT');
        } catch (error) {
            await admin.query('ROLLBACK');
            throw error;
        }
        const immediate = await current();
        assert.equal(immediate.pricing_version, 'head-v2');
        assert.equal(immediate.effective_from_us, applied.effective_from_us);
        assert.equal(immediate.published_at_us, immediate.effective_from_us);
        assert.ok(BigInt(immediate.sampled_at_us) >= BigInt(immediate.effective_from_us));
        assert.equal((await reader.estimateImagePrice({ ...context, parameters: { aspectRatio: '1:1', qualityTier: '1k', size: '1024x1024', outputCount: 1 } })).estimatedCreditTenths, '2');
        record('0050 立即边界：未提交仍见旧价，提交后估价切到新价', 'passed');
        await admin.query(`UPDATE public.pricing_versions SET revoked_at_us=trunc(extract(epoch FROM clock_timestamp())*1000000) WHERE id=$1`, [applied.id]);
        assert.equal((await current()).pricing_version, 'head-v2');
        await assert.rejects(reader.summarizeImagePrice(context), { reason: 'NO_ACTIVE_VERSION' });
        assert.equal((await runtime.query(select, [pk, modelId, 2, operation])).rowCount, 0);
        assert.equal((await runtime.query(select, [pk, modelId, 1, 'image.edit'])).rowCount, 0);
        await admin.query('UPDATE public.logical_models SET enabled=false WHERE id=$1', [pk]);
        assert.equal((await runtime.query(select, args)).rowCount, 0);
        assert.deepEqual(await count(), baseline);
        record('0050 撤销不回退，停用与版本或操作错配拒绝，任务、报价和账本零增量', 'passed');
    } finally {
        assert.match(role, /^pt_runtime_[a-z0-9]+_[a-f0-9]{6}$/);
        await admin.query(`REVOKE EXECUTE ON FUNCTION ${signature} FROM "${role}"`);
    }
}

module.exports = { checkImagePriceHead };
