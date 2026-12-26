'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { createChargedSubmissionService } = require('../lib/server/tasks/chargedSubmission');
const { requestFingerprint, stableStringify } = require('../lib/server/tasks/taskSubmission');
const { sha256CanonicalJson, sha256Utf8 } = require('../lib/server/jsonCanonicalization');
const {
    buildImageTaskPayload,
    createBuiltinImageBasicV1,
    createWorkflowTemplateStore,
    normalizeWorkflowRequest,
    validateExecutionTemplate,
} = require('../lib/server/tasks/workflowTemplateV1');
const { preparePricingVersion } = require('../lib/server/tasks/pricingQuote');
const { ModelRouteError } = require('../lib/server/tasks/modelRouteResolver');

const user = '11111111-1111-4111-8111-111111111111';
const modelPk = '22222222-2222-4222-8222-222222222222';
const modelId = 'unit-model';
const template = createBuiltinImageBasicV1();
const workflowArgs = {
    templateId: template.templateId,
    templateVersion: template.templateVersion,
    inputs: { prompt: '一只纸船', aspectRatio: '16:9', qualityTier: '1k' },
    selection: { logicalModelId: modelId },
};

function routeFor({ snapshot = {}, route = {} } = {}) {
    const routeSnapshot = { snapshotVersion: 1, logicalModelId: modelId, logicalModelVersion: 1,
        capabilitySnapshot: { operation: 'image.generate', mediaType: 'image' }, ...snapshot };
    return { logicalModelPk: modelPk, routeSnapshot, routeSnapshotVersion: 1,
        routeSnapshotHash: require('node:crypto').createHash('sha256').update(stableStringify(routeSnapshot)).digest('hex'), ...route };
}

function configOf(pricing = {
    pricingVersion: 'unit-v1', templateType: 'image_resolution_quantity', quantityMode: 'per_unit',
    resolutions: [{ resolutionKey: '1024x576', enabled: true, unitPriceTenths: '7' }],
}) {
    return {
        modelId, modelVersion: 1, enabled: true, currencyUnit: 'credit_tenths', maxOutputCount: 1,
        roundingMode: 'ceil_to_atom', precisionVersion: 'integer_rational_ms_v1',
        roundingModeVersion: 'ceil_to_atom_v1', ...pricing,
    };
}

function versionRow() {
    const config = configOf();
    const prepared = preparePricingVersion({ config, publishedAtUs: null, effectiveFromUs: '1799999000000000',
        revokedAtUs: null, cancelledAtUs: null });
    return { id: 'version-1', pricing_version: 'unit-v1', config, config_hash: prepared.configHash,
        effective_from_us: '1799999000000000', published_at_us: '1799999000000000', revoked_at_us: null, cancelled_at_us: null };
}

function fakePool(script = {}, { priorTask = false } = {}) {
    const calls = [];
    const poolQueries = [];
    const client = {
        async query(text, values) {
            calls.push({ text, values });
            for (const [needle, handler] of Object.entries(script)) {
                if (text.includes(needle)) {
                    const result = typeof handler === 'function' ? handler({ text, values }) : handler;
                    if (result instanceof Error) throw result;
                    return result ?? { rows: [] };
                }
            }
            return { rows: [] };
        },
        release() { calls.push({ text: 'RELEASE' }); },
    };
    return {
        calls,
        poolQueries,
        connect: async () => client,
        async query(text, values) {
            poolQueries.push({ text, values });
            return { rows: priorTask ? [{ exists: 1 }] : [] };
        },
    };
}

const modelRow = { id: modelPk, logical_model_id: modelId, catalog_version: 1, enabled: true,
    media_type: 'image', supported_operations: ['image.generate'] };
const baseScript = (overrides = {}) => ({
    'SELECT id FROM public.logical_models': { rows: [{ id: modelPk }] },
    'SELECT id, logical_model_id, catalog_version': { rows: [modelRow] },
    'workflow_worker_readiness_admit': { rows: [{ readiness_id: '00000000-0000-4000-8000-0000000000e5' }] },
    'pricing_versions_for_submission': { rows: [versionRow()] },
    'clock_timestamp()) * 1000000': { rows: [{ us: '1800000000000000' }] },
    'INSERT INTO public.generation_tasks': { rows: [{ id: 'task-workflow', owner_id: user, task_type: 'image.generate', status: 'queued' }] },
    'credit_charge_task': { rows: [{ quote_id: 'quote-workflow', credit_tenths: '7', event_id: 'event-workflow', replayed: false }] },
    'public.workflow_run_create': { rows: [{ run_id: 'run-workflow', task_id: 'task-workflow', output_asset_id: null, replayed: false }] },
    ...overrides,
});

function serviceFor(pool, overrides = {}) {
    const routeResolver = { resolves: 0, async resolve() { this.resolves += 1; return routeFor(); } };
    const workflowTemplateStore = { reads: 0, async getForExecution() { this.reads += 1; return template; } };
    return {
        service: createChargedSubmissionService({ pool, routeResolver, workflowTemplateStore, ...overrides }),
        routeResolver,
        workflowTemplateStore,
    };
}

function workflowFingerprint(args = workflowArgs) {
    return normalizeWorkflowRequest(args).requestFingerprint;
}

test('builtin.image.basic V1 不绑定具体模型 ID，并使用当前后台目录策略生成稳定模板摘要', () => {
    const first = createBuiltinImageBasicV1();
    const second = createBuiltinImageBasicV1();
    assert.equal(first.templateId, 'builtin.image.basic');
    assert.equal(first.templateVersion, 1);
    assert.equal(first.definitionHash, second.definitionHash);
    assert.deepEqual(first.definition.nodes.map(node => node.type), ['input.text', 'model.image.generate', 'output.asset']);
    assert.deepEqual(first.definition.nodes[1].modelPolicy,
        { kind: 'current_enabled_catalog', mediaType: 'image', operation: 'image.generate' });
    assert.deepEqual(first.definition.nodes[1].parameters.outputCount, 1);
    assert.equal(first.publicSchema.additionalProperties, false);
    assert.equal(Object.hasOwn(first.publicSchema.properties.selection.properties.logicalModelId, 'enum'), false);
    const configuredModel = buildImageTaskPayload(normalizeWorkflowRequest({ ...workflowArgs,
        selection: { logicalModelId: 'admin-configured-image-v2' } }), first);
    assert.equal(configuredModel.logicalModelId, 'admin-configured-image-v2');
});

test('工作流输入显式校验、补齐版本固定参数并对模板、输入和模型选择单独求请求指纹', () => {
    const normalized = normalizeWorkflowRequest(workflowArgs);
    assert.deepEqual(normalized.inputs, { prompt: '一只纸船', aspectRatio: '16:9', qualityTier: '1k' });
    assert.equal(normalized.requestFingerprint, workflowFingerprint());
    assert.notEqual(normalized.requestFingerprint, requestFingerprint({
        taskType: 'image.generate', payload: {
            logicalModelId: modelId, prompt: '一只纸船', aspectRatio: '16:9', qualityTier: '1k',
            size: '1024x576', outputCount: 1,
        },
    }));
    for (const invalid of [
        { ...workflowArgs, inputs: { ...workflowArgs.inputs, providerId: 'x' } },
        { ...workflowArgs, inputs: { ...workflowArgs.inputs, prompt: ' ' } },
        { ...workflowArgs, inputs: { ...workflowArgs.inputs, prompt: 'x'.repeat(4097) } },
        { ...workflowArgs, inputs: { ...workflowArgs.inputs, aspectRatio: 'custom' } },
        { ...workflowArgs, inputs: { ...workflowArgs.inputs, aspectRatio: null } },
        { ...workflowArgs, inputs: { ...workflowArgs.inputs, qualityTier: null } },
        { ...workflowArgs, selection: { logicalModelId: modelId, routeSnapshot: {} } },
        { ...workflowArgs, templateVersion: 2 },
    ]) {
        assert.throws(() => normalizeWorkflowRequest(invalid), error => error.code === 'INVALID_WORKFLOW_REQUEST');
    }
});

test('工作流模板执行读取重新计算 definition/public schema 摘要并校验图片 payload', () => {
    const row = {
        template_id: template.templateId,
        template_version: template.templateVersion,
        contract_version: template.contractVersion,
        definition: template.definition,
        definition_hash: template.definitionHash,
        public_schema: template.publicSchema,
        catalog_policy_version: template.catalogPolicyVersion,
        pricing_policy_version: template.pricingPolicyVersion,
    };
    assert.deepEqual(validateExecutionTemplate(row), template);
    const task = buildImageTaskPayload(normalizeWorkflowRequest(workflowArgs), template);
    assert.deepEqual(task, {
        logicalModelId: modelId, prompt: '一只纸船', aspectRatio: '16:9', qualityTier: '1k', size: '1024x576', outputCount: 1,
    });
    const catalogSelection = buildImageTaskPayload(normalizeWorkflowRequest({ ...workflowArgs,
        selection: { logicalModelId: 'other-model' } }), template);
    assert.equal(catalogSelection.logicalModelId, 'other-model');
    assert.throws(() => validateExecutionTemplate({ ...row, definition_hash: 'f'.repeat(64) }),
        error => error.code === 'WORKFLOW_TEMPLATE_HASH_MISMATCH');
});

test('模板接受目录型模型 ID，但未配置模型由实时服务端路由拒绝且不建单收费', async () => {
    const pool = fakePool(baseScript());
    const resolver = { async resolve() { throw new ModelRouteError('MODEL_UNAVAILABLE'); } };
    const service = createChargedSubmissionService({
        pool,
        routeResolver: resolver,
        workflowTemplateStore: { async getForExecution() { return template; } },
    });
    await assert.rejects(service.submitWorkflow({
        ownerId: user,
        idempotencyKey: 'workflow-unit-008',
        ...workflowArgs,
        selection: { logicalModelId: 'admin-configured-image-v2' },
    }), error => error.code === 'MODEL_UNAVAILABLE' && error.status === 409);
    assert.equal(pool.calls.some(call => call.text.includes('INSERT INTO public.generation_tasks')), false);
    assert.equal(pool.calls.some(call => call.text.includes('credit_charge_task')), false);
});

test('模板 store 只调用 published 公共投影和精确版本内部投影', async () => {
    const calls = [];
    const row = {
        template_id: template.templateId, template_version: template.templateVersion,
        contract_version: template.contractVersion, display_name: template.displayName,
        public_schema: template.publicSchema, definition: template.definition,
        definition_hash: template.definitionHash, catalog_policy_version: template.catalogPolicyVersion,
        pricing_policy_version: template.pricingPolicyVersion, published_at: '2026-12-01T00:00:00Z',
    };
    const store = createWorkflowTemplateStore({ pool: { query: async (text, values) => {
        calls.push({ text, values });
        if (text.includes('workflow_templates_public_read')) return { rows: [row] };
        return { rows: [row] };
    } } });
    const listed = await store.listPublished();
    const executable = await store.getForExecution(template.templateId, template.templateVersion);
    assert.equal(listed[0].templateId, template.templateId);
    assert.equal(Object.hasOwn(listed[0], 'definition'), false);
    assert.equal(executable.definitionHash, template.definitionHash);
    assert.deepEqual(calls[1].values, [template.templateId, template.templateVersion]);
});

test('工作流首次提交在收费事务内写可信标记、原报价和唯一 run', async () => {
    const pool = fakePool(baseScript());
    const { service, routeResolver, workflowTemplateStore } = serviceFor(pool);
    const result = await service.submitWorkflow({ ownerId: user, idempotencyKey: 'workflow-unit-001', ...workflowArgs });
    assert.equal(result.replayed, false);
    assert.deepEqual(result.workflow, { runId: 'run-workflow', templateId: template.templateId,
        templateVersion: template.templateVersion, outputAssetId: null });
    assert.deepEqual(result.credit, { tenths: '7', quoteId: 'quote-workflow', reserved: true });
    assert.equal(routeResolver.resolves, 1);
    assert.equal(workflowTemplateStore.reads, 1);
    const text = pool.calls.map(call => call.text);
    assert.equal(text[0], 'BEGIN ISOLATION LEVEL READ COMMITTED');
    assert.deepEqual(text.slice(-2), ['COMMIT', 'RELEASE']);
    const insert = pool.calls.find(call => call.text.includes('INSERT INTO public.generation_tasks'));
    assert.equal(insert.values[2], workflowFingerprint());
    const taskPayload = JSON.parse(insert.values[4]);
    assert.deepEqual(taskPayload._workflow, {
        ownerId: user, templateId: template.templateId, templateVersion: template.templateVersion,
        definitionHash: template.definitionHash, requestFingerprint: workflowFingerprint(),
        idempotencyKeyHash: sha256Utf8('workflow-unit-001'),
    });
    const { _workflow: marker, ...imagePayload } = taskPayload;
    assert.deepEqual(imagePayload, buildImageTaskPayload(normalizeWorkflowRequest(workflowArgs), template));
    const charge = pool.calls.find(call => call.text.includes('credit_charge_task'));
    assert.equal(charge.text, 'SELECT * FROM public.credit_charge_task_verified($1,$2,$3,$4::jsonb,$5,$6,$7,$8)');
    const snapshot = JSON.parse(charge.values[3]);
    assert.deepEqual(snapshot.normalizedInput, { resolutionKey: '1024x576', outputCount: 1,
        outputCountSource: 'server_task_type_image_generate_single_v1' });
    assert.equal(snapshot.pricingConfig.templateType, 'image_resolution_quantity');
    assert.equal(JSON.stringify(snapshot).includes(marker.requestFingerprint), false);
    assert.equal(Object.hasOwn(snapshot, '_workflow'), false);
    assert.deepEqual(charge.values.slice(0, 3), [user, 'task-workflow', 'version-1']);
    assert.deepEqual(charge.values.slice(4), [snapshot.snapshotHash, '7', snapshot.createdAtUs, snapshot.expiresAtUs]);
    const runCreate = pool.calls.find(call => call.text.includes('public.workflow_run_create'));
    assert.deepEqual(runCreate.values, [user, template.templateId, 1, 'task-workflow', 'workflow-unit-001',
        sha256Utf8('workflow-unit-001'), workflowFingerprint(), false]);
    const boundaries = [
        'BEGIN ISOLATION LEVEL READ COMMITTED', /hashtextextended\(\$1, 625\)/, /hashtextextended\(\$1, 626\)/,
        /SELECT id, logical_model_id, catalog_version/, /workflow_worker_readiness_admit/,
        /pricing_versions_for_submission/, /clock_timestamp\(\)/, insert.text, charge.text, runCreate.text, 'COMMIT',
    ];
    let priorIndex = -1;
    for (const boundary of boundaries) {
        const index = typeof boundary === 'string' ? text.indexOf(boundary) : text.findIndex(sql => boundary.test(sql));
        assert.ok(index > priorIndex, `missing or out of order: ${boundary}`);
        priorIndex = index;
    }
});

for (const [unitPriceTenths, eventId] of [['9', 'event-workflow'], ['0', null]]) {
    test(`工作流使用微秒级即时生效的按张价（${unitPriceTenths} tenths）并向 verified 传递单张报价`, async () => {
        const scheduled = versionRow();
        const effective = (BigInt(scheduled.effective_from_us) + 1n).toString();
        const config = configOf({ pricingVersion: 'unit-immediate', templateType: 'image_unit_quantity', unitPriceTenths });
        const prepared = preparePricingVersion({ config, publicationMode: 'immediate', publishedAtUs: effective,
            effectiveFromUs: effective, revokedAtUs: null, cancelledAtUs: null });
        const immediate = { ...scheduled, id: 'version-immediate', pricing_version: config.pricingVersion,
            config, config_hash: prepared.configHash, publication_mode: 'immediate',
            published_at_us: effective, effective_from_us: effective };
        const pool = fakePool(baseScript({
            'pricing_versions_for_submission': { rows: [scheduled, immediate] },
            'clock_timestamp()) * 1000000': { rows: [{ us: effective }] },
            'credit_charge_task': { rows: [{ quote_id: 'quote-workflow', credit_tenths: unitPriceTenths, event_id: eventId, replayed: false }] },
        }));
        const result = await serviceFor(pool).service.submitWorkflow({
            ownerId: user, idempotencyKey: 'workflow-unit-immediate', ...workflowArgs,
        });
        const charge = pool.calls.find(call => call.text.includes('credit_charge_task'));
        const snapshot = JSON.parse(charge.values[3]);
        assert.deepEqual(charge.values.slice(0, 3), [user, 'task-workflow', immediate.id]);
        assert.deepEqual(charge.values.slice(4), [snapshot.snapshotHash, unitPriceTenths, effective, snapshot.expiresAtUs]);
        assert.equal(snapshot.versionLifecycle.publicationMode, 'immediate');
        assert.equal(snapshot.configHash, immediate.config_hash);
        assert.equal(snapshot.credit_tenths, unitPriceTenths);
        assert.deepEqual(snapshot.normalizedInput, { qualityTier: '1k', resolutionKey: '1024x576', outputCount: 1,
            outputCountSource: 'server_task_type_image_unit_v1' });
        assert.deepEqual(result.credit, { tenths: unitPriceTenths, quoteId: 'quote-workflow', reserved: eventId !== null });
    });
}

test('工作流同键回放先持有普通任务幂等锁，取回旧 run/task/报价且不读模板目录或当前价格', async () => {
    const fingerprint = workflowFingerprint();
    const pool = fakePool(baseScript({
        'SELECT * FROM public.generation_tasks': { rows: [{ id: 'task-prior', owner_id: user,
            task_type: 'image.generate', status: 'queued', request_fingerprint: fingerprint }] },
        'public.workflow_run_create': { rows: [{ run_id: 'run-prior', task_id: 'task-prior', output_asset_id: null, replayed: true }] },
        'credit_charge_task': { rows: [{ quote_id: 'quote-prior', credit_tenths: '5', event_id: 'event-prior', replayed: true }] },
    }), { priorTask: true });
    const resolver = { resolves: 0, async resolve() { this.resolves += 1; throw new Error('replay must not resolve route'); } };
    const templateStore = { reads: 0, async getForExecution() { this.reads += 1; throw new Error('replay must not reread template'); } };
    const service = createChargedSubmissionService({ pool, routeResolver: resolver, workflowTemplateStore: templateStore });
    const result = await service.submitWorkflow({ ownerId: user, idempotencyKey: 'workflow-unit-002', ...workflowArgs });
    assert.equal(result.replayed, true);
    assert.equal(result.task.id, 'task-prior');
    assert.equal(result.workflow.runId, 'run-prior');
    assert.deepEqual(result.credit, { tenths: '5', quoteId: 'quote-prior', reserved: true });
    assert.equal(resolver.resolves, 0);
    assert.equal(templateStore.reads, 0);
    assert.equal(pool.calls.some(call => call.text.includes('pricing_versions_for_submission')), false);
    assert.equal(pool.calls.some(call => call.text.includes('INSERT INTO public.generation_tasks')), false);
    const replayRun = pool.calls.find(call => call.text.includes('public.workflow_run_create'));
    assert.equal(replayRun.values[7], true);
    const chargeCalls = pool.calls.filter(call => call.text.includes('credit_charge_task'));
    assert.deepEqual(chargeCalls, [{ text: 'SELECT * FROM public.credit_charge_task_verified($1,$2)', values: [user, 'task-prior'] }]);
    const keyLock = pool.calls.findIndex(call => call.text.includes('hashtextextended($1, 625)') && call.values[0] === `${user}:workflow-unit-002`);
    assert.ok(keyLock >= 0 && keyLock < pool.calls.indexOf(replayRun));
    assert.ok(pool.calls.indexOf(replayRun) < pool.calls.indexOf(chargeCalls[0]));
    assert.equal(pool.calls.some(call => call.text.includes('hashtextextended($1, 626)')
        || call.text.includes('clock_timestamp()')), false);
});

test('工作流重放不能收编普通任务或在 run 丢失时补建', async () => {
    const fingerprint = workflowFingerprint();
    const ordinaryCollision = fakePool(baseScript({
        'SELECT * FROM public.generation_tasks': { rows: [{ id: 'ordinary-task', owner_id: user,
            task_type: 'image.generate', request_fingerprint: fingerprint }] },
        'public.workflow_run_create': Object.assign(new Error('WORKFLOW_RUN_IDEMPOTENCY_CONFLICT'), { code: '23505' }),
    }), { priorTask: true });
    const collision = serviceFor(ordinaryCollision).service;
    await assert.rejects(collision.submitWorkflow({ ownerId: user, idempotencyKey: 'workflow-unit-003', ...workflowArgs }),
        error => error.code === 'IDEMPOTENCY_KEY_REUSED' && error.status === 409);
    assert.equal(ordinaryCollision.calls.some(call => call.text.includes('credit_charge_task')), false);
    assert.equal(ordinaryCollision.calls.some(call => call.text.includes('INSERT INTO public.generation_tasks')), false);
    assert.equal(ordinaryCollision.calls.some(call => call.text.includes('public.workflow_run_create') && call.values[7] === true), true);

    const mismatched = fakePool(baseScript({
        'SELECT * FROM public.generation_tasks': { rows: [{ id: 'task-other', owner_id: user,
            request_fingerprint: 'f'.repeat(64) }] },
    }), { priorTask: true });
    await assert.rejects(serviceFor(mismatched).service.submitWorkflow({
        ownerId: user, idempotencyKey: 'workflow-unit-004', ...workflowArgs,
    }), error => error.code === 'IDEMPOTENCY_KEY_REUSED' && error.status === 409);
    assert.equal(mismatched.calls.some(call => call.text.includes('public.workflow_run_create')), false);
});

test('普通任务不能以相同幂等键回放工作流任务', async () => {
    const pool = fakePool(baseScript({
        'SELECT * FROM public.generation_tasks': { rows: [{ id: 'workflow-task', owner_id: user,
            task_type: 'image.generate', request_fingerprint: workflowFingerprint() }] },
    }), { priorTask: true });
    const { service, routeResolver } = serviceFor(pool);
    await assert.rejects(service.submit({
        ownerId: user,
        idempotencyKey: 'workflow-unit-006',
        taskType: 'image.generate',
        payload: buildImageTaskPayload(normalizeWorkflowRequest(workflowArgs), template),
    }), error => error.code === 'IDEMPOTENCY_KEY_REUSED' && error.status === 409);
    assert.equal(routeResolver.resolves, 0);
    assert.equal(pool.calls.some(call => call.text.includes('credit_charge_task')), false);
});

test('预查询未命中后路由失败仍能回放并发提交的 workflow run', async () => {
    const fingerprint = workflowFingerprint();
    const pool = fakePool(baseScript({
        'SELECT * FROM public.generation_tasks': { rows: [{ id: 'task-raced', owner_id: user,
            task_type: 'image.generate', status: 'queued', request_fingerprint: fingerprint }] },
        'public.workflow_run_create': { rows: [{ run_id: 'run-raced', task_id: 'task-raced', output_asset_id: null, replayed: true }] },
        'credit_charge_task': { rows: [{ quote_id: 'quote-raced', credit_tenths: '5', event_id: 'event-raced', replayed: true }] },
    }));
    const catalogError = new Error('CATALOG_UNAVAILABLE');
    let resolves = 0;
    const service = createChargedSubmissionService({
        pool,
        workflowTemplateStore: { async getForExecution() { return template; } },
        routeResolver: { async resolve() { resolves += 1; throw catalogError; } },
    });
    const result = await service.submitWorkflow({ ownerId: user, idempotencyKey: 'workflow-unit-007', ...workflowArgs });
    assert.equal(result.replayed, true);
    assert.equal(result.task.id, 'task-raced');
    assert.equal(result.workflow.runId, 'run-raced');
    assert.equal(result.credit.quoteId, 'quote-raced');
    assert.equal(resolves, 1);
    assert.equal(pool.calls.some(call => call.text.includes('pricing_versions_for_submission')), false);
    assert.equal(pool.calls.some(call => call.text.includes('INSERT INTO public.generation_tasks')), false);
});

test('模拟 verified 拒绝首次工作流金额时，已写任务走回滚且不尝试创建 run', async () => {
    const pool = fakePool(baseScript({
        'credit_charge_task': Object.assign(new Error('CREDIT_CHARGE_INVALID'), { code: '23514' }),
    }));
    await assert.rejects(serviceFor(pool).service.submitWorkflow({
        ownerId: user, idempotencyKey: 'workflow-unit-charge-rejected', ...workflowArgs,
    }), error => error.code === 'TASK_CHARGE_INVALID' && error.status === 409);
    const afterInsert = pool.calls.findIndex(call => call.text.includes('INSERT INTO public.generation_tasks'));
    assert.ok(afterInsert >= 0);
    assert.deepEqual(pool.calls.slice(afterInsert + 1).map(call => call.text), [
        'SELECT * FROM public.credit_charge_task_verified($1,$2,$3,$4::jsonb,$5,$6,$7,$8)', 'ROLLBACK', 'RELEASE',
    ]);
});

test('工作流 run 创建失败会回滚任务和报价，不留下半笔工作流收费', async () => {
    const pool = fakePool(baseScript({
        'public.workflow_run_create': Object.assign(new Error('WORKFLOW_TEMPLATE_UNAVAILABLE'), { code: 'P0002' }),
    }));
    await assert.rejects(serviceFor(pool).service.submitWorkflow({
        ownerId: user, idempotencyKey: 'workflow-unit-005', ...workflowArgs,
    }), error => error.code === 'WORKFLOW_TEMPLATE_UNAVAILABLE' && error.status === 409);
    assert.ok(pool.calls.some(call => call.text.includes('INSERT INTO public.generation_tasks')));
    assert.ok(pool.calls.some(call => call.text.includes('credit_charge_task')));
    assert.equal(pool.calls.at(-2).text, 'ROLLBACK');
});

test('0052 发布 seed 与运行时模板 JSON 和摘要一致且不绑定模型 ID', () => {
    const migration = fs.readFileSync(path.join(__dirname, '../drizzle/0052_workflow_functions.sql'), 'utf8');
    const seed = migration.match(/EXECUTE \$seed\$([\s\S]*?)\$seed\$ USING pg_catalog\.clock_timestamp\(\);/)?.[1];
    assert.ok(seed, 'workflow seed block must exist and sample the clock once');
    assert.match(seed, /'builtin\.image\.basic', 1, 1/);
    assert.match(seed, /status, created_at, published_at\s*\) VALUES \(/);
    assert.match(seed, /'published', \$1, \$1\s*\);/);
    const jsonValues = [...seed.matchAll(/\$json\$([\s\S]*?)\$json\$::jsonb/g)].map(match => JSON.parse(match[1]));
    assert.equal(jsonValues.length, 2, 'seed must contain public schema and definition JSON');
    assert.deepEqual(jsonValues[0], template.publicSchema);
    assert.deepEqual(jsonValues[1], template.definition);
    assert.equal(sha256CanonicalJson(jsonValues[1]), template.definitionHash);
    assert.ok(seed.includes(template.definitionHash));
    assert.doesNotMatch(seed, /local-mock-image|unit-model|gpt-image-2\.5-sunburst/);
});

test('SQL 窄函数与提交端共享原始 key 的 625 锁，回放专用模式在模板读取前禁止插入 run', () => {
    const sql = fs.readFileSync(path.join(__dirname, '../drizzle/0052_workflow_functions.sql'), 'utf8');
    const functionBody = sql.match(/CREATE FUNCTION public\.workflow_run_create\([\s\S]*?\$fn\$;/)?.[0];
    assert.ok(functionBody);
    assert.match(functionBody, /p_replay_only boolean/);
    assert.match(functionBody, /hashtextextended\(p_owner_id::text \|\| ':' \|\| p_idempotency_key, 625\)/);
    assert.match(functionBody, /IF p_replay_only THEN[\s\S]*?WORKFLOW_RUN_IDEMPOTENCY_CONFLICT[\s\S]*?END IF;[\s\S]*?FROM public\.workflow_templates/);
    assert.match(functionBody, /INSERT INTO public\.workflow_runs/);
    assert.match(sql, /workflow_run_create\(uuid,text,integer,uuid,text,text,text,boolean\)/);
});

test('0052 的 PL/pgSQL IF 括住 marker CASE，避免其 THEN 提前结束条件', () => {
    const sql = fs.readFileSync(path.join(__dirname, '../drizzle/0052_workflow_functions.sql'), 'utf8');
    const functionBody = sql.match(/CREATE FUNCTION public\.workflow_run_create\([\s\S]*?\$fn\$;/)?.[0];
    assert.ok(functionBody);
    const groupedCase = functionBody.match(/OR\s+\(CASE\b([^;]+?)\bEND\s*\)\s+OR task_row\.payload/);
    assert.ok(groupedCase, 'CASE 内层 THEN 必须位于括号内，不能成为 PL/pgSQL IF 的结束符');
    assert.match(groupedCase[1], /WHEN pg_catalog\.jsonb_typeof\(task_row\.payload\) = 'object'\s+AND pg_catalog\.jsonb_typeof\(task_row\.payload -> '_workflow'\) = 'object'/);
    assert.match(groupedCase[1], /THEN \(SELECT pg_catalog\.count\(\*\)\s+FROM pg_catalog\.jsonb_object_keys\(task_row\.payload -> '_workflow'\)\) <> 6\s+ELSE true/);
});

test('Worker 窄函数按持久 owner/task 锁定 run，核对 marker、结果和资产来源', () => {
    const sql = fs.readFileSync(path.join(__dirname, '../drizzle/0052_workflow_functions.sql'), 'utf8');
    const body = sql.match(/CREATE FUNCTION public\.workflow_run_attach_output\([\s\S]*?\$fn\$;/)?.[0];
    assert.ok(body);
    assert.match(body, /\(\s*p_owner_id uuid,\s*p_task_id uuid,\s*p_asset_id uuid\s*\)/);
    assert.match(body, /SECURITY DEFINER SET search_path = pg_catalog/);
    assert.match(body, /FROM public\.workflow_runs AS r\s+WHERE r\.task_id = p_task_id AND r\.owner_id = p_owner_id\s+FOR UPDATE/);
    assert.match(body, /IF run_row\.output_asset_id IS NOT NULL THEN[\s\S]*?WORKFLOW_OUTPUT_ALREADY_ATTACHED[\s\S]*?RETURN QUERY SELECT run_row\.id, run_row\.output_asset_id, false;[\s\S]*?FROM public\.generation_tasks/);
    assert.match(body, /task_row\.marker IS DISTINCT FROM pg_catalog\.jsonb_build_object\([\s\S]*?'idempotencyKeyHash', run_row\.idempotency_key_hash, 'requestFingerprint', run_row\.request_fingerprint/);
    assert.match(body, /task_row\.status IS DISTINCT FROM 'succeeded'[\s\S]*?task_row\.result ->> 'archive' IS DISTINCT FROM 'ready'[\s\S]*?task_row\.result ->> 'assetId' IS DISTINCT FROM p_asset_id::text/);
    assert.match(body, /a\.owner_id = p_owner_id\s+AND a\.status = 'ready' AND a\.media_type = 'image' AND a\.deleted_at IS NULL\s+AND a\.metadata ->> 'source' = 'provider' AND a\.metadata ->> 'taskId' = p_task_id::text/);
    assert.match(sql, /REVOKE ALL ON FUNCTION public\.workflow_run_attach_output\(uuid, uuid, uuid\) FROM PUBLIC/);
    assert.match(sql, /GRANT SELECT\(id,owner_id,media_type,status,deleted_at,metadata\) ON public\.assets TO %I/);
    assert.doesNotMatch(sql, /GRANT\s+(?:UPDATE|ALL)[^\n]*public\.assets/);
});

test('工作流 PostgreSQL fixture 是默认验收项，不独立连接或自动执行', () => {
    const { FIXTURE_NAME, checkWorkflowPersistence } = require('./fixtures/workflow-persistence-postgres.cjs');
    const runner = fs.readFileSync(path.join(__dirname, '../scripts/accept-database-local.js'), 'utf8');
    assert.equal(FIXTURE_NAME, 'workflow-persistence-postgres');
    assert.equal(typeof checkWorkflowPersistence, 'function');
    const wiring = runner.match(/await runFixture\(workflow\.FIXTURE_NAME,[\s\S]*?\);/)?.[0];
    assert.ok(wiring);
    assert.match(wiring, /withClient\(isolatedAdmin\.href, admin =>\s*withClient\(migrationUrl, migration/);
    assert.match(wiring, /admin, webPool: registrationPool, workerPool, cleanupPool, migration, names, record/);
    assert.doesNotMatch(wiring, /optIn|skipped/);
});

test('工作流 PostgreSQL fixture 在写入前拒绝非验收库和错误数据库连接', async () => {
    const { checkWorkflowPersistence } = require('./fixtures/workflow-persistence-postgres.cjs');
    let unexpectedQueries = 0;
    const forbidden = { query() { unexpectedQueries += 1; assert.fail('must not query a non-acceptance target'); } };
    await assert.rejects(checkWorkflowPersistence({ admin: forbidden, names: { database: 'pt_local_auth_ci_0123456789ab' } }), { code: 'ERR_ASSERTION' });
    assert.equal(unexpectedQueries, 0);
    const database = 'pt_acceptance_example_deadbe';
    for (const mismatch of [{ db: 'postgres' }, { port: 5432 }, { loopback: false }]) {
        let calls = 0;
        const admin = { async query(sql) {
            calls += 1;
            assert.match(sql, /^SELECT current_database\(\)/);
            return { rows: [{ db: database, port: 5433, loopback: true, role: 'postgres', ...mismatch }] };
        } };
        await assert.rejects(checkWorkflowPersistence({ admin, webPool: forbidden, names: { database } }), { code: 'ERR_ASSERTION' });
        assert.equal(calls, 1);
    }
});
