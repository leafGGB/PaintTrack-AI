const test = require('node:test');
const assert = require('node:assert/strict');
const { createLocalMockCatalog, createChargedLocalMockCatalog, models, MOCK_MODEL_QUERY } = require('../lib/server/tasks/localMockCatalog');
const { createModelRouteResolver } = require('../lib/server/tasks/modelRouteResolver');
const { createNextEnvironment, createWorkerEnvironment, prepareLocalMockRouting } = require('../scripts/local-registration');
const enabled = { NODE_ENV: 'development', PAINTTRACK_LOCAL_INTERNAL_GUARD: '1', PAINTTRACK_LOCAL_MOCK_ROUTING: '1' };
test('local mock catalog requires all explicit isolation guards', () => {
    for (const env of [{}, { ...enabled, NODE_ENV: 'production' }, { ...enabled, PAINTTRACK_LOCAL_INTERNAL_GUARD: '0' }, { ...enabled, PAINTTRACK_LOCAL_MOCK_ROUTING: undefined }]) assert.throws(() => createLocalMockCatalog(env));
});
test('image and video synthetic catalog resolves distinct immutable snapshots without secrets or targets', async () => {
    const catalog = createLocalMockCatalog(enabled);
    const resolver = createModelRouteResolver({ catalog });
    for (const media of ['image', 'video']) {
        const route = await resolver.resolve({ taskType: `${media}.generate`, payload: { logicalModelId: `local-mock-${media}`, ...(media === 'image' ? { outputCount: 1, qualityTier: '1k' } : { durationMs: 1000, fps: 1 }) } });
        assert.equal(route.routeSnapshot.adapterType, 'mock');
        assert.equal(route.routeSnapshot.capabilitySnapshot.mediaType, media);
        assert.ok(Object.isFrozen(route.routeSnapshot));
        const first = await catalog.getLogicalModel(`local-mock-${media}`);
        first.enabled = false;
        assert.equal((await catalog.getLogicalModel(`local-mock-${media}`)).enabled, true);
        assert.ok(!JSON.stringify(route).includes('baseUrl'));
    }
    assert.equal(await catalog.getLogicalModel('unapproved'), null);
});

test('Mock image.edit capability is explicit and its binding accepts source_image', async () => {
    const defaultImage = await createLocalMockCatalog(enabled).getLogicalModel('local-mock-image');
    assert.deepEqual(defaultImage.supportedOperations, ['image.generate']);
    assert.equal(defaultImage.bindings[0].providerModel.capabilities.inputAssets, undefined);

    const environment = { ...enabled, PAINTTRACK_LOCAL_MOCK_IMAGE_EDIT: '1' };
    const catalog = createLocalMockCatalog(environment);
    const image = await catalog.getLogicalModel('local-mock-image');
    assert.deepEqual(image.supportedOperations, ['image.generate', 'image.edit']);
    assert.deepEqual(image.bindings[0].providerModel.capabilities.operations, ['image.generate', 'image.edit']);
    assert.deepEqual(image.bindings[0].providerModel.capabilities.inputAssets, ['source_image']);

    const resolver = createModelRouteResolver({ catalog });
    const route = await resolver.resolve({ taskType: 'image.edit', payload: {
        logicalModelId: 'local-mock-image', outputCount: 1, qualityTier: '1k',
    } });
    assert.equal(route.routeSnapshot.capabilitySnapshot.operation, 'image.edit');
});
function mockModelRow(media = 'image', changes = {}) {
    const model = models.find(entry => entry.mediaType === media);
    return { id: model.id, logical_model_id: model.logicalModelId, media_type: media,
        enabled: true, catalog_version: 2, supported_operations: [model.operation], ...changes };
}

test('charged mock catalog reads current DB versions and preserves fixed synthetic adapters', async () => {
    for (const media of ['image', 'video']) {
        let version = 2;
        const calls = [];
        const catalog = createChargedLocalMockCatalog({ environment: enabled, pool: { async query(sql, values) {
            calls.push({ sql, values });
            return { rows: [mockModelRow(media, { catalog_version: version })] };
        } } });
        const resolver = createModelRouteResolver({ catalog });
        const payload = { logicalModelId: `local-mock-${media}`,
            ...(media === 'image' ? { outputCount: 1, qualityTier: '1k' } : { durationMs: 1000, fps: 1 }) };
        const first = await resolver.resolve({ taskType: `${media}.generate`, payload });
        version = 3;
        const second = await resolver.resolve({ taskType: `${media}.generate`, payload });
        assert.equal(first.routeSnapshot.logicalModelVersion, 2);
        assert.equal(second.routeSnapshot.logicalModelVersion, 3);
        assert.notEqual(first.routeSnapshotHash, second.routeSnapshotHash);
        assert.equal(first.routeSnapshot.adapterType, 'mock');
        assert.equal(first.routeSnapshot.providerInstanceId, 'local-mock-provider');
        assert.equal(first.logicalModelPk, mockModelRow(media).id);
        assert.ok(calls.every(call => call.sql === MOCK_MODEL_QUERY));
        for (const call of calls) assert.deepEqual(call.values, [payload.logicalModelId]);
        assert.equal((await createLocalMockCatalog(enabled).getLogicalModel(payload.logicalModelId)).catalogVersion, 1);
    }
});

test('charged mock rejects disabled, missing and mismatched identities without falling back to v1', async () => {
    for (const row of [undefined, mockModelRow('image', { enabled: false }),
        mockModelRow('image', { id: models[1].id }), mockModelRow('image', { logical_model_id: 'other' }),
        mockModelRow('image', { supported_operations: [] })]) {
        const catalog = createChargedLocalMockCatalog({ environment: enabled,
            pool: { async query() { return { rows: row ? [row] : [] }; } } });
        await assert.rejects(createModelRouteResolver({ catalog }).resolve({ taskType: 'image.generate',
            payload: { logicalModelId: 'local-mock-image', outputCount: 1, qualityTier: '1k' } }),
        error => error.code === (row?.supported_operations?.length === 0
            ? 'MODEL_OPERATION_UNSUPPORTED' : 'MODEL_UNAVAILABLE') && error.status === 409);
    }
    const catalog = createChargedLocalMockCatalog({ environment: enabled,
        pool: { async query() { assert.fail('unapproved model must not query'); } } });
    assert.equal(await catalog.getLogicalModel('unapproved'), null);
});

test('charged mock query errors and invalid metadata fail closed as 503', async () => {
    for (const changes of [{ catalog_version: 0 }, { catalog_version: '2' }, { catalog_version: -1 },
        { catalog_version: Number.MAX_SAFE_INTEGER + 1 }, { media_type: 'video' },
        { enabled: 'true' }, { supported_operations: null }, { supported_operations: [null] }]) {
        const catalog = createChargedLocalMockCatalog({ environment: enabled,
            pool: { async query() { return { rows: [mockModelRow('image', changes)] }; } } });
        await assert.rejects(catalog.getLogicalModel('local-mock-image'),
            error => error.code === 'CATALOG_UNAVAILABLE' && error.status === 503);
    }
    const cause = Object.assign(new Error('query failed'), { code: '42501' });
    const catalog = createChargedLocalMockCatalog({ environment: enabled,
        pool: { async query() { throw cause; } } });
    await assert.rejects(catalog.getLogicalModel('local-mock-image'),
        error => error.code === 'CATALOG_UNAVAILABLE' && error.cause === cause);
    assert.throws(() => createChargedLocalMockCatalog({ environment: { ...enabled, NODE_ENV: 'production' }, pool: {} }), /LOCAL_MOCK_ROUTING_FORBIDDEN/);
    assert.throws(() => createChargedLocalMockCatalog({ environment: enabled, pool: {} }), /PostgreSQL pool is required/);
});

test('charged mock route is wired to a request-scoped DB catalog while free mock remains synthetic', () => {
    const fs = require('node:fs');
    const path = require('node:path');
    const source = fs.readFileSync(path.join(__dirname, '../app/api/tasks/route.js'), 'utf8');
    assert.match(source, /if \(gate\.charged\) \{\s*return createChargedTaskHandler\(\{\s*catalogFactory: \(\{ pool \}\) => createChargedLocalMockCatalog\(\{ environment: process\.env, pool \}\)/);
    assert.match(source, /const catalog = createLocalMockCatalog\(process\.env\);\s*return createRoutedTaskHandler\(\{\s*catalog,\s*\.\.\.\(process\.env\.PAINTTRACK_LOCAL_MOCK_IMAGE_EDIT === '1' \? \{ extraTaskTypes: \['image\.edit'\] \} : \{\}\),\s*\}\)/);
});

test('launcher does not inherit mock routing or charged submission flags and only passes explicit options', () => {
    const config = { runtimeUrl: 'unused', internalPort: 3001, origin: 'http://127.0.0.1:3000', secret: 'synthetic', suffix: 'test', heapMb: 3072 };
    assert.equal(createNextEnvironment(config, { ...enabled, PAINTTRACK_CHARGED_SUBMISSION: '1' }).PAINTTRACK_LOCAL_MOCK_ROUTING, undefined);
    assert.equal(createNextEnvironment(config, { ...enabled, PAINTTRACK_CHARGED_SUBMISSION: '1' }).PAINTTRACK_CHARGED_SUBMISSION, undefined);
    const env = createNextEnvironment({ ...config, mockRouting: true, chargedSubmission: true }, {});
    assert.equal(env.PAINTTRACK_LOCAL_MOCK_ROUTING, '1');
    assert.equal(env.PAINTTRACK_CHARGED_SUBMISSION, '1');
    assert.equal(createNextEnvironment({ ...config, mockRouting: true }, {}).PAINTTRACK_CHARGED_SUBMISSION, undefined);
});
test('Worker mock selector environment requires explicit launcher option', async () => {
    const { createLocalMockProviderSelector } = require('../lib/server/tasks/localMockCatalog');
    const { createMockProvider } = require('../lib/server/providers/mockProvider');
    assert.equal(createWorkerEnvironment('synthetic', enabled).PAINTTRACK_LOCAL_MOCK_ROUTING, undefined);
    const env = createWorkerEnvironment('synthetic', {}, { mockRouting: true });
    assert.equal(env.PAINTTRACK_LOCAL_MOCK_ROUTING, '1');
    assert.equal(env.PAINTTRACK_LOCAL_INTERNAL_GUARD, '1');
    await assert.rejects(createLocalMockProviderSelector({ environment: { ...env, NODE_ENV: 'production' }, provider: createMockProvider() }));
    await assert.rejects(createLocalMockProviderSelector({ environment: env, provider: { name: 'external' } }));
});
test('local fixtures grant only snapshot INSERT and synchronize explicit Mock operations', async () => {
    const calls = [];
    await prepareLocalMockRouting({ async query(sql, values) { calls.push({ sql, values }); } }, 'pt_local_runtime_abcdef012345');
    assert.equal(calls.length, 3);
    for (const [index, media] of ['image', 'video'].entries()) {
        assert.match(calls[index].sql, /INSERT INTO logical_models/);
        assert.match(calls[index].sql, /false\)/);
        // 复用同一本地库时固定 ID 保持不变，但能力声明随显式启动开关同步。
        assert.match(calls[index].sql, /ON CONFLICT \(id\) DO UPDATE SET supported_operations = EXCLUDED\.supported_operations/);
        assert.equal(calls[index].values[1], `local-mock-${media}`);
        assert.equal(calls[index].values[3], media);
        assert.equal(calls[index].values[4], JSON.stringify([media === 'image' ? 'image.generate' : 'video.generate']));
    }
    assert.equal(calls[2].sql, 'GRANT INSERT(logical_model_pk,route_snapshot,route_snapshot_version,route_snapshot_hash) ON generation_tasks TO "pt_local_runtime_abcdef012345"');

    const editCalls = [];
    await prepareLocalMockRouting({ async query(sql, values) { editCalls.push({ sql, values }); } }, 'pt_local_runtime_abcdef012345', { allowImageEdit: true });
    assert.equal(editCalls[0].values[4], JSON.stringify(['image.generate', 'image.edit']));
    assert.equal(editCalls[1].values[4], JSON.stringify(['video.generate']));

    // 复用模式的固定角色名也必须是合法输入。
    const reuseCalls = [];
    await prepareLocalMockRouting({ async query(sql) { reuseCalls.push(sql); } }, 'pt_local_runtime_000000000000');
    assert.equal(reuseCalls.length, 3);
    assert.equal(reuseCalls[2], 'GRANT INSERT(logical_model_pk,route_snapshot,route_snapshot_version,route_snapshot_hash) ON generation_tasks TO "pt_local_runtime_000000000000"');
    for (const role of ['painttrack_dev', 'pt_local_worker_abcdef012345', 'pt_local_runtime_abcdef012345"; GRANT ALL', 'pt_local_runtime_', undefined]) {
        await assert.rejects(prepareLocalMockRouting({ async query() { assert.fail('invalid role must not issue SQL'); } }, role), /INVALID_LOCAL_MOCK_ROLE/);
    }
});
test('synthetic source identities and nested catalog replies cannot mutate later routes', async () => {
    const { models } = require('../lib/server/tasks/localMockCatalog');
    assert.ok(models.every(Object.isFrozen));
    const catalog = createLocalMockCatalog(enabled);
    const first = await catalog.getLogicalModel('local-mock-image');
    first.bindings[0].providerInstance.adapterType = 'external';
    first.bindings[0].providerModel.capabilities.operations.length = 0;
    const resolved = await createModelRouteResolver({ catalog }).resolve({ taskType: 'image.generate', payload: { logicalModelId: 'local-mock-image', outputCount: 1, qualityTier: '1k' } });
    assert.equal(resolved.routeSnapshot.adapterType, 'mock');
});
