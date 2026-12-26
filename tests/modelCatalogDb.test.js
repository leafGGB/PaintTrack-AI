const test = require('node:test');
const assert = require('node:assert/strict');
const { createDbModelCatalog, adapterVersionFrom, REQUIRED_COLUMNS } = require('../lib/server/tasks/modelCatalogDb');
const { createModelRouteResolver, ModelRouteError } = require('../lib/server/tasks/modelRouteResolver');

// 行工厂：列别名必须与 modelCatalogDb.js 的 SELECT 别名逐字对应，
// 改名时这里会先炸——这正是想要的，替身最怕的就是「悄悄对不上还全绿」。
function row(overrides = {}) {
    return {
        logical_model_pk: 'c1111111-1111-4111-8111-111111111111',
        logical_model_id: 'local-mock-image',
        display_name: 'Local Mock Image',
        logical_media_type: 'image',
        supported_operations: ['image.generate'],
        parameter_schema: null,
        parameter_schema_version: null,
        logical_enabled: true,
        catalog_version: 2,
        sort_order: 100,
        binding_id: '20641765-a9b1-4f26-b452-c4c3cbe395f9',
        binding_priority: 1,
        is_primary: true,
        binding_enabled: true,
        binding_version: 1,
        provider_model_pk: '9f5d4b6a-1111-4222-8333-444455556666',
        upstream_model_name: 'local-mock-image',
        provider_media_type: 'image',
        operation_profile: 'image.generate',
        capabilities: { operations: ['image.generate'], qualityTiers: ['1k'], adapterVersion: '1' },
        request_mapping_version: 1,
        response_mapping_version: 1,
        validation_state: 'verified',
        provider_model_enabled: true,
        provider_instance_pk: '35b8dd1c-2222-4333-8444-555566667777',
        adapter_type: 'mock',
        config_version: 3,
        credential_version: 2,
        provider_instance_enabled: true,
        ...overrides,
    };
}

function poolWith(rows) {
    const calls = [];
    return {
        calls,
        async query(text, values) {
            calls.push({ text, values });
            return { rows };
        },
    };
}

const IMAGE_PAYLOAD = Object.freeze({
    logicalModelId: 'local-mock-image', prompt: 'lantern', aspectRatio: '1:1',
    size: '1024x1024', qualityTier: '1k', outputCount: 1,
});

/**
 * 结构性断言：每个投影列都必须显式别名，且别名互不重复。
 *
 * 为什么需要它：四张表有 `id`/`enabled`/`media_type` 这些同名列传，pg 的 row 对象
 * 按**列名**合并，后者覆盖前者。缺别名不会报错，只会静默读错列——#120 实测里
 * `lm.enabled` 被 `pi.enabled` 顶掉，目录条目成了 `enabled=false`，提交返回 409
 * `MODEL_UNAVAILABLE`，而所有单测（夹具字段是手抄的）全绿。
 * 上面那个 `row()` 工厂守的是「别名改了要同步改夹具」，这条守的是「别名必须存在且唯一」，
 * 两条合起来才能挡住「自洽的谎言」。
 */
test('SELECT 投影结果里没有重名列键（pg 的 row 对象按列名合并）', () => {
    const items = REQUIRED_COLUMNS.split(',').map((item) => item.trim()).filter(Boolean);
    assert.ok(items.length > 20);
    // pg 的返回键 = 有 AS 时取别名，否则取裸列名。重名时后者覆盖前者，且不报错。
    const keys = items.map((item) => {
        const alias = /\s+AS\s+([a-z_][a-z0-9_]*)$/i.exec(item);
        if (alias) return alias[1];
        return item.split('.').pop();
    });
    const duplicates = [...new Set(keys.filter((key, index) => keys.indexOf(key) !== index))];
    assert.deepEqual(duplicates, [], `投影列键重名：${duplicates.join(', ')}`);
    // 组装逻辑真读到的名字必须在里面，否则「有列没人读」也是一种静默错误。
    for (const required of ['logical_model_pk', 'logical_enabled', 'logical_media_type', 'provider_media_type',
        'binding_enabled', 'provider_model_pk', 'provider_instance_pk', 'provider_instance_enabled']) {
        assert.ok(keys.includes(required), `缺少列键 ${required}`);
    }
});

test('assembled entry is accepted by the real resolver and yields a snapshot', async () => {
    const pool = poolWith([row()]);
    const catalog = createDbModelCatalog({ pool });
    // 形状是否同源，交给真正的解析器判定，而不是在测试里逐键比对：
    // 解析器才是唯一消费者，它认不认是唯一有意义的判据。
    const snapshot = await createModelRouteResolver({ catalog }).resolve({
        taskType: 'image.generate', payload: IMAGE_PAYLOAD,
    });

    assert.equal(snapshot.logicalModelPk, 'c1111111-1111-4111-8111-111111111111');
    assert.equal(snapshot.routeSnapshot.adapterType, 'mock');
    assert.equal(snapshot.routeSnapshot.adapterVersion, '1');
    assert.equal(snapshot.routeSnapshot.upstreamModelName, 'local-mock-image');
    assert.equal(snapshot.routeSnapshot.providerConfigVersion, 3);
    assert.equal(snapshot.routeSnapshot.credentialRefVersion, 2);
    assert.equal(snapshot.routeSnapshot.bindingId, '20641765-a9b1-4f26-b452-c4c3cbe395f9');
    assert.match(snapshot.routeSnapshotHash, /^[0-9a-f]{64}$/);
    assert.deepEqual(pool.calls[0].values, ['local-mock-image']);
});

test('query is parameterised and never selects credential or upstream address columns', async () => {
    const pool = poolWith([row()]);
    await createDbModelCatalog({ pool }).getLogicalModel('local-mock-image');

    const { text, values } = pool.calls[0];
    assert.deepEqual(values, ['local-mock-image']);
    assert.match(text, /WHERE lm\.logical_model_id = \$1/);
    assert.doesNotMatch(text, /credential_ref|base_url|parameter_mapping|created_by|updated_by/);
});

test('a binding without a declared adapterVersion fails closed instead of inventing one', async () => {
    const pool = poolWith([row({ capabilities: { operations: ['image.generate'], qualityTiers: ['1k'] } })]);
    const catalog = createDbModelCatalog({ pool });

    assert.equal(adapterVersionFrom({ operations: [] }), null);
    await assert.rejects(
        () => createModelRouteResolver({ catalog }).resolve({ taskType: 'image.generate', payload: IMAGE_PAYLOAD }),
        (error) => error instanceof ModelRouteError && error.code === 'MODEL_ROUTE_INVALID',
    );
});

test('a model with no binding is reported as unroutable, not as missing', async () => {
    const pool = poolWith([row({
        binding_id: null, priority: null, is_primary: null, binding_enabled: null, binding_version: null,
        provider_model_pk: null, upstream_model_name: null, provider_media_type: null, operation_profile: null,
        capabilities: null, request_mapping_version: null, response_mapping_version: null,
        validation_state: null, provider_model_enabled: null, provider_instance_pk: null, adapter_type: null,
        config_version: null, credential_version: null, provider_instance_enabled: null,
    })]);
    const entry = await createDbModelCatalog({ pool }).getLogicalModel('local-mock-image');

    assert.deepEqual(entry.bindings, []);
    await assert.rejects(
        () => createModelRouteResolver({ catalog: createDbModelCatalog({ pool }) })
            .resolve({ taskType: 'image.generate', payload: IMAGE_PAYLOAD }),
        (error) => error instanceof ModelRouteError && error.code === 'MODEL_ROUTE_UNAVAILABLE',
    );
});

test('unknown model id yields null so the resolver can answer MODEL_UNAVAILABLE', async () => {
    const pool = poolWith([]);
    assert.equal(await createDbModelCatalog({ pool }).getLogicalModel('does-not-exist'), null);
});

test('a disabled logical model is still returned with enabled=false', async () => {
    const pool = poolWith([row({ logical_enabled: false })]);
    const entry = await createDbModelCatalog({ pool }).getLogicalModel('local-mock-image');

    assert.equal(entry.enabled, false);
    await assert.rejects(
        () => createModelRouteResolver({ catalog: createDbModelCatalog({ pool }) })
            .resolve({ taskType: 'image.generate', payload: IMAGE_PAYLOAD }),
        (error) => error instanceof ModelRouteError && error.code === 'MODEL_UNAVAILABLE',
    );
});

test('bindings keep the priority order emitted by the query and are isolated from caller mutation', async () => {
    const pool = poolWith([
        row({ binding_id: 'first', priority: 1, is_primary: true }),
        row({ binding_id: 'second', priority: 2, is_primary: false }),
    ]);
    const catalog = createDbModelCatalog({ pool });
    const entry = await catalog.getLogicalModel('local-mock-image');

    assert.deepEqual(entry.bindings.map((binding) => binding.id), ['first', 'second']);
    entry.bindings[0].providerModel.capabilities.qualityTiers.push('4k');
    const again = await catalog.getLogicalModel('local-mock-image');
    assert.deepEqual(again.bindings[0].providerModel.capabilities.qualityTiers, ['1k']);
});

test('parameterSchema is only emitted when the row actually carries one', async () => {
    assert.equal(Object.hasOwn(
        await createDbModelCatalog({ pool: poolWith([row()]) }).getLogicalModel('local-mock-image'),
        'parameterSchema',
    ), false);

    const withSchema = await createDbModelCatalog({
        pool: poolWith([row({
            parameter_schema: { type: 'object', required: ['durationMs'], properties: { durationMs: { type: 'integer', enum: [1000] } } },
            parameter_schema_version: 1,
        })]),
    }).getLogicalModel('local-mock-image');
    assert.equal(withSchema.parameterSchemaVersion, 1);
    assert.equal(withSchema.parameterSchema.properties.durationMs.enum[0], 1000);
});

test('a pool without query and a blank model id are rejected as programming errors', async () => {
    assert.throws(() => createDbModelCatalog({}), /PostgreSQL pool is required/);
    assert.throws(() => createDbModelCatalog({ pool: {} }), /PostgreSQL pool is required/);
    await assert.rejects(
        () => createDbModelCatalog({ pool: poolWith([]) }).getLogicalModel(''),
        /logicalModelId is required/,
    );
});
