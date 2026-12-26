const test = require('node:test');
const assert = require('node:assert/strict');
const { randomBytes, randomUUID } = require('node:crypto');
const { createCatalogHandler } = require('../lib/server/catalogHttp');
const { createImagePriceEstimateHandler } = require('../lib/server/imagePriceHttp');
const { preparePricingVersion } = require('../lib/server/tasks/pricingQuote');
const { FLAG: TRUSTED_IMAGE_FLAG, READY_HEADER, MODEL_ID: TRUSTED_IMAGE_MODEL_ID } = require('../lib/server/tasks/localTrustedImage');

function priceHttpFixture() {
    const state = { amount: '1', version: 'price-v1', revoked: false, fail: false, reads: 0 };
    const environment = { APP_BASE_URL: ORIGIN, NODE_ENV: 'development', PAINTTRACK_LOCAL_INTERNAL_GUARD: '1',
        PAINTTRACK_LOCAL_MOCK_ROUTING: '1', PAINTTRACK_CHARGED_SUBMISSION: '1', PAINTTRACK_IMAGE_PRICE_READ: '1' };
    const id = 'c1111111-1111-4111-8111-111111111111';
    const modelId = 'local-mock-image';
    const pool = { async query(sql) {
        if (sql.includes('public.logical_models')) return { rows: [{ id, logical_model_id: modelId, media_type: 'image',
            enabled: true, catalog_version: 2, supported_operations: ['image.generate'] }] };
        assert.match(sql, /SELECT \* FROM public\.image_price_head_read/);
        state.reads++;
        if (state.fail) throw new Error('private database failure');
        const config = { modelId, modelVersion: 2, pricingVersion: state.version, enabled: true, templateType: 'image_unit_quantity',
            currencyUnit: 'credit_tenths', roundingMode: 'ceil_to_atom', precisionVersion: 'integer_rational_ms_v1',
            roundingModeVersion: 'ceil_to_atom_v1', maxOutputCount: 1, unitPriceTenths: state.amount };
        const time = { publishedAtUs: '1500001', effectiveFromUs: '1500001', revokedAtUs: state.revoked ? '1500002' : null,
            cancelledAtUs: null, publicationMode: 'immediate' };
        return { rows: [{ model_pk: id, model_id: modelId, model_version: 2, sampled_at_us: '1500002', pricing_version: state.version,
            config, config_hash: preparePricingVersion({ config, ...time }).configHash, publication_mode: time.publicationMode,
            published_at_us: time.publishedAtUs, effective_from_us: time.effectiveFromUs, revoked_at_us: time.revokedAtUs, cancelled_at_us: null }] };
    } };
    return { state, environment, pool, options: { environment, database: fakeDatabase({ pool }), sink: createSink() } };
}

test('收费图片目录 ETag 随价格版本及可用性变化，故障时不用旧响应', async () => {
    const { state, options } = priceHttpFixture();
    const handler = createCatalogHandler(options);
    const get = ifNoneMatch => handler(makeRequest({ media: '?media=image', ifNoneMatch }));
    const old = await get();
    assert.equal(old.status, 200);
    assert.equal(old.headers.get('cache-control'), 'private, no-cache');
    assert.equal((await old.json()).models[0].pricing.unitCreditTenths, '1');
    const etag = old.headers.get('etag');
    assert.equal((await get(etag)).status, 304);
    state.version = 'price-v2';
    const changed = await get(etag);
    assert.equal(changed.status, 200);
    assert.notEqual(changed.headers.get('etag'), etag);
    state.revoked = true;
    const revoked = await get(changed.headers.get('etag'));
    assert.equal(revoked.status, 200);
    assert.deepEqual((await revoked.json()).models[0].pricing, { kind: 'unavailable' });
    state.fail = true;
    const failed = await get(revoked.headers.get('etag'));
    assert.equal(failed.status, 503);
    assert.equal(failed.headers.get('cache-control'), 'no-store');
    assert.equal(failed.headers.has('etag'), false);
    assert.equal(state.reads, 5);
});

test('估价仅在受控收费档开启，要求同源会话，所有响应均禁止缓存', async () => {
    const { state, options, environment, pool } = priceHttpFixture();
    const query = new URLSearchParams({ modelId: 'local-mock-image', taskType: 'image.generate', aspectRatio: '1:1',
        qualityTier: '1k', size: '1024x1024', outputCount: '1' });
    const req = (overrides = {}, suffix = '') => new Request(`${ORIGIN}/api/catalog/image-price-estimate?${query}${suffix}`, {
        headers: { cookie: `painttrack_session=${TOKEN}`, 'if-none-match': ETAG, ...overrides },
    });
    const handler = createImagePriceEstimateHandler(options);
    const disabled = createImagePriceEstimateHandler({ ...options, environment: { ...environment, PAINTTRACK_IMAGE_PRICE_READ: '0' } });
    assert.equal((await disabled(req())).status, 404);
    assert.equal((await handler(req({ cookie: '' }))).status, 401);
    assert.equal((await handler(req({ origin: 'https://other.example' }))).status, 403);
    const admin = createImagePriceEstimateHandler({ ...options, database: fakeDatabase({ pool, role: 'admin' }) });
    assert.equal((await admin(req())).status, 403);
    for (const suffix of ['&prompt=example', '&outputCount=1', '&expectedCreditTenths=1']) {
        assert.equal((await handler(req({}, suffix))).status, 400);
    }
    assert.equal(state.reads, 0);
    const result = await handler(req());
    assert.equal(result.status, 200);
    assert.equal(result.headers.get('cache-control'), 'private, no-store');
    assert.equal(result.headers.has('etag'), false);
    assert.deepEqual(await result.json(), { estimate: { modelId: 'local-mock-image', taskType: 'image.generate',
        modelVersion: 2, pricingVersion: 'price-v1', currencyUnit: 'credit_tenths', estimatedCreditTenths: '1' } });
    state.revoked = true;
    assert.equal((await handler(req())).status, 409);
    state.fail = true;
    const failed = await handler(req());
    assert.equal(failed.status, 503);
    assert.equal(failed.headers.get('cache-control'), 'private, no-store');
    assert.doesNotMatch(await failed.text(), /private database failure/);
});

const ORIGIN = 'https://catalog.example';
const TOKEN = randomBytes(32).toString('base64url');
const USER_ID = '00000000-0000-4000-8000-0000000000b1';
const ETAG = '"' + 'a'.repeat(64) + '"';

function createSink() {
    return {
        records: [],
        info(value) { this.records.push(value); },
        warn(value) { this.records.push(value); },
        error(value) { this.records.push(value); },
    };
}

function fakeDatabase({ authenticated = true, role = 'user', authLevel = 'password', pool = {} } = {}) {
    return {
        $client: pool,
        async execute() {
            return { rows: authenticated ? [{
                id: USER_ID,
                email: 'user@example.test',
                created_at: new Date('2026-11-10T00:00:00.000Z'),
                email_verified_at: new Date('2026-11-09T00:00:00.000Z'),
                role,
                auth_level: authLevel,
                mfa_verified_at: authLevel === 'mfa' ? new Date('2026-11-10T00:00:00.000Z') : null,
                step_up_verified_at: null,
            }] : [] };
        },
    };
}

function makeRequest({
    method = 'GET', origin = ORIGIN, cookie = `painttrack_session=${TOKEN}`,
    media = '', ifNoneMatch, requestId = randomUUID(),
} = {}) {
    const headers = { 'x-request-id': requestId };
    if (origin !== null) headers.origin = origin;
    if (cookie) headers.cookie = cookie;
    if (ifNoneMatch) headers['if-none-match'] = ifNoneMatch;
    return new Request(`${ORIGIN}/api/catalog/models${media}`, {
        method,
        headers,
        ...(method === 'POST' ? { body: '{}' } : {}),
    });
}

function createHandler(options = {}) {
    const sink = options.sink || createSink();
    const handler = createCatalogHandler({
        database: options.database || fakeDatabase(),
        environment: { NODE_ENV: 'production', APP_BASE_URL: ORIGIN },
        sink,
        serviceFactory: options.serviceFactory || (() => ({
            async list({ mediaType }) {
                return { catalogVersion: 'version-1', etag: ETAG, models: [{
                    logicalModelId: 'example-image', mediaType: mediaType || 'image',
                }] };
            },
        })),
    });
    return { handler, sink };
}

test('受控目录只为就绪宿主的指定会话返回文生图，不回退到普通目录', async () => {
    const secret = 'a'.repeat(64);
    const environment = { NODE_ENV: 'development', APP_BASE_URL: ORIGIN, PAINTTRACK_LOCAL_INTERNAL_GUARD: '1',
        PAINTTRACK_LOCAL_CONTROLLED_IMAGE: '1', PAINTTRACK_CONTROLLED_IMAGE_OWNER: USER_ID,
        PAINTTRACK_LOCAL_MAILBOX_SECRET: secret,
        DATABASE_URL: 'postgres://pt_local_runtime_ci_aabb00112233:fixture@127.0.0.1:5433/pt_local_auth_ci_aabb00112233' };
    const makeHandler = (config, authenticated = true) => createCatalogHandler({ environment: config, sink: createSink(),
        database: fakeDatabase({ authenticated }), serviceFactory() { assert.fail('受控目录不可回退'); } });
    const request = (media, ready = true, cookie) => {
        const req = makeRequest({ media, cookie });
        req.headers.set('x-painttrack-local-capability', secret);
        if (ready) req.headers.set('x-painttrack-controlled-image-ready', secret);
        return req;
    };
    const handler = makeHandler(environment);
    const image = await handler(request('?media=image'));
    assert.equal(image.status, 200);
    assert.equal(image.headers.get('cache-control'), 'no-store');
    assert.deepEqual((await image.json()).models.map(model => model.logicalModelId), ['local-controlled-image']);
    assert.deepEqual((await (await handler(request('?media=video'))).json()).models, []);
    assert.equal((await handler(request('?media=image', false))).status, 503);
    assert.equal((await makeHandler(environment, false)(request('?media=image', true, null))).status, 401);
    const otherOwner = makeHandler({ ...environment, PAINTTRACK_CONTROLLED_IMAGE_OWNER: randomUUID() });
    assert.deepEqual((await (await otherOwner(request('?media=image'))).json()).models, []);
    for (const overrides of [{ NODE_ENV: 'production' }, { PAINTTRACK_LOCAL_MOCK_ROUTING: '1' },
        { PAINTTRACK_CHARGED_SUBMISSION: '1' }, { PAINTTRACK_LOCAL_CONTROLLED_IMAGE: 'true' }]) {
        assert.equal((await makeHandler({ ...environment, ...overrides })(request('?media=image'))).status, 503);
    }
});

test('trusted database catalog filters its model and derives ETag from the public projection', async () => {
    const secret = 'b'.repeat(64);
    const suffix = 'aabbccddeeff';
    const database = `pt_local_auth_tw_${suffix}`;
    const environment = {
        NODE_ENV: 'development', APP_BASE_URL: ORIGIN, PAINTTRACK_LOCAL_INTERNAL_GUARD: '1',
        [TRUSTED_IMAGE_FLAG]: '1', PAINTTRACK_LOCAL_MAILBOX_SECRET: secret,
        DATABASE_URL: `postgres://pt_local_runtime_${suffix}:fixture@127.0.0.1:5433/${database}`,
    };
    const models = [
        { logicalModelId: TRUSTED_IMAGE_MODEL_ID, mediaType: 'image', catalogVersion: 1,
            routeSnapshot: { secret: 'never public' }, bindings: [{ credentialRef: 'never public' }], enabled: true },
        { logicalModelId: 'another-model', mediaType: 'image', catalogVersion: 99 },
    ];
    let requestedMedia;
    const handler = createCatalogHandler({
        environment,
        database: fakeDatabase(),
        sink: createSink(),
        serviceFactory() { return { async list({ mediaType }) {
            requestedMedia = mediaType;
            return { catalogVersion: 'unfiltered-database-version', etag: '"unfiltered-database-etag"', models };
        } }; },
    });
    const request = ifNoneMatch => {
        const req = makeRequest({ media: '?media=image', ifNoneMatch });
        req.headers.set('x-painttrack-local-capability', secret);
        req.headers.set(READY_HEADER, secret);
        return req;
    };
    const response = await handler(request('"unfiltered-database-etag"'));
    assert.equal(response.status, 200);
    assert.equal(response.headers.get('cache-control'), 'no-store');
    assert.equal(requestedMedia, 'image');
    const body = await response.json();
    assert.deepEqual(body.models.map(model => model.logicalModelId), [TRUSTED_IMAGE_MODEL_ID]);
    assert.deepEqual(body.models[0].qualityTiers, ['1k']);
    assert.equal(body.models[0].routeSnapshot, undefined);
    assert.notEqual(response.headers.get('etag'), '"unfiltered-database-etag"');
    const notModified = await handler(request(response.headers.get('etag')));
    assert.equal(notModified.status, 304);
    assert.equal(notModified.headers.get('cache-control'), 'no-store');
    assert.equal((await handler(makeRequest({ media: '?media=image' }))).status, 503);
});

test('catalog requires an authenticated session', async () => {
    const { handler } = createHandler({ database: fakeDatabase({ authenticated: false }) });
    const response = await handler(makeRequest({ cookie: null }));
    assert.equal(response.status, 401);
    assert.equal((await response.json()).error.code, 'UNAUTHENTICATED');
});

test('password-level administrator cannot read the catalog before MFA elevation', async () => {
    const { handler } = createHandler({ database: fakeDatabase({ role: 'admin', authLevel: 'password' }) });
    const response = await handler(makeRequest());
    assert.equal(response.status, 403);
    assert.equal((await response.json()).error.code, 'MFA_REQUIRED');
});

test('MFA-level administrator can read the catalog', async () => {
    const { handler } = createHandler({ database: fakeDatabase({ role: 'admin', authLevel: 'mfa' }) });
    const response = await handler(makeRequest());
    assert.equal(response.status, 200);
});

test('catalog accepts only GET and rejects cross-origin requests', async () => {
    const { handler } = createHandler();
    const wrongMethod = await handler(makeRequest({ method: 'POST' }));
    assert.equal(wrongMethod.status, 405);
    assert.equal((await wrongMethod.json()).error.code, 'METHOD_NOT_ALLOWED');

    const crossOrigin = await handler(makeRequest({ origin: 'https://attacker.example' }));
    assert.equal(crossOrigin.status, 403);
    assert.equal((await crossOrigin.json()).error.code, 'ORIGIN_REJECTED');
});

test('catalog rejects unsupported and repeated media filters', async () => {
    const { handler } = createHandler();
    for (const media of ['?media=audio', '?media=image&media=video']) {
        const response = await handler(makeRequest({ media }));
        assert.equal(response.status, 400);
        assert.equal((await response.json()).error.code, 'INVALID_CATALOG_FILTER');
    }
});

test('catalog returns safe models with private revalidation headers', async () => {
    const { handler } = createHandler();
    const response = await handler(makeRequest({ media: '?media=video' }));
    assert.equal(response.status, 200);
    assert.equal(response.headers.get('cache-control'), 'private, max-age=60, must-revalidate');
    assert.equal(response.headers.get('etag'), ETAG);
    assert.equal(response.headers.get('vary'), 'Cookie, Accept-Encoding');
    assert.equal(response.headers.get('referrer-policy'), 'no-referrer');
    assert.deepEqual(await response.json(), {
        catalogVersion: 'version-1',
        models: [{ logicalModelId: 'example-image', mediaType: 'video' }],
    });
});

test('matching ETag returns 304 without a response body', async () => {
    const { handler } = createHandler();
    const response = await handler(makeRequest({ ifNoneMatch: ETAG }));
    assert.equal(response.status, 304);
    assert.equal(await response.text(), '');
    assert.equal(response.headers.get('etag'), ETAG);
});

test('database failures return a fixed 503 and do not expose exception details', async () => {
    const secretDiagnostic = 'database-password-and-provider-url';
    const { handler, sink } = createHandler({
        serviceFactory: () => ({ async list() { throw new Error(secretDiagnostic); } }),
    });
    const response = await handler(makeRequest());
    const text = await response.text();
    assert.equal(response.status, 503);
    assert.match(text, /CATALOG_UNAVAILABLE/);
    assert.doesNotMatch(text, /database-password|provider-url/);
    assert.equal(response.headers.get('cache-control'), 'no-store');
    assert.doesNotMatch(sink.records.join('\n'), /database-password|provider-url/);
});

test('local mock model is exposed only behind the guarded development route', async () => {
    const environment = {
        NODE_ENV: 'development',
        APP_BASE_URL: ORIGIN,
        PAINTTRACK_LOCAL_MOCK_ROUTING: '1',
        PAINTTRACK_LOCAL_INTERNAL_GUARD: '1',
    };
    const handler = createCatalogHandler({
        database: fakeDatabase({ pool: { async query() { throw new Error('database catalog should not be queried'); } } }),
        environment,
        sink: createSink(),
    });
    const response = await handler(makeRequest({ media: '?media=image' }));
    assert.equal(response.status, 200);
    const body = await response.json();
    assert.equal(body.models.length, 1);
    assert.equal(body.models[0].logicalModelId, 'local-mock-image');
    assert.deepEqual(body.models[0].operations, ['image.generate']);
    assert.deepEqual(body.models[0].studioModeIds, ['t2i']);
    // 面板靠这个字段决定可选档位；与 `localMockCatalog` 的路由声明同值（只到 1K）。
    assert.deepEqual(body.models[0].qualityTiers, ['1k']);

    const imageEditHandler = createCatalogHandler({
        database: fakeDatabase({ pool: { async query() { throw new Error('database catalog should not be queried'); } } }),
        environment: { ...environment, PAINTTRACK_LOCAL_MOCK_IMAGE_EDIT: '1' },
        sink: createSink(),
    });
    const imageEditResponse = await imageEditHandler(makeRequest({ media: '?media=image' }));
    assert.equal(imageEditResponse.status, 200);
    const imageEditBody = await imageEditResponse.json();
    assert.deepEqual(imageEditBody.models[0].operations, ['image.generate', 'image.edit']);
    assert.deepEqual(imageEditBody.models[0].studioModeIds, ['t2i', 'i2i']);

    const videoResponse = await handler(makeRequest({ media: '?media=video' }));
    assert.equal(videoResponse.status, 200);
    const videoBody = await videoResponse.json();
    assert.equal(videoBody.models.length, 1);
    assert.equal(videoBody.models[0].logicalModelId, 'local-mock-video');
    assert.deepEqual(videoBody.models[0].operations, ['video.generate']);

    const forbiddenHandler = createCatalogHandler({
        database: fakeDatabase({ pool: { async query() { return { rows: [] }; } } }),
        environment: { ...environment, PAINTTRACK_LOCAL_INTERNAL_GUARD: '0' },
        sink: createSink(),
        serviceFactory: () => ({ async list() { return { catalogVersion: 'regular', etag: ETAG, models: [] }; } }),
    });
    const forbiddenResponse = await forbiddenHandler(makeRequest({ media: '?media=image' }));
    assert.equal(forbiddenResponse.status, 200);
    assert.deepEqual((await forbiddenResponse.json()).models, []);

    const productionHandler = createCatalogHandler({
        database: fakeDatabase({ pool: { async query() { return { rows: [] }; } } }),
        environment: { ...environment, NODE_ENV: 'production', APP_BASE_URL: ORIGIN },
        sink: createSink(),
        serviceFactory: () => ({ async list() { return { catalogVersion: 'regular', etag: ETAG, models: [] }; } }),
    });
    const productionResponse = await productionHandler(makeRequest({ media: '?media=image' }));
    assert.equal(productionResponse.status, 200);
    assert.deepEqual((await productionResponse.json()).models, []);
});

function chargedMockFixture() {
    const { models, MOCK_MODEL_QUERY } = require('../lib/server/tasks/localMockCatalog');
    const rows = new Map(models.map(model => [model.logicalModelId, {
        id: model.id, logical_model_id: model.logicalModelId, media_type: model.mediaType,
        enabled: true, catalog_version: 2, supported_operations: [model.operation],
    }]));
    const calls = [];
    const fixture = { rows, calls, regularCalls: 0, error: null };
    fixture.handler = createCatalogHandler({
        // 不开真实收费目录授权：与收费 Mock POST 一样，不需要持久 Provider 绑定。
        environment: { NODE_ENV: 'development', APP_BASE_URL: ORIGIN, PAINTTRACK_LOCAL_INTERNAL_GUARD: '1',
            PAINTTRACK_LOCAL_MOCK_ROUTING: '1', PAINTTRACK_CHARGED_SUBMISSION: '1' },
        database: fakeDatabase({ pool: { async query(sql, values) {
            assert.equal(sql, MOCK_MODEL_QUERY);
            assert.equal(values.length, 1);
            calls.push(values[0]);
            if (fixture.error) throw fixture.error;
            const row = rows.get(values[0]);
            return { rows: row ? [row] : [] };
        } } }),
        sink: createSink(),
        serviceFactory() { fixture.regularCalls += 1; throw new Error('Unexpected regular catalog fallback'); },
    });
    return fixture;
}

test('charged mock catalog follows disable and re-enable without changing the model route version', async () => {
    const { handler, rows, calls } = chargedMockFixture();
    const media = '?media=image';
    const visible = await handler(makeRequest({ media }));
    const visibleTag = visible.headers.get('etag');
    assert.equal(visible.status, 200);
    assert.equal(visible.headers.get('cache-control'), 'private, no-cache');
    const body = await visible.json();
    assert.equal(body.models.length, 1);
    const [card] = body.models;
    assert.equal(card.logicalModelId, 'local-mock-image');
    assert.equal(card.catalogVersion, 2);
    assert.deepEqual(card.operations, ['image.generate']);
    assert.deepEqual(card.qualityTiers, ['1k']);
    assert.equal('bindings' in card, false);
    const unchanged = await handler(makeRequest({ media, ifNoneMatch: visibleTag }));
    assert.equal(unchanged.status, 304);
    assert.equal(unchanged.headers.get('cache-control'), 'private, no-cache');

    const row = rows.get('local-mock-image');
    row.enabled = false;
    const hidden = await handler(makeRequest({ media, ifNoneMatch: visibleTag }));
    const hiddenTag = hidden.headers.get('etag');
    assert.equal(hidden.status, 200);
    assert.notEqual(hiddenTag, visibleTag);
    assert.deepEqual((await hidden.json()).models, []);
    row.enabled = true;
    const restored = await handler(makeRequest({ media, ifNoneMatch: hiddenTag }));
    assert.equal(restored.status, 200);
    assert.equal(restored.headers.get('etag'), visibleTag);
    assert.deepEqual(await restored.json(), body);
    assert.deepEqual(calls, Array(4).fill('local-mock-image'));
});

test('charged mock catalog preserves media selection and hides missing or unsupported mock models', async () => {
    const { handler, rows, calls } = chargedMockFixture();
    rows.get('local-mock-image').supported_operations = [];
    const image = await handler(makeRequest());
    assert.equal(image.status, 200);
    assert.deepEqual((await image.json()).models, []);
    const media = '?media=video';
    const video = await handler(makeRequest({ media }));
    assert.equal(video.status, 200);
    const { models: [card] } = await video.json();
    assert.equal(card.logicalModelId, 'local-mock-video');
    assert.equal(card.catalogVersion, 2);
    rows.delete('local-mock-video');
    const missing = await handler(makeRequest({ media }));
    assert.equal(missing.status, 200);
    assert.deepEqual((await missing.json()).models, []);
    assert.deepEqual(calls, ['local-mock-image', 'local-mock-video', 'local-mock-video']);
});

test('charged mock query failure does not serve static, regular or cached models', async () => {
    const fixture = chargedMockFixture();
    const visible = await fixture.handler(makeRequest());
    assert.equal(visible.status, 200);
    fixture.error = new Error('private fixture diagnostic');
    const response = await fixture.handler(makeRequest({ ifNoneMatch: visible.headers.get('etag') }));
    assert.equal(response.status, 503);
    assert.equal(response.headers.get('cache-control'), 'no-store');
    assert.equal(response.headers.get('etag'), null);
    const body = await response.json();
    assert.equal(body.error.code, 'CATALOG_UNAVAILABLE');
    assert.equal('models' in body, false);
    assert.doesNotMatch(JSON.stringify(body), /private fixture diagnostic/);
    assert.deepEqual(fixture.calls, ['local-mock-image', 'local-mock-image']);
    assert.equal(fixture.regularCalls, 0);
});

test('catalog sends only safe audit and log fields', async () => {
    const sink = createSink();
    const requestId = randomUUID();
    const { handler } = createHandler({ sink });
    const response = await handler(makeRequest({ requestId }));
    assert.equal(response.headers.get('x-request-id'), requestId);
    assert.ok(sink.records.some((record) => record.includes('catalog.models.read')));
    assert.doesNotMatch(sink.records.join('\n'), /painttrack_session|user@example|base_url|credential_ref|upstream_model_name/);
});
