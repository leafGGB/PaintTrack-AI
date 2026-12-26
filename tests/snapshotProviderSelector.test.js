'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const { createHash } = require('node:crypto');

const { createSnapshotProviderSelector } = require('../lib/server/worker/snapshotProviderSelector');
const { createLocalMockCatalog } = require('../lib/server/tasks/localMockCatalog');
const { createModelRouteResolver, stableStringify } = require('../lib/server/tasks/modelRouteResolver');

// 环境开关只用来解锁合成目录；选择器本身不再看任何环境变量（这正是 S4 的改动点）。
const ENV = Object.freeze({ NODE_ENV: 'development', PAINTTRACK_LOCAL_INTERNAL_GUARD: '1', PAINTTRACK_LOCAL_MOCK_ROUTING: '1' });
const IMAGE_PAYLOAD = Object.freeze({
    logicalModelId: 'local-mock-image', prompt: 'selector test', aspectRatio: '1:1', qualityTier: '1k', size: '1024x1024', outputCount: 1,
});

function fakeProvider(name = 'mock-provider') {
    return { name, async submit() { throw new Error('unused'); }, async query() { throw new Error('unused'); } };
}

/**
 * 快照由**真解析器**产出，不手抄字段：手抄的形状一旦与实现漂移，测试会变成
 * 「自洽的谎言」——它验证我抄得对不对，而不是代码对不对。
 */
async function approvedTask(taskType = 'image.generate') {
    const catalog = createLocalMockCatalog(ENV);
    const payload = taskType === 'image.generate'
        ? { ...IMAGE_PAYLOAD }
        : { logicalModelId: 'local-mock-video', prompt: 'selector test', durationMs: 1000, fps: 1 };
    const route = await createModelRouteResolver({ catalog }).resolve({ taskType, payload });
    return {
        task_type: taskType,
        payload,
        logical_model_pk: route.logicalModelPk,
        route_snapshot: route.routeSnapshot,
        route_snapshot_version: route.routeSnapshotVersion,
        route_snapshot_hash: route.routeSnapshotHash,
    };
}

// 改快照必须同时重算哈希：否则任何一条负例都会先撞哈希不匹配，
// 看起来「测试过了」，实际没走到要验的那条分支。
function rewriteSnapshot(task, mutate) {
    const snapshot = structuredClone(task.route_snapshot);
    mutate(snapshot);
    return { ...task, route_snapshot: snapshot,
        route_snapshot_hash: createHash('sha256').update(stableStringify(snapshot)).digest('hex') };
}

test('快照 adapterType=mock 时选回仓库内 mock provider', async () => {
    const provider = fakeProvider();
    const selector = createSnapshotProviderSelector({ provider });
    assert.equal(await selector.select(await approvedTask()), provider);
});

test('数据库版本变化后历史 v1 与收费 v2 快照仍由同一 Worker 执行，不重读目录', async () => {
    const { createChargedLocalMockCatalog, models } = require('../lib/server/tasks/localMockCatalog');
    let queries = 0;
    const catalog = createChargedLocalMockCatalog({ environment: ENV, pool: { async query() {
        queries += 1;
        assert.equal(queries, 1, 'Worker must not resolve the current catalog again');
        return { rows: [{ id: models[0].id, logical_model_id: 'local-mock-image', media_type: 'image',
            enabled: true, catalog_version: 2, supported_operations: ['image.generate'] }] };
    } } });
    const route = await createModelRouteResolver({ catalog }).resolve({ taskType: 'image.generate', payload: IMAGE_PAYLOAD });
    const current = { task_type: 'image.generate', payload: IMAGE_PAYLOAD, logical_model_pk: route.logicalModelPk,
        route_snapshot: route.routeSnapshot, route_snapshot_version: route.routeSnapshotVersion, route_snapshot_hash: route.routeSnapshotHash };
    const provider = fakeProvider();
    const selector = createSnapshotProviderSelector({ provider });
    assert.equal(current.route_snapshot.logicalModelVersion, 2);
    assert.equal(await selector.select(current), provider);
    assert.equal(await selector.select(await approvedTask()), provider);
    assert.equal(queries, 1);
});

test('没有 provider / provider 形状不对时构造即失败', () => {
    assert.throws(() => createSnapshotProviderSelector(), /WORKER_PROVIDER_REQUIRED/);
    assert.throws(() => createSnapshotProviderSelector({ provider: { name: 'mock-provider' } }), /WORKER_PROVIDER_REQUIRED/);
});

test('没有路由快照的任务不经过选择器判据，直接拒绝', async () => {
    const selector = createSnapshotProviderSelector({ provider: fakeProvider() });
    await assert.rejects(() => selector.select({ task_type: 'image.generate', payload: IMAGE_PAYLOAD, route_snapshot: null }), /WORKER_ROUTE_SNAPSHOT_REQUIRED/);
});

test('快照哈希必须能由快照自身重算出来', async () => {
    const selector = createSnapshotProviderSelector({ provider: fakeProvider() });
    const tampered = { ...(await approvedTask()) };
    tampered.route_snapshot = { ...tampered.route_snapshot, upstreamModelName: 'other-model' };
    await assert.rejects(() => selector.select(tampered), /WORKER_ROUTE_HASH_MISMATCH/);
});

test('未知 adapterType 失败关闭，不静默回落 mock', async () => {
    const selector = createSnapshotProviderSelector({ provider: fakeProvider() });
    const task = rewriteSnapshot(await approvedTask(), (snapshot) => { snapshot.adapterType = 'openai'; });
    await assert.rejects(() => selector.select(task), /WORKER_ADAPTER_UNSUPPORTED:openai/);
});

test('快照说是 mock、宿主却接了真 provider 时拒绝', async () => {
    const selector = createSnapshotProviderSelector({ provider: fakeProvider('myvigna-provider') });
    const task = await approvedTask();
    await assert.rejects(() => selector.select(task), /WORKER_ADAPTER_PROVIDER_MISMATCH/);
});

test('任务类型与快照能力位不一致时拒绝', async () => {
    const selector = createSnapshotProviderSelector({ provider: fakeProvider() });
    const task = { ...(await approvedTask()), task_type: 'video.generate' };
    await assert.rejects(() => selector.select(task), /WORKER_ROUTE_OPERATION_MISMATCH/);
});

test('快照模型与载荷模型不一致时拒绝', async () => {
    const selector = createSnapshotProviderSelector({ provider: fakeProvider() });
    const task = { ...(await approvedTask()), payload: { ...IMAGE_PAYLOAD, logicalModelId: 'local-mock-video' } };
    await assert.rejects(() => selector.select(task), /WORKER_ROUTE_MODEL_MISMATCH/);
});

test('快照版本与任务行版本不一致时拒绝', async () => {
    const selector = createSnapshotProviderSelector({ provider: fakeProvider() });
    const task = { ...(await approvedTask()), route_snapshot_version: 2 };
    await assert.rejects(() => selector.select(task), /WORKER_ROUTE_VERSION_MISMATCH/);
});

test('缺少 logical_model_pk 时拒绝', async () => {
    const selector = createSnapshotProviderSelector({ provider: fakeProvider() });
    const task = { ...(await approvedTask()), logical_model_pk: null };
    await assert.rejects(() => selector.select(task), /WORKER_ROUTE_MODEL_MISSING/);
});
