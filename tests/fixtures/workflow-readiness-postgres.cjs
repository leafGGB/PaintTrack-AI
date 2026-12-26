'use strict';

const assert = require('node:assert/strict');
const { randomUUID } = require('node:crypto');
const { workflowReadinessOwnerRole } = require('../../lib/server/db/migrate');
const { sha256CanonicalJson, sha256Utf8 } = require('../../lib/server/jsonCanonicalization');

const FIXTURE_NAME = 'workflow-readiness-postgres';
const CAPABILITY = {
    taskType: 'image.generate',
    mediaType: 'image',
    operation: 'image.generate',
    qualityTiers: ['1k'],
    outputCount: 1,
    inputAssets: [],
};
const PROBE = { status: 'ready', probeVersion: 1, checkedAtSource: 'postgresql.clock_timestamp' };
const FUNCTIONS = {
    register: 'public.workflow_worker_readiness_register(text,text,text,uuid,text,integer,text,jsonb,uuid,integer,integer,uuid,uuid,integer,text,text,text,text,jsonb,jsonb,jsonb,integer,integer)',
    mark_ready: 'public.workflow_worker_readiness_mark_ready(uuid)',
    heartbeat: 'public.workflow_worker_readiness_heartbeat(uuid)',
    begin_draining: 'public.workflow_worker_readiness_begin_draining(uuid,timestamp with time zone)',
    stop: 'public.workflow_worker_readiness_stop(uuid,text)',
    revoke: 'public.workflow_worker_readiness_revoke(uuid,text)',
    fail: 'public.workflow_worker_readiness_fail(uuid,text)',
    admit: 'public.workflow_worker_readiness_admit(text,uuid,integer,text,jsonb,jsonb)',
    claim_gate: 'public.workflow_worker_readiness_claim_gate(uuid,uuid,text,uuid,integer,text,jsonb,jsonb)',
    expire_stale: 'public.workflow_worker_readiness_expire_stale(integer)',
};
const WORKER_FUNCTIONS = ['register', 'mark_ready', 'heartbeat', 'begin_draining', 'stop', 'fail', 'claim_gate'];
const ROLE_EXPECTED = {
    runtime: new Set(['admit']),
    worker: new Set(WORKER_FUNCTIONS),
    cleanup: new Set(['expire_stale']),
    migration: new Set(),
};
const TASK_COLUMNS = ['id', 'task_type', 'payload', 'logical_model_pk', 'route_snapshot', 'route_snapshot_version', 'route_snapshot_hash'];

async function assertTarget(client, database, role) {
    const { rows: [identity] } = await client.query(`SELECT current_database() AS db, current_user AS role,
        inet_server_port() AS port, inet_server_addr() IN ('127.0.0.1'::inet, '::1'::inet) AS loopback`);
    assert.equal(identity.db, database);
    assert.equal(identity.port, 5433);
    assert.equal(identity.loopback, true);
    if (role) assert.equal(identity.role, role);
    return identity.role;
}

function makeRoute(model) {
    return {
        snapshotVersion: 1,
        logicalModelId: model.logicalModelId,
        logicalModelVersion: 1,
        providerInstanceId: model.providerInstanceId,
        providerConfigVersion: 1,
        credentialRefVersion: 1,
        providerModelId: model.providerModelId,
        upstreamModelName: model.logicalModelId,
        adapterType: 'mock',
        adapterVersion: '1',
        operationProfile: 'image.generate',
        bindingId: model.bindingId,
        bindingVersion: 1,
        requestMappingVersion: 1,
        responseMappingVersion: 1,
        capabilitySnapshot: { operation: 'image.generate', mediaType: 'image' },
    };
}

async function seedModel(admin) {
    const model = {
        pk: randomUUID(),
        logicalModelId: `readiness-fixture-${randomUUID()}`,
        providerInstanceId: randomUUID(),
        providerModelId: randomUUID(),
        bindingId: randomUUID(),
    };
    await admin.query(`INSERT INTO public.provider_instances
        (id,slug,display_name,adapter_type,base_url,credential_ref,enabled,config_version,credential_version)
        VALUES ($1,$2,'Readiness fixture','mock','https://readiness.invalid/v1','fixture-reference-only',true,1,1)`,
    [model.providerInstanceId, model.logicalModelId]);
    await admin.query(`INSERT INTO public.provider_models
        (id,provider_instance_id,upstream_model_name,media_type,operation_profile,capabilities,parameter_mapping,
         request_mapping_version,response_mapping_version,validation_state,enabled)
        VALUES ($1,$2,$3,'image','image.generate',$4::jsonb,'{}',1,1,'verified',true)`,
    [model.providerModelId, model.providerInstanceId, model.logicalModelId,
        JSON.stringify({ operations: ['image.generate'], qualityTiers: ['1k'], adapterVersion: '1' })]);
    await admin.query(`INSERT INTO public.logical_models
        (id,logical_model_id,display_name,media_type,supported_operations,enabled,catalog_version)
        VALUES ($1,$2,'Readiness fixture','image','["image.generate"]',true,1)`, [model.pk, model.logicalModelId]);
    await admin.query(`INSERT INTO public.model_provider_bindings
        (id,logical_model_pk,provider_model_id,priority,is_primary,enabled,binding_version)
        VALUES ($1,$2,$3,1,true,true,1)`, [model.bindingId, model.pk, model.providerModelId]);
    model.route = makeRoute(model);
    model.routeHash = sha256CanonicalJson(model.route);
    return model;
}

function register(pool, model, workerId, overrides = {}) {
    const route = overrides.route || model.route;
    return pool.query(`SELECT public.workflow_worker_readiness_register(
        $1::text,$2::text,$3::text,$4::uuid,$5::text,$6::integer,$7::text,$8::jsonb,
        $9::uuid,$10::integer,$11::integer,$12::uuid,$13::uuid,$14::integer,
        $15::text,$16::text,$17::text,$18::text,$19::jsonb,$20::jsonb,$21::jsonb,$22::integer,$23::integer
    ) AS readiness_id`, [
        workerId, 'fixture-v1', 'image.generate', model.pk, model.logicalModelId, model.route.snapshotVersion,
        sha256CanonicalJson(route), JSON.stringify(route), model.route.providerInstanceId, model.route.providerConfigVersion,
        model.route.credentialRefVersion, model.route.providerModelId, model.route.bindingId, model.route.bindingVersion,
        model.route.adapterType, model.route.adapterVersion, model.route.upstreamModelName, model.route.operationProfile,
        JSON.stringify(CAPABILITY), JSON.stringify(overrides.databaseProbe || PROBE),
        JSON.stringify(overrides.objectStoreProbe || PROBE), 10000, overrides.fixtureTtlSeconds ?? 30,
    ]);
}

async function scalar(pool, query, values) {
    return (await pool.query(query, values)).rows[0].value;
}

async function markReady(worker, readinessId) {
    return scalar(worker, 'SELECT public.workflow_worker_readiness_mark_ready($1::uuid) AS value', [readinessId]);
}

async function admit(runtime, model, options = {}) {
    const route = options.route || model.route;
    return scalar(runtime, `SELECT public.workflow_worker_readiness_admit(
        $1::text,$2::uuid,$3::integer,$4::text,$5::jsonb,$6::jsonb
    ) AS value`, [
        'image.generate', model.pk, options.routeVersion ?? 1,
        options.routeHash ?? sha256CanonicalJson(route), JSON.stringify(route), JSON.stringify(options.capability || CAPABILITY),
    ]);
}

async function createTask(admin, model, payload = {
    logicalModelId: model.logicalModelId,
    prompt: 'Synthetic readiness fixture prompt',
    aspectRatio: '1:1',
    qualityTier: '1k',
    size: '1024x1024',
    outputCount: 1,
    _workflow: {},
}) {
    const id = randomUUID();
    await admin.query(`INSERT INTO public.generation_tasks
        (id,task_type,payload,owner_id,idempotency_key,request_fingerprint,logical_model_pk,
         route_snapshot,route_snapshot_version,route_snapshot_hash)
        VALUES ($1,'image.generate',$2::jsonb,$3,$4,$5,$6,$7::jsonb,1,$8)`, [
        id, JSON.stringify(payload), randomUUID(), `readiness:${id}`,
        sha256Utf8(id), model.pk, JSON.stringify(model.route), model.routeHash,
    ]);
    return id;
}

async function claim(worker, readinessId, taskId, model, options = {}) {
    return scalar(worker, `SELECT public.workflow_worker_readiness_claim_gate(
        $1::uuid,$2::uuid,$3::text,$4::uuid,$5::integer,$6::text,$7::jsonb,$8::jsonb
    ) AS value`, [
        readinessId, taskId, 'image.generate', model.pk, options.routeVersion ?? 1,
        options.routeHash ?? model.routeHash, JSON.stringify(options.route || model.route),
        JSON.stringify(options.capability || CAPABILITY),
    ]);
}

async function asOwner(admin, owner, action) {
    await admin.query('BEGIN');
    try {
        await admin.query(`SET LOCAL ROLE "${owner.replaceAll('"', '""')}"`);
        const result = await action();
        await admin.query('COMMIT');
        return result;
    } catch (error) {
        await admin.query('ROLLBACK');
        throw error;
    }
}

async function assertNoDirectTableAccess(pool) {
    for (const statement of [
        'SELECT id FROM public.workflow_worker_readiness WHERE false',
        'INSERT INTO public.workflow_worker_readiness DEFAULT VALUES',
        'UPDATE public.workflow_worker_readiness SET state=state WHERE false',
    ]) {
        await assert.rejects(pool.query(statement), { code: '42501' }, statement);
    }
}

async function assertFunctionMatrix(admin, roles, expected) {
    for (const [roleName, role] of Object.entries(roles)) {
        for (const [functionName, signature] of Object.entries(FUNCTIONS)) {
            const { rows: [result] } = await admin.query(
                "SELECT has_function_privilege($1,$2,'EXECUTE') AS allowed", [role, signature]);
            assert.equal(result.allowed, expected[roleName].has(functionName), `${roleName}: ${functionName}`);
        }
    }
}

async function checkInstalledAcl(admin, pools, names, record) {
    const owner = workflowReadinessOwnerRole(names.database);
    const { rows: [table] } = await admin.query(`SELECT pg_get_userbyid(c.relowner) AS owner,
        EXISTS (SELECT 1 FROM aclexplode(coalesce(c.relacl,acldefault('r',c.relowner))) a
                WHERE a.grantee=0) AS public_access
        FROM pg_class c WHERE c.oid='public.workflow_worker_readiness'::regclass`);
    assert.deepEqual(table, { owner, public_access: false });
    const { rows: [role] } = await admin.query(`SELECT r.rolcanlogin,r.rolsuper,r.rolinherit,r.rolcreatedb,r.rolcreaterole,
        r.rolreplication,r.rolbypassrls,has_schema_privilege($1,'public','CREATE') AS schema_create,
        EXISTS (SELECT 1 FROM pg_auth_members m WHERE r.oid IN (m.roleid,m.member)) AS has_membership
        FROM pg_roles r WHERE r.rolname=$1`, [owner]);
    assert.deepEqual(role, { rolcanlogin: false, rolsuper: false, rolinherit: false, rolcreatedb: false,
        rolcreaterole: false, rolreplication: false, rolbypassrls: false, schema_create: false, has_membership: false });
    const { rows: [functionState] } = await admin.query(`SELECT count(*)::int AS count,
        bool_and(p.prosecdef) AS all_security_definer,
        bool_and(p.proconfig=ARRAY['search_path=pg_catalog']) AS all_fixed_search_path,
        bool_and(p.proowner=(SELECT oid FROM pg_roles WHERE rolname=$1)) AS all_owner_match,
        bool_and(NOT EXISTS (SELECT 1 FROM aclexplode(coalesce(p.proacl,acldefault('f',p.proowner))) a
                             WHERE a.grantee=0 AND a.privilege_type='EXECUTE')) AS no_public_execute
        FROM pg_proc p JOIN pg_namespace n ON n.oid=p.pronamespace
        WHERE n.nspname='public' AND p.proname LIKE 'workflow_worker_readiness_%'`, [owner]);
    assert.deepEqual(functionState, { count: 10, all_security_definer: true, all_fixed_search_path: true,
        all_owner_match: true, no_public_execute: true });
    const { rows: [taskGrant] } = await admin.query(`SELECT array_agg(a.attname::text ORDER BY a.attname COLLATE "C") AS columns
        FROM pg_attribute a WHERE a.attrelid='public.generation_tasks'::regclass AND a.attnum>0 AND NOT a.attisdropped
          AND has_column_privilege($1,a.attrelid,a.attnum,'SELECT')`, [owner]);
    assert.deepEqual(taskGrant.columns, [...TASK_COLUMNS].sort());
    const { rows: [schema] } = await admin.query(`SELECT
        (SELECT count(*)::int FROM pg_constraint WHERE conrelid='public.workflow_worker_readiness'::regclass AND contype='f') AS foreign_keys,
        (SELECT count(*)::int FROM pg_indexes WHERE schemaname='public' AND tablename='workflow_worker_readiness'
          AND indexname IN ('workflow_worker_readiness_active_worker_unique','workflow_worker_readiness_state_lease_idx',
                            'workflow_worker_readiness_route_match_idx','workflow_worker_readiness_history_idx')) AS indexes`);
    assert.deepEqual(schema, { foreign_keys: 4, indexes: 4 });
    await assertFunctionMatrix(admin, {
        runtime: names.runtimeRole,
        worker: names.workerRole,
        cleanup: names.cleanupRole,
        migration: names.migrationRole,
    }, { runtime: new Set(), worker: new Set(), cleanup: new Set(), migration: new Set() });
    await assertNoDirectTableAccess(pools.runtime);
    await assertNoDirectTableAccess(pools.worker);
    await assertNoDirectTableAccess(pools.cleanup);
    record('workflow-readiness-owner-security-definer-and-real-acl', 'passed');
    return owner;
}

async function checkReadinessLifecycle(admin, pools, names, owner, record) {
    const model = await seedModel(admin);
    await assert.rejects(
        register(pools.worker, model, `readiness-invalid-${randomUUID()}`, { databaseProbe: { ...PROBE, status: 'failed' } }),
        { code: '22023', message: 'WORKFLOW_WORKER_READINESS_REGISTER_INVALID' });

    const workerId = `readiness-main-${randomUUID()}`;
    const readinessId = (await register(pools.worker, model, workerId)).rows[0].readiness_id;
    await assert.rejects(register(pools.worker, model, workerId),
        { code: '23505', message: 'WORKFLOW_WORKER_READINESS_ALREADY_ACTIVE' });
    const { rows: [initial] } = await admin.query(`SELECT state,heartbeat_interval_ms,lease_ttl_seconds,
        lease_expires_at>pg_catalog.clock_timestamp() AS lease_live FROM public.workflow_worker_readiness WHERE id=$1`, [readinessId]);
    assert.deepEqual(initial, { state: 'starting', heartbeat_interval_ms: 10000, lease_ttl_seconds: 30, lease_live: true });
    await assert.rejects(admit(pools.runtime, model), { code: '55000', message: 'WORKFLOW_WORKER_READINESS_UNAVAILABLE' });
    await markReady(pools.worker, readinessId);
    const heartbeat = (await pools.worker.query('SELECT * FROM public.workflow_worker_readiness_heartbeat($1::uuid)', [readinessId])).rows[0];
    assert.equal(heartbeat.state, 'ready');
    assert.ok(new Date(heartbeat.lease_expires_at).getTime() > Date.now());
    assert.equal(await admit(pools.runtime, model), readinessId);

    const taskId = await createTask(admin, model);
    assert.equal(await claim(pools.worker, readinessId, taskId, model), true);
    await assert.rejects(claim(pools.worker, readinessId, taskId, model, { routeHash: 'f'.repeat(64) }),
        { code: '55000', message: 'WORKER_READINESS_ROUTE_MISMATCH' });
    const extraPayloadTask = await createTask(admin, model, {
        logicalModelId: model.logicalModelId, prompt: 'Synthetic readiness fixture prompt', aspectRatio: '1:1',
        qualityTier: '1k', size: '1024x1024', outputCount: 1, _workflow: {}, unapprovedInputUrl: 'https://invalid.test/x',
    });
    await assert.rejects(claim(pools.worker, readinessId, extraPayloadTask, model),
        { code: '55000', message: 'WORKER_READINESS_ROUTE_MISMATCH' });
    await assert.rejects(admit(pools.runtime, model, { routeVersion: 2 }),
        { code: '55000', message: 'WORKFLOW_WORKER_READINESS_UNAVAILABLE' });
    await assert.rejects(admit(pools.runtime, model, { capability: { ...CAPABILITY, outputCount: 2 } }),
        { code: '22023', message: 'WORKFLOW_WORKER_READINESS_ADMIT_INVALID' });

    const variants = [
        { providerConfigVersion: 2 }, { credentialRefVersion: 2 }, { bindingVersion: 2 }, { adapterVersion: '2' },
    ];
    for (const patch of variants) {
        const route = { ...model.route, ...patch };
        await assert.rejects(admit(pools.runtime, model, { route }),
            { code: '55000', message: 'WORKFLOW_WORKER_READINESS_UNAVAILABLE' });
    }

    const drainDeadline = new Date(Date.now() + 5000);
    await pools.worker.query('SELECT public.workflow_worker_readiness_begin_draining($1::uuid,$2::timestamptz)',
        [readinessId, drainDeadline.toISOString()]);
    await assert.rejects(admit(pools.runtime, model), { code: '55000', message: 'WORKFLOW_WORKER_READINESS_UNAVAILABLE' });
    await assert.rejects(claim(pools.worker, readinessId, taskId, model),
        { code: '55000', message: 'WORKFLOW_WORKER_READINESS_UNAVAILABLE' });
    const drainingHeartbeat = (await pools.worker.query('SELECT * FROM public.workflow_worker_readiness_heartbeat($1::uuid)', [readinessId])).rows[0];
    assert.equal(drainingHeartbeat.state, 'draining');
    assert.ok(new Date(drainingHeartbeat.lease_expires_at).getTime() <= drainDeadline.getTime());
    await pools.worker.query('SELECT public.workflow_worker_readiness_stop($1::uuid,$2::text)', [readinessId, 'FIXTURE_STOP']);
    await assert.rejects(pools.worker.query('SELECT * FROM public.workflow_worker_readiness_heartbeat($1::uuid)', [readinessId]),
        { code: '55000', message: 'WORKFLOW_WORKER_READINESS_TERMINAL' });
    await assert.rejects(markReady(pools.worker, readinessId), { code: '55000', message: 'WORKFLOW_WORKER_READINESS_NOT_STARTING' });
    record('workflow-readiness-start-ready-heartbeat-drain-stop-and-route-gates', 'passed');
    return model;
}

async function checkRevocationAndExpiry(admin, pools, names, owner, model, record) {
    const revokedId = (await register(pools.worker, model, `readiness-revoke-${randomUUID()}`)).rows[0].readiness_id;
    await markReady(pools.worker, revokedId);
    await asOwner(admin, owner, () => admin.query(
        'SELECT public.workflow_worker_readiness_revoke($1::uuid,$2::text)', [revokedId, 'FIXTURE_REVOKE']));
    await assert.rejects(pools.worker.query('SELECT * FROM public.workflow_worker_readiness_heartbeat($1::uuid)', [revokedId]),
        { code: '55000', message: 'WORKER_READINESS_REVOKED' });
    await assert.rejects(markReady(pools.worker, revokedId), { code: '55000', message: 'WORKFLOW_WORKER_READINESS_NOT_STARTING' });
    await assert.rejects(admit(pools.runtime, model), { code: '55000', message: 'WORKFLOW_WORKER_READINESS_UNAVAILABLE' });

    const expiredId = (await register(pools.worker, model, `readiness-expire-${randomUUID()}`)).rows[0].readiness_id;
    await markReady(pools.worker, expiredId);
    await admin.query(`UPDATE public.workflow_worker_readiness SET lease_expires_at=pg_catalog.clock_timestamp()-interval '1 second'
        WHERE id=$1`, [expiredId]);
    await assert.rejects(pools.worker.query('SELECT * FROM public.workflow_worker_readiness_heartbeat($1::uuid)', [expiredId]),
        { code: '55000', message: 'WORKER_READINESS_EXPIRED' });
    await assert.rejects(admit(pools.runtime, model), { code: '55000', message: 'WORKFLOW_WORKER_READINESS_UNAVAILABLE' });
    await asOwner(admin, owner, () => admin.query('SELECT public.workflow_worker_readiness_expire_stale($1::integer)', [10]));
    const { rows: [expired] } = await admin.query('SELECT state,expired_at IS NOT NULL AS expired_at_set FROM public.workflow_worker_readiness WHERE id=$1', [expiredId]);
    assert.deepEqual(expired, { state: 'expired', expired_at_set: true });

    const failedId = (await register(pools.worker, model, `readiness-fail-${randomUUID()}`)).rows[0].readiness_id;
    await markReady(pools.worker, failedId);
    await pools.worker.query('SELECT public.workflow_worker_readiness_fail($1::uuid,$2::text)', [failedId, 'FIXTURE_PROBE_FAILED']);
    const { rows: [failed] } = await admin.query('SELECT state,failure_code,failed_at IS NOT NULL AS failed_at_set FROM public.workflow_worker_readiness WHERE id=$1', [failedId]);
    assert.deepEqual(failed, { state: 'failed', failure_code: 'FIXTURE_PROBE_FAILED', failed_at_set: true });
    await assert.rejects(pools.worker.query('SELECT * FROM public.workflow_worker_readiness_heartbeat($1::uuid)', [failedId]),
        { code: '55000', message: 'WORKFLOW_WORKER_READINESS_TERMINAL' });
    await assert.rejects(markReady(pools.worker, failedId), { code: '55000', message: 'WORKFLOW_WORKER_READINESS_NOT_STARTING' });
    await assert.rejects(admit(pools.runtime, model), { code: '55000', message: 'WORKFLOW_WORKER_READINESS_UNAVAILABLE' });
    record('workflow-readiness-revoke-expiry-failed-and-no-revival', 'passed');
}

async function checkWorkflowReadiness({ admin, runtimePool, workerPool, cleanupPool, names, record }) {
    const { database } = names;
    assert.match(database, /^pt_acceptance_[a-z0-9]+_[a-f0-9]{6}$/);
    const adminRole = await assertTarget(admin, database);
    for (const [pool, prefix, role] of [[runtimePool, 'runtime', names.runtimeRole],
        [workerPool, 'worker', names.workerRole], [cleanupPool, 'cleanup', names.cleanupRole],
        [null, 'migrate', names.migrationRole]]) {
        assert.equal(role, database.replace('pt_acceptance_', `pt_${prefix}_`));
        assert.notEqual(adminRole, role);
        if (pool) await assertTarget(pool, database, role);
    }
    const owner = await checkInstalledAcl(admin, { runtime: runtimePool, worker: workerPool, cleanup: cleanupPool }, names, record);
    const grants = [
        ...WORKER_FUNCTIONS.map(name => [names.workerRole, FUNCTIONS[name]]),
        [names.runtimeRole, FUNCTIONS.admit],
        [names.cleanupRole, FUNCTIONS.expire_stale],
    ];
    for (const [role, signature] of grants) await admin.query(`GRANT EXECUTE ON FUNCTION ${signature} TO "${role.replaceAll('"', '""')}"`);
    try {
        const expected = {
            runtime: ROLE_EXPECTED.runtime,
            worker: ROLE_EXPECTED.worker,
            cleanup: ROLE_EXPECTED.cleanup,
            migration: ROLE_EXPECTED.migration,
        };
        await assertFunctionMatrix(admin, {
            runtime: names.runtimeRole,
            worker: names.workerRole,
            cleanup: names.cleanupRole,
            migration: names.migrationRole,
        }, expected);
        const model = await checkReadinessLifecycle(admin, { runtime: runtimePool, worker: workerPool }, names, owner, record);
        await checkRevocationAndExpiry(admin, { runtime: runtimePool, worker: workerPool }, names, owner, model, record);
    } finally {
        for (const [role, signature] of grants.reverse()) {
            await admin.query(`REVOKE EXECUTE ON FUNCTION ${signature} FROM "${role.replaceAll('"', '""')}"`);
        }
    }
    await assertFunctionMatrix(admin, {
        runtime: names.runtimeRole,
        worker: names.workerRole,
        cleanup: names.cleanupRole,
        migration: names.migrationRole,
    }, { runtime: new Set(), worker: new Set(), cleanup: new Set(), migration: new Set() });
}

async function provisionReadinessForTransactionFixture({ admin, runtimePool, workerPool, cleanupPool, names, record }) {
    const pools = { runtime: runtimePool, worker: workerPool, cleanup: cleanupPool };
    await assertTarget(admin, names.database);
    const roles = { runtime: names.runtimeRole, worker: names.workerRole, cleanup: names.cleanupRole, migration: names.migrationRole };
    for (const [kind, pool] of Object.entries(pools)) await assertTarget(pool, names.database, roles[kind]);
    const owner = await checkInstalledAcl(admin, pools, names, record);
    const { grantWorkflowReadinessPermissions } = require('../../lib/server/db/runtimePermissions');
    assert.equal(await grantWorkflowReadinessPermissions(admin, {
        webRole: roles.runtime, workerRole: roles.worker, cleanupRole: roles.cleanup, ownerRole: owner, migrationRole: roles.migration,
    }), true);
    await assertFunctionMatrix(admin, roles, ROLE_EXPECTED);
    for (const pool of Object.values(pools)) await assertNoDirectTableAccess(pool);
    const { rows } = await admin.query(`SELECT count(*)::int AS memberships FROM pg_auth_members m
        JOIN pg_roles r ON r.oid IN (m.roleid,m.member) WHERE r.rolname=$1`, [owner]);
    assert.deepEqual(rows, [{ memberships: 0 }]);
    record('workflow-readiness-actual-admin-provisioning', 'passed');
}

module.exports = { FIXTURE_NAME, checkWorkflowReadiness, FUNCTIONS, register, markReady, provisionReadinessForTransactionFixture };
