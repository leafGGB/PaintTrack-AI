const test = require('node:test');
const assert = require('node:assert/strict');
const { createHash } = require('node:crypto');
const { createModelRouteResolver, stableStringify } = require('../lib/server/tasks/modelRouteResolver');
const {
    FLAG, READY_HEADER, MODEL_ID, approvedEntry, approvedRoute, assertTrustedImageRoute,
    assertTrustedImageTarget, assertTrustedImageSubmission, createTrustedImageExecution, hasTrustedImageAccess,
    publicModel, trustedImageLaunch,
} = require('../lib/server/tasks/localTrustedImage');

const suffix = 'aabbccddeeff';
const database = `pt_local_auth_tw_${suffix}`;
const runtimeUrl = `postgres://pt_local_runtime_${suffix}:fixture@127.0.0.1:5433/${database}`;
const workerUrl = `postgres://pt_local_worker_${suffix}:fixture@127.0.0.1:5433/${database}`;
const secret = 'a'.repeat(64);

function environment(role = 'runtime', overrides = {}) {
    return {
        [FLAG]: '1',
        NODE_ENV: 'development',
        PAINTTRACK_LOCAL_INTERNAL_GUARD: '1',
        ...(role === 'runtime' ? { DATABASE_URL: runtimeUrl } : { PAINTTRACK_WORKER_DATABASE_URL: workerUrl }),
        ...overrides,
    };
}

test('trusted image launcher is explicit, isolated, and rejects conflicting modes', () => {
    assert.equal(trustedImageLaunch(['--trusted-image'], {}), true);
    assert.equal(trustedImageLaunch([], {}), false);
    assert.throws(() => trustedImageLaunch(['--trusted-image', '--fresh'], {}), { message: 'LOCAL_TRUSTED_IMAGE_MODE_CONFLICT' });
    assert.throws(() => trustedImageLaunch(['--trusted-image'], { [FLAG]: '1' }), { message: 'LOCAL_TRUSTED_IMAGE_LAUNCHER_REQUIRED' });
    for (const [key, value] of [
        ['NODE_ENV', 'production'],
        ['PAINTTRACK_LOCAL_MOCK_ROUTING', '1'],
        ['PAINTTRACK_CHARGED_SUBMISSION', '1'],
        ['PAINTTRACK_TRIAL_PERMIT_ID', 'permit'],
        ['PAINTTRACK_LOCAL_DATABASE', 'pt_local_auth_dev'],
        ['PAINTTRACK_ASSET_STORAGE_ROOT', 'C:/shared-assets'],
    ]) {
        assert.throws(() => trustedImageLaunch(['--trusted-image'], { [key]: value }),
            { message: 'LOCAL_TRUSTED_IMAGE_MODE_CONFLICT' }, `must reject ${key}`);
    }
});

test('trusted image target binds role, loopback port, database prefix and mode flags', () => {
    assert.doesNotThrow(() => assertTrustedImageTarget(environment('runtime'), runtimeUrl, 'runtime'));
    assert.doesNotThrow(() => assertTrustedImageTarget(environment('worker'), workerUrl, 'worker'));
    for (const [env, url, role] of [
        [environment('runtime'), runtimeUrl.replace('127.0.0.1', 'db.example'), 'runtime'],
        [environment('runtime'), runtimeUrl.replace(':5433/', ':5432/'), 'runtime'],
        [environment('runtime'), runtimeUrl.replace('_tw_', '_ci_'), 'runtime'],
        [environment('runtime'), runtimeUrl.replace('pt_local_runtime_', 'pt_local_worker_'), 'runtime'],
        [environment('worker'), workerUrl.replace('pt_local_worker_', 'pt_local_runtime_'), 'worker'],
        [environment('runtime', { PAINTTRACK_LOCAL_MOCK_ROUTING: '1' }), runtimeUrl, 'runtime'],
        [environment('runtime', { NODE_ENV: 'production' }), runtimeUrl, 'runtime'],
    ]) {
        assert.throws(() => assertTrustedImageTarget(env, url, role), { message: 'LOCAL_TRUSTED_IMAGE_CONFIG_INVALID' });
    }
});

test('trusted image submission needs both launcher-injected capability headers', () => {
    const request = new Request('https://app.example/api/tasks', { headers: {
        [READY_HEADER]: secret,
        'x-painttrack-local-capability': secret,
    } });
    assert.equal(hasTrustedImageAccess(request, { PAINTTRACK_LOCAL_MAILBOX_SECRET: secret }), true);
    assert.equal(hasTrustedImageAccess(request, { PAINTTRACK_LOCAL_MAILBOX_SECRET: secret.slice(1) }), false);
    const missingReady = new Request('https://app.example/api/tasks', { headers: { 'x-painttrack-local-capability': secret } });
    assert.equal(hasTrustedImageAccess(missingReady, { PAINTTRACK_LOCAL_MAILBOX_SECRET: secret }), false);
    const missingCapability = new Request('https://app.example/api/tasks', { headers: { [READY_HEADER]: secret } });
    assert.equal(hasTrustedImageAccess(missingCapability, { PAINTTRACK_LOCAL_MAILBOX_SECRET: secret }), false);
});

test('trusted route approval fixes exact snapshot and one-image 1K payload before execution', async () => {
    const expected = await approvedRoute();
    const provider = Object.freeze({ id: 'local-synthetic-provider' });
    const execution = await createTrustedImageExecution(provider);
    const task = {
        task_type: 'image.generate',
        payload: { logicalModelId: MODEL_ID, outputCount: 1, qualityTier: '1k' },
        logical_model_pk: expected.logicalModelPk,
        route_snapshot_version: expected.routeSnapshotVersion,
        route_snapshot_hash: expected.routeSnapshotHash,
        route_snapshot: expected.routeSnapshot,
    };
    const changedSnapshot = { ...task.route_snapshot, bindingVersion: task.route_snapshot.bindingVersion + 1 };
    const changedSnapshotHash = createHash('sha256').update(stableStringify(changedSnapshot)).digest('hex');
    assert.equal(await execution.providerSelector.select(task), provider);
    assert.equal(execution.taskType, 'image.generate');
    assert.equal(execution.approvedRoutes.length, 1);
    await assertTrustedImageRoute(expected);
    for (const altered of [
        { ...task, task_type: 'video.generate' },
        { ...task, payload: { ...task.payload, outputCount: 2 } },
        { ...task, payload: { ...task.payload, qualityTier: '2k' } },
        { ...task, payload: { ...task.payload, logicalModelId: 'other-model' } },
        { ...task, route_snapshot: { ...task.route_snapshot, adapterType: 'mock' } },
        { ...task, route_snapshot: { ...task.route_snapshot, bindingVersion: task.route_snapshot.bindingVersion + 1 },
            route_snapshot_hash: changedSnapshotHash },
        { ...task, route_snapshot_version: task.route_snapshot_version + 1 },
        { ...task, route_snapshot: null },
        { ...task, route_snapshot_hash: '0'.repeat(64) },
    ]) {
        await assert.rejects(execution.providerSelector.select(altered), { message: 'WORKER_ROUTE_REJECTED' });
    }
    await assert.rejects(assertTrustedImageRoute({ ...expected, routeSnapshotHash: '0'.repeat(64) }),
        { code: 'LOCAL_TRUSTED_IMAGE_ROUTE_MISMATCH' });
    for (const altered of [
        { ...expected, routeSnapshotVersion: expected.routeSnapshotVersion + 1 },
        { ...expected, routeSnapshot: { ...expected.routeSnapshot, bindingVersion: expected.routeSnapshot.bindingVersion + 1 } },
    ]) {
        const recomputed = createHash('sha256').update(stableStringify(altered.routeSnapshot)).digest('hex');
        await assert.rejects(assertTrustedImageRoute({ ...altered, routeSnapshotHash: recomputed }),
            { code: 'LOCAL_TRUSTED_IMAGE_ROUTE_MISMATCH' });
    }
    const unbound = approvedEntry();
    unbound.bindings = [];
    await assert.rejects(createModelRouteResolver({ catalog: { async getLogicalModel() { return unbound; } } }).resolve({
        taskType: 'image.generate', payload: { logicalModelId: MODEL_ID, outputCount: 1, qualityTier: '1k' },
    }), { code: 'MODEL_ROUTE_UNAVAILABLE' });
    const readyRequest = new Request('https://app.example/api/tasks', { headers: {
        [READY_HEADER]: secret, 'x-painttrack-local-capability': secret,
    } });
    const trustedEnv = { PAINTTRACK_LOCAL_MAILBOX_SECRET: secret };
    assert.doesNotThrow(() => assertTrustedImageSubmission({ input: {
        taskType: 'image.generate', payload: task.payload,
    } }, readyRequest, trustedEnv));
    assert.throws(() => assertTrustedImageSubmission({ input: {
        taskType: 'image.edit', payload: task.payload,
    } }, readyRequest, trustedEnv), { code: 'MODEL_UNAVAILABLE' });
    assert.throws(() => assertTrustedImageSubmission({ input: {
        taskType: 'image.generate', payload: { ...task.payload, outputCount: 2 },
    } }, readyRequest, trustedEnv), { code: 'MODEL_UNAVAILABLE' });
});

test('seed manifest exposes only the fixed synthetic model and one-tier public projection', () => {
    const entry = approvedEntry();
    assert.equal(entry.logicalModelId, MODEL_ID);
    assert.equal(entry.bindings.length, 1);
    assert.equal(entry.bindings[0].providerInstance.adapterType, 'local-trusted-synthetic-image');
    assert.deepEqual(entry.bindings[0].providerModel.capabilities.qualityTiers, ['1k']);
    assert.deepEqual(publicModel({ logicalModelId: MODEL_ID, catalogVersion: 1 }).qualityTiers, ['1k']);
    const safe = publicModel({ logicalModelId: MODEL_ID, displayName: 'Safe', routeSnapshot: { secret: true },
        bindings: [{ credentialRef: 'secret' }], credentialVersion: 9,
        capabilityTemplate: { key: 'image', version: 1, internalSecret: 'secret' } });
    assert.equal(safe.displayName, 'Safe');
    assert.equal(safe.routeSnapshot, undefined);
    assert.equal(safe.bindings, undefined);
    assert.equal(safe.credentialVersion, undefined);
    assert.deepEqual(safe.capabilityTemplate, { key: 'image', version: 1 });
});

// Keep imported URLs live in assertions so role-specific test targets remain obvious.
assert.match(runtimeUrl, /pt_local_runtime_[a-f0-9]{12}/);
assert.match(workerUrl, /pt_local_worker_[a-f0-9]{12}/);
