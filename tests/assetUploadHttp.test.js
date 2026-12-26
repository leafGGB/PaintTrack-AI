'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const { createAssetUploadHandler, detectImageMime, MAX_UPLOAD_BYTES } = require('../lib/server/assetUploadHttp');
const { RegistrationError } = require('../lib/server/registration');

const sink = { log() {}, warn() {}, error() {}, info() {} };
const environment = { APP_BASE_URL: 'https://example.test', PAINTTRACK_ASSET_STORAGE_ROOT: '/synthetic/assets' };
const ORIGIN = 'https://example.test';
const USER_ID = '11111111-1111-4111-8111-111111111111';

const PNG = Buffer.concat([Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]), Buffer.alloc(24, 1)]);
const JPEG = Buffer.concat([Buffer.from([0xff, 0xd8, 0xff]), Buffer.alloc(29, 2)]);
const WEBP = Buffer.concat([Buffer.from('RIFF'), Buffer.from([0x1a, 0, 0, 0]), Buffer.from('WEBPVP8 '), Buffer.alloc(16, 3)]);

function uploadRequest({ body, origin = ORIGIN, contentType, contentLength } = {}) {
    const headers = {};
    // Origin 显式给 null 表示「不带该头」，用于跨源负例。
    if (origin !== null) headers.origin = origin;
    if (contentType) headers['content-type'] = contentType;
    if (contentLength !== undefined) headers['content-length'] = String(contentLength);
    return new Request('http://localhost/api/assets', { method: 'POST', headers, body });
}

function formWith(bytes, { field = 'file', filename = 'reference.png', type = 'image/png', extra = {} } = {}) {
    const form = new FormData();
    form.set(field, new Blob([bytes], { type }), filename);
    for (const [key, value] of Object.entries(extra)) form.set(key, value);
    return form;
}

function fakeArchive(sinkCalls) {
    return ({ pool, objectStore }) => {
        assert.ok(pool && objectStore, 'archive 必须同时拿到连接池与对象存储');
        return {
            async archive(input) {
                sinkCalls.push(input);
                return {
                    assetId: USER_ID,
                    mediaType: input.mediaType,
                    mimeType: input.mimeType,
                    sizeBytes: input.bytes.length,
                    resultUrl: `/api/assets/${USER_ID}/content`,
                };
            },
        };
    };
}

function fakeDatabase({ rateLimited = false } = {}) {
    const executed = [];
    return {
        executed,
        $client: { query: async () => ({ rows: [], rowCount: 0 }) },
        async execute(query) {
            executed.push(query);
            return { rows: rateLimited ? [] : [{ hits: 1 }] };
        },
    };
}

function handlerFor({ database = fakeDatabase(), storage = true, archiveCalls = [], archive, user } = {}) {
    return createAssetUploadHandler({
        environment: storage ? environment : { APP_BASE_URL: ORIGIN },
        database: () => database,
        sink,
        objectStore: storage ? { putObject: async () => {}, deleteObject: async () => {} } : null,
        archiveFactory: archive || fakeArchive(archiveCalls),
        authorize: async () => user || { id: USER_ID, role: 'user' },
    });
}

test('魔数判定：只认 png/jpeg/webp，SVG 与文本一律不支持', () => {
    assert.equal(detectImageMime(PNG), 'image/png');
    assert.equal(detectImageMime(JPEG), 'image/jpeg');
    assert.equal(detectImageMime(WEBP), 'image/webp');
    // SVG 是脚本载体，不接收；即便客户端把 Content-Type 写成 image/png 也一样。
    assert.equal(detectImageMime(Buffer.from('<svg xmlns="http://www.w3.org/2000/svg"/>')), null);
    assert.equal(detectImageMime(Buffer.from('hello world, not an image')), null);
    assert.equal(detectImageMime(Buffer.alloc(0)), null);
    assert.equal(detectImageMime(null), null);
    // 只有 RIFF 头但不是 WEBP（例如 WAV）也不能放行。
    assert.equal(detectImageMime(Buffer.concat([Buffer.from('RIFF'), Buffer.alloc(4), Buffer.from('WAVE'), Buffer.alloc(8)])), null);
});

test('上传入口拒绝非 POST，且不触碰数据库', async () => {
    let dbLoads = 0;
    const handler = createAssetUploadHandler({
        environment,
        database: () => { dbLoads++; throw new Error('must not load'); },
        sink,
        objectStore: { putObject: async () => {}, deleteObject: async () => {} },
    });
    const response = await handler(new Request('http://localhost/api/assets', { method: 'GET', headers: { origin: ORIGIN } }));
    assert.equal(response.status, 405);
    assert.equal(dbLoads, 0);
    assert.equal(response.headers.get('Cache-Control'), 'no-store');
});

test('跨源或缺 Origin 的上传一律 403，且先于鉴权与读体', async () => {
    for (const origin of [null, 'https://evil.test']) {
        let authorized = 0;
        const handler = createAssetUploadHandler({
            environment,
            database: () => fakeDatabase(),
            sink,
            objectStore: { putObject: async () => {}, deleteObject: async () => {} },
            authorize: async () => { authorized++; return { id: USER_ID, role: 'user' }; },
        });
        const response = await handler(uploadRequest({ body: formWith(PNG), origin }));
        assert.equal(response.status, 403);
        assert.equal(authorized, 0);
    }
});

test('无会话返回 401，已知错误码不被吞成 503', async () => {
    const handler = createAssetUploadHandler({
        environment,
        database: () => fakeDatabase(),
        sink,
        objectStore: { putObject: async () => {}, deleteObject: async () => {} },
        authorize: async () => { throw new RegistrationError('UNAUTHENTICATED', 401); },
    });
    const response = await handler(uploadRequest({ body: formWith(PNG) }));
    assert.equal(response.status, 401);
    assert.match(await response.text(), /UNAUTHENTICATED/);
});

test('未配置存储根时 503，不把请求体读进内存', async () => {
    const database = fakeDatabase();
    const response = await handlerFor({ database, storage: false })(uploadRequest({ body: formWith(PNG) }));
    assert.equal(response.status, 503);
    assert.match(await response.text(), /ASSET_STORAGE_UNAVAILABLE/);
    // 限流都没走到：存储不可用是更靠前的失败。
    assert.equal(database.executed.length, 0);
});

test('上传成功：ownerId 只取会话，不登记保留期，响应不回传存储键', async () => {
    const archiveCalls = [];
    const response = await handlerFor({ archiveCalls })(uploadRequest({
        body: formWith(PNG, { extra: { ownerId: '22222222-2222-4222-8222-222222222222' } }),
    }));
    assert.equal(response.status, 201);
    const body = await response.json();
    assert.deepEqual(body, {
        assetId: USER_ID,
        mediaType: 'image',
        mimeType: 'image/png',
        sizeBytes: PNG.length,
        contentUrl: `/api/assets/${USER_ID}/content`,
    });
    assert.equal(archiveCalls.length, 1);
    const input = archiveCalls[0];
    // 越权面：请求体里的 ownerId 必须被忽略。
    assert.equal(input.ownerId, USER_ID);
    assert.equal(input.mediaType, 'image');
    assert.equal(input.mimeType, 'image/png');
    // 上传行不登记保留期：传了 7 天，「传了但没提交」的参考图会被保留期规则清掉。
    assert.equal('expiresAt' in input, false);
    // 不回传内部细节。
    assert.equal('storageKey' in body, false);
    assert.equal('checksumSha256' in body, false);
});

test('类型只按魔数判定：伪装成 png 的文本被 415 拒绝', async () => {
    const archiveCalls = [];
    const bytes = Buffer.from('<?xml version="1.0"?><svg/>');
    const response = await handlerFor({ archiveCalls })(uploadRequest({
        body: formWith(bytes, { type: 'image/png', filename: 'reference.png' }),
    }));
    assert.equal(response.status, 415);
    assert.match(await response.text(), /ASSET_TYPE_UNSUPPORTED/);
    assert.equal(archiveCalls.length, 0);
});

test('体积边界：恰好 1.4 MB 放行，多 1 字节拒绝', async () => {
    const archiveCalls = [];
    const exact = Buffer.concat([PNG, Buffer.alloc(MAX_UPLOAD_BYTES - PNG.length, 1)]);
    assert.equal(exact.length, MAX_UPLOAD_BYTES);
    const ok = await handlerFor({ archiveCalls })(uploadRequest({ body: formWith(exact) }));
    assert.equal(ok.status, 201);

    const tooBig = Buffer.concat([exact, Buffer.from([0])]);
    const rejected = await handlerFor({ archiveCalls })(uploadRequest({ body: formWith(tooBig) }));
    assert.equal(rejected.status, 413);
    assert.match(await rejected.text(), /ASSET_TOO_LARGE/);
});

test('Content-Length 撒谎声明很小，实际超限仍按真实字节拒绝', async () => {
    const tooBig = Buffer.concat([PNG, Buffer.alloc(MAX_UPLOAD_BYTES, 1)]);
    const response = await handlerFor({})(uploadRequest({ body: formWith(tooBig), contentLength: 128 }));
    assert.equal(response.status, 413);
});

test('Content-Length 明显超限时在读体前快速拒绝', async () => {
    const database = fakeDatabase();
    const response = await handlerFor({ database })(uploadRequest({ body: formWith(PNG), contentLength: MAX_UPLOAD_BYTES * 2 }));
    assert.equal(response.status, 413);
    // 预检在限流之前，数据库一次都没被碰。
    assert.equal(database.executed.length, 0);
});

test('缺少 file 字段或空文件是 400，不是 415', async () => {
    const noFile = await handlerFor({})(uploadRequest({ body: formWith(PNG, { field: 'other' }) }));
    assert.equal(noFile.status, 400);
    assert.match(await noFile.text(), /ASSET_UPLOAD_INVALID/);

    const empty = await handlerFor({})(uploadRequest({ body: formWith(Buffer.alloc(0)) }));
    assert.equal(empty.status, 400);
    assert.match(await empty.text(), /ASSET_UPLOAD_INVALID/);
});

test('非 multipart 请求体返回 400，不回显解析器原文', async () => {
    const response = await handlerFor({})(uploadRequest({ body: 'not multipart at all', contentType: 'application/json' }));
    assert.equal(response.status, 400);
    const body = await response.text();
    assert.match(body, /ASSET_UPLOAD_INVALID/);
    assert.doesNotMatch(body, /FormData|multipart/i);
});

test('限流命中返回 429，且早于读体', async () => {
    const archiveCalls = [];
    const response = await handlerFor({ database: fakeDatabase({ rateLimited: true }), archiveCalls })(uploadRequest({ body: formWith(PNG) }));
    assert.equal(response.status, 429);
    assert.match(await response.text(), /RATE_LIMITED/);
    assert.equal(archiveCalls.length, 0);
});

test('归档失败对外的唯一出口是 503，不泄漏驱动细节', async () => {
    const handler = handlerFor({
        archive: () => ({ archive: async () => { throw new Error('password=postgres host=127.0.0.1'); } }),
    });
    const response = await handler(uploadRequest({ body: formWith(PNG) }));
    assert.equal(response.status, 503);
    const body = await response.text();
    assert.match(body, /ASSET_STORAGE_UNAVAILABLE/);
    assert.doesNotMatch(body, /password|127\.0\.0\.1/);
});

test('管理员会话仍需 MFA，未过 MFA 的上传被 403 拒绝', async () => {
    const handler = createAssetUploadHandler({
        environment,
        database: () => fakeDatabase(),
        sink,
        objectStore: { putObject: async () => {}, deleteObject: async () => {} },
        authorize: async () => ({ id: USER_ID, role: 'admin', authLevel: 'password' }),
    });
    const response = await handler(uploadRequest({ body: formWith(PNG) }));
    assert.equal(response.status, 403);
    assert.match(await response.text(), /MFA_REQUIRED/);
});
