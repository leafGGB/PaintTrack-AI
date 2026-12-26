const test = require('node:test');
const assert = require('node:assert/strict');
const { randomBytes } = require('node:crypto');
const {
    createChargedTaskHandler,
    createTaskCancelHandler,
    createTaskDetailHandler,
    createTaskHandler,
    createRoutedTaskHandler,
    createTasksHandler,
} = require('../lib/server/tasks/taskHttp');
const { TaskApiError } = require('../lib/server/tasks/taskSubmission');
const { createDbModelCatalog } = require('../lib/server/tasks/modelCatalogDb');
const { FLAG: TRUSTED_IMAGE_FLAG, READY_HEADER, MODEL_ID, approvedEntry, assertTrustedImageRoute,
    assertTrustedImageSubmission } = require('../lib/server/tasks/localTrustedImage');

const USER_ID = '00000000-0000-4000-8000-0000000000b1';
const ORIGIN = 'https://app.example';
const TOKEN = randomBytes(32).toString('base64url');

function createSink() {
    return {
        records: [],
        info(value) { this.records.push(value); },
        warn(value) { this.records.push(value); },
        error(value) { this.records.push(value); },
    };
}

function fakeDatabase({ role = 'user', authLevel = 'password' } = {}) {
    return {
        $client: {},
        async execute() {
            return { rows: [{
                id: USER_ID,
                role,
                auth_level: authLevel,
                mfa_verified_at: authLevel === 'mfa' ? new Date() : null,
                step_up_verified_at: null,
            }] };
        },
    };
}

function makeRequest({
    method = 'POST', origin = ORIGIN, cookie = `painttrack_session=${TOKEN}`,
    idempotencyKey = 'request-key-0001', contentType = 'application/json',
    body = JSON.stringify({ taskType: 'image.generate', payload: { logicalModelId: 'test-image', prompt: 'a cat', aspectRatio: '1:1', qualityTier: '1k', size: '1024x1024', outputCount: 1 } }),
} = {}) {
    const headers = {};
    if (origin !== null) headers.origin = origin;
    if (cookie) headers.cookie = cookie;
    if (idempotencyKey !== null) headers['idempotency-key'] = idempotencyKey;
    if (contentType !== null) headers['content-type'] = contentType;
    return new Request(`${ORIGIN}/api/tasks`, {
        method,
        headers,
        ...(method === 'POST' ? { body } : {}),
    });
}

function createHandler(service, sink = createSink(), database = fakeDatabase()) {
    return {
        sink,
        handler: createTaskHandler({
            database,
            environment: { APP_BASE_URL: ORIGIN, NODE_ENV: 'production' },
            sink,
            serviceFactory: () => service,
        }),
    };
}

const task = Object.freeze({
    id: '00000000-0000-4000-8000-0000000000c1',
    taskType: 'image.generate',
    status: 'queued',
    createdAt: '2026-11-09T02:00:00.000Z',
    updatedAt: '2026-11-09T02:00:00.000Z',
    completedAt: null,
    cancelRequestedAt: null,
    result: null,
    errorCode: null,
});

function trustedDatabaseRow({ catalogVersion = 1, includeBinding = true } = {}) {
    const model = approvedEntry();
    const binding = model.bindings[0];
    return {
        logical_model_pk: model.id,
        logical_model_id: model.logicalModelId,
        display_name: 'Local Trusted Image (Synthetic)',
        logical_media_type: model.mediaType,
        supported_operations: model.supportedOperations,
        parameter_schema: null,
        parameter_schema_version: null,
        logical_enabled: true,
        catalog_version: catalogVersion,
        sort_order: 0,
        binding_id: includeBinding ? binding.id : null,
        binding_priority: includeBinding ? 1 : null,
        is_primary: includeBinding ? true : null,
        binding_enabled: includeBinding ? true : null,
        binding_version: includeBinding ? binding.bindingVersion : null,
        provider_model_pk: includeBinding ? binding.providerModel.id : null,
        upstream_model_name: includeBinding ? binding.providerModel.upstreamModelName : null,
        provider_media_type: includeBinding ? binding.providerModel.mediaType : null,
        operation_profile: includeBinding ? binding.providerModel.operationProfile : null,
        capabilities: includeBinding ? binding.providerModel.capabilities : null,
        request_mapping_version: includeBinding ? binding.providerModel.requestMappingVersion : null,
        response_mapping_version: includeBinding ? binding.providerModel.responseMappingVersion : null,
        validation_state: includeBinding ? binding.providerModel.validationState : null,
        provider_model_enabled: includeBinding ? true : null,
        provider_instance_pk: includeBinding ? binding.providerInstance.id : null,
        adapter_type: includeBinding ? binding.providerInstance.adapterType : null,
        config_version: includeBinding ? binding.providerInstance.configVersion : null,
        credential_version: includeBinding ? binding.providerInstance.credentialVersion : null,
        provider_instance_enabled: includeBinding ? true : null,
    };
}

test('trusted routed HTTP factory rejects absent catalog and service overrides', () => {
    assert.throws(() => createRoutedTaskHandler(), TypeError);
    assert.throws(() => createRoutedTaskHandler({ catalog: { getLogicalModel() {} }, serviceFactory() {} }), TypeError);
});

test('routed 工厂要求目录来源二选一：固定目录或按请求建目录', () => {
    // 两个都给 = 说不清用哪份目录；一个都不给 = 提交不锁路由（#119 的缺陷形态）。
    assert.throws(() => createRoutedTaskHandler({
        catalog: { getLogicalModel() {} }, catalogFactory: () => ({ getLogicalModel() {} }),
    }), TypeError);
    assert.throws(() => createRoutedTaskHandler({ catalogFactory: 'not-a-function' }), TypeError);
    assert.doesNotThrow(() => createRoutedTaskHandler({ catalogFactory: () => ({ getLogicalModel() {} }) }));
});

test('数据库目录查不动时返回 503 CATALOG_UNAVAILABLE，且不回落到免费提交', async () => {
    const sink = createSink();
    const db = fakeDatabase();
    const statements = [];
    // 池：`connect` 借出事务连接，`query` 供目录读取（真实实现在池上直接查）。
    db.$client = {
        async connect() {
            return {
                release() {},
                async query(text) {
                    statements.push(text);
                    if (/FOR SHARE/.test(text)) return { rowCount: 0, rows: [] };
                    return { rowCount: 0, rows: [] };
                },
            };
        },
        async query(text) {
            statements.push(text);
            // 42501：runtime 角色缺列。绝不能被解释成「目录里没这个模型」。
            throw Object.assign(new Error('permission denied for table provider_models'), { code: '42501' });
        },
    };
    const handler = createRoutedTaskHandler({
        database: db,
        environment: { APP_BASE_URL: ORIGIN, NODE_ENV: 'production' },
        sink,
        catalogFactory: ({ pool }) => createDbModelCatalog({ pool }),
    });
    const response = await handler(makeRequest());
    assert.equal(response.status, 503);
    const body = await response.json();
    assert.equal(body.error.code, 'CATALOG_UNAVAILABLE');
    // 必须真的查过目录：一条都没查就 503，说明是别的故障顶替了这个判据。
    assert.ok(statements.some((sql) => /FROM logical_models AS lm/.test(sql)));
    // 不回落 legacy INSERT：没有任何不带快照列的插入语句被发出。
    assert.equal(statements.some((sql) => /INSERT INTO generation_tasks[\s\S]*route_snapshot/.test(sql)), false);
});

test('charged HTTP factory rejects absent catalog and service overrides', () => {
    assert.throws(() => createChargedTaskHandler(), TypeError);
    assert.throws(() => createChargedTaskHandler({ catalog: { getLogicalModel() {} }, serviceFactory() {} }), TypeError);
});

test('收费工厂要求目录来源二选一：固定目录或按请求建目录', () => {
    // 与 routed 版同一形状：都给说不清用哪份目录，都不给等于「提交不锁路由」。
    assert.throws(() => createChargedTaskHandler({
        catalog: { getLogicalModel() {} }, catalogFactory: () => ({ getLogicalModel() {} }),
    }), TypeError);
    assert.throws(() => createChargedTaskHandler({ catalogFactory: 'not-a-function' }), TypeError);
    assert.doesNotThrow(() => createChargedTaskHandler({ catalog: { getLogicalModel() {} } }));
    assert.doesNotThrow(() => createChargedTaskHandler({ catalogFactory: () => ({ getLogicalModel() {} }) }));
});

test('收费路径的数据库目录按请求取池构造，不跨请求复用解析器', async () => {
    const sink = createSink();
    const db = fakeDatabase();
    // 解析失败必须在开事务之前发生，所以这个池一旦被 connect 就是回归。
    // 池级 `query` 是重放预查询入口（S3）：这里一律返回「没有同键任务」。
    const poolQueries = [];
    const pool = {
        async query(text, values) { poolQueries.push({ text, values }); return { rows: [] }; },
        async connect() { throw new Error('charged resolution must not open a transaction'); },
    };
    db.$client = pool;
    const calls = [];
    const handler = createChargedTaskHandler({
        database: db,
        environment: { APP_BASE_URL: ORIGIN, NODE_ENV: 'production' },
        sink,
        catalogFactory: ({ pool: received }) => {
            // 目录返回 null：解析器抛 MODEL_UNAVAILABLE(409)，足以证明工厂产出的目录真的被用上了。
            const catalog = { async getLogicalModel() { return null; } };
            calls.push({ received, catalog });
            return catalog;
        },
    });

    const first = await handler(makeRequest());
    const second = await handler(makeRequest({ idempotencyKey: 'request-key-0002' }));
    assert.equal(first.status, 409);
    assert.equal((await first.json()).error.code, 'MODEL_UNAVAILABLE');
    assert.equal(second.status, 409);
    // 每请求一次工厂调用：共享解析器实例会退化成 1 次，并可能持有已关闭的池。
    assert.equal(calls.length, 2);
    assert.ok(calls.every((call) => call.received === pool));
    assert.notEqual(calls[0].catalog, calls[1].catalog);
    // 预查询按请求各一次，且始终带 owner + 幂等键，不是全表探测。
    assert.equal(poolQueries.length, 2);
    assert.ok(poolQueries.every((entry) => /WHERE owner_id = \$1 AND idempotency_key = \$2/.test(entry.text)));
});

test('收费提交在响应里带上本单费用，免费入口保持既有形状', async () => {
    const charged = createHandler({ async submit() {
        return { task, replayed: false, credit: { tenths: '7', quoteId: 'quote-1', reserved: true } };
    } });
    const chargedResponse = await charged.handler(makeRequest());
    assert.equal(chargedResponse.status, 201);
    assert.equal(chargedResponse.headers.get('Idempotency-Replayed'), 'false');
    const chargedBody = await chargedResponse.json();
    assert.equal(chargedBody.task.id, task.id);
    assert.deepEqual(chargedBody.credit, { tenths: '7', quoteId: 'quote-1', reserved: true });

    const free = createHandler({ async submit() { return { task, replayed: false, credit: undefined }; } });
    const freeBody = await (await free.handler(makeRequest())).json();
    assert.deepEqual(Object.keys(freeBody), ['task']);
});

test('余额不足在HTTP层映射为402，且不回显数据库细节', async () => {
    const sink = createSink();
    const { handler } = createHandler({ async submit() {
        throw new TaskApiError('CREDIT_INSUFFICIENT', 402);
    } }, sink);
    const response = await handler(makeRequest());
    assert.equal(response.status, 402);
    assert.deepEqual(Object.keys(await response.json()), ['error']);
    assert.equal(JSON.stringify(sink.records).includes('credit_accounts'), false);
});

test('routed HTTP with no route rolls back without INSERT or internal configuration queries', async () => {
    const sql = [];
    const db = fakeDatabase();
    db.$client = { async connect() { return { release() {}, async query(text) {
        sql.push(text); return { rowCount: 0, rows: [] };
    } }; } };
    let calls = 0;
    const sink = createSink();
    const handler = createRoutedTaskHandler({ database: db, sink,
        environment: { APP_BASE_URL: ORIGIN, NODE_ENV: 'production' },
        catalog: { async getLogicalModel(id) { calls++; assert.equal(id, 'image-alpha'); return null; } },
    });
    const response = await handler(makeRequest({ body: JSON.stringify({ taskType: 'image.generate',
        payload: { logicalModelId: 'image-alpha', prompt: 'test', aspectRatio: '1:1', qualityTier: '1k', size: '1024x1024', outputCount: 1 } }) }));
    assert.equal(response.status, 409);
    assert.equal((await response.json()).error.code, 'MODEL_UNAVAILABLE');
    assert.equal(calls, 1);
    assert.ok(sql.includes('ROLLBACK'));
    assert.ok(!sql.some(text => /INSERT|provider_instances|provider_models|route_bindings/i.test(text)));
});

test('trusted database route requires standard session, launcher readiness, and exact approved snapshot', async () => {
    const secret = 'a'.repeat(64);
    const suffix = 'aabbccddeeff';
    const database = `pt_local_auth_tw_${suffix}`;
    const environment = {
        APP_BASE_URL: ORIGIN,
        NODE_ENV: 'development',
        PAINTTRACK_LOCAL_INTERNAL_GUARD: '1',
        [TRUSTED_IMAGE_FLAG]: '1',
        PAINTTRACK_LOCAL_MAILBOX_SECRET: secret,
        DATABASE_URL: `postgres://pt_local_runtime_${suffix}:fixture@127.0.0.1:5433/${database}`,
    };
    const inputBody = JSON.stringify({ taskType: 'image.generate', payload: {
        logicalModelId: MODEL_ID, prompt: 'synthetic test', aspectRatio: '1:1', qualityTier: '1k',
        size: '1024x1024', outputCount: 1,
    } });
    let routeChecks = 0;
    const statements = [];
    const db = fakeDatabase();
    db.$client = { async connect() { return { release() {}, async query(text) {
        statements.push(text);
        return { rowCount: 0, rows: [] };
    } }; } };
    const entry = approvedEntry();
    entry.catalogVersion = 2; // A valid DB route, but not the deployment-approved snapshot.
    const handler = createRoutedTaskHandler({
        database: db,
        environment,
        sink: createSink(),
        catalog: { async getLogicalModel(id) { assert.equal(id, MODEL_ID); return entry; } },
        authorizeSubmission: (context) => assertTrustedImageSubmission(context, request, environment),
        verifyResolvedRoute: async route => { routeChecks++; await assertTrustedImageRoute(route); },
    });
    function trustedRequest({ cookie = `painttrack_session=${TOKEN}`, ready = false } = {}) {
        const req = makeRequest({ cookie, body: inputBody });
        req.headers.set('x-painttrack-local-capability', secret);
        if (ready) req.headers.set(READY_HEADER, secret);
        return req;
    }
    let request = trustedRequest({ cookie: null, ready: true });
    assert.equal((await handler(request)).status, 401);
    request = trustedRequest();
    const notReady = await handler(request);
    assert.equal(notReady.status, 503);
    assert.equal((await notReady.json()).error.code, 'LOCAL_TRUSTED_IMAGE_HOST_UNAVAILABLE');
    assert.equal(routeChecks, 0);
    request = trustedRequest({ ready: true });
    const mismatched = await handler(request);
    assert.equal(mismatched.status, 503);
    assert.equal((await mismatched.json()).error.code, 'LOCAL_TRUSTED_IMAGE_ROUTE_MISMATCH');
    assert.equal(routeChecks, 1);
    assert.ok(statements.includes('ROLLBACK'));
    assert.equal(statements.some(sql => /INSERT INTO generation_tasks/.test(sql)), false);
});

test('trusted database catalog commits one task with the approved route snapshot', async () => {
    const secret = 'c'.repeat(64);
    const suffix = 'aabbccddeeff';
    const database = `pt_local_auth_tw_${suffix}`;
    const environment = {
        APP_BASE_URL: ORIGIN,
        NODE_ENV: 'development',
        PAINTTRACK_LOCAL_INTERNAL_GUARD: '1',
        [TRUSTED_IMAGE_FLAG]: '1',
        PAINTTRACK_LOCAL_MAILBOX_SECRET: secret,
        DATABASE_URL: `postgres://pt_local_runtime_${suffix}:fixture@127.0.0.1:5433/${database}`,
    };
    const body = JSON.stringify({ taskType: 'image.generate', payload: {
        logicalModelId: MODEL_ID, prompt: 'synthetic test', aspectRatio: '1:1', qualityTier: '1k',
        size: '1024x1024', outputCount: 1,
    } });
    const request = makeRequest({ body });
    request.headers.set('x-painttrack-local-capability', secret);
    request.headers.set(READY_HEADER, secret);
    const statements = [];
    let insertedValues;
    const createdAt = new Date('2026-12-15T00:00:00.000Z');
    const taskRow = {
        id: '00000000-0000-4000-8000-0000000000d1', owner_id: USER_ID,
        task_type: 'image.generate', status: 'queued', created_at: createdAt, updated_at: createdAt,
        completed_at: null, cancel_requested_at: null, result: null, last_error: null,
    };
    const pool = {
        async query(text, values) {
            assert.match(text, /FROM logical_models AS lm/);
            assert.deepEqual(values, [MODEL_ID]);
            return { rows: [trustedDatabaseRow()] };
        },
        async connect() {
            return {
                release() {},
                async query(text, values) {
                    statements.push(text);
                    if (/INSERT INTO generation_tasks/.test(text)) {
                        insertedValues = values;
                        return { rowCount: 1, rows: [taskRow] };
                    }
                    if (/SELECT \* FROM generation_tasks/.test(text)) return { rowCount: 0, rows: [] };
                    return { rowCount: 0, rows: [] };
                },
            };
        },
    };
    const databaseHandle = fakeDatabase();
    databaseHandle.$client = pool;
    const handler = createRoutedTaskHandler({
        database: databaseHandle,
        environment,
        sink: createSink(),
        catalogFactory: ({ pool: received }) => createDbModelCatalog({ pool: received }),
        authorizeSubmission: context => assertTrustedImageSubmission(context, request, environment),
        verifyResolvedRoute: assertTrustedImageRoute,
    });

    const response = await handler(request);
    assert.equal(response.status, 201);
    const result = await response.json();
    assert.equal(result.task.id, taskRow.id);
    assert.equal(result.task.status, 'queued');
    assert.equal('routeSnapshot' in result.task, false);
    assert.ok(statements.includes('BEGIN'));
    assert.ok(statements.includes('COMMIT'));
    assert.ok(insertedValues);
    assert.equal(insertedValues[7], approvedEntry().id);
    assert.deepEqual(JSON.parse(insertedValues[8]), (await require('../lib/server/tasks/localTrustedImage').approvedRoute()).routeSnapshot);
    assert.equal(insertedValues[9], 1);
    assert.match(insertedValues[10], /^[0-9a-f]{64}$/);
});

test('视频不支持的模型参数返回固定错误且不插入任务', async () => {
    const { createLocalMockCatalog } = require('../lib/server/tasks/localMockCatalog');
    const sql = [];
    const db = fakeDatabase();
    db.$client = { async connect() { return { release() {}, async query(text) { sql.push(text); return { rowCount: 0, rows: [] }; } }; } };
    const handler = createRoutedTaskHandler({ database: db, sink: createSink(),
        environment: { APP_BASE_URL: ORIGIN, NODE_ENV: 'production' },
        catalog: createLocalMockCatalog({ NODE_ENV: 'development', PAINTTRACK_LOCAL_INTERNAL_GUARD: '1', PAINTTRACK_LOCAL_MOCK_ROUTING: '1' }),
    });
    const response = await handler(makeRequest({ body: JSON.stringify({ taskType: 'video.generate',
        payload: { logicalModelId: 'local-mock-video', prompt: 'synthetic', durationMs: 1000, fps: 2 } }) }));
    assert.equal(response.status, 409);
    assert.equal((await response.json()).error.code, 'MODEL_PARAMETERS_UNSUPPORTED');
    assert.ok(sql.includes('ROLLBACK'));
    assert.ok(!sql.some(text => /INSERT/.test(text)));
});

test('routed catalog backend failure is redacted at HTTP boundary', async () => {
    const db = fakeDatabase();
    db.$client = { async connect() { return { release() {}, async query() { return { rowCount: 0, rows: [] }; } }; } };
    const sink = createSink();
    const handler = createRoutedTaskHandler({ database: db, sink,
        environment: { APP_BASE_URL: ORIGIN, NODE_ENV: 'production' },
        catalog: { async getLogicalModel() { throw new Error('synthetic-private-backend-error'); } },
    });
    const response = await handler(makeRequest({ body: JSON.stringify({ taskType: 'image.generate',
        payload: { logicalModelId: 'image-alpha', prompt: 'test', aspectRatio: '1:1', qualityTier: '1k', size: '1024x1024', outputCount: 1 } }) }));
    assert.equal(response.status, 503);
    assert.ok(!JSON.stringify([await response.json(), sink.records]).includes('synthetic-private-backend-error'));
});

test('password-level administrator cannot create tasks before MFA elevation', async () => {
    const { handler } = createHandler({ async submit() { throw new Error('must not run'); } }, createSink(), fakeDatabase({ role: 'admin', authLevel: 'password' }));
    const response = await handler(makeRequest());
    assert.equal(response.status, 403);
    assert.equal((await response.json()).error.code, 'MFA_REQUIRED');
});

test('MFA-level administrator can create tasks', async () => {
    const { handler } = createHandler({ async submit() { return { task, replayed: false }; } }, createSink(), fakeDatabase({ role: 'admin', authLevel: 'mfa' }));
    const response = await handler(makeRequest());
    assert.equal(response.status, 201);
});

test('task creation requires an authenticated session', async () => {
    const { handler } = createHandler({ async submit() { throw new Error('must not run'); } });
    const response = await handler(makeRequest({ cookie: null }));
    assert.equal(response.status, 401);
    assert.equal((await response.json()).error.code, 'UNAUTHENTICATED');
});

test('task creation rejects cross-site mutations', async () => {
    const { handler } = createHandler({ async submit() { throw new Error('must not run'); } });
    const response = await handler(makeRequest({ origin: 'https://evil.example' }));
    assert.equal(response.status, 403);
    assert.equal((await response.json()).error.code, 'ORIGIN_REJECTED');
});

test('task creation accepts only POST', async () => {
    const { handler } = createHandler({ async submit() { throw new Error('must not run'); } });
    const response = await handler(makeRequest({ method: 'GET' }));
    assert.equal(response.status, 405);
    assert.equal((await response.json()).error.code, 'METHOD_NOT_ALLOWED');
});

test('task creation requires an idempotency key', async () => {
    const { handler } = createHandler({ async submit() { throw new Error('must not run'); } });
    const response = await handler(makeRequest({ idempotencyKey: null }));
    assert.equal(response.status, 400);
    assert.equal((await response.json()).error.code, 'IDEMPOTENCY_KEY_REQUIRED');
});

test('task creation rejects non-JSON and malformed bodies', async () => {
    const { handler } = createHandler({ async submit() { throw new Error('must not run'); } });
    const wrongType = await handler(makeRequest({ contentType: 'text/plain' }));
    assert.equal(wrongType.status, 415);
    assert.equal((await wrongType.json()).error.code, 'INVALID_CONTENT_TYPE');

    const malformed = await handler(makeRequest({ body: '{not json' }));
    assert.equal(malformed.status, 400);
    assert.equal((await malformed.json()).error.code, 'INVALID_TASK_REQUEST');
});

test('任务参数非法时在获取数据库和认证前拒绝', async () => {
    let databaseCalls = 0;
    const handler = createTaskHandler({
        database: () => { databaseCalls++; throw new Error('invalid input must not initialize database'); },
        environment: { APP_BASE_URL: ORIGIN, NODE_ENV: 'production' },
        sink: createSink(),
        serviceFactory: () => ({ async submit() { throw new Error('must not submit'); } }),
    });
    const invalidBodies = [
        { taskType: 'image.generate', payload: { logicalModelId: 'test-image', prompt: 'a cat', aspectRatio: '1:1', qualityTier: '1k', size: '1024x1024' } },
        { taskType: 'image.generate', payload: { logicalModelId: 'test-image', prompt: 'a cat', aspectRatio: '1:1', qualityTier: '1k', size: '1024x1024', outputCount: 2 } },
        { taskType: 'video.generate', payload: { logicalModelId: 'test-video', prompt: 'clip', durationMs: 1000, fps: 0 } },
        { taskType: 'image.generate', payload: { prompt: 'legacy' } },
    ];
    for (const body of invalidBodies) {
        const response = await handler(makeRequest({ body: JSON.stringify(body) }));
        assert.equal(response.status, body.payload.outputCount === 2 ? 409 : 400);
        assert.match((await response.json()).error.code, /INVALID_TASK_PAYLOAD|LOGICAL_MODEL_REQUIRED|UNSUPPORTED_OUTPUT_COUNT/);
    }
    assert.equal(databaseCalls, 0);
});

test('task creation returns 201 with only public task fields', async () => {
    const calls = [];
    const { handler, sink } = createHandler({
        async submit(input) { calls.push(input); return { task, replayed: false }; },
    });
    const response = await handler(makeRequest());
    assert.equal(response.status, 201);
    assert.equal(response.headers.get('idempotency-replayed'), 'false');
    assert.deepEqual(await response.json(), { task });
    assert.deepEqual(calls, [{
        ownerId: USER_ID,
        idempotencyKey: 'request-key-0001',
        taskType: 'image.generate',
        payload: { logicalModelId: 'test-image', prompt: 'a cat', aspectRatio: '1:1', qualityTier: '1k', size: '1024x1024', outputCount: 1 },
    }]);
    assert.ok(sink.records.some((record) => record.includes('"action":"task.create"')));
});

test('replaying the same idempotency key returns 200 and the same task', async () => {
    const { handler } = createHandler({ async submit() { return { task, replayed: true }; } });
    const response = await handler(makeRequest());
    assert.equal(response.status, 200);
    assert.equal(response.headers.get('idempotency-replayed'), 'true');
    assert.equal((await response.json()).task.id, task.id);
});

test('idempotency key reuse with a different request maps to 409', async () => {
    const { handler } = createHandler({
        async submit() { throw new TaskApiError('IDEMPOTENCY_KEY_REUSED', 409); },
    });
    const response = await handler(makeRequest());
    assert.equal(response.status, 409);
    assert.equal((await response.json()).error.code, 'IDEMPOTENCY_KEY_REUSED');
});

test('unexpected storage failures do not leak internals', async () => {
    const { handler } = createHandler({
        async submit() { throw new Error('connect ECONNREFUSED 127.0.0.1:5432'); },
    });
    const response = await handler(makeRequest());
    assert.equal(response.status, 503);
    const body = await response.json();
    assert.equal(body.error.code, 'TASK_SUBMISSION_UNAVAILABLE');
    assert.equal(JSON.stringify(body).includes('ECONNREFUSED'), false);
});

function apiRequest({
    method = 'GET', path = '/api/tasks', origin = ORIGIN,
    cookie = `painttrack_session=${TOKEN}`, query = '', params,
} = {}) {
    const headers = {};
    if (origin !== null) headers.origin = origin;
    if (cookie) headers.cookie = cookie;
    return {
        request: new Request(`${ORIGIN}${path}${query}`, { method, headers }),
        context: { params },
    };
}

function detailTask(overrides = {}) {
    return { ...task, ...overrides };
}

test('任务列表只返回当前用户的公开字段，并透传分页游标', async () => {
    const calls = [];
    const handler = createTasksHandler({
        database: fakeDatabase(),
        environment: { APP_BASE_URL: ORIGIN, NODE_ENV: 'production' },
        sink: createSink(),
        queryFactory: () => ({
            async list(input) {
                calls.push(input);
                return { tasks: [task], nextCursor: 'cursor-1' };
            },
        }),
    });
    const { request } = apiRequest({ query: '?limit=5&cursor=abc' });
    const response = await handler(request);
    assert.equal(response.status, 200);
    assert.deepEqual(await response.json(), { tasks: [task], nextCursor: 'cursor-1' });
    assert.deepEqual(calls, [{ ownerId: USER_ID, limit: '5', cursor: 'abc' }]);
});

test('任务列表要求认证，非法分页映射为 400', async () => {
    const handler = createTasksHandler({
        database: fakeDatabase(),
        environment: { APP_BASE_URL: ORIGIN, NODE_ENV: 'production' },
        sink: createSink(),
        queryFactory: () => ({ async list() { throw new TaskApiError('INVALID_PAGINATION', 400); } }),
    });
    const denied = await handler(apiRequest({ cookie: null }).request);
    assert.equal(denied.status, 401);
    assert.equal((await denied.json()).error.code, 'UNAUTHENTICATED');

    const invalid = await handler(apiRequest().request);
    assert.equal(invalid.status, 400);
    assert.equal((await invalid.json()).error.code, 'INVALID_PAGINATION');
});

test('任务列表拒绝非 GET/POST 方法，且读请求不要求 Origin', async () => {
    const handler = createTasksHandler({
        database: fakeDatabase(),
        environment: { APP_BASE_URL: ORIGIN, NODE_ENV: 'production' },
        sink: createSink(),
        queryFactory: () => ({ async list() { return { tasks: [], nextCursor: null }; } }),
    });
    const put = await handler(apiRequest({ method: 'PUT' }).request);
    assert.equal(put.status, 405);

    const noOrigin = await handler(apiRequest({ origin: null }).request);
    assert.equal(noOrigin.status, 200);
});

test('Studio 历史使用会话账号和可用归档资产，只返回公开历史字段并禁用缓存', async () => {
    const database = fakeDatabase();
    const otherAccount = '00000000-0000-4000-8000-0000000000b2';
    const assetId = '00000000-0000-4000-8000-0000000000d1';
    const resultUrl = `/api/assets/${assetId}/content`;
    const calls = [];
    database.$client = { async query(text, values) {
        calls.push({ text, values });
        return { rows: values[1] === 'image' ? [{
            id: task.id, asset_id: assetId, result_url: resultUrl, asset_available: true,
            logical_model_id: 'test-image', prompt: 'a cat', created_at: new Date(task.createdAt),
            owner_id: USER_ID, payload: { internal: true }, result: { internal: true },
        }] : [] };
    } };
    const handler = createTasksHandler({ database, sink: createSink(), environment: { APP_BASE_URL: ORIGIN, NODE_ENV: 'production' } });
    const response = await handler(apiRequest({
        query: `?view=studio-history&media=image&accountId=${otherAccount}&ownerId=${otherAccount}`,
        origin: null,
    }).request);
    assert.equal(response.status, 200);
    assert.equal(response.headers.get('cache-control'), 'no-store');
    assert.equal(response.headers.get('vary'), 'Cookie');
    assert.deepEqual(await response.json(), {
        accountId: USER_ID,
        items: [{ id: task.id, assetId, resultUrl, assetAvailable: true, logicalModelId: 'test-image', prompt: 'a cat', createdAt: task.createdAt }],
        nextCursor: null,
    });
    const sql = calls[0].text.replace(/\s+/g, ' ');
    assert.match(sql, /FROM generation_tasks AS t JOIN assets AS a ON a\.id::text = t\.result->>'assetId'/);
    assert.match(sql, /a\.owner_id = t\.owner_id/);
    assert.match(sql, /WHERE t\.owner_id = \$1::uuid AND t\.status = 'succeeded'/);
    assert.match(sql, /t\.task_type = ANY\(CASE \$2::text WHEN 'image' THEN ARRAY\['image\.generate', 'image\.edit'\]::text\[\] ELSE ARRAY\['video\.generate'\]::text\[\] END\)/);
    assert.match(sql, /a\.media_type = \$2::text/);
    assert.match(sql, /\(a\.status = 'ready' AND a\.deleted_at IS NULL\) AS asset_available/);
    assert.match(sql, /t\.result->>'archive' = 'ready'/);
    assert.match(sql, /t\.result->>'resultUrl' = '\/api\/assets\/' \|\| a\.id::text \|\| '\/content'/);
    assert.deepEqual(calls[0].values, [USER_ID, 'image', null, null, 21]);

    const empty = await handler(apiRequest({ query: '?view=studio-history&media=video' }).request);
    assert.equal(empty.status, 200);
    assert.deepEqual(await empty.json(), { accountId: USER_ID, items: [], nextCursor: null });
    assert.deepEqual(calls[1].values, [USER_ID, 'video', null, null, 21]);
});

test('Studio 历史分页保留数据库微秒和同一时间的任务 ID', async () => {
    const database = fakeDatabase();
    const calls = [];
    const assetId = '00000000-0000-4000-8000-0000000000d1';
    const cursorTime = '2026-11-09T02:00:00.123456Z';
    const newest = {
        id: '00000000-0000-4000-8000-0000000000c3',
        asset_id: assetId, result_url: `/api/assets/${assetId}/content`,
        logical_model_id: 'test-video', prompt: 'a clip', created_at: new Date(cursorTime), cursor_time: cursorTime,
    };
    const sameTime = { ...newest, id: '00000000-0000-4000-8000-0000000000c2' };
    const earlier = { ...newest, id: task.id, cursor_time: '2026-11-09T02:00:00.123455Z' };
    database.$client = { async query(text, values) {
        calls.push({ text, values });
        return { rows: [newest, sameTime, earlier].filter((row) => !values[2]
            || row.cursor_time < values[2] || (row.cursor_time === values[2] && row.id < values[3])).slice(0, values[4]) };
    } };
    const handler = createTasksHandler({ database, sink: createSink(), environment: { APP_BASE_URL: ORIGIN, NODE_ENV: 'production' } });
    const query = '?view=studio-history&media=video&limit=1';
    const first = await handler(apiRequest({ query }).request);
    assert.equal(first.status, 200);
    const firstPage = await first.json();
    assert.deepEqual(firstPage.items.map(({ id }) => id), [newest.id]);
    assert.ok(firstPage.nextCursor);
    assert.deepEqual(calls[0].values, [USER_ID, 'video', null, null, 2]);
    assert.match(calls[0].text, /to_char\(t\.created_at AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS\.US"Z"'\) AS cursor_time/);
    assert.match(calls[0].text, /\(t\.created_at, t\.id\) < \(\$3::timestamptz, \$4::uuid\)/);
    assert.match(calls[0].text, /ORDER BY t\.created_at DESC, t\.id DESC\s+LIMIT \$5/);

    const second = await handler(apiRequest({ query: `${query}&cursor=${firstPage.nextCursor}` }).request);
    assert.equal(second.status, 200);
    const secondPage = await second.json();
    assert.deepEqual(secondPage.items.map(({ id }) => id), [sameTime.id]);
    assert.deepEqual(calls[1].values, [USER_ID, 'video', cursorTime, newest.id, 2]);

    const third = await handler(apiRequest({ query: `${query}&cursor=${secondPage.nextCursor}` }).request);
    assert.equal(third.status, 200);
    const thirdPage = await third.json();
    assert.deepEqual(thirdPage.items.map(({ id }) => id), [earlier.id]);
    assert.equal(thirdPage.nextCursor, null);
    assert.deepEqual(calls[2].values, [USER_ID, 'video', cursorTime, sameTime.id, 2]);
});

test('Studio 历史继承认证与管理员 MFA 门禁并拒绝非法筛选和分页', async () => {
    const query = '?view=studio-history&media=image';
    const options = { sink: createSink(), environment: { APP_BASE_URL: ORIGIN, NODE_ENV: 'production' } };
    let queryCalls = 0;
    const pool = { async query() { queryCalls++; return { rows: [] }; } };
    const handler = createTasksHandler({ ...options, database: { ...fakeDatabase(), $client: pool } });
    const adminHandler = createTasksHandler({ ...options, database: { ...fakeDatabase({ role: 'admin' }), $client: pool } });

    const cases = [
        [handler, { query, cookie: null }, 401, 'UNAUTHENTICATED'],
        [adminHandler, { query }, 403, 'MFA_REQUIRED'],
        [handler, { query: '?view=studio-history' }, 400, 'INVALID_MEDIA_FILTER'],
        [handler, { query: '?view=studio-history&media=audio' }, 400, 'INVALID_MEDIA_FILTER'],
        [handler, { query: `${query}&limit=51` }, 400, 'INVALID_PAGINATION'],
        [handler, { query: `${query}&cursor=invalid` }, 400, 'INVALID_PAGINATION'],
    ];
    for (const [handle, input, status, code] of cases) {
        const response = await handle(apiRequest(input).request);
        assert.equal(response.status, status);
        assert.equal(response.headers.get('cache-control'), 'no-store');
        assert.equal(response.headers.get('vary'), 'Cookie');
        assert.equal((await response.json()).error.code, code);
    }
    assert.equal(queryCalls, 0);
});

test('任务详情按会话用户查询，他人任务统一 404', async () => {
    const seen = [];
    const handler = createTaskDetailHandler({
        database: fakeDatabase(),
        environment: { APP_BASE_URL: ORIGIN, NODE_ENV: 'production' },
        sink: createSink(),
        queryFactory: () => ({
            async get(input) {
                seen.push(input);
                return input.taskId === task.id ? detailTask() : null;
            },
        }),
    });
    const found = await handler(apiRequest({
        path: `/api/tasks/${task.id}`, params: { taskId: task.id },
    }).request, { params: { taskId: task.id } });
    assert.equal(found.status, 200);
    assert.equal((await found.json()).task.id, task.id);

    const other = '00000000-0000-4000-8000-0000000000d1';
    const missing = await handler(apiRequest({
        path: `/api/tasks/${other}`, params: { taskId: other },
    }).request, { params: Promise.resolve({ taskId: other }) });
    assert.equal(missing.status, 404);
    assert.equal((await missing.json()).error.code, 'TASK_NOT_FOUND');
    assert.deepEqual(seen[0], { ownerId: USER_ID, taskId: task.id });
});

test('取消接口区分已取消与已登记，并对终态返回 409', async () => {
    const outcomes = [
        ['requested', 202, true],
        ['cancelled', 200, false],
        ['already_cancelled', 200, false],
    ];
    for (const [outcome, status, pending] of outcomes) {
        const sink = createSink();
        const handler = createTaskCancelHandler({
            database: fakeDatabase(),
            environment: { APP_BASE_URL: ORIGIN, NODE_ENV: 'production' },
            sink,
            serviceFactory: () => ({
                async cancel(input) {
                    assert.equal(input.ownerId, USER_ID);
                    return { task: detailTask({ cancelRequestedAt: '2026-11-09T03:00:00.000Z' }), outcome };
                },
            }),
        });
        const { request } = apiRequest({
            method: 'POST', path: `/api/tasks/${task.id}/cancel`, params: { taskId: task.id },
        });
        const response = await handler(request, { params: { taskId: task.id } });
        assert.equal(response.status, status);
        assert.equal((await response.json()).cancelRequested, pending);
        assert.ok(sink.records.some((record) => record.includes('"action":"task.cancel"')));
    }

    const conflicted = createTaskCancelHandler({
        database: fakeDatabase(),
        environment: { APP_BASE_URL: ORIGIN, NODE_ENV: 'production' },
        sink: createSink(),
        serviceFactory: () => ({
            async cancel() { throw new TaskApiError('TASK_NOT_CANCELLABLE', 409); },
        }),
    });
    const response = await conflicted(apiRequest({
        method: 'POST', path: `/api/tasks/${task.id}/cancel`, params: { taskId: task.id },
    }).request, { params: { taskId: task.id } });
    assert.equal(response.status, 409);
    assert.equal((await response.json()).error.code, 'TASK_NOT_CANCELLABLE');
});

test('取消接口拒绝跨站请求、非 POST 方法，且不泄露内部错误', async () => {
    const handler = createTaskCancelHandler({
        database: fakeDatabase(),
        environment: { APP_BASE_URL: ORIGIN, NODE_ENV: 'production' },
        sink: createSink(),
        serviceFactory: () => ({ async cancel() { throw new Error('pool exhausted: 10.0.0.5'); } }),
    });
    const crossSite = await handler(apiRequest({
        method: 'POST', origin: 'https://evil.example', path: `/api/tasks/${task.id}/cancel`, params: { taskId: task.id },
    }).request, { params: { taskId: task.id } });
    assert.equal(crossSite.status, 403);
    assert.equal((await crossSite.json()).error.code, 'ORIGIN_REJECTED');

    const wrongMethod = await handler(apiRequest({
        path: `/api/tasks/${task.id}/cancel`, params: { taskId: task.id },
    }).request, { params: { taskId: task.id } });
    assert.equal(wrongMethod.status, 405);

    const failed = await handler(apiRequest({
        method: 'POST', path: `/api/tasks/${task.id}/cancel`, params: { taskId: task.id },
    }).request, { params: { taskId: task.id } });
    assert.equal(failed.status, 503);
    const body = await failed.json();
    assert.equal(body.error.code, 'TASK_CANCELLATION_UNAVAILABLE');
    assert.equal(JSON.stringify(body).includes('10.0.0.5'), false);
});

// 「受控宿主才开放图生图」这条边界必须由 HTTP 层守住：白名单是请求校验的第一关，
// 漏在这里，后面的目录与 Worker 闸门能不能拦住都不重要了——任务已经建出来了。
test('image.edit 只在显式注入 extraTaskTypes 的宿主上可提交', async () => {
    const editBody = JSON.stringify({
        taskType: 'image.edit',
        payload: {
            logicalModelId: 'test-image',
            prompt: 'a cat',
            aspectRatio: '1:1',
            qualityTier: '1k',
            size: '1024x1024',
            outputCount: 1,
            imageAssetId: '3f2b1c9e-8a41-4d7e-9b52-6c0d8e1f2a34',
        },
    });
    const service = { async submit({ taskType }) { return { task: { id: USER_ID, status: 'queued', taskType }, replayed: false }; } };
    const base = {
        database: fakeDatabase(),
        environment: { APP_BASE_URL: ORIGIN, NODE_ENV: 'production' },
        sink: createSink(),
        serviceFactory: () => service,
    };

    const rejected = await createTaskHandler(base)(makeRequest({ body: editBody }));
    assert.equal(rejected.status, 400);
    assert.equal((await rejected.json()).error.code, 'UNSUPPORTED_TASK_TYPE');

    const accepted = await createTaskHandler({ ...base, extraTaskTypes: ['image.edit'] })(makeRequest({ body: editBody }));
    assert.equal(accepted.status, 201);
    assert.equal((await accepted.json()).task.taskType, 'image.edit');
});
