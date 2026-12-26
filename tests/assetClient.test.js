import test from 'node:test';
import assert from 'node:assert/strict';
import { uploadAsset, describeUploadError, MAX_REFERENCE_IMAGE_BYTES } from '../packages/studio/src/assetClient.js';

const ASSET_ID = '0f0f0f0f-1111-4111-8111-222222222222';
const json = (body, status = 200) => new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } });

function pngFile(bytes = 32) {
    return new File([new Uint8Array(bytes).fill(7)], 'reference.png', { type: 'image/png' });
}

async function withGlobalOverrides(overrides, action) {
    const originals = new Map(Object.keys(overrides).map((key) => [key, Object.getOwnPropertyDescriptor(globalThis, key)]));
    for (const [key, value] of Object.entries(overrides)) {
        Object.defineProperty(globalThis, key, { configurable: true, writable: true, value });
    }
    try {
        return await action();
    } finally {
        for (const [key, descriptor] of originals) {
            if (descriptor) Object.defineProperty(globalThis, key, descriptor);
            else delete globalThis[key];
        }
    }
}

test('uploadAsset 以 multipart 提交到 /api/assets，并只返回归档结果', async () => {
    let call;
    const original = pngFile();
    const result = await uploadAsset(original, {
        compressImageImpl: async () => { throw new Error('small files should not be compressed'); },
        fetchImpl: async (url, options) => {
            call = { url, options };
            return json({ assetId: ASSET_ID, mediaType: 'image', mimeType: 'image/png', sizeBytes: 32, contentUrl: `/api/assets/${ASSET_ID}/content` }, 201);
        },
    });
    assert.equal(call.url, '/api/assets');
    assert.equal(call.options.method, 'POST');
    assert.equal(call.options.credentials, 'same-origin');
    // 不能自己设 Content-Type：boundary 必须由运行时生成。
    assert.equal(call.options.headers, undefined);
    assert.ok(call.options.body instanceof FormData);
    assert.equal(call.options.body.get('file').size, original.size);
    assert.equal(call.options.body.get('file').type, original.type);
    assert.deepEqual(result, {
        assetId: ASSET_ID,
        mimeType: 'image/png',
        sizeBytes: 32,
        contentUrl: `/api/assets/${ASSET_ID}/content`,
    });
    // 响应里的内部字段不得透传出去。
    assert.equal('storageKey' in result, false);
});

test('超限参考图压缩为 WebP 后上传，原文件不作修改', async () => {
    let called = 0;
    let compressedInput;
    let uploadedFile;
    const original = new File([new Uint8Array(MAX_REFERENCE_IMAGE_BYTES + 1).fill(7)], 'big.png', { type: 'image/png' });
    const compressed = new File([new Uint8Array(64).fill(3)], 'reference.webp', { type: 'image/webp' });
    const result = await uploadAsset(original, {
        compressImageImpl: async (file) => { compressedInput = file; return compressed; },
        fetchImpl: async (_url, options) => {
            called++;
            uploadedFile = options.body.get('file');
            return json({ assetId: ASSET_ID, mimeType: 'image/webp', sizeBytes: 64, contentUrl: `/api/assets/${ASSET_ID}/content` }, 201);
        },
    });
    assert.equal(compressedInput, original);
    assert.equal(called, 1);
    assert.equal(uploadedFile.size, 64);
    assert.equal(uploadedFile.type, 'image/webp');
    assert.equal(original.size, MAX_REFERENCE_IMAGE_BYTES + 1);
    assert.equal(result.mimeType, 'image/webp');
});

test('压缩后仍超限时拒绝上传；超大源文件不进入浏览器解码', async () => {
    let called = 0;
    const big = new File([new Uint8Array(MAX_REFERENCE_IMAGE_BYTES + 1)], 'big.png', { type: 'image/png' });
    await assert.rejects(uploadAsset(big, {
        compressImageImpl: async () => new File([new Uint8Array(MAX_REFERENCE_IMAGE_BYTES + 1)], 'large.webp', { type: 'image/webp' }),
        fetchImpl: async () => { called++; return json({}); },
    }), { code: 'ASSET_TOO_LARGE' });
    assert.equal(called, 0);

    const tooLargeForBrowser = new File([new Uint8Array(24 * 1024 * 1024 + 1)], 'huge.png', { type: 'image/png' });
    let compressionCalled = false;
    await assert.rejects(uploadAsset(tooLargeForBrowser, {
        compressImageImpl: async () => { compressionCalled = true; },
        fetchImpl: async () => { called++; return json({}); },
    }), { code: 'ASSET_COMPRESSION_SOURCE_TOO_LARGE' });
    assert.equal(compressionCalled, false);
    assert.equal(called, 0);
});

test('浏览器自动压缩保留 alpha，将长边缩到 2048 并按 WebP 魔数类型上传', async () => {
    const sizes = [];
    const qualities = [];
    const bitmap = {
        width: 4096,
        height: 2048,
        closed: false,
        close() { this.closed = true; },
    };
    class FakeCanvas {
        constructor(width, height) {
            this.width = width;
            this.height = height;
            this.context = {
                clearRect() {},
                drawImage(_image, _x, _y, width, height) { sizes.push([width, height]); },
            };
        }
        getContext(kind, options) {
            assert.equal(kind, '2d');
            assert.deepEqual(options, { alpha: true });
            return this.context;
        }
        async convertToBlob(options) {
            qualities.push(options.quality);
            return options.quality === 0.92
                ? new Blob([new Uint8Array(MAX_REFERENCE_IMAGE_BYTES + 1)], { type: options.type })
                : new Blob([new Uint8Array(128)], { type: options.type });
        }
    }
    const original = new File([new Uint8Array(MAX_REFERENCE_IMAGE_BYTES + 1)], 'alpha.png', { type: 'image/png' });
    await withGlobalOverrides({
        createImageBitmap: async (file, options) => {
            assert.equal(file, original);
            assert.deepEqual(options, { imageOrientation: 'from-image' });
            return bitmap;
        },
        OffscreenCanvas: FakeCanvas,
    }, async () => {
        await uploadAsset(original, {
            fetchImpl: async (_url, options) => {
                const uploaded = options.body.get('file');
                assert.equal(uploaded.type, 'image/webp');
                assert.equal(uploaded.size, 128);
                return json({ assetId: ASSET_ID, mimeType: 'image/webp', sizeBytes: 128, contentUrl: `/api/assets/${ASSET_ID}/content` }, 201);
            },
        });
    });
    assert.deepEqual(sizes, [[2048, 1024], [2048, 1024]]);
    assert.deepEqual(qualities, [0.92, 0.86]);
    assert.equal(bitmap.closed, true);
    assert.equal(original.size, MAX_REFERENCE_IMAGE_BYTES + 1);
});

test('空文件与缺文件分别给出不同原因', async () => {
    await assert.rejects(uploadAsset(new File([], 'empty.png', { type: 'image/png' })), { code: 'ASSET_UPLOAD_EMPTY' });
    await assert.rejects(uploadAsset(null), { code: 'ASSET_FILE_REQUIRED' });
});

test('客户端类型预检只挡明显选错的格式，空 type 交给服务端按魔数判定', async () => {
    await assert.rejects(uploadAsset(new File([new Uint8Array(8)], 'a.gif', { type: 'image/gif' })), { code: 'ASSET_TYPE_UNSUPPORTED' });
    // 浏览器常给出空 type；此时不能本地否决，否则一个合法文件会被前端挡住。
    let called = 0;
    await uploadAsset(new File([new Uint8Array(8)], 'unknown', { type: '' }), {
        fetchImpl: async () => { called++; return json({ assetId: ASSET_ID, mimeType: 'image/png', sizeBytes: 8, contentUrl: `/api/assets/${ASSET_ID}/content` }, 201); },
    });
    assert.equal(called, 1);
});

test('服务端错误码被翻成稳定 code，不被压成通用失败', async () => {
    const cases = [
        [{ error: { code: 'ASSET_TYPE_UNSUPPORTED' } }, 415, 'ASSET_TYPE_UNSUPPORTED'],
        [{ error: { code: 'ASSET_TOO_LARGE' } }, 413, 'ASSET_TOO_LARGE'],
        [{ error: { code: 'RATE_LIMITED' } }, 429, 'RATE_LIMITED'],
        [{ error: { code: 'ASSET_STORAGE_UNAVAILABLE' } }, 503, 'ASSET_STORAGE_UNAVAILABLE'],
        [{ error: { code: 'ASSET_UPLOAD_INVALID' } }, 400, 'ASSET_UPLOAD_INVALID'],
        [{}, 401, 'UNAUTHENTICATED'],
        [{}, 403, 'FORBIDDEN'],
    ];
    for (const [body, status, code] of cases) {
        await assert.rejects(uploadAsset(pngFile(), { fetchImpl: async () => json(body, status) }), { code });
    }
});

test('响应形状不对时拒绝，不把半成品 assetId 传给提交', async () => {
    for (const body of [
        { assetId: 'not-a-uuid', mimeType: 'image/png', sizeBytes: 8, contentUrl: '/api/assets/x/content' },
        { assetId: ASSET_ID, mimeType: 'image/gif', sizeBytes: 8, contentUrl: `/api/assets/${ASSET_ID}/content` },
        { assetId: ASSET_ID, mimeType: 'image/png', sizeBytes: 0, contentUrl: `/api/assets/${ASSET_ID}/content` },
        { assetId: ASSET_ID, mimeType: 'image/png', sizeBytes: 8, contentUrl: 'https://cdn.example.test/a.png' },
        null,
    ]) {
        await assert.rejects(uploadAsset(pngFile(), { fetchImpl: async () => json(body, 201) }), { code: 'INVALID_ASSET_UPLOAD_RESPONSE' });
    }
});

test('网络失败是可重试的失败，不回显底层错误', async () => {
    await assert.rejects(
        uploadAsset(pngFile(), { fetchImpl: async () => { throw new Error('connect ECONNREFUSED 127.0.0.1'); } }),
        (error) => error.code === 'ASSET_UPLOAD_UNAVAILABLE' && !/ECONNREFUSED/.test(error.message),
    );
});

test('中止信号向上传播，不伪装成上传失败', async () => {
    const controller = new AbortController();
    controller.abort();
    await assert.rejects(uploadAsset(pngFile(), { fetchImpl: async () => json({}), signal: controller.signal }), (error) => error.name === 'AbortError');
});

test('上传错误文案分得清「超限 / 格式 / 限流」，中英文都有', () => {
    assert.match(describeUploadError({ code: 'ASSET_TOO_LARGE' }, 'zh'), /MB/);
    assert.match(describeUploadError({ code: 'ASSET_TYPE_UNSUPPORTED' }, 'zh'), /PNG/);
    assert.match(describeUploadError({ code: 'RATE_LIMITED' }, 'zh'), /一分钟/);
    assert.match(describeUploadError({ code: 'ASSET_TYPE_UNSUPPORTED' }, 'en'), /PNG/);
    assert.match(describeUploadError({ code: 'RATE_LIMITED' }, 'en'), /minute/);
    // 未知错误也要有人话，不能把 code 甩给用户。
    assert.doesNotMatch(describeUploadError({ code: 'SOMETHING_ELSE' }, 'zh'), /SOMETHING_ELSE/);
});
