'use strict';

const { WORKFLOW_READINESS_CAPABILITY } = require('../tasks/workflowTemplateV1');
const TASK_TYPE = WORKFLOW_READINESS_CAPABILITY.taskType;
const PROBE_PARAMETERS = Object.freeze({ outputCount: WORKFLOW_READINESS_CAPABILITY.outputCount,
    qualityTier: WORKFLOW_READINESS_CAPABILITY.qualityTiers[0] });
const CONFIG_ERROR = 'WORKFLOW_TRUSTED_WORKER_CONFIG_INVALID';
const WORKER_IDENTIFIER = /^[A-Za-z0-9][A-Za-z0-9._:-]{0,127}$/;

class TrustedWorkflowWorkerConfigError extends Error {
    constructor(code = CONFIG_ERROR) {
        super(code);
        this.name = 'TrustedWorkflowWorkerConfigError';
        this.code = code;
    }
}

function invalid() {
    throw new TrustedWorkflowWorkerConfigError();
}

function assertCatalog(catalog, logicalModelId) {
    if (!catalog || typeof catalog.getLogicalModel !== 'function'
        || typeof logicalModelId !== 'string' || logicalModelId.trim() === '') invalid();
}

function assertObjectStore(objectStore) {
    if (!objectStore || typeof objectStore.putObject !== 'function'
        || typeof objectStore.getObject !== 'function' || typeof objectStore.deleteObject !== 'function') invalid();
}

function freezeDeep(value) {
    if (!value || typeof value !== 'object' || Object.isFrozen(value)) return value;
    for (const child of Object.values(value)) freezeDeep(child);
    return Object.freeze(value);
}

function fixedCatalogFrom(entry, logicalModelId) {
    const snapshot = freezeDeep(structuredClone(entry));
    return Object.freeze({
        async getLogicalModel(id) {
            return id === logicalModelId ? structuredClone(snapshot) : null;
        },
    });
}

/**
 * Construct the ordinary Web workflow's trusted Worker host.
 *
 * This is deliberately narrower than the local trial hosts:
 * - only image.generate is accepted;
 * - the deployment manifest must accept exactly one 1K output;
 * - the route snapshot is frozen before the Worker starts;
 * - the secret resolver and object store are explicit host capabilities.
 *
 * Construction reads the caller-supplied catalog, which may perform database I/O. It
 * does not create a pool, read provider secrets, or start a Worker. An explicit expected
 * workflow route pins that single snapshot and opts into workflow-only queue scope.
 * `run()` is the explicit deployment action. A catalog change requires a
 * new host so the Worker cannot silently execute a different binding than the one it
 * approved at startup.
 */
async function createTrustedWorkflowWorker({
    databaseUrl,
    descriptor,
    approvedBindings,
    secretResolver,
    secretBoundaryLifecycle,
    catalog,
    logicalModelId,
    historicalCatalogs = [],
    expectedWorkflowRoute,
    objectStore,
    workerId,
    workerInstanceVersion,
    pollIntervalMs,
    onReady,
} = {}, dependencies = {}) {
    if (typeof databaseUrl !== 'string' || databaseUrl.trim() === ''
        || !Array.isArray(approvedBindings) || approvedBindings.length < 1
        || typeof secretResolver !== 'function') invalid();
    assertCatalog(catalog, logicalModelId);
    assertObjectStore(objectStore);
    if (!Array.isArray(historicalCatalogs) || historicalCatalogs.length > 15) invalid();
    let expectedVersion;
    let expectedHash;
    if (expectedWorkflowRoute !== undefined) {
        if (!expectedWorkflowRoute || Object.getPrototypeOf(expectedWorkflowRoute) !== Object.prototype
            || historicalCatalogs.length !== 0) invalid();
        ({ version: expectedVersion, hash: expectedHash } = expectedWorkflowRoute);
        if (!Number.isSafeInteger(expectedVersion) || expectedVersion < 1
            || typeof expectedHash !== 'string' || !/^[0-9a-f]{64}$/.test(expectedHash)) invalid();
    }
    const instanceId = workerId === undefined ? `workflow-worker-${process.pid}` : workerId;
    if (typeof instanceId !== 'string' || !WORKER_IDENTIFIER.test(instanceId)
        || typeof workerInstanceVersion !== 'string' || !WORKER_IDENTIFIER.test(workerInstanceVersion)) invalid();
    if (pollIntervalMs !== undefined && (!Number.isSafeInteger(pollIntervalMs) || pollIntervalMs < 1)) invalid();
    if (onReady !== undefined && typeof onReady !== 'function') invalid();

    let entry;
    try {
        entry = await catalog.getLogicalModel(logicalModelId);
    } catch {
        invalid();
    }
    if (!entry || typeof entry !== 'object' || entry.logicalModelId !== logicalModelId) invalid();
    const fixedCatalog = fixedCatalogFrom(entry, logicalModelId);
    const fixedHistoricalCatalogs = [];
    for (const historical of historicalCatalogs) {
        assertCatalog(historical, logicalModelId);
        let historicalEntry;
        try {
            historicalEntry = await historical.getLogicalModel(logicalModelId);
        } catch {
            invalid();
        }
        if (!historicalEntry || typeof historicalEntry !== 'object'
            || historicalEntry.logicalModelId !== logicalModelId) invalid();
        fixedHistoricalCatalogs.push(fixedCatalogFrom(historicalEntry, logicalModelId));
    }
    const { createModelRouteResolver } = require('../tasks/modelRouteResolver');
    let readinessRoute;
    try {
        readinessRoute = await createModelRouteResolver({ catalog: fixedCatalog }).resolve({
            taskType: TASK_TYPE,
            payload: { logicalModelId, ...PROBE_PARAMETERS },
        });
    } catch {
        // Do not expose catalog/provider details from a deployment preflight.
        invalid();
    }

    if (expectedHash !== undefined && (readinessRoute.routeSnapshotVersion !== expectedVersion
        || readinessRoute.routeSnapshotHash !== expectedHash)) invalid();

    const bootstrapWorker = dependencies.bootstrapWorker
        || require('./index').bootstrapWorker;
    const probeObjectStore = dependencies.probeObjectStore;
    if (typeof bootstrapWorker !== 'function' || typeof probeObjectStore !== 'function') invalid();

    let state = 'idle';
    let lifecycle;
    let running;

    const host = {
        getState: () => state,
        async run() {
            if (state !== 'idle') throw new TrustedWorkflowWorkerConfigError('WORKFLOW_TRUSTED_WORKER_ALREADY_STARTED');
            state = 'starting';
            try {
                try {
                    if (await probeObjectStore(objectStore) !== true) throw new Error();
                } catch {
                    throw new TrustedWorkflowWorkerConfigError('WORKFLOW_OBJECT_STORE_PROBE_FAILED');
                }
                const route = readinessRoute.routeSnapshot;
                const readinessRegistration = Object.freeze({
                    workerId: instanceId,
                    workerInstanceVersion,
                    taskType: TASK_TYPE,
                    logicalModelPk: readinessRoute.logicalModelPk,
                    logicalModelId,
                    routeSnapshotVersion: readinessRoute.routeSnapshotVersion,
                    routeSnapshotHash: readinessRoute.routeSnapshotHash,
                    routeSnapshot: route,
                    providerInstanceId: route.providerInstanceId,
                    providerConfigVersion: route.providerConfigVersion,
                    credentialRefVersion: route.credentialRefVersion,
                    providerModelId: route.providerModelId,
                    bindingId: route.bindingId,
                    bindingVersion: route.bindingVersion,
                    adapterType: route.adapterType,
                    adapterVersion: route.adapterVersion,
                    upstreamModelName: route.upstreamModelName,
                    operationProfile: route.operationProfile,
                    capabilitySnapshot: WORKFLOW_READINESS_CAPABILITY,
                });
                running = bootstrapWorker({
                    databaseUrl,
                    descriptor,
                    approvedBindings,
                    secretResolver,
                    ...(secretBoundaryLifecycle === undefined ? {} : { secretBoundaryLifecycle }),
                    trustedCatalog: fixedCatalog,
                    logicalModelId,
                    historicalCatalogs: fixedHistoricalCatalogs,
                    objectStore,
                    taskType: TASK_TYPE,
                    probeParameters: PROBE_PARAMETERS,
                    checkStartupDatabase: true,
                    readinessRegistration,
                    ...(expectedHash === undefined ? {} : { workflowOnly: true }),
                    workerId: instanceId,
                    ...(pollIntervalMs === undefined ? {} : { pollIntervalMs }),
                    onHostLifecycle(control) {
                        lifecycle = control;
                        state = 'ready';
                        onReady?.(Object.freeze({ getState: control.getState, stop: control.stop, rotate: control.rotate }));
                    },
                }, dependencies);
                return await running;
            } finally {
                state = 'closed';
                lifecycle = undefined;
                running = undefined;
            }
        },
        stop() {
            if (state !== 'ready' || !lifecycle) return false;
            state = 'stopping';
            lifecycle.stop();
            return true;
        },
    };
    return Object.freeze(host);
}

module.exports = {
    TASK_TYPE,
    PROBE_PARAMETERS,
    CONFIG_ERROR,
    TrustedWorkflowWorkerConfigError,
    createTrustedWorkflowWorker,
};
