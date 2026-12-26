'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const { createServer } = require('node:http');
const {
    createMyVignaImageProvider,
    normalizeBaseUrl,
    normalizeInput,
    parseResult,
} = require('../lib/server/providers/myvignaImageProvider');
const { mapProviderError } = require('../lib/server/providers/providerExecution');
const { validateProviderResult } = require('../lib/server/providers/resultBoundary');

async function withMockServer(handler, run) {
    const server = createServer((request, response) => {
        const chunks = [];
        request.on('data', (chunk) => chunks.push(chunk));
        request.on('end', () => handler(request, response, Buffer.concat(chunks).toString('utf8')));
    });
    await new Promise((resolve, reject) => {
        server.once('error', reject);
        server.listen(0, '127.0.0.1', resolve);
    });
    const address = server.address();
    try {
        await run(`http://127.0.0.1:${address.port}/v1`);
    } finally {
        await new Promise((resolve) => server.close(resolve));
    }
}

function sendJson(response, status, value, headers = {}) {
    response.writeHead(status, { 'Content-Type': 'application/json', ...headers });
    response.end(JSON.stringify(value));
}

const input = Object.freeze({ logicalModelId: 'gpt-image-2', prompt: 'a cat', size: '1024x1024' });

test('base URL normalization requires HTTPS except explicit development loopback', () => {
    assert.equal(normalizeBaseUrl('https://api.example.test'), 'https://api.example.test/v1');
    assert.equal(normalizeBaseUrl('https://api.example.test/v1/'), 'https://api.example.test/v1');
    assert.equal(normalizeBaseUrl('http://127.0.0.1:4321', { allowInsecureLoopback: true, nodeEnv: 'test' }), 'http://127.0.0.1:4321/v1');
    for (const value of [
        'http://api.example.test',
        'https://user:pass@api.example.test/v1',
        'https://api.example.test/v1?token=x',
        'https://api.example.test/v1/v1',
    ]) assert.throws(() => normalizeBaseUrl(value));
    assert.throws(() => normalizeBaseUrl('http://127.0.0.1:4321', { allowInsecureLoopback: true, nodeEnv: 'production' }));
});

test('request mapping forwards the configured model without a code-level allowlist', () => {
    assert.deepEqual(normalizeInput(input, 'gpt-image-2'), {
        model: 'gpt-image-2', prompt: 'a cat', n: 1, size: '1024x1024', response_format: 'url', quality: 'high',
    });
    // 换模型不改代码：名字合法且与逻辑模型一致即可通过，适配器不维护白名单。
    for (const model of ['gpt-image-2.6-flare', 'gpt-image-2.5-flare', 'seedream-5.0-pro', 'gemini-nano-banana-2.1']) {
        assert.equal(normalizeInput({ ...input, logicalModelId: model }, model).model, model);
    }
    // 2K / 4K 必须通过：旧的 1536 上界是「第一切片 1K 界」的保守假设，不是上游约束。
    // 保留这条断言，是为了防止有人把上限又悄悄改回去。
    assert.equal(normalizeInput({ ...input, size: '2048x2048' }, 'gpt-image-2').size, '2048x2048');
    assert.equal(normalizeInput({ ...input, size: '2048x1152' }, 'gpt-image-2').size, '2048x1152');
    assert.equal(normalizeInput({ ...input, size: '4096x2304' }, 'gpt-image-2').size, '4096x2304');
    // 越界仍拒绝：单边超过 4096 或短边低于 256。
    assert.throws(() => normalizeInput({ ...input, size: '4097x1024' }, 'gpt-image-2'), /4096px bound/);
    assert.throws(() => normalizeInput({ ...input, size: '255x1024' }, 'gpt-image-2'), /4096px bound/);
});

test('model names are checked by shape and must match the logical model', () => {
    // 形态校验：空白、换行、注入、超长一律拒绝（防注入，不做模型名单）。
    for (const bad of ['', ' ', 'gpt image', 'model\r\nAuthorization: x', 'x'.repeat(200)]) {
        assert.throws(() => normalizeInput({ ...input, logicalModelId: bad }, 'gpt-image-2'),
            /logicalModelId must be a provider model name/);
    }
    // 无 ID 映射：两边不同名就拒绝，避免"任务写 A、请求打 B"的静默漂移。
    assert.throws(() => normalizeInput({ ...input, logicalModelId: 'other' }, 'gpt-image-2'), /must be identical/);
    assert.throws(() => normalizeInput(input, 'gpt-image-2.6-flare'), /must be identical/);
    // 上游模型必须在构造期显式给出，没有内置默认值。
    assert.throws(() => createMyVignaImageProvider({ credential: 'test-server-token' }), /upstreamModel/);
    assert.throws(() => createMyVignaImageProvider({ credential: 'test-server-token', upstreamModel: 'bad name' }), /upstreamModel/);
});

test('submit sends only the fixed async image contract and resolves task URLs against trusted origin', async () => {
    await withMockServer((request, response, rawBody) => {
        assert.equal(request.method, 'POST');
        assert.equal(request.url, '/v1/images/tasks');
        assert.equal(request.headers.authorization, 'Bearer test-server-token');
        assert.equal(request.headers['idempotency-key'], 'pt_test_001');
        assert.deepEqual(JSON.parse(rawBody), {
            model: 'gpt-image-2', prompt: 'a cat', n: 1, size: '1024x1024', response_format: 'url', quality: 'high',
        });
        sendJson(response, 202, {
            object: 'image.task', task_id: 'imgtask_001', status: 'queued',
            poll_url: '/v1/images/tasks/imgtask_001',
            result_url: '/v1/images/tasks/imgtask_001/result',
            poll_after_ms: 17,
        });
    }, async (baseUrl) => {
        const provider = createMyVignaImageProvider({
            baseUrl, credential: 'test-server-token', upstreamModel: 'gpt-image-2', allowInsecureLoopback: true, nodeEnv: 'test',
        });
        const accepted = await provider.submit({ taskId: 'task-local', idempotencyKey: 'pt_test_001', input });
        assert.deepEqual(accepted, {
            kind: 'accepted', providerJobId: 'imgtask_001', providerState: 'queued', pollAfterMs: 17,
        });
        assert.equal(provider.name, 'myvigna-image');
    });
});

test('submit treats ambiguous network failure as unknown and preserves the idempotency recovery path', async () => {
    const provider = createMyVignaImageProvider({
        baseUrl: 'https://api.example.test/v1',
        credential: 'test-server-token',
        upstreamModel: 'gpt-image-2',
        fetchImpl: async () => { throw new Error('connection reset'); },
    });
    await assert.rejects(provider.submit({ idempotencyKey: 'pt_test_001', input }), (error) => {
        const decision = mapProviderError(error, { phase: 'submit' });
        assert.equal(decision.action, 'unknown_submission');
        assert.equal(decision.errorCode, 'NETWORK_UNAVAILABLE');
        assert.doesNotMatch(error.message, /connection reset|test-server-token/);
        return true;
    });
});

test('query reads the original task and result, normalizing URL and base64 outputs', async () => {
    const calls = [];
    await withMockServer((request, response) => {
        calls.push({ url: request.url, authorization: request.headers.authorization });
        if (request.url === '/v1/images/tasks/imgtask_002') {
            sendJson(response, 200, { task_id: 'imgtask_002', status: 'success' });
            return;
        }
        if (request.url === '/v1/images/tasks/imgtask_002/result') {
            sendJson(response, 200, { data: [{ url: 'https://cdn.example.test/image.png' }] });
            return;
        }
        sendJson(response, 404, { error: 'unexpected path' });
    }, async (baseUrl) => {
        const provider = createMyVignaImageProvider({
            baseUrl, credential: 'test-server-token', upstreamModel: 'gpt-image-2', allowInsecureLoopback: true, nodeEnv: 'test',
        });
        const result = await provider.query({ providerJobId: 'imgtask_002' });
        assert.deepEqual(result, {
            providerJobId: 'imgtask_002', state: 'succeeded', pollAfterMs: 0,
            result: { mediaType: 'image', resultUrl: 'https://cdn.example.test/image.png' },
        });
    });
    assert.deepEqual(calls, [
        { url: '/v1/images/tasks/imgtask_002', authorization: 'Bearer test-server-token' },
        { url: '/v1/images/tasks/imgtask_002/result', authorization: 'Bearer test-server-token' },
    ]);

    const decoded = parseResult({ data: [{ b64_json: Buffer.from('mock-image-bytes').toString('base64') }] });
    assert.equal(decoded.mediaType, 'image');
    assert.deepEqual(decoded.bytes, Buffer.from('mock-image-bytes'));
});

test('query preserves queued/running delays and returns terminal failures without creating a new task', async () => {
    await withMockServer((request, response) => {
        sendJson(response, 200, { task_id: 'imgtask_003', status: 'running', poll_after_ms: 41 });
    }, async (baseUrl) => {
        const provider = createMyVignaImageProvider({
            baseUrl, credential: 'test-server-token', upstreamModel: 'gpt-image-2', allowInsecureLoopback: true, nodeEnv: 'test',
        });
        assert.deepEqual(await provider.query({ providerJobId: 'imgtask_003' }), {
            providerJobId: 'imgtask_003', state: 'running', pollAfterMs: 41, result: null,
        });
    });
});

test('malformed task URLs, unsafe result shape and non-loopback HTTP base URLs fail closed', async () => {
    await withMockServer((request, response) => {
        sendJson(response, 202, {
            task_id: 'imgtask_004', status: 'queued',
            poll_url: 'http://127.0.0.1/admin',
        });
    }, async (baseUrl) => {
        const provider = createMyVignaImageProvider({
            baseUrl, credential: 'test-server-token', upstreamModel: 'gpt-image-2', allowInsecureLoopback: true, nodeEnv: 'test',
        });
        await assert.rejects(provider.submit({ idempotencyKey: 'pt_test_004', input }), (error) => {
            assert.equal(mapProviderError(error, { phase: 'submit' }).action, 'unknown_submission');
            return true;
        });
    });
    assert.throws(() => validateProviderResult(parseResult({ data: [{ url: 'http://127.0.0.1/admin' }] })), /target is not allowed/);
    assert.throws(() => createMyVignaImageProvider({ baseUrl: 'http://example.test/v1', credential: 'test-server-token', upstreamModel: 'gpt-image-2' }));
});

test('派发钩子是异步的：请求必须等它完成后才发出', async () => {
    let hookDone = false;
    let observedAtRequest = null;
    await withMockServer((request, response) => {
        observedAtRequest = hookDone;
        sendJson(response, 202, {
            object: 'image.task', task_id: 'imgtask_005', status: 'queued',
            poll_url: '/v1/images/tasks/imgtask_005',
            result_url: '/v1/images/tasks/imgtask_005/result',
            poll_after_ms: 17,
        });
    }, async (baseUrl) => {
        const provider = createMyVignaImageProvider({
            baseUrl, credential: 'test-server-token', upstreamModel: 'gpt-image-2', allowInsecureLoopback: true, nodeEnv: 'test',
        });
        await provider.submit({ taskId: 'task-hook', idempotencyKey: 'pt_test_005', input }, {
            beforeRequest: async () => {
                await new Promise((resolve) => setTimeout(resolve, 20));
                hookDone = true;
            },
        });
    });
    // 若适配器把 beforeRequest 当同步函数调用，请求会先到、钩子后完成。
    assert.equal(observedAtRequest, true, 'provider must await the async dispatch hook');
});
