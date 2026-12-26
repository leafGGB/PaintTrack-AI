'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const { EventEmitter } = require('node:events');
const fs = require('node:fs/promises');
const path = require('node:path');
const { createFileObjectStore } = require('../lib/server/storage/fileObjectStore');
const { probeLocalObjectStore } = require('../lib/server/storage/probeLocalObjectStore');
const { runWorkerProcess } = require('../lib/server/worker');
const taskQueue = require('../lib/server/worker/taskQueue');
const { createTrustedWorkflowWorker, TrustedWorkflowWorkerConfigError } = require('../lib/server/worker/trustedWorkflowWorker');

const binding = Object.freeze({
    providerInstanceId: 'myvigna-primary',
    credentialRef: 'myvigna-image-primary',
    credentialVersion: 1,
    adapterType: 'myvigna-image',
    baseUrl: 'https://www.myvigna.top/v1',
    upstreamModel: 'gpt-image-2.5-sunburst',
});

function catalogFor({ qualityTiers = ['1k'], logicalModelId = 'gpt-image-2.5-sunburst' } = {}) {
    return {
        async getLogicalModel(id) {
            if (id !== logicalModelId) return null;
            return {
                id: 'logical-model-1', logicalModelId, enabled: true, mediaType: 'image', catalogVersion: 7,
                supportedOperations: ['image.generate'],
                bindings: [{
                    id: 'binding-1', enabled: true, isPrimary: true, bindingVersion: 4,
                    providerInstance: { id: binding.providerInstanceId, enabled: true, configVersion: 3,
                        credentialVersion: binding.credentialVersion, adapterType: binding.adapterType },
                    providerModel: { id: 'provider-model-1', enabled: true, validationState: 'verified', mediaType: 'image',
                        upstreamModelName: binding.upstreamModel, adapterVersion: '1', operationProfile: 'image.generate',
                        requestMappingVersion: 2, responseMappingVersion: 2,
                        capabilities: { operations: ['image.generate'], qualityTiers } },
                }],
            };
        },
    };
}

const deployment = Object.freeze({
    databaseUrl: 'postgres://worker/painttrack', descriptor: binding, approvedBindings: [binding],
    secretResolver: async () => { throw new Error('Tests must not read secrets'); },
    logicalModelId: binding.upstreamModel, workerInstanceVersion: 'deploy-1',
});

const objectStore = Object.freeze({
    async putObject() {},
    async getObject() {},
    async deleteObject() {},
});

function fakeBootstrap(events) {
    return async (configuration) => {
        events.push({ type: 'bootstrap', configuration });
        configuration.onHostLifecycle(Object.freeze({
            getState: () => 'running',
            stop() { events.push({ type: 'stop' }); return true; },
            revoke() { events.push({ type: 'revoke' }); },
        }));
        return { status: 'stopped' };
    };
}

test('可信工作流 Worker 只批准固定的 image.generate/1k 快照并显式注入能力', async () => {
    const events = [];
    const ready = [];
    const catalog = catalogFor();
    const worker = await createTrustedWorkflowWorker({
        databaseUrl: 'postgres://worker/painttrack', descriptor: binding, approvedBindings: [binding],
        secretResolver: async () => 'not-read-in-test', catalog, logicalModelId: binding.upstreamModel,
        objectStore, workerInstanceVersion: 'deploy-1', workerId: 'workflow-worker-1', pollIntervalMs: 250, onReady: value => ready.push(value),
    }, { bootstrapWorker: fakeBootstrap(events), probeObjectStore: async (store) => {
        assert.equal(store, objectStore);
        events.push({ type: 'probe' });
        return true;
    } });

    assert.equal(worker.getState(), 'idle');
    assert.equal(events.length, 0);
    assert.equal((await worker.run()).status, 'stopped');
    assert.equal(worker.getState(), 'closed');
    assert.equal(ready.length, 1);
    const configuration = events.find(event => event.type === 'bootstrap').configuration;
    assert.equal(configuration.databaseUrl, 'postgres://worker/painttrack');
    assert.equal(configuration.logicalModelId, binding.upstreamModel);
    assert.equal(configuration.taskType, 'image.generate');
    assert.deepEqual(configuration.probeParameters, { outputCount: 1, qualityTier: '1k' });
    assert.equal(configuration.checkStartupDatabase, true);
    assert.equal(Object.hasOwn(configuration, 'workflowOnly'), false);
    assert.equal(configuration.trustedCatalog.getLogicalModel instanceof Function, true);
    assert.equal(configuration.approvedOwnerId, undefined);
    assert.deepEqual(events.map(event => event.type), ['probe', 'bootstrap']);
    const registration = configuration.readinessRegistration;
    assert.equal(registration.workerId, configuration.workerId);
    assert.equal(registration.workerInstanceVersion, 'deploy-1');
    assert.equal(registration.routeSnapshotVersion, registration.routeSnapshot.snapshotVersion);
    assert.match(registration.routeSnapshotHash, /^[a-f0-9]{64}$/);
    assert.deepEqual(registration.capabilitySnapshot, {
        taskType: 'image.generate', mediaType: 'image', operation: 'image.generate', qualityTiers: ['1k'], outputCount: 1, inputAssets: [],
    });
    assert.equal(Object.hasOwn(registration.routeSnapshot.capabilitySnapshot, 'qualityTiers'), false);
});

test('可信宿主只有精确匹配预期快照时才启用专用队列，错配不探针、不读秘密', async () => {
    const { createModelRouteResolver } = require('../lib/server/tasks/modelRouteResolver');
    const catalog = catalogFor();
    const route = await createModelRouteResolver({ catalog }).resolve({
        taskType: 'image.generate', payload: { logicalModelId: deployment.logicalModelId, outputCount: 1, qualityTier: '1k' },
    });
    const expected = { version: route.routeSnapshotVersion, hash: route.routeSnapshotHash };
    const events = [];
    const options = { ...deployment, catalog, objectStore, expectedWorkflowRoute: expected };
    const dependencies = { bootstrapWorker: fakeBootstrap(events), probeObjectStore: async () => { events.push({ type: 'probe' }); return true; } };
    for (const overrides of [
        { expectedWorkflowRoute: { ...expected, version: expected.version + 1 } },
        { expectedWorkflowRoute: { ...expected, hash: 'f'.repeat(64) } },
        { expectedWorkflowRoute: { ...expected, hash: 'invalid' } },
        { historicalCatalogs: [catalog] },
    ]) {
        await assert.rejects(createTrustedWorkflowWorker({ ...options, ...overrides }, dependencies),
            { code: 'WORKFLOW_TRUSTED_WORKER_CONFIG_INVALID' });
    }
    assert.deepEqual(events, []);
    const host = await createTrustedWorkflowWorker(options, dependencies);
    await host.run();
    assert.deepEqual(events.map(event => event.type), ['probe', 'bootstrap']);
    const { configuration } = events[1];
    assert.equal(configuration.workflowOnly, true);
    assert.equal(configuration.readinessRegistration.routeSnapshotHash, expected.hash);
    assert.equal(configuration.readinessRegistration.routeSnapshotVersion, expected.version);
});

test('可信工作流 Worker 在构造阶段拒绝没有 1K 能力声明的目录', async () => {
    await assert.rejects(
        createTrustedWorkflowWorker({
            ...deployment, catalog: catalogFor({ qualityTiers: ['2k'] }), objectStore,
        }, { bootstrapWorker: fakeBootstrap([]), probeObjectStore: async () => true }),
        (error) => error instanceof TrustedWorkflowWorkerConfigError
            && error.code === 'WORKFLOW_TRUSTED_WORKER_CONFIG_INVALID',
    );
});

test('可信工作流 Worker 未启动前不读取秘密、不创建连接池，也不能重复启动', async () => {
    let secretReads = 0;
    const events = [];
    const worker = await createTrustedWorkflowWorker({
        databaseUrl: 'postgres://worker/painttrack', descriptor: binding, approvedBindings: [binding],
        secretResolver: async () => { secretReads++; return 'unused'; }, catalog: catalogFor(),
        logicalModelId: binding.upstreamModel, objectStore, workerInstanceVersion: 'deploy-1',
    }, { bootstrapWorker: fakeBootstrap(events), probeObjectStore: async () => true });
    assert.equal(secretReads, 0);
    assert.equal(events.length, 0);
    const first = worker.run();
    await assert.rejects(worker.run(), { code: 'WORKFLOW_TRUSTED_WORKER_ALREADY_STARTED' });
    await first;
    assert.equal(secretReads, 0);
    const { configuration } = events[0];
    assert.equal(configuration.workerId, `workflow-worker-${process.pid}`);
    assert.equal(configuration.workerId, configuration.readinessRegistration.workerId);
});

test('对象存储探针拒绝、返回非 true 或缺少部署版本时不进入 bootstrap', async () => {
    const options = { ...deployment, catalog: catalogFor(), objectStore };
    const events = [];
    for (const probeObjectStore of [async () => ({ status: 'ready' }), async () => { throw new Error('internal storage detail'); }]) {
        const host = await createTrustedWorkflowWorker(options, { bootstrapWorker: fakeBootstrap(events), probeObjectStore });
        await assert.rejects(host.run(), { code: 'WORKFLOW_OBJECT_STORE_PROBE_FAILED', message: 'WORKFLOW_OBJECT_STORE_PROBE_FAILED' });
        assert.equal(host.getState(), 'closed');
    }
    await assert.rejects(createTrustedWorkflowWorker({ ...options, workerInstanceVersion: undefined }, {
        bootstrapWorker: fakeBootstrap(events), probeObjectStore: async () => true,
    }), { code: 'WORKFLOW_TRUSTED_WORKER_CONFIG_INVALID' });
    assert.deepEqual(events, []);
});

for (const canWrite of [true, false]) {
    test(`可信宿主注入真实本地存储探针：${canWrite ? '同一存储通过后才进入 bootstrap' : '写入失败不进 bootstrap'}`, async (t) => {
        const root = await fs.mkdtemp(path.join(__dirname, '.workflow-host-probe-'));
        t.after(() => fs.rm(root, { recursive: true, force: true }));
        const fileStore = createFileObjectStore({ rootDirectory: root, maxObjectBytes: canWrite ? 1024 : 1 });
        const events = [];
        const ready = [];
        const host = await createTrustedWorkflowWorker({
            ...deployment, catalog: catalogFor(), objectStore: fileStore, onReady: value => ready.push(value),
        }, {
            probeObjectStore: probeLocalObjectStore,
            async bootstrapWorker(configuration) {
                assert.equal(configuration.objectStore, fileStore);
                assert.deepEqual(await fs.readdir(path.join(root, 'internal', 'workflow-readiness')), []);
                return fakeBootstrap(events)(configuration);
            },
        });
        assert.deepEqual(await fs.readdir(root), []);
        if (canWrite) {
            assert.deepEqual(await host.run(), { status: 'stopped' });
            assert.deepEqual(events.map(event => event.type), ['bootstrap']);
            assert.equal(ready.length, 1);
        } else {
            await assert.rejects(host.run(), { code: 'WORKFLOW_OBJECT_STORE_PROBE_FAILED', message: 'WORKFLOW_OBJECT_STORE_PROBE_FAILED' });
            assert.deepEqual(events, []);
            assert.deepEqual(ready, []);
            assert.deepEqual(await fs.readdir(root), []);
        }
        assert.equal(host.getState(), 'closed');
    });
}

const READINESS_ID = '327bb17c-a314-4130-ba75-266e806b02f6';
const turn = () => new Promise(resolve => setImmediate(resolve));
function deferred() {
    let resolve;
    let reject;
    const promise = new Promise((ok, fail) => { resolve = ok; reject = fail; });
    return { promise, resolve, reject };
}

async function processFixture(t, { failAt, heartbeat, onReady, processTask, onRegister, onMarkReady, onClaim, workerScope } = {}) {
    const captured = [];
    const host = await createTrustedWorkflowWorker({ ...deployment, catalog: catalogFor(), objectStore }, {
        bootstrapWorker: fakeBootstrap(captured), probeObjectStore: async () => true,
    });
    await host.run();
    const configuration = captured[0].configuration;
    const events = [];
    const queries = [];
    const abandonments = [];
    const originalExitCode = process.exitCode;
    t.after(() => { process.exitCode = originalExitCode; });
    const task = { id: 'task-1', lease_token: 'lease-1' };
    const claims = [];
    t.mock.method(taskQueue, 'claimNextTask', async (_pool, input) => {
        events.push('claim');
        claims.push(input);
        onClaim?.();
        return processTask ? task : null;
    });
    t.mock.method(taskQueue, 'abandonTask', async (_pool, input) => {
        events.push('abandon');
        abandonments.push(input);
        return { status: 'failed' };
    });
    class PoolDouble extends EventEmitter {
        constructor({ max }) {
            super();
            this.endEvent = max === 1 ? 'abandon-pool-end' : 'pool-end';
        }
        async query({ text, values }) {
            const action = text === 'SELECT 1' ? 'database' : text.match(/workflow_worker_readiness_([a-z_]+)/)?.[1];
            assert.ok(action, 'Only readiness queries may reach the pool double');
            events.push(action);
            queries.push({ action, text, values });
            if (action === failAt) throw new Error('internal database detail');
            if (action === 'register') {
                onRegister?.();
                return { rows: [{ readiness_id: READINESS_ID }] };
            }
            if (action === 'mark_ready') onMarkReady?.();
            if (action === 'heartbeat') return heartbeat ? heartbeat() : { rows: [{ state: 'ready' }] };
            return { rows: [] };
        }
        async end() { events.push(this.endEvent); }
    }
    const running = runWorkerProcess({
        databaseUrl: configuration.databaseUrl, workerId: configuration.workerId, PoolClass: PoolDouble,
        checkStartupDatabase: true, readinessRegistration: configuration.readinessRegistration,
        pollIntervalMs: 60_000, processTask: processTask || (() => assert.fail('Unexpected task execution')),
        providerGateControl: { drain() { events.push('gate-drain'); }, revoke() { events.push('gate-revoke'); } },
        onHostLifecycle(control) { events.push('host-ready'); onReady?.(control); },
        ...workerScope?.(configuration.readinessRegistration),
    });
    return { running, events, queries, configuration, abandonments, claims };
}

test('专用 Worker 仅在就绪后向领取传递批准范围与 readiness', async (t) => {
    let control;
    const { running, events, claims, configuration } = await processFixture(t, {
        onReady(value) { control = value; },
        onClaim() { control.stop(); },
        workerScope: readiness => ({
            workflowOnly: true,
            taskType: 'image.generate',
            approvedRoutes: [{ model_pk: readiness.logicalModelPk, snapshot_hash: readiness.routeSnapshotHash,
                snapshot_version: readiness.routeSnapshotVersion, snapshot: readiness.routeSnapshot }],
        }),
    });
    assert.deepEqual(await running, { status: 'stopped' });
    assert.deepEqual(events.slice(0, 5), ['database', 'register', 'mark_ready', 'host-ready', 'claim']);
    assert.equal(claims.length, 1);
    assert.equal(claims[0].workflowOnly, true);
    assert.equal(claims[0].readinessId, READINESS_ID);
    assert.equal(claims[0].readinessRouteHash, configuration.readinessRegistration.routeSnapshotHash);
    assert.deepEqual(claims[0].approvedRoutes[0].snapshot, configuration.readinessRegistration.routeSnapshot);
});

test('专用 Worker 在批准路线与注册版本不一致时拒绝创建连接池', async (t) => {
    let poolCreations = 0;
    const { running, events, claims } = await processFixture(t, {
        workerScope: readiness => ({
            workflowOnly: true,
            approvedRoutes: [{ model_pk: readiness.logicalModelPk, snapshot_hash: readiness.routeSnapshotHash,
                snapshot_version: readiness.routeSnapshotVersion + 1, snapshot: readiness.routeSnapshot }],
            PoolClass: class { constructor() { poolCreations++; } },
        }),
    });
    await assert.rejects(running, { code: 'WORKER_READINESS_CONFIG_INVALID' });
    assert.equal(poolCreations, 0);
    assert.deepEqual(events, []);
    assert.deepEqual(claims, []);
});

test('数据库探针→注册→就绪→轮换排空→单次终态→关池', async (t) => {
    const deadline = new Date(Date.now() + 60_000);
    const { running, events, queries, configuration } = await processFixture(t, { onReady(control) {
        assert.equal(control.getState(), 'running');
        assert.equal(control.rotate(deadline), true);
        assert.equal(control.getState(), 'draining');
        assert.equal(control.stop(), false);
    } });
    assert.deepEqual(await running, { status: 'stopped' });
    assert.deepEqual(events, ['database', 'register', 'mark_ready', 'host-ready', 'gate-drain', 'begin_draining', 'stop', 'gate-revoke', 'pool-end']);
    const { values } = queries.find(entry => entry.action === 'register');
    assert.equal(values.length, 23);
    assert.equal(values[0], configuration.workerId);
    assert.deepEqual(JSON.parse(values[7]), configuration.readinessRegistration.routeSnapshot);
    assert.deepEqual(JSON.parse(values[18]), configuration.readinessRegistration.capabilitySnapshot);
    assert.deepEqual(JSON.parse(values[19]), { status: 'ready', probeVersion: 1, checkedAtSource: 'postgresql.clock_timestamp' });
    assert.equal(values[19], values[20]);
    assert.deepEqual(values.slice(-2), [10000, 30]);
    assert.deepEqual(queries.find(entry => entry.action === 'begin_draining').values, [READINESS_ID, deadline, 30]);
});

test('正常停机立即停止本地 gate，数据库排空后仅写一次 stop', async (t) => {
    const { running, events, queries } = await processFixture(t, { onReady(control) {
        assert.equal(control.stop(), true);
        assert.equal(control.stop(), false);
    } });
    await running;
    assert.deepEqual(events, ['database', 'register', 'mark_ready', 'host-ready', 'gate-revoke', 'begin_draining', 'stop', 'pool-end']);
    const drain = queries.find(entry => entry.action === 'begin_draining');
    assert.match(drain.text, /pg_catalog\.clock_timestamp\(\)/);
    assert.deepEqual(drain.values, [READINESS_ID, null, 30]);
});

test('数据库探针失败不注册、不写虚假终态', async (t) => {
    const { running, events } = await processFixture(t, { failAt: 'database' });
    await assert.rejects(running, { code: 'WORKER_READINESS_STARTUP_FAILED' });
    assert.deepEqual(events, ['database', 'gate-revoke', 'pool-end']);
});

test('已注册但标记就绪失败时仅写 fail，不对外发布或领取', async (t) => {
    const { running, events, queries } = await processFixture(t, { failAt: 'mark_ready' });
    await assert.rejects(running, { code: 'WORKER_READINESS_STARTUP_FAILED' });
    assert.deepEqual(events, ['database', 'register', 'mark_ready', 'fail', 'gate-revoke', 'pool-end']);
    assert.deepEqual(queries.find(entry => entry.action === 'fail').values, [READINESS_ID, 'WORKER_READINESS_STARTUP_FAILED']);
});

test('注册中的停机信号不标记 ready、不发布控制器、不领取', async (t) => {
    const { running, events } = await processFixture(t, { onRegister() { process.emit('SIGTERM'); } });
    await running;
    assert.deepEqual(events, ['database', 'register', 'gate-revoke', 'stop', 'pool-end']);
});

test('标记就绪中的停机信号不发布控制器、不领取，仍写 stop', async (t) => {
    const { running, events } = await processFixture(t, { onMarkReady() { process.emit('SIGTERM'); } });
    await running;
    assert.deepEqual(events, ['database', 'register', 'mark_ready', 'gate-revoke', 'stop', 'pool-end']);
});

test('心跳不重叠；心跳失效立即取消活动任务、按原租约放弃且不领取下一笔', async (t) => {
    t.mock.timers.enable({ apis: ['setInterval'] });
    const pending = deferred();
    const { running, events, queries, configuration, abandonments, claims } = await processFixture(t, {
        heartbeat: () => pending.promise,
        async processTask(_task, { signal }) {
            await new Promise(resolve => signal.addEventListener('abort', resolve, { once: true }));
            events.push('task-abort');
        },
    });
    await turn();
    assert.deepEqual(events, ['database', 'register', 'mark_ready', 'host-ready', 'claim']);
    assert.equal(claims.length, 1);
    assert.equal(claims[0].readinessId, READINESS_ID);
    assert.equal(claims[0].readinessRouteHash, configuration.readinessRegistration.routeSnapshotHash);
    t.mock.timers.tick(10000);
    await turn();
    t.mock.timers.tick(10000);
    assert.equal(events.filter(event => event === 'heartbeat').length, 1);
    pending.reject(new Error('internal database detail'));
    await assert.rejects(running, { code: 'WORKER_READINESS_HEARTBEAT_FAILED' });
    t.mock.timers.tick(30000);
    await turn();
    assert.deepEqual(events.slice(5), ['heartbeat', 'gate-revoke', 'task-abort', 'abandon', 'fail', 'pool-end', 'abandon-pool-end']);
    assert.deepEqual(abandonments, [{ taskId: 'task-1', leaseToken: 'lease-1', errorCode: 'WORKER_HEARTBEAT_LOST' }]);
    assert.deepEqual(queries.find(entry => entry.action === 'fail').values, [READINESS_ID, 'WORKER_READINESS_HEARTBEAT_FAILED']);
});

test('排空失败不伪装成正常 stop，终态写入失败也不重试', async (t) => {
    const { running, events } = await processFixture(t, { failAt: 'begin_draining', onReady: control => control.stop() });
    await assert.rejects(running, { code: 'WORKER_READINESS_DRAIN_FAILED' });
    assert.deepEqual(events.slice(-4), ['gate-revoke', 'begin_draining', 'fail', 'pool-end']);
});

test('终态写入失败不重试且不伪装成正常退出', async (t) => {
    const { running, events } = await processFixture(t, { failAt: 'stop', onReady: control => control.stop() });
    await assert.rejects(running, { code: 'WORKER_READINESS_FINALIZE_FAILED' });
    assert.deepEqual(events.slice(-4), ['gate-revoke', 'begin_draining', 'stop', 'pool-end']);
});
