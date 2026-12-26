'use strict';

// 图生图适配器的离线验收：用本地 HTTP 假上游，不连数据库、不调用真实上游、不花钱。
// 覆盖的是"请求长什么样"与"哪些情况必须在派发前拒绝"，不是上游是否真的接受这个形状。
const test = require('node:test');
const assert = require('node:assert/strict');
const { createServer } = require('node:http');
const {
    MAX_SOURCE_IMAGE_BYTES,
    buildEditRequestBody,
    createMyVignaImageProvider,
    normalizeSourceImage,
} = require('../lib/server/providers/myvignaImageProvider');
const { MAX_SOURCE_IMAGE_BYTES: CONTRACT_MAX_SOURCE_IMAGE_BYTES } = require('../lib/server/tasks/taskInputAssets');
const { mapProviderError } = require('../lib/server/providers/providerExecution');

const SOURCE_BYTES = Buffer.from('fake-png-body-for-edit-request', 'utf8');
const EDIT_INPUT = Object.freeze({ logicalModelId: 'gpt-image-2', prompt: '把杯子改成蓝色', size: '2048x1152' });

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

function sendJson(response, status, value) {
    response.writeHead(status, { 'Content-Type': 'application/json' });
    response.end(JSON.stringify(value));
}

function acceptedBody(taskId = 'imgtask_edit_001') {
    return {
        object: 'image.task', task_id: taskId, status: 'queued',
        poll_url: `/v1/images/tasks/${taskId}`,
        result_url: `/v1/images/tasks/${taskId}/result`,
        poll_after_ms: 25,
    };
}

function providerFor(baseUrl, extra = {}) {
    return createMyVignaImageProvider({
        baseUrl,
        credential: 'test-server-token',
        upstreamModel: 'gpt-image-2',
        allowInsecureLoopback: true,
        nodeEnv: 'test',
        ...extra,
    });
}

test('参考图体积上限与提交契约共用同一个数字', () => {
    // 两处漂移会让「提交通过、Worker 才拒」重新出现：提交侧按 assets.size_bytes 拦，
    // 适配器按真实字节拦，一旦不等就会出现同一份素材在两个环节结论相反。
    assert.equal(MAX_SOURCE_IMAGE_BYTES, CONTRACT_MAX_SOURCE_IMAGE_BYTES);
    // 上限取上游对参考图的建议值（单张 ≤1.4 MB），不是按请求体 20 MB 倒推。
    // 断言写死数字，是为了让「有人改了常量却没改依据」立刻红。
    assert.equal(MAX_SOURCE_IMAGE_BYTES, Math.floor(1.4 * 1024 * 1024));
});

test('请求体把参考图编码成可逆的 data URL', () => {
    const body = buildEditRequestBody(
        { model: 'gpt-image-2', prompt: 'x', n: 1, size: '1024x1024', response_format: 'url', quality: 'high' },
        { bytes: SOURCE_BYTES, mimeType: 'image/png' },
    );
    assert.equal(body.images.length, 1);
    const url = body.images[0].image_url;
    assert.ok(url.startsWith('data:image/png;base64,'), '参考图必须以 data URL 内联');
    const decoded = Buffer.from(url.slice('data:image/png;base64,'.length), 'base64');
    assert.deepEqual(decoded, SOURCE_BYTES);
    // 生成参数原样保留：图生图只是在生成请求上多带参考图，不在输出侧新增维度。
    assert.equal(body.size, '1024x1024');
    assert.equal(body.n, 1);
});

test('图生图提交走 edits 端点，幂等键与鉴权头保持一致', async () => {
    let captured = null;
    await withMockServer((request, response, rawBody) => {
        captured = {
            method: request.method,
            url: request.url,
            authorization: request.headers.authorization,
            idempotencyKey: request.headers['idempotency-key'],
            contentType: request.headers['content-type'],
            body: JSON.parse(rawBody),
        };
        sendJson(response, 202, acceptedBody());
    }, async (baseUrl) => {
        const provider = providerFor(baseUrl);
        const accepted = await provider.submit({
            taskId: 'task-edit',
            taskType: 'image.edit',
            idempotencyKey: 'pt_edit_001',
            input: EDIT_INPUT,
            sourceImage: { bytes: SOURCE_BYTES, mimeType: 'image/png' },
        });
        assert.deepEqual(accepted, {
            kind: 'accepted', providerJobId: 'imgtask_edit_001', providerState: 'queued', pollAfterMs: 25,
        });
        assert.deepEqual(provider.capabilities.inputAssets, ['source_image']);
    });

    assert.equal(captured.method, 'POST');
    assert.equal(captured.url, '/v1/images/tasks/edits');
    assert.equal(captured.authorization, 'Bearer test-server-token');
    assert.equal(captured.idempotencyKey, 'pt_edit_001');
    assert.match(captured.contentType, /application\/json/);
    assert.deepEqual(captured.body, {
        model: 'gpt-image-2',
        prompt: '把杯子改成蓝色',
        n: 1,
        size: '2048x1152',
        response_format: 'url',
        quality: 'high',
        images: [{ image_url: `data:image/png;base64,${SOURCE_BYTES.toString('base64')}` }],
    });
});

test('提交响应只给 status_url 时照样接受', async () => {
    // 指南写的是 `poll_url`，但既有的可用工具读的是 `status_url`。如果只认一种，
    // 另一种到达时校验会因字段缺失而静默跳过（validateAdvertisedUrl 对 undefined
    // 直接 return），「上游指回别的任务」这道检查就等于没开。
    const body = acceptedBody();
    delete body.poll_url;
    body.status_url = `/v1/images/tasks/${body.task_id}`;

    await withMockServer((request, response) => {
        sendJson(response, 202, body);
    }, async (baseUrl) => {
        const accepted = await providerFor(baseUrl).submit({
            taskId: 'task-edit',
            taskType: 'image.edit',
            idempotencyKey: 'pt_edit_002',
            input: EDIT_INPUT,
            sourceImage: { bytes: SOURCE_BYTES, mimeType: 'image/png' },
        });
        assert.equal(accepted.providerJobId, 'imgtask_edit_001');
    });
});

test('status_url 指向别的任务时按未知提交拒绝', async () => {
    const body = acceptedBody();
    delete body.poll_url;
    body.status_url = '/v1/images/tasks/imgtask_someone_else';
    let requests = 0;

    await withMockServer((request, response) => {
        requests += 1;
        sendJson(response, 202, body);
    }, async (baseUrl) => {
        await assert.rejects(
            () => providerFor(baseUrl).submit({
                taskId: 'task-edit',
                taskType: 'image.edit',
                idempotencyKey: 'pt_edit_003',
                input: EDIT_INPUT,
                sourceImage: { bytes: SOURCE_BYTES, mimeType: 'image/png' },
            }),
            (error) => error.code === 'PROVIDER_UNKNOWN' && error.submissionUnknown === true,
        );
    });
    // 只发出提交那一次请求：拒绝发生在解析响应时，不会再去轮询一个不属于我们的任务。
    assert.equal(requests, 1);
});

test('缺参考图、超限、非法 MIME 都在派发前拒绝，一个请求都不发出', async () => {
    let dispatched = 0;
    const provider = createMyVignaImageProvider({
        baseUrl: 'https://api.example.test/v1',
        credential: 'test-server-token',
        upstreamModel: 'gpt-image-2',
        fetchImpl: async () => {
            dispatched += 1;
            throw new Error('adapter must not dispatch an invalid edit request');
        },
    });
    const reject = (sourceImage) => provider.submit({
        taskId: 'task-edit',
        taskType: 'image.edit',
        idempotencyKey: 'pt_edit_002',
        input: EDIT_INPUT,
        sourceImage,
    });
    const cases = [
        ['缺少 sourceImage', undefined],
        ['空字节', { bytes: Buffer.alloc(0), mimeType: 'image/png' }],
        ['非 Buffer', { bytes: 'not-a-buffer', mimeType: 'image/png' }],
        ['超过 1.4 MB', { bytes: Buffer.alloc(MAX_SOURCE_IMAGE_BYTES + 1), mimeType: 'image/png' }],
        ['不支持的 MIME', { bytes: SOURCE_BYTES, mimeType: 'image/gif' }],
        ['MIME 缺失', { bytes: SOURCE_BYTES }],
    ];
    for (const [label, sourceImage] of cases) {
        await assert.rejects(reject(sourceImage), (error) => {
            assert.equal(error.code, 'INVALID_REQUEST', label);
            // 关键语义：这类失败必须是"没发出去"，不能变成"可能发出去了"——
            // 后者会把任务冻结成 unknown 并需要人工对账。
            assert.notEqual(mapProviderError(error, { phase: 'submit' }).action, 'unknown_submission', label);
            return true;
        });
    }
    assert.equal(dispatched, 0);
});

test('未知任务类型被拒绝，不落进"默认按文生图发出去"的兜底', async () => {
    let dispatched = 0;
    const provider = createMyVignaImageProvider({
        baseUrl: 'https://api.example.test/v1',
        credential: 'test-server-token',
        upstreamModel: 'gpt-image-2',
        fetchImpl: async () => { dispatched += 1; throw new Error('unexpected dispatch'); },
    });
    await assert.rejects(
        provider.submit({ taskId: 't', taskType: 'video.generate', idempotencyKey: 'k', input: EDIT_INPUT }),
        (error) => error.code === 'INVALID_REQUEST',
    );
    assert.equal(dispatched, 0);
});

test('不传 taskType 仍是文生图路径，旧调用方行为不变', async () => {
    let path = null;
    await withMockServer((request, response) => {
        path = request.url;
        sendJson(response, 202, acceptedBody('imgtask_gen_001'));
    }, async (baseUrl) => {
        const provider = providerFor(baseUrl);
        await provider.submit({
            taskId: 'task-gen',
            idempotencyKey: 'pt_gen_001',
            input: { logicalModelId: 'gpt-image-2', prompt: 'a cat', size: '1024x1024' },
        });
    });
    assert.equal(path, '/v1/images/tasks');
});

test('上游 5xx 对图生图同样是未知提交，不会被当成可安全重试的确定失败', async () => {
    const provider = createMyVignaImageProvider({
        baseUrl: 'https://api.example.test/v1',
        credential: 'test-server-token',
        upstreamModel: 'gpt-image-2',
        fetchImpl: async () => ({ ok: false, status: 503, headers: new Map([['content-length', '0']]) }),
    });
    await assert.rejects(provider.submit({
        taskId: 'task-edit',
        taskType: 'image.edit',
        idempotencyKey: 'pt_edit_003',
        input: EDIT_INPUT,
        sourceImage: { bytes: SOURCE_BYTES, mimeType: 'image/jpeg' },
    }), (error) => {
        const decision = mapProviderError(error, { phase: 'submit' });
        assert.equal(decision.action, 'unknown_submission');
        assert.equal(decision.errorCode, 'TEMPORARY_PROVIDER');
        return true;
    });
});

test('normalizeSourceImage 只认白名单 MIME 与非空 Buffer', () => {
    assert.deepEqual(normalizeSourceImage({ bytes: SOURCE_BYTES, mimeType: 'image/webp' }), {
        bytes: SOURCE_BYTES, mimeType: 'image/webp',
    });
    assert.throws(() => normalizeSourceImage(null), /reference image bytes/);
    assert.throws(() => normalizeSourceImage({ bytes: Buffer.alloc(0), mimeType: 'image/png' }), /empty or unreadable/);
    assert.throws(() => normalizeSourceImage({ bytes: SOURCE_BYTES, mimeType: 'image/svg+xml' }), /media type is not supported/);
});
