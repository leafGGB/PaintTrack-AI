const test = require('node:test');
const assert = require('node:assert/strict');
const { randomBytes, randomUUID } = require('node:crypto');
const { readFileSync } = require('node:fs');
const { join } = require('node:path');
const {
    CHARGED_SUBMISSION_DISABLED,
    SPECIAL_HOST_UNSUPPORTED,
    createWorkflowRunHandler,
} = require('../lib/server/workflowRunsHttp');
const { ModelRouteError } = require('../lib/server/tasks/modelRouteResolver');
const { createBuiltinImageBasicV1 } = require('../lib/server/tasks/workflowTemplateV1');
const { preparePricingVersion } = require('../lib/server/tasks/pricingQuote');

const ORIGIN = 'https://workflow.example';
const USER_ID = '00000000-0000-4000-8000-0000000000b1';
const TOKEN = randomBytes(32).toString('base64url');
const REQUEST_ID = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa';
const WORKFLOW_BODY = {
    templateId: 'builtin.image.basic',
    templateVersion: 1,
    inputs: { prompt: '一只戴墨镜的猫', aspectRatio: '1:1', qualityTier: '1k' },
    selection: { logicalModelId: 'catalog-image' },
};
const task = Object.freeze({
    id: '00000000-0000-4000-8000-0000000000c1',
    taskType: 'image.generate',
    status: 'queued',
    createdAt: '2026-12-23T06:00:00.000Z',
    updatedAt: '2026-12-23T06:00:00.000Z',
    completedAt: null,
    cancelRequestedAt: null,
    result: null,
    errorCode: null,
});
const workflow = Object.freeze({
    runId: '00000000-0000-4000-8000-0000000000d1',
    templateId: 'builtin.image.basic',
    templateVersion: 1,
    outputAssetId: null,
});

function sink() {
    return { records: [], info(value) { this.records.push(value); }, warn(value) { this.records.push(value); }, error(value) { this.records.push(value); } };
}

function database({ authenticated = true, role = 'user', authLevel = 'password', pool = {} } = {}) {
    return {
        $client: pool,
        async execute() {
            return { rows: authenticated ? [{ id: USER_ID, role, auth_level: authLevel,
                email_verified_at: new Date(), created_at: new Date(),
                mfa_verified_at: authLevel === 'mfa' ? new Date() : null, step_up_verified_at: null }] : [] };
        },
    };
}

function request({ body = WORKFLOW_BODY, method = 'POST', origin = ORIGIN, cookie = `painttrack_session=${TOKEN}`,
    idempotencyKey = 'workflow-key-0001', requestId = REQUEST_ID } = {}) {
    const headers = { 'content-type': 'application/json', 'x-request-id': requestId };
    if (origin !== null) headers.origin = origin;
    if (cookie) headers.cookie = cookie;
    if (idempotencyKey !== null) headers['idempotency-key'] = idempotencyKey;
    return new Request(`${ORIGIN}/api/workflows/runs`, {
        method,
        headers,
        ...(method === 'POST' ? { body: JSON.stringify(body) } : {}),
    });
}

function handlerFixture({ environment = { APP_BASE_URL: ORIGIN, NODE_ENV: 'production',
    PAINTTRACK_CHARGED_SUBMISSION: '1', PAINTTRACK_CHARGED_DB_CATALOG: '1' },
service = { async submitWorkflow() { return { task, workflow, credit: { tenths: '7', quoteId: 'quote-1', reserved: true }, replayed: false }; } },
    authenticated = true, role = 'user', authLevel = 'password', sink: logSink = sink() } = {}) {
    const calls = [];
    const handler = createWorkflowRunHandler({
        database: database({ authenticated, role, authLevel, pool: {} }),
        environment,
        sink: logSink,
        serviceFactory: ({ pool, localMock }) => {
            calls.push({ pool, localMock });
            return service;
        },
    });
    return { handler, calls, sink: logSink };
}

// Only the PostgreSQL boundary is substituted: no service factory, resolver or quote stub.
function databaseCatalogFixture({ credentialVersion = 2, adapterType = 'myvigna-image', localMock = false } = {}) {
    let admissionError;
    let admissionRows = [{ readiness_id: '00000000-0000-4000-8000-0000000000e5' }];
    const modelId = localMock ? 'local-mock-image' : WORKFLOW_BODY.selection.logicalModelId;
    const modelPk = localMock ? 'c1111111-1111-4111-8111-111111111111' : '00000000-0000-4000-8000-0000000000e1';
    const upstreamName = 'fixture-provider-t2i';
    const version = 4;
    const definition = createBuiltinImageBasicV1();
    const config = {
        modelId, modelVersion: version, pricingVersion: 'catalog-v4', enabled: true,
        templateType: 'image_resolution_quantity', currencyUnit: 'credit_tenths',
        roundingMode: 'ceil_to_atom', precisionVersion: 'integer_rational_ms_v1',
        roundingModeVersion: 'ceil_to_atom_v1', quantityMode: 'per_unit', maxOutputCount: 1,
        resolutions: [{ resolutionKey: '1024x1024', enabled: true, unitPriceTenths: '7' }],
    };
    const effective = '1'; // fixed fixture time relative to the simulated PG clock
    const prepared = preparePricingVersion({ config, publishedAtUs: effective, publicationMode: 'immediate',
        effectiveFromUs: effective, revokedAtUs: null, cancelledAtUs: null });
    const projection = {
        logical_model_pk: modelPk, logical_model_id: modelId, display_name: 'Catalog image',
        logical_media_type: 'image', logical_enabled: true, catalog_version: version,
        supported_operations: ['image.generate'], parameter_schema: null, sort_order: 0,
        binding_id: '00000000-0000-4000-8000-0000000000e2', binding_priority: 1,
        is_primary: true, binding_enabled: true, binding_version: 1,
        provider_model_pk: '00000000-0000-4000-8000-0000000000e3', provider_model_enabled: true,
        provider_media_type: 'image', upstream_model_name: upstreamName, operation_profile: 'image.generate',
        capabilities: { operations: ['image.generate'], qualityTiers: ['1k', '2k'], adapterVersion: '1' },
        request_mapping_version: 1, response_mapping_version: 1, validation_state: 'verified',
        provider_instance_pk: '00000000-0000-4000-8000-0000000000e4', provider_instance_enabled: true,
        adapter_type: adapterType, config_version: 3, credential_version: credentialVersion,
    };
    const calls = [];
    const errors = [];
    const row = value => ({ rows: value ? [value] : [] });
    let prior;
    const charge = { quote_id: 'quote-1', credit_tenths: '7', event_id: 'fixture-event' };
    const sql = {
        async query(text, values) {
            calls.push({ text, values });
            if (/^(BEGIN ISOLATION LEVEL READ COMMITTED|COMMIT|ROLLBACK)$/.test(text) || text.includes('pg_advisory_xact_lock')) return row();
            if (/^SELECT (1|\*) FROM public\.generation_tasks/.test(text)) return row(prior);
            if (text.includes('workflow_template_for_execution')) return row({
                template_id: definition.templateId, template_version: definition.templateVersion,
                contract_version: definition.contractVersion, catalog_policy_version: definition.catalogPolicyVersion,
                pricing_policy_version: definition.pricingPolicyVersion, definition_hash: definition.definitionHash,
                definition: definition.definition, public_schema: definition.publicSchema,
            });
            if (text.includes('FROM logical_models AS lm')) return row(projection);
            if (text.startsWith('SELECT id FROM public.logical_models')) return row({ id: modelPk });
            if (text.startsWith('SELECT id, logical_model_id, media_type, enabled, catalog_version') && localMock) return row({
                id: modelPk, logical_model_id: modelId, catalog_version: version, enabled: true,
                media_type: 'image', supported_operations: ['image.generate'],
            });
            if (text.startsWith('SELECT id, logical_model_id, catalog_version')) return row({
                id: modelPk, logical_model_id: modelId, catalog_version: version, enabled: true,
                media_type: 'image', supported_operations: ['image.generate'],
            });
            if (text.includes('workflow_worker_readiness_admit')) {
                if (admissionError) throw admissionError;
                return { rows: admissionRows };
            }
            if (text.includes('pricing_versions_for_submission')) return row({
                id: 'fixture-price', pricing_version: config.pricingVersion, config, config_hash: prepared.configHash,
                effective_from_us: effective, published_at_us: effective, publication_mode: 'immediate', revoked_at_us: null, cancelled_at_us: null,
            });
            if (text.includes('pg_catalog.clock_timestamp')) return row({ us: '2' });
            if (text.startsWith('INSERT INTO public.generation_tasks')) {
                prior = { id: task.id, request_fingerprint: values[2], owner_id: values[0],
                    task_type: values[3], status: 'queued', created_at: task.createdAt, updated_at: task.updatedAt };
                return row(prior);
            }
            if (text.includes('credit_charge_task_verified')) return row(charge);
            if (text.includes('workflow_run_create')) return row({
                run_id: workflow.runId, task_id: prior.id, output_asset_id: null, replayed: values[7],
            });
            errors.push(text);
            throw new Error('Unexpected SQL in workflow fixture');
        },
    };
    const pool = { ...sql, async connect() { return { ...sql, release() {} }; } };
    const handler = createWorkflowRunHandler({ database: database({ pool }), sink: sink(),
        environment: { APP_BASE_URL: ORIGIN, PAINTTRACK_CHARGED_SUBMISSION: '1', ...(localMock
            ? { NODE_ENV: 'development', PAINTTRACK_LOCAL_INTERNAL_GUARD: '1', PAINTTRACK_LOCAL_MOCK_ROUTING: '1' }
            : { NODE_ENV: 'production', PAINTTRACK_CHARGED_DB_CATALOG: '1' }) } });
    return { handler, calls, errors, modelPk, upstreamName, version,
        rejectAdmission(error) { admissionError = error; }, setAdmissionRows(rows) { admissionRows = rows; } };
}

test('工作流正式路由只导出动态 Node POST', () => {
    const source = readFileSync(join(__dirname, '../app/api/workflows/runs/route.js'), 'utf8');
    assert.match(source, /POST = createWorkflowRunHandler\(\)/);
    assert.match(source, /dynamic = 'force-dynamic'/);
    assert.doesNotMatch(source, /\b(GET|PUT|PATCH|DELETE)\b/);
});

test('工作流 POST 从会话取 owner，调用 submitWorkflow，并返回公开 task/run/credit', async () => {
    const fixture = handlerFixture();
    const response = await fixture.handler(request());
    assert.equal(response.status, 201);
    assert.equal(response.headers.get('cache-control'), 'no-store');
    assert.equal(response.headers.get('vary'), 'Cookie');
    assert.equal(response.headers.get('x-request-id'), REQUEST_ID);
    assert.equal(response.headers.get('idempotency-replayed'), 'false');
    assert.deepEqual(await response.json(), { task, workflow, credit: { tenths: '7', quoteId: 'quote-1', reserved: true } });
    assert.deepEqual(fixture.calls, [{ pool: {}, localMock: false }]);
    assert.match(fixture.sink.records.join(''), /workflow\.run\.create/);
    assert.doesNotMatch(fixture.sink.records.join(''), /一只戴墨镜的猫|workflow-key-0001/);
});

test('正式目录路径解析非 Mock 主绑定、写入路由快照并重放同一工作流', async () => {
    const fixture = databaseCatalogFixture();
    const response = await fixture.handler(request());
    const body = await response.json();
    assert.deepEqual(fixture.errors, []);
    assert.equal(response.status, 201, JSON.stringify(body));
    assert.equal(response.headers.get('idempotency-replayed'), 'false');
    assert.deepEqual(body, { task, workflow, credit: { quoteId: 'quote-1', tenths: '7', reserved: true } });
    const calls = fixture.calls;
    const catalogIndex = calls.findIndex(call => call.text.includes('FROM logical_models AS lm'));
    const insertIndex = calls.findIndex(call => call.text.startsWith('INSERT INTO public.generation_tasks'));
    const chargeIndex = calls.findIndex(call => call.text.includes('credit_charge_task_verified'));
    const runIndex = calls.findIndex(call => call.text.includes('workflow_run_create'));
    const modelIndex = calls.findIndex(call => call.text.startsWith('SELECT id, logical_model_id, catalog_version'));
    const admissionIndex = calls.findIndex(call => call.text.includes('workflow_worker_readiness_admit'));
    const priceIndex = calls.findIndex(call => call.text.includes('pricing_versions_for_submission'));
    assert.ok(catalogIndex >= 0 && catalogIndex < modelIndex && modelIndex < admissionIndex && admissionIndex < priceIndex);
    assert.ok(priceIndex < insertIndex && insertIndex < chargeIndex && chargeIndex < runIndex);
    const [, , , , admittedSnapshot, admittedCapability] = calls[admissionIndex].values;
    assert.deepEqual(calls[admissionIndex].values.slice(0, 4), ['image.generate', fixture.modelPk, calls[insertIndex].values[8], calls[insertIndex].values[9]]);
    assert.deepEqual(JSON.parse(admittedSnapshot), JSON.parse(calls[insertIndex].values[7]));
    assert.deepEqual(JSON.parse(admittedCapability), { taskType: 'image.generate', mediaType: 'image',
        operation: 'image.generate', qualityTiers: ['1k'], outputCount: 1, inputAssets: [] });
    assert.deepEqual(calls[catalogIndex].values, [WORKFLOW_BODY.selection.logicalModelId]);
    assert.equal(calls[insertIndex].values[0], USER_ID);
    assert.equal(calls[insertIndex].values[6], fixture.modelPk);
    const payload = JSON.parse(calls[insertIndex].values[4]);
    assert.equal(payload._workflow.templateId, WORKFLOW_BODY.templateId);
    assert.equal(payload.outputCount, 1);
    const snapshot = JSON.parse(calls[insertIndex].values[7]);
    assert.equal(snapshot.adapterType, 'myvigna-image');
    assert.equal(snapshot.upstreamModelName, fixture.upstreamName);
    assert.equal(snapshot.logicalModelVersion, fixture.version);
    assert.equal(snapshot.credentialRefVersion, 2);
    assert.equal(calls[chargeIndex].values[5], '7');
    assert.equal(calls[runIndex].values[7], false);
    assert.equal(calls.at(-1).text, 'COMMIT');

    const beforeReplay = calls.length;
    fixture.rejectAdmission(Object.assign(new Error('WORKFLOW_WORKER_READINESS_UNAVAILABLE'), { code: '55000' }));
    const replay = await fixture.handler(request());
    assert.equal(replay.status, 200);
    assert.equal(replay.headers.get('idempotency-replayed'), 'true');
    assert.deepEqual(await replay.json(), body);
    const replayCalls = calls.slice(beforeReplay);
    assert.ok(replayCalls.some(call => call.text.includes('workflow_run_create') && call.values[7] === true));
    assert.ok(replayCalls.some(call => call.text === 'SELECT * FROM public.credit_charge_task_verified($1,$2)'));
    assert.equal(replayCalls.some(call => /INSERT INTO|readiness_admit|pricing_versions_for_submission|FROM logical_models AS lm/.test(call.text)), false);
});

test('正式目录的 Mock 绑定也需要 readiness；拒绝后回滚且不读取价格或写入', async () => {
    const fixture = databaseCatalogFixture({ adapterType: 'mock' });
    fixture.rejectAdmission(Object.assign(new Error('WORKFLOW_WORKER_READINESS_UNAVAILABLE'), { code: '55000' }));
    const response = await fixture.handler(request());
    assert.equal(response.status, 503);
    assert.equal((await response.json()).error.code, 'WORKFLOW_WORKER_READINESS_UNAVAILABLE');
    assert.deepEqual(fixture.errors, []);
    assert.equal(JSON.parse(fixture.calls.find(call => call.text.includes('readiness_admit')).values[4]).adapterType, 'mock');
    assert.equal(fixture.calls.some(call => /pricing_versions_for_submission|clock_timestamp|INSERT INTO|credit_charge_task|workflow_run_create/.test(call.text)), false);
    assert.equal(fixture.calls.at(-1).text, 'ROLLBACK');
    assert.equal(fixture.calls.some(call => call.text === 'COMMIT'), false);
});

test('首次受理只接受单行 UUID；缺失、空值、非法值和多行均回滚且不计价', async () => {
    const valid = { readiness_id: '00000000-0000-4000-8000-0000000000e5' };
    for (const rows of [[], [{ readiness_id: null }], [{ readiness_id: 'not-a-uuid' }], [valid, valid]]) {
        const fixture = databaseCatalogFixture();
        fixture.setAdmissionRows(rows);
        const response = await fixture.handler(request());
        assert.equal(response.status, 503);
        assert.equal((await response.json()).error.code, 'WORKFLOW_WORKER_READINESS_UNAVAILABLE');
        assert.equal(fixture.calls.filter(call => call.text.includes('readiness_admit')).length, 1);
        assert.equal(fixture.calls.at(-1).text, 'ROLLBACK');
        assert.equal(fixture.calls.some(call => /pricing_versions_for_submission|clock_timestamp|INSERT INTO|credit_charge_task|workflow_run_create|^COMMIT$/.test(call.text)), false);
    }
});

test('正式目录即使声明 2k，V1 首次提交也不会读 readiness 或计价', async () => {
    const fixture = databaseCatalogFixture();
    const response = await fixture.handler(request({ body: { ...WORKFLOW_BODY, inputs: { ...WORKFLOW_BODY.inputs, qualityTier: '2k' } } }));
    assert.equal(response.status, 409);
    assert.equal((await response.json()).error.code, 'MODEL_PARAMETERS_UNSUPPORTED');
    assert.ok(fixture.calls.some(call => call.text.startsWith('SELECT id, logical_model_id, catalog_version')));
    assert.equal(fixture.calls.at(-1).text, 'ROLLBACK');
    assert.equal(fixture.calls.some(call => /readiness_admit|pricing_versions_for_submission|INSERT INTO/.test(call.text)), false);
});

test('显式本地收费 Mock 走真实合成目录，仅固定合成路由跳过 readiness', async () => {
    const fixture = databaseCatalogFixture({ localMock: true });
    fixture.setAdmissionRows([]);
    const response = await fixture.handler(request({ body: { ...WORKFLOW_BODY, selection: { logicalModelId: 'local-mock-image' } } }));
    const body = await response.json();
    assert.equal(response.status, 201, JSON.stringify(body));
    assert.equal(body.credit.tenths, '7');
    const insert = fixture.calls.find(call => call.text.startsWith('INSERT INTO public.generation_tasks'));
    assert.equal(insert.values[6], 'c1111111-1111-4111-8111-111111111111');
    const snapshot = JSON.parse(insert.values[7]);
    assert.deepEqual([snapshot.logicalModelId, snapshot.adapterType, snapshot.providerInstanceId, snapshot.bindingId, snapshot.providerModelId],
        ['local-mock-image', 'mock', 'local-mock-provider', 'synthetic-image-binding', 'synthetic-image-model']);
    assert.equal(fixture.calls.some(call => /readiness_admit|FROM logical_models AS lm/.test(call.text)), false);
    assert.equal(fixture.calls.at(-1).text, 'COMMIT');
});

test('正式目录缺少凭据版本时拒绝提交，不写任务、积分或运行', async () => {
    const fixture = databaseCatalogFixture({ credentialVersion: 0 });
    const response = await fixture.handler(request());
    assert.deepEqual(fixture.errors, []);
    assert.equal(response.status, 503);
    assert.equal((await response.json()).error.code, 'MODEL_ROUTE_INVALID');
    assert.ok(fixture.calls.some(call => call.text.includes('FROM logical_models AS lm')));
    assert.equal(fixture.calls.some(call => /INSERT INTO|credit_charge_task_verified|workflow_run_create/.test(call.text)), false);
});

test('同一幂等键重放返回 200 和标记，不改变响应公开形状', async () => {
    const fixture = handlerFixture({ service: { async submitWorkflow(input) {
        assert.equal(input.ownerId, USER_ID);
        return { task, workflow, credit: { tenths: '7', quoteId: 'quote-1', reserved: true }, replayed: true };
    } } });
    const response = await fixture.handler(request());
    assert.equal(response.status, 200);
    assert.equal(response.headers.get('idempotency-replayed'), 'true');
    assert.deepEqual(Object.keys(await response.json()), ['task', 'workflow', 'credit']);
});

test('请求顶层和嵌套字段均闭合校验，伪造 owner/执行字段在服务调用前拒绝', async () => {
    for (const body of [
        { ...WORKFLOW_BODY, ownerId: USER_ID },
        { ...WORKFLOW_BODY, taskType: 'image.generate' },
        { ...WORKFLOW_BODY, inputs: { ...WORKFLOW_BODY.inputs, providerId: 'secret-provider' } },
        { ...WORKFLOW_BODY, selection: { ...WORKFLOW_BODY.selection, routeSnapshot: {} } },
    ]) {
        let calls = 0;
        const fixture = handlerFixture({ service: { async submitWorkflow() { calls += 1; } } });
        const response = await fixture.handler(request({ body }));
        assert.equal(response.status, 400);
        assert.equal((await response.json()).error.code, 'INVALID_WORKFLOW_REQUEST');
        assert.equal(calls, 0);
    }
});

test('工作流写链拒绝跨源、未登录、密码级管理员和非 POST 请求', async () => {
    const cases = [
        [request({ origin: 'https://evil.example' }), 403, 'ORIGIN_REJECTED'],
        [request({ cookie: null }), 401, 'UNAUTHENTICATED'],
        [handlerFixture({ role: 'admin', authLevel: 'password' }).handler, 403, 'MFA_REQUIRED'],
        [request({ method: 'GET' }), 405, 'METHOD_NOT_ALLOWED'],
    ];
    for (const [subject, expectedStatus, expectedCode] of cases) {
        const response = typeof subject === 'function' ? await subject(request()) : await handlerFixture().handler(subject);
        assert.equal(response.status, expectedStatus);
        assert.equal((await response.json()).error.code, expectedCode);
    }
});

test('收费关闭、特殊宿主和收费 Mock 宿主门禁均失败关闭', async () => {
    const disabled = handlerFixture({ environment: { APP_BASE_URL: ORIGIN, NODE_ENV: 'production' } });
    let response = await disabled.handler(request());
    assert.equal(response.status, 503);
    assert.equal((await response.json()).error.code, CHARGED_SUBMISSION_DISABLED);

    const special = handlerFixture({ environment: { APP_BASE_URL: ORIGIN, NODE_ENV: 'development',
        PAINTTRACK_CHARGED_SUBMISSION: '1', PAINTTRACK_CHARGED_DB_CATALOG: '1', PAINTTRACK_LOCAL_CONTROLLED_IMAGE: '1' } });
    response = await special.handler(request());
    assert.equal(response.status, 503);
    assert.equal((await response.json()).error.code, SPECIAL_HOST_UNSUPPORTED);

    const invalidMock = handlerFixture({ environment: { APP_BASE_URL: ORIGIN, NODE_ENV: 'production',
        PAINTTRACK_CHARGED_SUBMISSION: '1', PAINTTRACK_LOCAL_MOCK_ROUTING: '1' } });
    response = await invalidMock.handler(request());
    assert.equal(response.status, 503);
    assert.equal((await response.json()).error.code, 'LOCAL_MOCK_ROUTING_FORBIDDEN');

    const mock = handlerFixture({ environment: { APP_BASE_URL: ORIGIN, NODE_ENV: 'development',
        PAINTTRACK_LOCAL_INTERNAL_GUARD: '1', PAINTTRACK_LOCAL_MOCK_ROUTING: '1', PAINTTRACK_CHARGED_SUBMISSION: '1' } });
    response = await mock.handler(request());
    assert.equal(response.status, 201);
    assert.equal(mock.calls[0].localMock, true);
});

test('缺失幂等键、非 JSON 和服务异常均返回固定脱敏错误', async () => {
    const fixture = handlerFixture();
    let response = await fixture.handler(request({ idempotencyKey: null }));
    assert.equal(response.status, 400);
    assert.equal((await response.json()).error.code, 'IDEMPOTENCY_KEY_REQUIRED');

    const wrongType = new Request(`${ORIGIN}/api/workflows/runs`, {
        method: 'POST', headers: { origin: ORIGIN, cookie: `painttrack_session=${TOKEN}`, 'idempotency-key': 'workflow-key-0002', 'content-type': 'text/plain' }, body: '{}',
    });
    response = await fixture.handler(wrongType);
    assert.equal(response.status, 415);
    assert.equal((await response.json()).error.code, 'INVALID_CONTENT_TYPE');

    const failed = handlerFixture({ service: { async submitWorkflow() { throw new Error('private SQL and prompt'); } } });
    response = await failed.handler(request());
    assert.equal(response.status, 503);
    assert.equal((await response.text()).includes('private SQL and prompt'), false);
    assert.equal(failed.sink.records.join('').includes('private SQL and prompt'), false);
});

test('收费打开但 DB 目录未授权时拒绝，目录不可用也不回落普通任务提交', async () => {
    const gateClosed = handlerFixture({ environment: { APP_BASE_URL: ORIGIN, NODE_ENV: 'production',
        PAINTTRACK_CHARGED_SUBMISSION: '1' } });
    let response = await gateClosed.handler(request());
    assert.equal(response.status, 503);
    assert.equal((await response.json()).error.code, 'CHARGED_DB_CATALOG_DISABLED');

    let ordinaryFallbackCalls = 0;
    const unavailable = handlerFixture({ service: {
        async submitWorkflow() { throw new ModelRouteError('CATALOG_UNAVAILABLE', 'private catalog detail', 503); },
        async submit() { ordinaryFallbackCalls += 1; },
    } });
    response = await unavailable.handler(request());
    assert.equal(response.status, 503);
    assert.equal((await response.json()).error.code, 'CATALOG_UNAVAILABLE');
    assert.equal(ordinaryFallbackCalls, 0);
    assert.equal(unavailable.sink.records.join('').includes('private catalog detail'), false);
});
