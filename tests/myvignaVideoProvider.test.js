'use strict';

// 受控视频档真实适配器的离线验证：全部用假 fetch，不联网、不读凭据。
// 重点覆盖三件"上限型"事实：请求体字段映射（fps 不下发）、分组不匹配不可重试、
// 内容端点必须带鉴权且只接受 video/* 响应。

const test = require('node:test');
const assert = require('node:assert/strict');

const {
    MAX_VIDEO_BYTES,
    PROVIDER_NAME,
    createMyVignaVideoProvider,
    normalizeInput,
} = require('../lib/server/providers/myvignaVideoProvider');

const CREDENTIAL = 'video-group-token';
const MODEL = 'seedance-2.0-mini-m1';
const VIDEO = Object.freeze({ size: '720p', aspectRatio: '16:9', minSeconds: 1, maxSeconds: 15 });

function jsonResponse(body, { status = 200, headers = {} } = {}) {
    return new Response(JSON.stringify(body), {
        status,
        headers: { 'content-type': 'application/json', ...headers },
    });
}

function textResponse(text, { status = 503 } = {}) {
    return new Response(text, { status, headers: { 'content-type': 'text/plain' } });
}

function videoResponse(bytes, { status = 200, contentType = 'video/mp4', contentLength } = {}) {
    const headers = { 'content-type': contentType };
    if (contentLength !== undefined) headers['content-length'] = String(contentLength);
    return new Response(bytes, { status, headers });
}

function recordingFetch(responses) {
    const calls = [];
    const queue = [...responses];
    const fetchImpl = async (url, options = {}) => {
        calls.push({ url, options });
        if (queue.length === 0) throw new Error(`unexpected fetch: ${url}`);
        const next = queue.shift();
        return typeof next === 'function' ? next(url, options) : next;
    };
    return { fetchImpl, calls };
}

function buildProvider(fetchImpl, overrides = {}) {
    return createMyVignaVideoProvider({
        credential: CREDENTIAL,
        upstreamModel: MODEL,
        video: VIDEO,
        fetchImpl,
        ...overrides,
    });
}

const SUBMIT_INPUT = Object.freeze({ logicalModelId: MODEL, prompt: '关公大战奥特曼', durationMs: 5000, fps: 24 });

test('提交体按上游口径映射：秒数由 durationMs 得出，fps 不下发', async () => {
    const { fetchImpl, calls } = recordingFetch([jsonResponse({ id: 'task_abc', status: 'queued' })]);
    const provider = buildProvider(fetchImpl);

    const accepted = await provider.submit({ taskId: 't-1', idempotencyKey: 'pt_t-1_1', input: SUBMIT_INPUT });

    assert.deepEqual(accepted, {
        kind: 'accepted',
        providerJobId: 'task_abc',
        providerState: 'queued',
        pollAfterMs: 5000,
    });
    assert.equal(calls.length, 1);
    assert.equal(calls[0].url, 'https://www.myvigna.top/v1/videos');
    assert.equal(calls[0].options.method, 'POST');
    assert.equal(calls[0].options.headers.Authorization, `Bearer ${CREDENTIAL}`);
    assert.equal(calls[0].options.headers['Idempotency-Key'], 'pt_t-1_1');
    const body = JSON.parse(calls[0].options.body);
    assert.deepEqual(body, {
        model: MODEL,
        prompt: '关公大战奥特曼',
        seconds: 5,
        size: '720p',
        aspect_ratio: '16:9',
    });
    // fps 存在于任务记录里，但绝不发给上游——否则会假装上游按我们指定的帧率出片。
    assert.equal(Object.hasOwn(body, 'fps'), false);
});

test('时长必须是整秒且落在配置区间内，否则根本不发请求', async () => {
    const { fetchImpl, calls } = recordingFetch([]);
    const provider = buildProvider(fetchImpl);

    await assert.rejects(
        provider.submit({ taskId: 't', idempotencyKey: 'k', input: { ...SUBMIT_INPUT, durationMs: 5500 } }),
        { code: 'INVALID_REQUEST' },
    );
    await assert.rejects(
        provider.submit({ taskId: 't', idempotencyKey: 'k', input: { ...SUBMIT_INPUT, durationMs: 16000 } }),
        { code: 'INVALID_REQUEST' },
    );
    assert.equal(calls.length, 0, '校验失败必须在派发之前');
});

test('逻辑模型与上游模型不同名时拒绝，避免"任务写 A、请求打 B"', () => {
    assert.throws(
        () => normalizeInput({ ...SUBMIT_INPUT, logicalModelId: 'other-model' }, MODEL, VIDEO),
        { code: 'INVALID_REQUEST' },
    );
});

test('分组不匹配的 503 映射成不可重试的 AUTH_CONFIGURATION，且只发一次', async () => {
    const { fetchImpl, calls } = recordingFetch([
        textResponse('{"error":{"message":"No available channel for model under group default"}}'),
    ]);
    const provider = buildProvider(fetchImpl);

    await assert.rejects(
        provider.submit({ taskId: 't', idempotencyKey: 'k', input: SUBMIT_INPUT }),
        { code: 'AUTH_CONFIGURATION', retryable: false },
    );
    assert.equal(calls.length, 1);
});

test('轮询到成功时再取 content，且两次派发各记一次账', async () => {
    const bytes = Buffer.from('fake-mp4-bytes');
    const { fetchImpl, calls } = recordingFetch([
        jsonResponse({ id: 'task_abc', status: 'succeeded' }),
        videoResponse(bytes),
    ]);
    const provider = buildProvider(fetchImpl);
    const dispatched = [];

    const queried = await provider.query(
        { providerJobId: 'task_abc', taskId: 't-1' },
        { beforeRequest: (taskId) => dispatched.push(taskId) },
    );

    assert.equal(queried.state, 'succeeded');
    assert.equal(queried.result.mediaType, 'video');
    assert.equal(queried.result.mimeType, 'video/mp4');
    assert.equal(queried.result.bytes.length, bytes.length);
    assert.deepEqual(dispatched, ['t-1', 't-1']);
    assert.equal(calls[1].url, 'https://www.myvigna.top/v1/videos/task_abc/content');
    assert.equal(calls[1].options.headers.Authorization, `Bearer ${CREDENTIAL}`);
});

test('上游用 completed 表示完成时同样取回内容，不判成未知状态', async () => {
    const bytes = Buffer.from('completed-mp4-bytes');
    const { fetchImpl, calls } = recordingFetch([
        jsonResponse({ id: 'task_abc', status: 'completed' }),
        videoResponse(bytes),
    ]);
    const provider = buildProvider(fetchImpl);

    const queried = await provider.query({ providerJobId: 'task_abc', taskId: 't-2' });

    // 对外统一归一化成 succeeded，调用方不必关心上游用了哪个同义词。
    assert.equal(queried.state, 'succeeded');
    assert.equal(queried.result.mimeType, 'video/mp4');
    assert.equal(queried.result.bytes.length, bytes.length);
    assert.equal(calls.length, 2);
});

test('作业过期或被取消时按失败终态处理，不判成未知状态、也不去取内容', async () => {
    for (const status of ['expired', 'cancelled']) {
        const { fetchImpl, calls } = recordingFetch([jsonResponse({ id: 'task_abc', status })]);
        const provider = buildProvider(fetchImpl);

        const queried = await provider.query({ providerJobId: 'task_abc', taskId: 't-3' });

        assert.equal(queried.state, 'failed');
        assert.equal(queried.result, null);
        // 只发状态查询这一次，绝不因为"看起来没结果"去撞 /content。
        assert.equal(calls.length, 1);
    }
});

test('content 返回非视频类型时拒绝归档，不做猜测', async () => {
    const { fetchImpl } = recordingFetch([
        jsonResponse({ id: 'task_abc', status: 'succeeded' }),
        videoResponse(Buffer.from('png'), { contentType: 'image/png' }),
    ]);
    const provider = buildProvider(fetchImpl);

    await assert.rejects(provider.query({ providerJobId: 'task_abc' }), { code: 'RESULT_INVALID' });
});

test('content 声明长度超过上限时提前拒绝', async () => {
    const { fetchImpl } = recordingFetch([
        jsonResponse({ id: 'task_abc', status: 'succeeded' }),
        videoResponse(Buffer.from('x'), { contentLength: MAX_VIDEO_BYTES + 1 }),
    ]);
    const provider = buildProvider(fetchImpl);

    await assert.rejects(provider.query({ providerJobId: 'task_abc' }), { code: 'RESULT_INVALID' });
});

test('内容下载使用独立预算：轮询的超时设置不替下载决定能等多久', async () => {
    let contentUrl = null;
    const { fetchImpl } = recordingFetch([
        () => jsonResponse({ id: 'task_abc', status: 'completed' }),
        (url, options) => new Promise((resolve, reject) => {
            contentUrl = url;
            const abort = () => reject(Object.assign(new Error('aborted'), { name: 'AbortError' }));
            if (options.signal.aborted) { abort(); return; }
            options.signal.addEventListener('abort', abort, { once: true });
        }),
    ]);
    // 轮询给 5 秒、下载只给 20 毫秒：若两者共用预算，这条用例要等到 5 秒才失败。
    const provider = buildProvider(fetchImpl, { timeoutMs: 5000, contentTimeoutMs: 20 });

    await assert.rejects(provider.query({ providerJobId: 'task_abc' }), (error) => {
        assert.equal(error.code, 'NETWORK_TIMEOUT');
        assert.match(error.message, /content download timed out after 20ms/);
        // 带出上游声明的体积：区分"链路慢"和"文件超预期"全靠这一项。
        assert.match(error.message, /contentLength=unknown/);
        return true;
    });
    assert.match(contentUrl, /\/videos\/task_abc\/content$/);
});

test('contentTimeoutMs 越界时拒绝构造，不给"无限等"留口子', () => {
    for (const value of [0, -1, 180001, 1.5, '60000']) {
        assert.throws(() => buildProvider(async () => jsonResponse({}), { contentTimeoutMs: value }), TypeError);
    }
    assert.doesNotThrow(() => buildProvider(async () => jsonResponse({}), { contentTimeoutMs: 180000 }));
});

test('未在文档里出现过的状态按协议违规失败关闭，不无限轮询', async () => {
    const { fetchImpl } = recordingFetch([jsonResponse({ id: 'task_abc', status: 'paused_by_vendor' })]);
    const provider = buildProvider(fetchImpl);

    await assert.rejects(provider.query({ providerJobId: 'task_abc' }), { code: 'PROVIDER_UNKNOWN' });
});

test('未知状态的错误消息必须带出上游真实状态值，便于事后定位', async () => {
    const { fetchImpl } = recordingFetch([jsonResponse({ id: 'task_abc', status: 'paused_by_vendor' })]);
    const provider = buildProvider(fetchImpl);

    await assert.rejects(provider.query({ providerJobId: 'task_abc' }), (error) => {
        assert.equal(error.code, 'PROVIDER_UNKNOWN');
        assert.match(error.message, /paused_by_vendor/);
        return true;
    });
});

test('状态值缺失时错误消息只报类型，不编造状态词', async () => {
    const { fetchImpl } = recordingFetch([jsonResponse({ id: 'task_abc' })]);
    const provider = buildProvider(fetchImpl);

    await assert.rejects(provider.query({ providerJobId: 'task_abc' }), (error) => {
        assert.equal(error.code, 'PROVIDER_UNKNOWN');
        assert.match(error.message, /type:undefined/);
        return true;
    });
});

test('上游把"生成中"下发成标准拼写 in_progress 时继续轮询，不判成未知状态', async () => {
    const { fetchImpl, calls } = recordingFetch([jsonResponse({ id: 'task_abc', status: 'in_progress' })]);
    const provider = buildProvider(fetchImpl);

    const queried = await provider.query({ providerJobId: 'task_abc' });

    assert.equal(queried.state, 'running');
    assert.equal(queried.result, null);
    assert.equal(calls.length, 1);
});

test('指南原文的 in_progress 仍按生成中处理，两次写法都不断链', async () => {
    const { fetchImpl } = recordingFetch([jsonResponse({ id: 'task_abc', status: 'in_progress' })]);
    const provider = buildProvider(fetchImpl);

    const queried = await provider.query({ providerJobId: 'task_abc' });

    assert.equal(queried.state, 'running');
});

test('失败状态如实返回 failed，不抛错也不重试', async () => {
    const { fetchImpl } = recordingFetch([jsonResponse({ id: 'task_abc', status: 'failed' })]);
    const provider = buildProvider(fetchImpl);

    const result = await provider.query({ providerJobId: 'task_abc' });
    assert.equal(result.state, 'failed');
    assert.equal(result.result, null);
});

test('429 与 5xx 保留可重试语义', async () => {
    const limited = recordingFetch([new Response('', { status: 429 })]);
    await assert.rejects(
        buildProvider(limited.fetchImpl).submit({ taskId: 't', idempotencyKey: 'k', input: SUBMIT_INPUT }),
        { code: 'RATE_LIMITED', retryable: true },
    );

    const overloaded = recordingFetch([new Response('', { status: 502 })]);
    await assert.rejects(
        buildProvider(overloaded.fetchImpl).submit({ taskId: 't', idempotencyKey: 'k', input: SUBMIT_INPUT }),
        { code: 'TEMPORARY_PROVIDER', retryable: true },
    );
});

test('适配器声明能力与派发钩子，门禁才能按次核销', () => {
    const provider = buildProvider(async () => jsonResponse({}));
    assert.equal(provider.name, PROVIDER_NAME);
    assert.equal(provider.requestDispatchHooks, true);
    assert.deepEqual(provider.capabilities.mediaTypes, ['video']);
    assert.deepEqual(provider.capabilities.operations, { submit: true, query: true, cancel: false });
});

test('构造参数不合法时直接拒绝', () => {
    assert.throws(() => createMyVignaVideoProvider({ upstreamModel: MODEL, video: VIDEO }), TypeError);
    assert.throws(() => createMyVignaVideoProvider({ credential: CREDENTIAL, video: VIDEO }), TypeError);
    assert.throws(() => createMyVignaVideoProvider({ credential: CREDENTIAL, upstreamModel: MODEL, video: { size: '720', aspectRatio: '16:9' } }), TypeError);
    assert.throws(() => createMyVignaVideoProvider({ credential: CREDENTIAL, upstreamModel: MODEL, video: { ...VIDEO, aspectRatio: 'wide' } }), TypeError);
    assert.throws(() => createMyVignaVideoProvider({ credential: CREDENTIAL, upstreamModel: MODEL, video: { ...VIDEO, minSeconds: 20, maxSeconds: 5 } }), TypeError);
});
