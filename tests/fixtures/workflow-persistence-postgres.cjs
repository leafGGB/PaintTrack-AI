'use strict';

const assert = require('node:assert/strict');
const { randomUUID } = require('node:crypto');
const { setTimeout: delay } = require('node:timers/promises');
const { drizzle } = require('drizzle-orm/node-postgres');
const { ledgerOwnerRole, workflowOwnerRole } = require('../../lib/server/db/migrate');
const { grantChargedSubmissionPermissions, ROUTE_SNAPSHOT_COLUMNS } = require('../../lib/server/db/runtimePermissions');
const { createChargedSubmissionService } = require('../../lib/server/tasks/chargedSubmission');
const { createDbModelCatalog } = require('../../lib/server/tasks/modelCatalogDb');
const { createModelRouteResolver } = require('../../lib/server/tasks/modelRouteResolver');
const { preparePricingVersion } = require('../../lib/server/tasks/pricingQuote');
const { createBuiltinImageBasicV1, createWorkflowTemplateStore, normalizeWorkflowRequest } = require('../../lib/server/tasks/workflowTemplateV1');
const { sha256Utf8 } = require('../../lib/server/jsonCanonicalization');
const { createAssetArchive } = require('../../lib/server/assetArchive');
const { softDeleteOwnedAsset } = require('../../lib/server/authorization');
const { MemoryObjectStore } = require('../../lib/server/storage/memoryObjectStore');
const { createTaskProcessor } = require('../../lib/server/worker/taskExecutor');
const { createSnapshotProviderSelector } = require('../../lib/server/worker/snapshotProviderSelector');
const queue = require('../../lib/server/worker/taskQueue');
const { FUNCTIONS: READINESS_FUNCTIONS, register: registerReadiness, markReady, provisionReadinessForTransactionFixture } = require('./workflow-readiness-postgres.cjs');

const FIXTURE_NAME = 'workflow-persistence-postgres';
const READINESS_TRANSACTIONS_FIXTURE = 'workflow-readiness-transactions-postgres';
const TEMPLATE = createBuiltinImageBasicV1();
const PUBLIC_TEMPLATES = 'SELECT * FROM public.workflow_templates_public_read()';
const EXECUTION_TEMPLATE = 'SELECT * FROM public.workflow_template_for_execution($1,$2)';
const CREATE_RUN = 'SELECT * FROM public.workflow_run_create($1,$2,$3,$4,$5,$6,$7,$8)';
const READ_RUNS = 'SELECT * FROM public.workflow_runs_read($1,$2,$3,$4,$5)';
const ATTACH_OUTPUT = 'SELECT * FROM public.workflow_run_attach_output($1,$2,$3)';
const CHARGE_SIGNATURE = 'public.credit_charge_task_verified(uuid,uuid,uuid,jsonb,text,numeric,numeric,numeric)';
const PASSWORD_HASH_FIXTURE = `scrypt:32768:8:3:${'a'.repeat(32)}:${'b'.repeat(128)}`;
const PNG = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+aT1sAAAAASUVORK5CYII=', 'base64');

async function assertTarget(client, database, role) {
    const { rows: [identity] } = await client.query(`SELECT current_database() AS db, current_user AS role,
        inet_server_port() AS port, inet_server_addr() IN ('127.0.0.1'::inet, '::1'::inet) AS loopback`);
    assert.equal(identity.db, database);
    assert.equal(identity.port, 5433);
    assert.equal(identity.loopback, true);
    if (role) assert.equal(identity.role, role);
    return identity.role;
}

async function checkAccess(admin, clients, database, record) {
    const owner = workflowOwnerRole(database);
    const role = (await admin.query(`SELECT rolcanlogin, rolsuper, rolinherit, rolcreatedb, rolcreaterole,
        rolreplication, rolbypassrls,
        EXISTS (SELECT 1 FROM pg_auth_members m WHERE r.oid IN (m.roleid,m.member)) AS has_membership,
        has_schema_privilege(r.oid, 'public', 'CREATE') AS schema_create
        FROM pg_roles r WHERE rolname=$1`, [owner])).rows[0];
    assert.deepEqual(role, { rolcanlogin: false, rolsuper: false, rolinherit: false, rolcreatedb: false,
        rolcreaterole: false, rolreplication: false, rolbypassrls: false, has_membership: false, schema_create: false });
    const functions = [
        ['public.workflow_templates_guard_update()', null],
        ['public.workflow_templates_public_read()', 'web'],
        ['public.workflow_template_for_execution(text,integer)', 'web'],
        ['public.workflow_run_create(uuid,text,integer,uuid,text,text,text,boolean)', 'web'],
        ['public.workflow_runs_read(uuid,uuid,timestamptz,uuid,integer)', 'web'],
        ['public.workflow_run_attach_output(uuid,uuid,uuid)', 'worker'],
    ];
    for (const [signature, allowed] of functions) {
        const { rows: [fn] } = await admin.query(`SELECT pg_get_userbyid(p.proowner) AS owner, p.prosecdef AS definer,
            p.proconfig AS config, EXISTS (SELECT 1 FROM aclexplode(coalesce(p.proacl,acldefault('f',p.proowner))) acl
                WHERE acl.grantee=0 AND acl.privilege_type='EXECUTE') AS public_execute
            FROM pg_proc p WHERE p.oid=$1::regprocedure`, [signature]);
        assert.deepEqual(fn, { owner, definer: true, config: ['search_path=pg_catalog'], public_execute: false }, signature);
        for (const [name, client] of Object.entries(clients)) {
            const { rows: [{ allowed: executable }] } = await client.query(
                "SELECT has_function_privilege(current_user,$1::regprocedure,'EXECUTE') AS allowed", [signature]);
            assert.equal(executable, name === allowed, `${name}: ${signature}`);
        }
    }
    for (const [name, client] of Object.entries(clients)) {
        await client.query('BEGIN');
        try { await assert.rejects(client.query(`SET LOCAL ROLE "${owner}"`), { code: '42501' }); }
        finally { await client.query('ROLLBACK'); }
        // Database ownership is not the same as workflow-table ownership; test effective column grants too.
        if (name === 'migration') continue;
        for (const [table, column] of [['workflow_templates','template_id'], ['workflow_runs','id']]) {
            const { rows: [{ direct }] } = await client.query(`SELECT EXISTS (
                SELECT 1 FROM pg_attribute a CROSS JOIN unnest(ARRAY['SELECT','INSERT','UPDATE','REFERENCES']) p(privilege)
                 WHERE a.attrelid=$1::regclass AND a.attnum>0 AND NOT a.attisdropped
                   AND has_column_privilege(current_user,a.attrelid,a.attnum,p.privilege)
            ) OR has_table_privilege(current_user,$1::regclass,'DELETE,TRUNCATE,TRIGGER') AS direct`, [`public.${table}`]);
            assert.equal(direct, false, name);
            for (const statement of [
                `SELECT ${column} FROM public.${table} WHERE false`,
                `INSERT INTO public.${table} DEFAULT VALUES`,
                `UPDATE public.${table} SET ${column}=DEFAULT WHERE false`,
                `DELETE FROM public.${table} WHERE false`,
            ]) {
                // Roll back even an unexpected success so an ACL regression cannot leave a fixture row.
                await client.query('BEGIN');
                try { await assert.rejects(client.query(statement), { code: '42501' }); }
                finally { await client.query('ROLLBACK'); }
            }
        }
    }
    const ids = [randomUUID(), randomUUID(), randomUUID()];
    await assert.rejects(clients.web.query(ATTACH_OUTPUT, ids), { code: '42501' });
    await assert.rejects(clients.worker.query(EXECUTION_TEMPLATE, [TEMPLATE.templateId, 1]), { code: '42501' });
    await assert.rejects(clients.cleanup.query(PUBLIC_TEMPLATES), { code: '42501' });
    const { rows: [assetAccess] } = await admin.query(`SELECT has_column_privilege($1,'public.assets','metadata','SELECT') AS metadata,
        has_any_column_privilege($1,'public.assets','UPDATE') OR
        has_any_column_privilege($1,'public.generation_tasks','UPDATE') AS parent_write`, [owner]);
    assert.deepEqual(assetAccess, { metadata: true, parent_write: false });
    record('workflow-owner-and-real-acl', 'passed');
}

async function checkTemplateLifecycle(admin, web, templates, record) {
    const { templateId: id, definitionHash, publicSchema } = TEMPLATE;
    const published = await templates.listPublished();
    assert.equal(published.length, 1);
    assert.equal(published[0].templateId, id);
    assert.equal(published[0].templateVersion, 1);
    assert.equal(published[0].definitionHash, definitionHash);
    assert.deepEqual(published[0].publicSchema, publicSchema);
    assert.equal(Object.hasOwn((await web.query(PUBLIC_TEMPLATES)).rows[0], 'definition'), false);
    assert.deepEqual(await templates.getForExecution(id, 1), TEMPLATE);
    await assert.rejects(admin.query(`UPDATE public.workflow_templates SET definition='{}' WHERE template_id=$1`, [id]),
        { code: '23514', message: 'WORKFLOW_TEMPLATE_VERSION_IMMUTABLE' });
    await assert.rejects(admin.query('DELETE FROM public.workflow_templates WHERE template_id=$1', [id]),
        { code: '23514', message: 'WORKFLOW_TEMPLATE_DELETE_FORBIDDEN' });
    // A synthetic version only tests SQL lifecycle, not V1 server execution support.
    await admin.query(`INSERT INTO public.workflow_templates(template_id,template_version,contract_version,display_name,
        public_schema,definition,definition_hash,catalog_policy_version,pricing_policy_version,status)
        SELECT template_id,2,contract_version,display_name,public_schema,definition,definition_hash,
               catalog_policy_version,pricing_policy_version,'draft'
          FROM public.workflow_templates WHERE template_id=$1 AND template_version=1`, [id]);
    assert.equal((await web.query(EXECUTION_TEMPLATE, [id, 2])).rowCount, 0);
    assert.equal((await templates.listPublished()).length, 1);
    await assert.rejects(admin.query(`UPDATE public.workflow_templates SET status='published' WHERE template_id=$1 AND template_version=2`, [id]),
        { code: '23514', message: 'WORKFLOW_TEMPLATE_VERSION_IMMUTABLE' });
    await admin.query(`UPDATE public.workflow_templates SET status='published',published_at=clock_timestamp()
        WHERE template_id=$1 AND template_version=2`, [id]);
    assert.equal((await web.query(EXECUTION_TEMPLATE, [id, 2])).rowCount, 1);
    await admin.query(`UPDATE public.workflow_templates SET status='disabled',disabled_at=clock_timestamp()
        WHERE template_id=$1 AND template_version=2`, [id]);
    assert.equal((await web.query(EXECUTION_TEMPLATE, [id, 2])).rowCount, 0);
    assert.equal((await templates.listPublished()).length, 1);
    record('workflow-template-projection-and-lifecycle', 'passed');
}

async function seedModel(admin) {
    const pk = randomUUID(), instance = randomUUID(), upstream = randomUUID();
    const logicalModelId = `workflow-fixture-${pk}`;
    await admin.query(`INSERT INTO public.provider_instances(id,slug,display_name,adapter_type,base_url,credential_ref,enabled,config_version,credential_version)
        VALUES ($1,$2,'Workflow fixture','mock','https://workflow.invalid/v1','fixture-only',true,1,1)`, [instance, logicalModelId]);
    await admin.query(`INSERT INTO public.provider_models(id,provider_instance_id,upstream_model_name,media_type,operation_profile,
        capabilities,parameter_mapping,request_mapping_version,response_mapping_version,validation_state,enabled)
        VALUES ($1,$2,$3,'image','image.generate',$4::jsonb,'{}',1,1,'verified',true)`,
    [upstream, instance, logicalModelId, JSON.stringify({ operations: ['image.generate'], qualityTiers: ['1k'], adapterVersion: '1' })]);
    await admin.query(`INSERT INTO public.logical_models(id,logical_model_id,display_name,media_type,supported_operations,enabled,catalog_version)
        VALUES ($1,$2,'Workflow fixture','image','["image.generate"]',true,1)`, [pk, logicalModelId]);
    await admin.query(`INSERT INTO public.model_provider_bindings(logical_model_pk,provider_model_id,priority,is_primary,enabled,binding_version)
        VALUES ($1,$2,1,true,true,1)`, [pk, upstream]);
    return { pk, logicalModelId };
}

async function seedPrice(admin, model, pricingVersion, unitPriceTenths, immediate) {
    const config = { modelId: model.logicalModelId, modelVersion: 1, pricingVersion, enabled: true,
        currencyUnit: 'credit_tenths', roundingMode: 'ceil_to_atom', precisionVersion: 'integer_rational_ms_v1',
        roundingModeVersion: 'ceil_to_atom_v1', maxOutputCount: 1,
        ...(immediate ? { templateType: 'image_unit_quantity', unitPriceTenths }
            : { templateType: 'image_resolution_quantity', quantityMode: 'per_unit',
                resolutions: [{ resolutionKey: '1024x1024', enabled: true, unitPriceTenths }] }),
    };
    const { configHash } = preparePricingVersion({ config, publishedAtUs: null, effectiveFromUs: '0', revokedAtUs: null, cancelledAtUs: null });
    if (immediate) {
        await admin.query('SELECT * FROM public.pricing_publish_immediate($1,$2::jsonb,$3,$4::jsonb)',
            [model.pk, JSON.stringify(config), configHash, JSON.stringify({ reason: FIXTURE_NAME, cancelScheduledVersions: [] })]);
    } else {
        // 历史价格仍走真实 scheduled 发布门禁：不能把已过期的 0 时间戳直接
        // INSERT 进 pricing_versions，否则 pricing_versions_guard 会按设计拒绝。
        // 预约到数秒后的整秒边界，再等 PostgreSQL 时钟进入生效点，保留真实价格时间轴。
        const scheduled = (await admin.query(`INSERT INTO public.pricing_versions
            (logical_model_pk,pricing_version,config,config_hash,effective_from_us,published_at_us)
            SELECT $1,$2,$3::jsonb,$4,(floor(extract(epoch FROM clock_timestamp())) + 3) * 1000000,0
            RETURNING effective_from_us`, [model.pk, pricingVersion, JSON.stringify(config), configHash])).rows[0];
        await admin.query(`SELECT pg_sleep(greatest(0,
            $1::numeric / 1000000 - extract(epoch FROM clock_timestamp()) + 0.02)::double precision)`,
        [scheduled.effective_from_us]);
    }
}

async function seedUser(admin, balance) {
    const id = randomUUID();
    await admin.query('INSERT INTO public.users(id,email,password_hash) VALUES ($1,$2,$3)',
        [id, `workflow-${id}@example.test`, PASSWORD_HASH_FIXTURE]);
    if (balance !== undefined) await admin.query('INSERT INTO public.credit_accounts(user_id,available_tenths,reserved_tenths) VALUES ($1,$2,0)', [id, balance]);
    return id;
}

function totals(admin, user) {
    return admin.query(`SELECT
        (SELECT count(*)::int FROM public.generation_tasks WHERE owner_id=$1) AS tasks,
        (SELECT count(*)::int FROM public.workflow_runs WHERE owner_id=$1) AS runs,
        (SELECT count(*)::int FROM public.pricing_quotes WHERE owner_id=$1) AS quotes,
        (SELECT count(*)::int FROM public.credit_reservations WHERE user_id=$1) AS reservations,
        (SELECT count(*)::int FROM public.credit_ledger_events WHERE user_id=$1) AS events,
        (SELECT available_tenths::text FROM public.credit_accounts WHERE user_id=$1) AS available,
        (SELECT reserved_tenths::text FROM public.credit_accounts WHERE user_id=$1) AS reserved`, [user]).then(r => r.rows[0]);
}

function wrapPool(pool, beforeQuery) {
    return {
        query: (...args) => pool.query(...args),
        async connect() {
            const client = await pool.connect();
            return {
                async query(sql, args) {
                    await beforeQuery(client, sql, args);
                    return client.query(sql, args);
                },
                release: (...args) => client.release(...args),
            };
        },
    };
}

// Gates are released on assertion failure as well; fixture never leaves a paused transaction behind.
async function beforeCommit(pool, start, inspect, matches = () => true) {
    const entered = Promise.withResolvers(), resume = Promise.withResolvers();
    const execution = start(wrapPool(pool, async (client, sql) => {
        if (sql === 'COMMIT' && matches(client)) {
            entered.resolve(client.processID);
            await resume.promise;
        }
    }));
    let timer;
    try {
        const pid = await Promise.race([entered.promise,
            execution.then(() => assert.fail('fixture did not reach COMMIT gate')),
            new Promise((_, reject) => { timer = setTimeout(() => reject(new Error('workflow COMMIT gate timed out')), 5000); })]);
        await inspect(pid);
    } finally {
        clearTimeout(timer);
        resume.resolve();
        await Promise.allSettled([execution]);
    }
    return execution;
}

async function concurrentSubmit(admin, web, serviceFor, request, competitor) {
    let waiting;
    try {
        const first = await beforeCommit(web, pool => serviceFor(pool).submitWorkflow(request), async blocker => {
            let pid;
            const secondPool = wrapPool(web, async (client, sql) => {
                if (sql.includes('625')) pid = client.processID;
            });
            waiting = Promise.allSettled([serviceFor(secondPool).submitWorkflow(competitor)]);
            const deadline = Date.now() + 3000;
            while (Date.now() < deadline) {
                if (pid && (await admin.query(`SELECT EXISTS (SELECT 1 FROM pg_stat_activity WHERE pid=$1
                    AND datname=current_database() AND wait_event_type='Lock' AND wait_event='advisory'
                    AND $2::int=ANY(pg_blocking_pids(pid))) AS blocked`, [pid, blocker])).rows[0].blocked) return;
                await delay(20);
            }
            assert.fail('second submission must wait on the first owner/key lock');
        });
        return [first, (await waiting)[0]];
    } finally {
        if (waiting) await waiting;
    }
}

async function checkSubmission(admin, web, templates, record, model) {
    await seedPrice(admin, model, 'workflow-historical', '7', false);
    const [owner, other, empty] = await Promise.all([seedUser(admin, 40), seedUser(admin), seedUser(admin)]);
    const serviceFor = pool => createChargedSubmissionService({ pool,
        routeResolver: createModelRouteResolver({ catalog: createDbModelCatalog({ pool }) }), workflowTemplateStore: templates });
    const service = serviceFor(web);
    const request = (ownerId, idempotencyKey, prompt = 'Synthetic workflow fixture') => ({ ownerId, idempotencyKey,
        templateId: TEMPLATE.templateId, templateVersion: 1, inputs: { prompt }, selection: { logicalModelId: model.logicalModelId } });
    const same = request(owner, 'workflow:concurrent:same');
    const [historical, replay] = await concurrentSubmit(admin, web, serviceFor, same, same);
    assert.equal(historical.replayed, false);
    assert.equal(replay.status, 'fulfilled');
    assert.deepEqual(replay.value, { ...historical, replayed: true });
    assert.deepEqual(await totals(admin, owner), { tasks: 1, runs: 1, quotes: 1, reservations: 1, events: 1, available: '33', reserved: '7' });
    const { rows: [persisted] } = await admin.query(`SELECT t.payload->'_workflow' AS marker,
        t.request_fingerprint, t.route_snapshot, r.id AS run_id, r.template_version, r.definition_hash,
        q.id AS quote_id, q.idempotency_key, q.request_fingerprint AS quote_fingerprint, v.pricing_version,
        q.credit_tenths::text AS amount
        FROM public.generation_tasks t JOIN public.workflow_runs r ON r.task_id=t.id AND r.owner_id=t.owner_id
        JOIN public.pricing_quotes q ON q.task_id=t.id AND q.owner_id=t.owner_id
        JOIN public.pricing_versions v ON v.id=q.pricing_version_id WHERE t.id=$1`, [historical.task.id]);
    const { requestFingerprint } = normalizeWorkflowRequest(same);
    assert.deepEqual(persisted.marker, { ownerId: owner, templateId: TEMPLATE.templateId, templateVersion: 1,
        definitionHash: TEMPLATE.definitionHash, requestFingerprint, idempotencyKeyHash: sha256Utf8(same.idempotencyKey) });
    assert.equal(persisted.request_fingerprint, requestFingerprint);
    assert.equal(persisted.route_snapshot.logicalModelId, model.logicalModelId);
    assert.equal(persisted.run_id, historical.workflow.runId);
    assert.equal(persisted.template_version, 1);
    assert.equal(persisted.definition_hash, TEMPLATE.definitionHash);
    assert.equal(persisted.quote_id, historical.credit.quoteId);
    assert.equal(persisted.quote_fingerprint, requestFingerprint);
    assert.equal(persisted.idempotency_key, same.idempotencyKey);
    assert.equal(persisted.pricing_version, 'workflow-historical');
    assert.equal(persisted.amount, '7');
    assert.equal(historical.credit.reserved, true);
    const firstTotals = await totals(admin, owner);
    record('workflow-historical-price-and-concurrent-replay', 'passed');

    await seedPrice(admin, model, 'workflow-current', '11', true);
    assert.deepEqual((await service.submitWorkflow(same)).credit, historical.credit);
    assert.deepEqual(await totals(admin, owner), firstTotals);
    const conflict = request(owner, 'workflow:concurrent:conflict');
    const [current, conflicting] = await concurrentSubmit(admin, web, serviceFor, conflict, { ...conflict, inputs: { prompt: 'Different fixture prompt' } });
    assert.equal(conflicting.status, 'rejected');
    assert.equal(conflicting.reason.code, 'IDEMPOTENCY_KEY_REUSED');
    assert.equal(current.credit.tenths, '11');
    assert.deepEqual(await totals(admin, owner), { tasks: 2, runs: 2, quotes: 2, reservations: 2, events: 2, available: '22', reserved: '18' });

    const noAccount = request(empty, 'workflow:no-account');
    const emptyBefore = await totals(admin, empty);
    await assert.rejects(service.submitWorkflow(noAccount), { code: 'CREDIT_ACCOUNT_NOT_FOUND' });
    assert.deepEqual(await totals(admin, empty), emptyBefore);
    const beforeRollback = await totals(admin, owner);
    // Stop exactly before sending the commit, after task, verified charge and run have all executed on PostgreSQL.
    const injectedFailure = new Error('workflow fixture pre-commit rollback');
    await assert.rejects(serviceFor(wrapPool(web, async (_, sql) => {
        if (sql === 'COMMIT') throw injectedFailure;
    })).submitWorkflow(request(owner, 'workflow:rollback')), error => error === injectedFailure);
    assert.deepEqual(await totals(admin, owner), beforeRollback);
    record('workflow-immediate-positive-conflict-and-transaction-rollback', 'passed');

    await seedPrice(admin, model, 'workflow-free', '0', true);
    const free = await service.submitWorkflow({ ...same, ownerId: other });
    assert.equal(free.credit.tenths, '0');
    assert.equal(free.credit.reserved, false);
    assert.notEqual(free.task.id, historical.task.id);
    assert.deepEqual(await totals(admin, other), { tasks: 1, runs: 1, quotes: 1, reservations: 0, events: 0, available: null, reserved: null });
    for (const [user, run, count] of [[owner, historical, 1], [other, historical, 0], [owner, free, 0]]) {
        const projection = await web.query(READ_RUNS, [user, run.workflow.runId, null, null, 1]);
        assert.equal(projection.rowCount, count);
        if (count) assert.equal(projection.rows[0].task_id, run.task.id);
    }
    await assert.rejects(web.query(CREATE_RUN, [empty, TEMPLATE.templateId, 1, historical.task.id, same.idempotencyKey,
        sha256Utf8(same.idempotencyKey), requestFingerprint, false]), { code: 'P0002', message: 'WORKFLOW_TASK_NOT_FOUND' });
    await assert.rejects(admin.query('UPDATE public.workflow_runs SET owner_id=$2 WHERE id=$1', [historical.workflow.runId, empty]),
        { code: '23503', constraint: 'workflow_runs_task_owner_fk' });
    record('workflow-zero-price-owner-scope-and-task-fk', 'passed');
    return { service, request, same, historical, current, free, owner, other, model };
}

async function checkWorker(admin, web, worker, record, { historical, current, free, owner, other }, readiness) {
    const { workerId, readinessId, readinessRouteHash } = readiness;
    const objectStore = new MemoryObjectStore();
    const archive = createAssetArchive({ pool: worker, objectStore });
    const results = new Map();
    let mode = 'sync', calls = 0, polls = 0;
    const provider = {
        name: 'mock-provider',
        async submit({ input }) {
            calls += 1;
            assert.equal(Object.hasOwn(input, '_workflow'), false);
            const providerJobId = `workflow-${randomUUID()}`;
            const result = { mediaType: 'image', mimeType: 'image/png', bytes: PNG };
            results.set(providerJobId, result);
            return mode === 'sync' ? { kind: 'completed', providerJobId, result } : { kind: 'accepted', providerJobId };
        },
        async query({ providerJobId }) {
            polls += 1;
            assert.ok(results.has(providerJobId));
            return { state: 'succeeded', result: results.get(providerJobId) };
        },
    };
    const state = async id => (await admin.query(`SELECT t.status,t.result,r.output_asset_id,p.status AS call_status
        FROM public.generation_tasks t JOIN public.workflow_runs r ON r.task_id=t.id
        JOIN public.provider_calls p ON p.task_id=t.id WHERE t.id=$1`, [id])).rows[0];
    const asset = async id => (await admin.query('SELECT owner_id,status,metadata,storage_key FROM public.assets WHERE id=$1', [id])).rows[0];
    async function claim(run) {
        const { rows: [route] } = await admin.query(`SELECT owner_id,logical_model_pk AS model_pk,route_snapshot AS snapshot,
            route_snapshot_version AS snapshot_version,route_snapshot_hash AS snapshot_hash FROM public.generation_tasks WHERE id=$1`, [run.task.id]);
        assert.equal(route.snapshot_hash, readinessRouteHash);
        const task = await queue.claimNextTask(worker, { workerId, taskId: run.task.id, taskType: 'image.generate',
            approvedRoutes: [route], readinessId, readinessRouteHash });
        assert.equal(task?.id, run.task.id);
        return task;
    }
    const execute = (pool, task, assetArchive) => createTaskProcessor({ pool, provider, workerId, assetArchive,
        providerSelector: createSnapshotProviderSelector({ provider }), requireTrustedRoute: true,
        poll: { minDelayMs: 1, maxDelayMs: 5 }, sleep: async () => {} })(task, {});
    const firstTask = await claim(historical);
    await assert.rejects(queue.completeTask(worker, { taskId: firstTask.id, leaseToken: firstTask.lease_token, result: {} }), { code: 'LEASE_LOST' });
    let firstArchive;
    const first = await beforeCommit(worker, pool => execute(pool, firstTask, {
        ...archive,
        async archive(input) {
            const result = await archive.archive(input);
            firstArchive = result;
            return result;
        },
    }), async () => {
        assert.ok(firstArchive);
        assert.deepEqual(await state(firstTask.id), { status: 'running', result: null, output_asset_id: null, call_status: 'accepted' });
        assert.equal(await asset(firstArchive.assetId), undefined);
        await assert.rejects(softDeleteOwnedAsset(drizzle(web), { id: owner, role: 'user' }, firstArchive.assetId), { code: 'NOT_FOUND' });
    }, () => firstArchive !== undefined);
    assert.equal(first.finalized, true);
    assert.equal(first.result.assetId, firstArchive.assetId);
    assert.deepEqual(await state(firstTask.id), { status: 'succeeded', result: first.result, output_asset_id: first.result.assetId, call_status: 'succeeded' });
    const archived = await asset(first.result.assetId);
    assert.equal(archived.owner_id, owner);
    assert.equal(archived.status, 'ready');
    assert.deepEqual(archived.metadata, { source: 'provider', provider: provider.name, taskId: firstTask.id });
    assert.deepEqual((await objectStore.getObject({ key: archived.storage_key })).body, PNG);
    await assert.rejects(worker.query(ATTACH_OUTPUT, [other, firstTask.id, first.result.assetId]), { code: 'P0002', message: 'WORKFLOW_RUN_NOT_FOUND' });
    await assert.rejects(admin.query('UPDATE public.workflow_runs SET output_asset_id=$2 WHERE id=$1', [free.workflow.runId, first.result.assetId]),
        { code: '23503', constraint: 'workflow_runs_output_asset_owner_fk' });
    const reattach = () => worker.query(ATTACH_OUTPUT, [owner, firstTask.id, first.result.assetId]);
    assert.deepEqual((await reattach()).rows, [{ run_id: historical.workflow.runId, output_asset_id: first.result.assetId, attached: false }]);
    await assert.rejects(worker.query(ATTACH_OUTPUT, [owner, firstTask.id, randomUUID()]), { code: '23505', message: 'WORKFLOW_OUTPUT_ALREADY_ATTACHED' });
    assert.equal((await softDeleteOwnedAsset(drizzle(web), { id: owner, role: 'user' }, first.result.assetId)).status, 'deleted');
    assert.equal((await reattach()).rows[0].attached, false);
    assert.equal((await asset(first.result.assetId)).status, 'deleted');
    assert.equal((await state(firstTask.id)).output_asset_id, first.result.assetId);
    record('workflow-worker-atomic-visibility-delete-and-attach-replay', 'passed');

    mode = 'poll';
    const secondTask = await claim(current);
    const second = await execute(worker, secondTask, archive);
    assert.equal(second.finalized, true);
    assert.deepEqual(await state(secondTask.id), { status: 'succeeded', result: second.result, output_asset_id: second.result.assetId, call_status: 'succeeded' });
    assert.equal(polls, 1);

    mode = 'bad-source';
    const thirdTask = await claim(free);
    let rejectedArchive;
    await assert.rejects(execute(worker, thirdTask, { ...archive, async archive(input) {
        rejectedArchive = await archive.archive({ ...input,
            metadata: { ...input.metadata, taskId: firstTask.id },
        });
        return rejectedArchive;
    } }), error => error.code === 'WORKFLOW_OUTPUT_ATTACH_FAILED' && error.taskFailure.terminal === false
        && error.cause?.code === '23514' && error.cause?.message === 'WORKFLOW_OUTPUT_ASSET_UNAVAILABLE');
    assert.ok(rejectedArchive);
    assert.equal(await asset(rejectedArchive.assetId), undefined);
    assert.equal(await objectStore.getObject({ key: rejectedArchive.storageKey }), null);
    await assert.rejects(worker.query(ATTACH_OUTPUT, [other, thirdTask.id, randomUUID()]),
        { code: '23514', message: 'WORKFLOW_OUTPUT_TASK_RESULT_MISMATCH' });
    const { rows: [{ id: pendingAsset }] } = await admin.query(`INSERT INTO public.assets(owner_id,media_type,metadata)
        VALUES ($1,'image',$2::jsonb) RETURNING id`, [other, JSON.stringify({ source: 'provider', taskId: thirdTask.id })]);
    const tx = await worker.connect();
    try {
        await tx.query('BEGIN');
        await assert.rejects(queue.completeWorkflowTask(tx, { taskId: thirdTask.id, leaseToken: thirdTask.lease_token,
            result: { kind: 'asset', mediaType: 'image', archive: 'ready', assetId: pendingAsset },
        }), { code: '23514', message: 'WORKFLOW_OUTPUT_ASSET_UNAVAILABLE' });
        assert.equal((await tx.query('SELECT status FROM public.generation_tasks WHERE id=$1', [thirdTask.id])).rows[0].status, 'running');
    } finally {
        try { await tx.query('ROLLBACK'); }
        finally { tx.release(); }
    }
    assert.deepEqual(await state(thirdTask.id), { status: 'running', result: null, output_asset_id: null, call_status: 'accepted' });
    assert.equal(calls, 3);
    record('workflow-worker-poll-and-source-rejection-rollback', 'passed');
}

async function checkWorkflowPersistence({ admin, webPool, workerPool, cleanupPool, migration, names, record }) {
    const { database } = names;
    assert.match(database, /^pt_acceptance_[a-z0-9]+_[a-f0-9]{6}$/);
    const adminRole = await assertTarget(admin, database);
    assert.equal(await assertTarget(webPool, database, database.replace('pt_acceptance_', 'pt_runtime_')), names.runtimeRole);
    assert.equal(await assertTarget(workerPool, database, database.replace('pt_acceptance_', 'pt_worker_')), names.workerRole);
    assert.equal(await assertTarget(cleanupPool, database, database.replace('pt_acceptance_', 'pt_cleanup_')), names.cleanupRole);
    assert.equal(await assertTarget(migration, database, database.replace('pt_acceptance_', 'pt_migrate_')), names.migrationRole);
    assert.ok(![names.runtimeRole, names.workerRole, names.cleanupRole, names.migrationRole].includes(adminRole));
    const aclClients = { migration };
    try {
        for (const [name, pool] of [['web', webPool], ['worker', workerPool], ['cleanup', cleanupPool]]) {
            aclClients[name] = await pool.connect();
        }
        await checkAccess(admin, aclClients, database, record);
    } finally {
        for (const [name, client] of Object.entries(aclClients)) if (name !== 'migration') client.release();
    }
    const templates = createWorkflowTemplateStore({ pool: webPool });
    await checkTemplateLifecycle(admin, webPool, templates, record);
    // Use exactly the existing charged-runtime helper and restore only grants absent at entry.
    const routeColumns = ROUTE_SNAPSHOT_COLUMNS.split(',');
    const grantState = await admin.query(`SELECT has_function_privilege($1,$2,'EXECUTE') AS charge,
        has_function_privilege($1,'public.pricing_versions_for_submission(uuid)','EXECUTE') AS price,
        ARRAY(SELECT col FROM unnest($3::text[]) AS c(col)
            WHERE NOT has_column_privilege($1,'public.generation_tasks',col,'INSERT')) AS missing_route_columns`,
    [names.runtimeRole, CHARGE_SIGNATURE, routeColumns]);
    const grantedBefore = grantState.rows[0];
    const temporaryColumns = routeColumns.filter(col => grantedBefore.missing_route_columns.includes(col));
    await grantChargedSubmissionPermissions(admin, names.runtimeRole, ledgerOwnerRole(database));
    const temporaryReadinessGrants = [];
    let readinessId;
    try {
        // Only this isolated fixture gets these exact function grants; never grant table access.
        for (const [role, operations] of [[names.runtimeRole, ['admit']],
            [names.workerRole, ['register', 'mark_ready', 'claim_gate', 'stop']]]) {
            for (const operation of operations) {
                const signature = READINESS_FUNCTIONS[operation];
                const { rows: [{ allowed }] } = await admin.query('SELECT has_function_privilege($1,$2,\'EXECUTE\') AS allowed', [role, signature]);
                if (!allowed) {
                    await admin.query(`GRANT EXECUTE ON FUNCTION ${signature} TO "${role.replaceAll('"', '""')}"`);
                    temporaryReadinessGrants.push([role, signature]);
                }
            }
        }
        const modelFixture = await seedModel(admin);
        const workerId = FIXTURE_NAME;
        const resolver = createModelRouteResolver({ catalog: createDbModelCatalog({ pool: webPool }) });
        const { logicalModelPk, routeSnapshot, routeSnapshotHash } = await resolver.resolve({ taskType: 'image.generate',
            payload: { logicalModelId: modelFixture.logicalModelId, qualityTier: '1k', aspectRatio: '1:1', outputCount: 1 } });
        assert.equal(logicalModelPk, modelFixture.pk);
        const registration = await registerReadiness(workerPool, { ...modelFixture, route: routeSnapshot }, workerId, { fixtureTtlSeconds: 120 });
        readinessId = registration.rows[0].readiness_id;
        assert.equal(registration.rowCount, 1);
        assert.ok(readinessId);
        const readinessExpiry = await markReady(workerPool, readinessId);
        assert.ok(readinessExpiry instanceof Date && Number.isFinite(readinessExpiry.getTime()));
        const submission = await checkSubmission(admin, webPool, templates, record, modelFixture);
        await checkWorker(admin, webPool, workerPool, record, submission, { workerId, readinessId, readinessRouteHash: routeSnapshotHash });
        const { same, request, service, historical, owner, model } = submission;
        await seedPrice(admin, model, 'workflow-rollback-price', '5', true);
        const before = await totals(admin, owner);
        // Disable after the real template read, before the submit transaction begins. SQL itself must
        // reject the late run creation, after the earlier task and verified quote calls have run.
        const catalog = createDbModelCatalog({ pool: webPool });
        const racingService = createChargedSubmissionService({ pool: webPool,
            routeResolver: createModelRouteResolver({ catalog }),
            workflowTemplateStore: { async getForExecution(...args) {
                const template = await templates.getForExecution(...args);
                const disabled = await admin.query(`UPDATE public.workflow_templates SET status='disabled',disabled_at=clock_timestamp()
                    WHERE template_id=$1 AND template_version=1 AND status='published'`, [TEMPLATE.templateId]);
                assert.equal(disabled.rowCount, 1);
                return template;
            } },
        });
        await assert.rejects(racingService.submitWorkflow(request(owner, 'workflow:disabled:race')), { code: 'WORKFLOW_TEMPLATE_UNAVAILABLE' });
        assert.deepEqual(await totals(admin, owner), before);
        assert.deepEqual(await templates.listPublished(), []);
        await assert.rejects(service.submitWorkflow(request(owner, 'workflow:disabled:new')), { code: 'WORKFLOW_TEMPLATE_UNAVAILABLE' });
        const replayed = await service.submitWorkflow(same);
        assert.equal(replayed.replayed, true);
        assert.equal(replayed.task.id, historical.task.id);
        assert.equal(replayed.workflow.runId, historical.workflow.runId);
        assert.ok(replayed.workflow.outputAssetId);
        assert.deepEqual(replayed.credit, historical.credit);
        assert.deepEqual(await totals(admin, owner), before);
        record('workflow-disabled-template-rejects-new-but-replays-original', 'passed');
    } finally {
        try {
            if (readinessId) {
                const { rows } = await workerPool.query('SELECT public.workflow_worker_readiness_stop($1::uuid,$2::text) AS state',
                    [readinessId, 'FIXTURE_COMPLETE']);
                assert.deepEqual(rows, [{ state: 'stopped' }]);
            }
        } finally {
            await admin.query('BEGIN');
            try {
                for (const [role, signature] of temporaryReadinessGrants.reverse()) {
                    await admin.query(`REVOKE EXECUTE ON FUNCTION ${signature} FROM "${role.replaceAll('"', '""')}"`);
                }
                for (const [hadGrant, signature] of [[grantedBefore.charge, CHARGE_SIGNATURE],
                    [grantedBefore.price, 'public.pricing_versions_for_submission(uuid)']]) {
                    if (!hadGrant) await admin.query(`REVOKE EXECUTE ON FUNCTION ${signature} FROM "${names.runtimeRole}"`);
                }
                if (temporaryColumns.length) await admin.query(`REVOKE INSERT(${temporaryColumns.join(',')}) ON public.generation_tasks FROM "${names.runtimeRole}"`);
                await admin.query('COMMIT');
            } catch (error) {
                await admin.query('ROLLBACK');
                throw error;
            }
        }
    }
}

// Exercise the real submission/queue transactions without starting a Worker or calling a Provider.
async function checkWorkflowReadinessTransactions({ admin, webPool, workerPool, cleanupPool, names, record }) {
    assert.match(names.database, /^pt_acceptance_[a-z0-9]+_[a-f0-9]{6}$/);
    await provisionReadinessForTransactionFixture({ admin, runtimePool: webPool, workerPool, cleanupPool, names, record });
    await grantChargedSubmissionPermissions(admin, names.runtimeRole, ledgerOwnerRole(names.database));
    const model = await seedModel(admin);
    await seedPrice(admin, model, 'workflow-readiness-fixture', '7', true);
    const owner = await seedUser(admin, 40);
    const workflowTemplateStore = createWorkflowTemplateStore({ pool: webPool });
    const routeResolver = createModelRouteResolver({ catalog: createDbModelCatalog({ pool: webPool }) });
    const service = createChargedSubmissionService({ pool: webPool, routeResolver, workflowTemplateStore });
    const request = key => ({ ownerId: owner, idempotencyKey: `workflow:readiness:${key}`,
        templateId: TEMPLATE.templateId, templateVersion: 1, inputs: { prompt: 'Workflow readiness transaction fixture' },
        selection: { logicalModelId: model.logicalModelId } });
    const unavailable = 'WORKFLOW_WORKER_READINESS_UNAVAILABLE';
    const baseline = await totals(admin, owner);
    const firstRequest = request('first');
    await assert.rejects(service.submitWorkflow(firstRequest), { code: unavailable, status: 503 });
    assert.deepEqual(await totals(admin, owner), baseline);
    record('workflow-readiness-first-admit-denial-zero-writes', 'passed');

    const { logicalModelPk, routeSnapshot, routeSnapshotHash, routeSnapshotVersion } = await routeResolver.resolve({
        taskType: 'image.generate', payload: { logicalModelId: model.logicalModelId, qualityTier: '1k', aspectRatio: '1:1', outputCount: 1 },
    });
    assert.equal(logicalModelPk, model.pk);
    const workerId = READINESS_TRANSACTIONS_FIXTURE;
    const registration = await registerReadiness(workerPool, { ...model, route: routeSnapshot }, workerId, { fixtureTtlSeconds: 120 });
    assert.equal(registration.rowCount, 1);
    const [{ readiness_id: readinessId }] = registration.rows;
    assert.ok(readinessId);
    let stopped = false;
    async function stop() {
        const { rows } = await workerPool.query('SELECT public.workflow_worker_readiness_stop($1::uuid,$2::text) AS state',
            [readinessId, 'FIXTURE_COMPLETE']);
        assert.deepEqual(rows, [{ state: 'stopped' }]);
        stopped = true;
    }
    const claimOptions = { workerId, taskType: 'image.generate', readinessId, readinessRouteHash: routeSnapshotHash,
        approvedRoutes: [{ owner_id: owner, model_pk: logicalModelPk, snapshot_version: routeSnapshotVersion,
            snapshot_hash: routeSnapshotHash, snapshot: routeSnapshot }] };
    const taskState = async id => (await admin.query(`SELECT status,attempts,worker_id,lease_token,lease_expires_at,
        available_at,updated_at,completed_at,last_error FROM public.generation_tasks WHERE id=$1`, [id])).rows[0];
    try {
        const expiry = await markReady(workerPool, readinessId);
        assert.ok(expiry instanceof Date && Number.isFinite(expiry.getTime()));
        const first = await service.submitWorkflow(firstRequest);
        assert.equal(first.replayed, false);
        assert.ok(first.workflow.runId && first.credit.quoteId);
        assert.equal(first.credit.tenths, '7');
        assert.deepEqual(await totals(admin, owner), { tasks: 1, runs: 1, quotes: 1, reservations: 1, events: 1, available: '33', reserved: '7' });
        const queued = await taskState(first.task.id);
        assert.equal(queued.status, 'queued');
        assert.equal(queued.attempts, 0);
        assert.equal(queued.lease_token, null);
        record('workflow-readiness-first-admit-atomic-commit', 'passed');

        const firstClaim = { ...claimOptions, taskId: first.task.id };
        const rollback = new Error('injected immediately before claim COMMIT');
        await assert.rejects(queue.claimNextTask(wrapPool(workerPool, async (client, sql) => {
            if (sql !== 'COMMIT') return;
            const { rows: [pending] } = await client.query('SELECT status,attempts,lease_token FROM public.generation_tasks WHERE id=$1', [first.task.id]);
            assert.equal(pending.status, 'running');
            assert.equal(pending.attempts, 1);
            assert.ok(pending.lease_token);
            assert.deepEqual(await taskState(first.task.id), queued);
            throw rollback;
        }), firstClaim), error => error === rollback);
        assert.deepEqual(await taskState(first.task.id), queued);
        record('workflow-readiness-claim-lease-rollback-before-commit', 'passed');

        const claimed = await beforeCommit(workerPool, pool => queue.claimNextTask(pool, firstClaim), async blocker => {
            assert.deepEqual(await taskState(first.task.id), queued);
            const contender = wrapPool(workerPool, async (client, sql) => {
                if (sql === 'BEGIN') assert.notEqual(client.processID, blocker);
                if (sql.includes('ORDER BY available_at')) await client.query("SET LOCAL statement_timeout = '2s'");
            });
            assert.equal(await queue.claimNextTask(contender, firstClaim), null);
        });
        const running = await taskState(first.task.id);
        assert.equal(claimed?.id, first.task.id);
        assert.equal(running.status, 'running');
        assert.equal(running.worker_id, workerId);
        assert.equal(running.attempts, 1);
        assert.ok(claimed.lease_token);
        assert.equal(running.lease_token, claimed.lease_token);
        record('workflow-readiness-concurrent-claim-single-lease', 'passed');

        const second = await service.submitWorkflow(request('second'));
        await stop();
        const beforeReplay = await totals(admin, owner);
        const replay = await service.submitWorkflow(firstRequest);
        assert.equal(replay.replayed, true);
        assert.equal(replay.task.id, first.task.id);
        assert.equal(replay.task.status, 'running');
        assert.deepEqual(replay.workflow, first.workflow);
        assert.deepEqual(replay.credit, first.credit);
        await assert.rejects(service.submitWorkflow(request('after-stop')), { code: unavailable, status: 503 });
        assert.deepEqual(await totals(admin, owner), beforeReplay);
        record('workflow-readiness-stopped-replay-zero-increment', 'passed');

        // Deliberately expire the *task* lease so recovery runs in the same transaction as the denied claim.
        assert.equal((await admin.query(`UPDATE public.generation_tasks SET lease_expires_at=clock_timestamp()-interval '1 second'
            WHERE id=$1 AND lease_token=$2`, [first.task.id, claimed.lease_token])).rowCount, 1);
        const expired = await taskState(first.task.id), secondQueued = await taskState(second.task.id);
        let observedRecovery = false;
        const observe = wrapPool(workerPool, async (client, sql) => {
            if (!sql.includes('public.workflow_worker_readiness_claim_gate')) return;
            const inTransaction = await client.query('SELECT status,worker_id,lease_token,lease_expires_at FROM public.generation_tasks WHERE id=$1', [first.task.id]);
            assert.deepEqual(inTransaction.rows, [{ status: 'queued', worker_id: null, lease_token: null, lease_expires_at: null }]);
            observedRecovery = true;
        });
        // stop() closes readiness's own lease immediately; claim_gate reports that first.
        await assert.rejects(queue.claimNextTask(observe, { ...claimOptions, taskId: second.task.id }),
            { code: '55000', message: 'WORKER_READINESS_EXPIRED' });
        assert.equal(observedRecovery, true);
        assert.deepEqual(await taskState(first.task.id), expired);
        assert.deepEqual(await taskState(second.task.id), secondQueued);
        record('workflow-readiness-claim-denial-rolls-back-expired-lease-recovery', 'passed');
    } finally {
        if (!stopped) await stop();
    }
}

module.exports = { FIXTURE_NAME, checkWorkflowPersistence, READINESS_TRANSACTIONS_FIXTURE, checkWorkflowReadinessTransactions };
