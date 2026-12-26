'use strict';

const { parseDatabaseTarget } = require('../db/testIsolation');
const { createModelRouteResolver, stableStringify } = require('./modelRouteResolver');
const { TaskApiError } = require('./taskSubmission');

const FLAG = 'PAINTTRACK_LOCAL_TRUSTED_IMAGE';
const READY_HEADER = 'x-painttrack-local-trusted-image-ready';
const TASK_TYPE = 'image.generate';
const MODEL_ID = 'local-trusted-image';
const ADAPTER_TYPE = 'local-trusted-synthetic-image';
const conflicts = (env) => Object.keys(env).some(key => (
    /^PAINTTRACK_(?:TRIAL_|VIDEO_|LOCAL_REAL_|CONTROLLED_IMAGE_|PROVIDER_)/.test(key)
    || ['PAINTTRACK_LOCAL_MOCK_ROUTING', 'PAINTTRACK_LOCAL_WORKER', 'PAINTTRACK_WORKER_PROVIDER',
        'PAINTTRACK_CHARGED_SUBMISSION', 'PAINTTRACK_CHARGED_DB_CATALOG', 'PAINTTRACK_IMAGE_PRICE_READ',
        'PAINTTRACK_LOCAL_SETTLEMENT', 'PAINTTRACK_LOCAL_ASSET_CLEANUP', 'PAINTTRACK_LOCAL_CONTROLLED_IMAGE'].includes(key)
) && ![undefined, '', '0'].includes(env[key]));

function trustedImageLaunch(args, env) {
    if (env[FLAG] !== undefined) throw new Error('LOCAL_TRUSTED_IMAGE_LAUNCHER_REQUIRED');
    if (!args.includes('--trusted-image')) return false;
    if (args.length !== 1 || env.NODE_ENV === 'production' || conflicts(env)
        || env.PAINTTRACK_LOCAL_DATABASE || env.PAINTTRACK_ASSET_STORAGE_ROOT) {
        throw new Error('LOCAL_TRUSTED_IMAGE_MODE_CONFLICT');
    }
    return true;
}

function assertTrustedImageTarget(env, databaseUrl, role) {
    const { host, port, database, username } = parseDatabaseTarget(databaseUrl);
    const suffix = /^pt_local_auth_tw_([0-9a-f]{12})$/.exec(database)?.[1];
    if (env[FLAG] !== '1' || env.NODE_ENV !== 'development' || env.PAINTTRACK_LOCAL_INTERNAL_GUARD !== '1'
        || conflicts(env) || env.PAINTTRACK_LOCAL_CONTROLLED_IMAGE !== undefined
        || !['runtime', 'worker'].includes(role) || host !== '127.0.0.1' || port !== 5433
        || !suffix || username !== `pt_local_${role}_${suffix}`) throw new Error('LOCAL_TRUSTED_IMAGE_CONFIG_INVALID');
}

function assertTrustedImageSubmission({ input }, request, env) {
    if (!matchesPayload(input.taskType, input.payload)) throw new TaskApiError('MODEL_UNAVAILABLE', 409);
    if (!hasTrustedImageAccess(request, env)) throw new TaskApiError('LOCAL_TRUSTED_IMAGE_HOST_UNAVAILABLE', 503);
}

function hasTrustedImageAccess(request, env) {
    const secret = env.PAINTTRACK_LOCAL_MAILBOX_SECRET;
    return /^[0-9a-f]{64}$/.test(secret || '') && request.headers.get(READY_HEADER) === secret
        && request.headers.get('x-painttrack-local-capability') === secret;
}

const PUBLIC_MODEL_FIELDS = Object.freeze([
    'logicalModelId', 'displayName', 'providerDisplayName', 'mediaType', 'operations', 'studioModeIds',
    'capabilityTemplate', 'parameterSchemaVersion', 'catalogVersion', 'availability', 'description', 'iconKey', 'sortOrder',
]);

function publicModel(model) {
    const projection = {};
    for (const field of PUBLIC_MODEL_FIELDS) {
        if (!Object.hasOwn(model, field)) continue;
        const value = model[field];
        if (field === 'capabilityTemplate' && value && typeof value === 'object') {
            projection[field] = Object.freeze({ key: value.key, version: value.version });
        } else {
            projection[field] = Array.isArray(value) ? Object.freeze([...value]) : value;
        }
    }
    projection.qualityTiers = Object.freeze(['1k']);
    return Object.freeze(projection);
}

function matchesPayload(taskType, payload) {
    return taskType === TASK_TYPE && payload?.logicalModelId === MODEL_ID
        && payload.outputCount === 1 && payload.qualityTier === '1k';
}

// Deployment-owned manifest. Seeding mirrors this manifest into the DB; neither DB rows nor task
// hashes can change the approval. UUIDs are intentionally fixed and only seeded in a fresh local DB.
function approvedEntry() {
    return {
        id: 'a7108000-0000-4000-8000-000000000001', logicalModelId: MODEL_ID, enabled: true,
        mediaType: 'image', catalogVersion: 1, supportedOperations: [TASK_TYPE],
        bindings: [{
            id: 'a7108000-0000-4000-8000-000000000004', enabled: true, isPrimary: true, bindingVersion: 1,
            providerInstance: { id: 'a7108000-0000-4000-8000-000000000002', enabled: true,
                adapterType: ADAPTER_TYPE, configVersion: 1, credentialVersion: 1 },
            providerModel: { id: 'a7108000-0000-4000-8000-000000000003', enabled: true,
                mediaType: 'image', upstreamModelName: MODEL_ID, validationState: 'verified',
                operationProfile: TASK_TYPE, adapterVersion: '1', requestMappingVersion: 1,
                responseMappingVersion: 1, capabilities: { operations: [TASK_TYPE], qualityTiers: ['1k'], adapterVersion: '1' } },
        }],
    };
}

function approvedRoute() {
    const resolver = createModelRouteResolver({ catalog: {
        async getLogicalModel(id) { return id === MODEL_ID ? approvedEntry() : null; },
    } });
    return resolver.resolve({ taskType: TASK_TYPE, payload: { logicalModelId: MODEL_ID, outputCount: 1, qualityTier: '1k' } });
}

function matchesRoute(route, approved) {
    return route?.logicalModelPk === approved.logicalModelPk
        && route.routeSnapshotVersion === approved.routeSnapshotVersion
        && route.routeSnapshotHash === approved.routeSnapshotHash
        && stableStringify(route.routeSnapshot) === stableStringify(approved.routeSnapshot);
}

async function assertTrustedImageRoute(route) {
    if (!matchesRoute(route, await approvedRoute())) throw new TaskApiError('LOCAL_TRUSTED_IMAGE_ROUTE_MISMATCH', 503);
}

async function createTrustedImageExecution(provider) {
    const expected = await approvedRoute();
    const approvedRoutes = Object.freeze([Object.freeze({
        model_pk: expected.logicalModelPk, snapshot_version: expected.routeSnapshotVersion,
        snapshot_hash: expected.routeSnapshotHash, snapshot: expected.routeSnapshot,
    })]);
    return Object.freeze({ taskType: TASK_TYPE, approvedRoutes, providerSelector: Object.freeze({
        async select(task) {
            if (!matchesPayload(task.task_type, task.payload) || !matchesRoute({
                logicalModelPk: task.logical_model_pk, routeSnapshotVersion: task.route_snapshot_version,
                routeSnapshotHash: task.route_snapshot_hash, routeSnapshot: task.route_snapshot,
            }, expected)) throw new Error('WORKER_ROUTE_REJECTED');
            return provider;
        },
    }) });
}

async function seedTrustedImageCatalog(client) {
    const model = approvedEntry();
    const [binding] = model.bindings;
    const { providerInstance: instance, providerModel } = binding;
    await client.query('BEGIN');
    try {
        await client.query(`INSERT INTO logical_models (id, logical_model_id, display_name, provider_display_name,
            media_type, supported_operations, enabled, catalog_version, description)
            VALUES ($1,$2,$3,'Synthetic',$4,$5::jsonb,true,$6,$7)`, [model.id, MODEL_ID, 'Local Trusted Image (Synthetic)',
            model.mediaType, JSON.stringify(model.supportedOperations), model.catalogVersion,
            'Local test only: returns a fixed PNG, not a generated image.']);
        await client.query(`INSERT INTO provider_instances (id, slug, display_name, adapter_type, base_url,
            credential_version, config_version, enabled) VALUES ($1,$2,'Local Synthetic',$3,'https://synthetic.invalid/v1',$4,$5,true)`,
        [instance.id, MODEL_ID, instance.adapterType, instance.credentialVersion, instance.configVersion]);
        await client.query(`INSERT INTO provider_models (id, provider_instance_id, upstream_model_name, media_type,
            operation_profile, capabilities, request_mapping_version, response_mapping_version, validation_state, enabled)
            VALUES ($1,$2,$3,$4,$5,$6::jsonb,$7,$8,'verified',true)`, [providerModel.id, instance.id,
            providerModel.upstreamModelName, providerModel.mediaType, providerModel.operationProfile,
            JSON.stringify(providerModel.capabilities), providerModel.requestMappingVersion, providerModel.responseMappingVersion]);
        await client.query(`INSERT INTO model_provider_bindings (id, logical_model_pk, provider_model_id, priority,
            is_primary, enabled, binding_version) VALUES ($1,$2,$3,1,true,true,$4)`,
        [binding.id, model.id, providerModel.id, binding.bindingVersion]);
        await client.query('COMMIT');
    } catch (error) {
        await client.query('ROLLBACK');
        throw error;
    }
}

module.exports = { FLAG, READY_HEADER, MODEL_ID, approvedEntry, approvedRoute, assertTrustedImageTarget,
    trustedImageLaunch, hasTrustedImageAccess, publicModel, assertTrustedImageSubmission, assertTrustedImageRoute,
    createTrustedImageExecution, seedTrustedImageCatalog };
