'use strict';

// 固定合成配置，无真实目标、凭据或动态模块加载；仅本地启动器显式开启。
const LOCAL_MOCK_IMAGE_EDIT_FLAG = 'PAINTTRACK_LOCAL_MOCK_IMAGE_EDIT';
const models = Object.freeze([
    Object.freeze({ id: 'c1111111-1111-4111-8111-111111111111', logicalModelId: 'local-mock-image', mediaType: 'image', operation: 'image.generate' }),
    Object.freeze({ id: 'c2222222-2222-4222-8222-222222222222', logicalModelId: 'local-mock-video', mediaType: 'video', operation: 'video.generate' }),
]);
const MOCK_MODEL_QUERY = `SELECT id, logical_model_id, media_type, enabled, catalog_version, supported_operations
    FROM public.logical_models WHERE logical_model_id = $1`;

function localMockImageEditEnabled(environment = {}) {
    return environment.NODE_ENV === 'development'
        && environment.PAINTTRACK_LOCAL_INTERNAL_GUARD === '1'
        && environment.PAINTTRACK_LOCAL_MOCK_ROUTING === '1'
        && environment[LOCAL_MOCK_IMAGE_EDIT_FLAG] === '1';
}

function localMockRoutingEnabled(environment = {}) {
    return environment.NODE_ENV === 'development' && environment.PAINTTRACK_LOCAL_INTERNAL_GUARD === '1'
        && environment.PAINTTRACK_LOCAL_MOCK_ROUTING === '1';
}

function assertLocalMockEnvironment(environment) {
    if (!localMockRoutingEnabled(environment)) throw new Error('LOCAL_MOCK_ROUTING_FORBIDDEN');
}

const SYNTHETIC_PROVIDER_ID = 'local-mock-provider';
const syntheticBindingId = mediaType => `synthetic-${mediaType}-binding`;
const syntheticModelId = mediaType => `synthetic-${mediaType}-model`;
const mockImage = models[0];
const LOCAL_MOCK_WORKFLOW_ROUTE = Object.freeze({
    taskType: mockImage.operation, modelPk: mockImage.id,
    snapshotIdentity: Object.freeze({ logicalModelId: mockImage.logicalModelId, adapterType: 'mock',
        providerInstanceId: SYNTHETIC_PROVIDER_ID, bindingId: syntheticBindingId(mockImage.mediaType),
        providerModelId: syntheticModelId(mockImage.mediaType) }),
});

function isLocalMockWorkflowRoute(taskType, modelPk, snapshot) {
    return taskType === LOCAL_MOCK_WORKFLOW_ROUTE.taskType && modelPk === LOCAL_MOCK_WORKFLOW_ROUTE.modelPk
        && Object.entries(LOCAL_MOCK_WORKFLOW_ROUTE.snapshotIdentity).every(([key, value]) => snapshot?.[key] === value);
}

function operationsFor(model, allowImageEdit) {
    return model.mediaType === 'image' && allowImageEdit
        ? ['image.generate', 'image.edit'] : [model.operation];
}

function createLocalMockCatalog(environment, { allowImageEdit = localMockImageEditEnabled(environment) } = {}) {
    assertLocalMockEnvironment(environment);
    return Object.freeze({ async getLogicalModel(id) {
        const model = models.find(entry => entry.logicalModelId === id);
        if (!model) return null;
        // 仅用于合成提交/恢复测试，不声明可播放视频或任何商业模型档位。
        const parameters = { durationMs: { type: 'integer', enum: [1000] }, fps: { type: 'integer', enum: [1] } };
        const operations = operationsFor(model, allowImageEdit);
        return { ...model, enabled: true, catalogVersion: 1, supportedOperations: operations,
            ...(model.mediaType === 'video' ? { parameterSchemaVersion: 1,
                parameterSchema: { type: 'object', required: ['durationMs', 'fps'], properties: structuredClone(parameters) } } : {}), bindings: [{
            id: syntheticBindingId(model.mediaType), enabled: true, isPrimary: true, bindingVersion: 1,
            providerInstance: { id: SYNTHETIC_PROVIDER_ID, enabled: true, configVersion: 1, credentialVersion: 1, adapterType: 'mock' },
            providerModel: { id: syntheticModelId(model.mediaType), enabled: true, validationState: 'verified', mediaType: model.mediaType,
                // 图片档必须声明 qualityTiers：路由对缺声明的绑定一律拒绝（见 modelRouteResolver）。
                // mock 只服务合成测试，声明 1K 就够，也不必假装支持超分。
                capabilities: { operations, ...(model.mediaType === 'video' ? { parameters } : {
                    qualityTiers: ['1k'], ...(allowImageEdit ? { inputAssets: ['source_image'] } : {})
                }) }, upstreamModelName: model.logicalModelId,
                adapterVersion: '1', operationProfile: model.operation, requestMappingVersion: 1, responseMappingVersion: 1 },
        }] };
    } });
}

// 收费 Mock 只借数据库目录的模型身份/配置版本/availability，绑定配置仍由本模块合成且固定。
// 每次按请求池读取；绝不接受请求体提供版本。固定 UUID 也必须匹配，避免同名模型伪装成内置 Mock。
function createChargedLocalMockCatalog({ environment, pool } = {}) {
    const syntheticCatalog = createLocalMockCatalog(environment);
    if (!pool || typeof pool.query !== 'function') throw new TypeError('PostgreSQL pool is required');
    const { ModelRouteError } = require('./modelRouteResolver');
    return Object.freeze({ async getLogicalModel(id) {
        const model = models.find(entry => entry.logicalModelId === id);
        if (!model) return null;
        let result;
        try {
            result = await pool.query(MOCK_MODEL_QUERY, [id]);
        } catch (error) {
            const unavailable = new ModelRouteError('CATALOG_UNAVAILABLE', 'Catalog query failed', 503);
            unavailable.cause = error;
            throw unavailable;
        }
        const row = result?.rows?.[0];
        if (!row || row.id !== model.id || row.logical_model_id !== model.logicalModelId) return null;
        if (!Number.isSafeInteger(row.catalog_version) || row.catalog_version <= 0
            || row.media_type !== model.mediaType || typeof row.enabled !== 'boolean'
            || !Array.isArray(row.supported_operations)
            || !row.supported_operations.every(operation => typeof operation === 'string')) {
            throw new ModelRouteError('CATALOG_UNAVAILABLE', 'Mock catalog metadata is invalid', 503);
        }
        const synthetic = await syntheticCatalog.getLogicalModel(id);
        return { ...synthetic, enabled: row.enabled, catalogVersion: row.catalog_version,
            supportedOperations: [...row.supported_operations] };
    } });
}

async function createLocalMockProviderSelector({ environment, provider }) {
    const catalog = createLocalMockCatalog(environment);
    if (!provider || provider.name !== 'mock-provider' || typeof provider.submit !== 'function' || typeof provider.query !== 'function') {
        throw new Error('LOCAL_MOCK_PROVIDER_REQUIRED');
    }
    const { createModelRouteResolver, assertGenerationParameters, stableStringify } = require('./modelRouteResolver');
    const resolver = createModelRouteResolver({ catalog });
    const approved = new Map();
    const entries = new Map();
    const allowImageEdit = localMockImageEditEnabled(environment);
    for (const model of models) {
        entries.set(model.logicalModelId, await catalog.getLogicalModel(model.logicalModelId));
        const operations = operationsFor(model, allowImageEdit);
        for (const taskType of operations) {
            approved.set(`${model.logicalModelId}:${taskType}`, await resolver.resolve({
                taskType, payload: { logicalModelId: model.logicalModelId,
                    ...(model.mediaType === 'image' ? { outputCount: 1, qualityTier: '1k' } : { durationMs: 1000, fps: 1 }) },
            }));
        }
    }
    return Object.freeze({ select(task) {
        const expected = approved.get(`${task.payload?.logicalModelId}:${task.task_type}`);
        if (!expected || task.task_type !== expected.routeSnapshot.capabilitySnapshot.operation
            || task.logical_model_pk !== expected.logicalModelPk
            || task.route_snapshot_version !== expected.routeSnapshotVersion
            || task.route_snapshot_hash !== expected.routeSnapshotHash
            || stableStringify(task.route_snapshot) !== stableStringify(expected.routeSnapshot)) {
            throw new Error('LOCAL_MOCK_ROUTE_REJECTED');
        }
        const entry = entries.get(task.payload.logicalModelId);
        assertGenerationParameters(entry, entry.bindings[0], task.task_type, task.payload);
        return provider;
    } });
}
module.exports = { createLocalMockCatalog, createChargedLocalMockCatalog, createLocalMockProviderSelector,
    localMockRoutingEnabled, localMockImageEditEnabled, LOCAL_MOCK_WORKFLOW_ROUTE, isLocalMockWorkflowRoute, models, MOCK_MODEL_QUERY };
