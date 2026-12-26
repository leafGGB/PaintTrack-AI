const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { createImagePriceHeadReader } = require('../lib/server/tasks/imagePriceHeadRead');
const { preparePricingVersion } = require('../lib/server/tasks/pricingQuote');
const { createLocalMockCatalog } = require('../lib/server/tasks/localMockCatalog');
const { grantImagePriceHeadReadPermission } = require('../lib/server/db/runtimePermissions');

const modelId = 'local-mock-image';
const taskType = 'image.generate';
const context = { modelId, taskType };
const parameters = { aspectRatio: '1:1', qualityTier: '1k', size: '1024x1024', outputCount: 1 };
async function fixture({ change = {}, configChange = {}, rows, queryError, modelChange = {} } = {}) {
    const mock = createLocalMockCatalog({ NODE_ENV: 'development', PAINTTRACK_LOCAL_INTERNAL_GUARD: '1',
        PAINTTRACK_LOCAL_MOCK_ROUTING: '1' });
    const model = { ...await mock.getLogicalModel(modelId), ...modelChange };
    const config = { modelId, modelVersion: 1, pricingVersion: 'fixture-v1', enabled: true,
        templateType: 'image_unit_quantity', currencyUnit: 'credit_tenths', roundingMode: 'ceil_to_atom',
        precisionVersion: 'integer_rational_ms_v1', roundingModeVersion: 'ceil_to_atom_v1', maxOutputCount: 1,
        unitPriceTenths: '2', ...configChange };
    const version = { config, publicationMode: 'immediate', publishedAtUs: '1500001', effectiveFromUs: '1500001',
        revokedAtUs: null, cancelledAtUs: null };
    const row = { model_pk: model.id, model_id: modelId, model_version: 1, sampled_at_us: '1500001',
        pricing_version: config.pricingVersion, config, config_hash: preparePricingVersion(version).configHash,
        publication_mode: 'immediate', published_at_us: '1500001', effective_from_us: '1500001',
        revoked_at_us: null, cancelled_at_us: null, ...change };
    const calls = [];
    const reader = createImagePriceHeadReader({ catalog: { getLogicalModel: async id => id === modelId ? model : null },
        pool: { query: async (sql, args) => { calls.push({ sql, args }); if (queryError) throw queryError; return { rows: rows ?? [row] }; } } });
    return { reader, calls, model };
}
const rejects = (call, reason) => assert.rejects(call, { reason });

test('数据库头只读一次，可信目录校验规格，只对外返回价格白名单', async () => {
    const { reader, calls, model } = await fixture();
    const common = { modelId, taskType, modelVersion: 1, pricingVersion: 'fixture-v1', currencyUnit: 'credit_tenths' };
    assert.deepEqual(await reader.summarizeImagePrice(context), { ...common, kind: 'per_image', unitCreditTenths: '2' });
    assert.deepEqual(await reader.estimateImagePrice({ ...context, parameters }), { ...common, estimatedCreditTenths: '2' });
    assert.equal(calls.length, 2);
    for (const call of calls) {
        assert.match(call.sql, /^SELECT \* FROM public\.image_price_head_read\(/);
        assert.deepEqual(call.args, [model.id, modelId, 1, taskType]);
    }
    await assert.rejects(() => reader.estimateImagePrice({ ...context, parameters: { ...parameters, qualityTier: '2k', size: '2048x2048' } }),
        { code: 'MODEL_PARAMETERS_UNSUPPORTED' });
    await rejects(() => reader.estimateImagePrice({ ...context, parameters: { ...parameters, prompt: 'no' } }), 'INPUT_INVALID');
    await rejects(() => reader.summarizeImagePrice({ ...context, modelVersion: 1 }), 'INPUT_INVALID');
    await rejects(() => reader.summarizeImagePrice({ ...context, taskType: 'image.edit' }), 'INPUT_INVALID');
    assert.equal(calls.length, 2);
});

test('区分目录不可用、无价、显式零价和查询故障', async () => {
    const hidden = await fixture({ modelChange: { enabled: false } });
    await rejects(() => hidden.reader.summarizeImagePrice(context), 'MODEL_UNAVAILABLE');
    assert.equal(hidden.calls.length, 0);
    await rejects(() => fixture({ rows: [] }).then(x => x.reader.summarizeImagePrice(context)), 'MODEL_UNAVAILABLE');
    const empty = Object.fromEntries(['pricing_version','config','config_hash','publication_mode','published_at_us','effective_from_us','revoked_at_us','cancelled_at_us'].map(key => [key, null]));
    await rejects(() => fixture({ change: empty }).then(x => x.reader.summarizeImagePrice(context)), 'NO_ACTIVE_VERSION');
    const zero = await fixture({ configChange: { unitPriceTenths: '0' } });
    assert.equal((await zero.reader.estimateImagePrice({ ...context, parameters })).estimatedCreditTenths, '0');
    await rejects(() => fixture({ queryError: Error('internal') }).then(x => x.reader.summarizeImagePrice(context)), 'PRICE_READ_UNAVAILABLE');
});

test('坏头、未来时点、错版本或撤销不回退且只查询一次', async () => {
    for (const [change, reason] of [[{ config_hash: 'bad' }, 'CONFIG_INVALID'], [{ pricing_version: 'wrong' }, 'CONFIG_INVALID'],
        [{ sampled_at_us: '1500000' }, 'CONFIG_INVALID'], [{ model_version: 2 }, 'CONFIG_INVALID'],
        [{ revoked_at_us: '1500001' }, 'NO_ACTIVE_VERSION']]) {
        const { reader, calls } = await fixture({ change });
        await rejects(() => reader.summarizeImagePrice(context), reason);
        assert.equal(calls.length, 1);
    }
});

test('0050 窄投影静态边界与独立具名授权', async () => {
    const sql = fs.readFileSync(path.join(__dirname, '../drizzle/0050_image_price_head_read.sql'), 'utf8');
    assert.match(sql, /SECURITY DEFINER SET search_path = pg_catalog, pg_temp/);
    assert.match(sql, /WITH sampled AS MATERIALIZED/);
    assert.equal(sql.match(/clock_timestamp\(/g).length, 1);
    assert.match(sql, /v\.effective_from_us <= s\.us AND v\.cancelled_at_us IS NULL\s+ORDER BY v\.effective_from_us DESC LIMIT 1/);
    assert.doesNotMatch(sql, /v\.revoked_at_us\s+IS NULL|publication_(?:intent|audit)|FOR UPDATE|pg_advisory|GRANT EXECUTE/);
    assert.match(sql, /REVOKE ALL ON FUNCTION public\.image_price_head_read[^;]+FROM PUBLIC/);
    const calls = [];
    const client = { query: async statement => { calls.push(statement); } };
    await assert.rejects(() => grantImagePriceHeadReadPermission(client, 'pt_local_worker_ci_123456789abc'));
    await grantImagePriceHeadReadPermission(client, 'pt_local_runtime_ci_123456789abc');
    assert.deepEqual(calls, ['GRANT EXECUTE ON FUNCTION public.image_price_head_read(uuid,text,integer,text) TO "pt_local_runtime_ci_123456789abc"']);
});
