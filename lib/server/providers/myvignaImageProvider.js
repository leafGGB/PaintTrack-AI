'use strict';

const { createHash } = require('node:crypto');
const { createProviderError } = require('./mockProvider');

const PROVIDER_NAME = 'myvigna-image';
// 模型名不写死在适配器里：由可信绑定的 `providerModel.upstreamModelName` 传入。
// 这里只校验名字形态（防注入、防空白），不维护模型白名单——上游模型随账号权限与
// 渠道状态变化，硬编码名单只会把"上游已经支持的新模型"变成又一次代码改动。
const MODEL_NAME_PATTERN = /^[A-Za-z0-9][A-Za-z0-9._:-]{0,127}$/;
const DEFAULT_BASE_URL = 'https://www.myvigna.top/v1';
const MAX_JSON_BYTES = 70 * 1024 * 1024;
const MAX_IMAGE_BYTES = 50 * 1024 * 1024;
const POLL_FALLBACK_MS = 2000;
// 尺寸边界：上游接受任意 `宽x高`，这里只挡住明显越界的值。
// 旧版把上限定在 1536（"第一切片 1K 界"），2K/4K 全部会被这里拒掉——
// 那不是上游约束，是我们自己的保守假设，放开到 4096 才能表达 4K 档。
const IMAGE_SIZE_BOUNDS = Object.freeze({
    minDimension: 256,
    maxDimension: 4096,
    maxPixels: 4096 * 4096,
});

// 图生图与文生图共用异步任务通道，只有提交路径不同。
const GENERATE_PATH = '/v1/images/tasks';
const EDIT_PATH = '/v1/images/tasks/edits';
const IMAGE_TASK_TYPES = Object.freeze(['image.generate', 'image.edit']);

// 参考图以 data URL 内联：上游异步生图端点收 JSON，`images[].image_url` 明确接受
// `data:image/...;base64,...`。这条路径不需要素材公网可达，是本切片能闭环的前提。
//
// 这条曾经是**推断**，2026-12-04 已取得确证：`myvigna-api-guide.md` §7 给出了带参考图的
// 原生 GPT 图片档请求样例——`-H "Content-Type: application/json"` +
// `"images":[{"image_url":"data:image/png;base64,..."}]`；§10「通用规则」再写明参考图
// 走 `POST /v1/images/edits`、`images[].image_url` **（公网直链或 image data URL）**。
// 同一份文档同时说明：`multipart` 只给「普通 GPT 图片档」用，原生档一律 JSON。
//
// 但这不等于「任何模型都能用本适配器」：参考图的入参形态是**按模型族**分的
// （普通 GPT → multipart；原生 GPT / Seedream / Gemini → JSON；Midjourney → 专用别名）。
// 本适配器只实现 JSON 这一支，所以只能绑定原生 GPT 图片档；换族必须先改这里。
const EDIT_MIME_TYPES = Object.freeze(['image/png', 'image/jpeg', 'image/webp']);
// 与 `taskInputAssets.MAX_SOURCE_IMAGE_BYTES` 必须一致：提交侧按资产元数据拦一次，
// 这里按真实字节再拦一次。两处漂移会让「提交通过、Worker 才拒」重新出现，
// `tests/imageEditAdapter.test.js` 有一条断言把两个常量钉在一起。
// 取值依据见 `taskInputAssets` 里的注释：上游建议参考图单张 ≤1.4 MB。
const MAX_SOURCE_IMAGE_BYTES = Math.floor(1.4 * 1024 * 1024);

function providerError(code, details = {}) {
    return createProviderError(code, {
        message: details.message || 'MyVigna image provider operation failed',
        retryable: details.retryable,
        submissionUnknown: details.submissionUnknown,
    });
}

function normalizeBaseUrl(value = DEFAULT_BASE_URL, { allowInsecureLoopback = false, nodeEnv = process.env.NODE_ENV } = {}) {
    if (typeof value !== 'string' || value.trim() === '') throw new TypeError('baseUrl is required');
    let parsed;
    try {
        parsed = new URL(value.trim());
    } catch {
        throw new TypeError('baseUrl must be an absolute URL');
    }
    const isLoopback = ['127.0.0.1', 'localhost', '[::1]', '::1'].includes(parsed.hostname.toLowerCase());
    if (parsed.username || parsed.password || parsed.search || parsed.hash) {
        throw new TypeError('baseUrl must not include userinfo, query, or fragment');
    }
    if (parsed.protocol !== 'https:' && !(parsed.protocol === 'http:' && allowInsecureLoopback && nodeEnv !== 'production' && isLoopback)) {
        throw new TypeError('baseUrl must use HTTPS; HTTP is allowed only for explicit non-production loopback tests');
    }
    if (parsed.port && !['443', '80'].includes(parsed.port) && !(allowInsecureLoopback && nodeEnv !== 'production' && isLoopback)) {
        throw new TypeError('baseUrl port is not allowed');
    }
    if (parsed.pathname !== '' && parsed.pathname !== '/' && parsed.pathname.replace(/\/+$/, '') !== '/v1') {
        throw new TypeError('baseUrl path must be empty or end at /v1');
    }
    parsed.pathname = '/v1';
    parsed.search = '';
    parsed.hash = '';
    return parsed.toString().replace(/\/$/, '');
}

function abortError(signal) {
    return Boolean(signal?.aborted);
}

function requestSignal(signal, timeoutMs) {
    const controller = new AbortController();
    let timedOut = false;
    const abortFromCaller = () => controller.abort(signal?.reason);
    if (signal?.aborted) abortFromCaller();
    else signal?.addEventListener('abort', abortFromCaller, { once: true });
    const timer = setTimeout(() => {
        timedOut = true;
        controller.abort(new Error('Provider request timed out'));
    }, timeoutMs);
    return {
        signal: controller.signal,
        timedOut: () => timedOut,
        cleanup() {
            clearTimeout(timer);
            signal?.removeEventListener('abort', abortFromCaller);
        },
    };
}

async function readJson(response, { maxBytes = MAX_JSON_BYTES, phase = 'query' } = {}) {
    const declaredLength = Number(response.headers.get('content-length'));
    if (Number.isFinite(declaredLength) && declaredLength > maxBytes) {
        throw providerError('RESULT_INVALID', { message: 'Provider response exceeded the configured size limit' });
    }
    let text;
    try {
        const reader = response.body?.getReader();
        if (!reader) throw new Error('Provider response body is missing');
        const chunks = [];
        let size = 0;
        while (true) {
            const { done, value } = await reader.read();
            if (done) break;
            size += value.byteLength;
            if (size > maxBytes) {
                await reader.cancel();
                throw providerError('RESULT_INVALID', { message: 'Provider response exceeded the configured size limit' });
            }
            chunks.push(Buffer.from(value));
        }
        text = Buffer.concat(chunks, size).toString('utf8');
    } catch (error) {
        if (error?.code) throw error;
        throw providerError('NETWORK_UNAVAILABLE', {
            message: 'Provider response could not be read',
            submissionUnknown: phase === 'submit',
        });
    }
    try {
        const parsed = JSON.parse(text);
        if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) throw new Error('invalid json object');
        return parsed;
    } catch {
        throw providerError('PROVIDER_UNKNOWN', {
            message: 'Provider returned an invalid JSON response',
            submissionUnknown: phase === 'submit',
        });
    }
}

function mapHttpError(status, phase) {
    if (status === 401) return providerError('AUTH_CONFIGURATION');
    if (status === 403) return providerError('FORBIDDEN');
    if (status === 404 && phase !== 'submit') return providerError('REMOTE_JOB_NOT_FOUND');
    if (status === 408 || status >= 500) {
        return providerError(status === 408 ? 'NETWORK_TIMEOUT' : 'TEMPORARY_PROVIDER', {
            retryable: true,
            submissionUnknown: phase === 'submit',
        });
    }
    if (status === 429) return providerError('RATE_LIMITED', { retryable: true });
    if (status === 400 || status === 413 || status === 422) return providerError('INVALID_REQUEST');
    return providerError('PROVIDER_UNKNOWN');
}

function taskPath(providerJobId) {
    if (typeof providerJobId !== 'string' || !/^[-A-Za-z0-9_]{1,200}$/.test(providerJobId)) {
        throw providerError('INVALID_REQUEST', { message: 'Provider task id is invalid' });
    }
    return `/v1/images/tasks/${encodeURIComponent(providerJobId)}`;
}

function validateAdvertisedUrl(value, expectedPath, baseUrl) {
    if (value === undefined || value === null) return;
    if (typeof value !== 'string' || value.trim() === '') {
        throw providerError('PROVIDER_UNKNOWN', { message: 'Provider task URL is invalid', submissionUnknown: true });
    }
    let parsed;
    try {
        parsed = new URL(value, `${baseUrl}/`);
    } catch {
        throw providerError('PROVIDER_UNKNOWN', { message: 'Provider task URL is invalid', submissionUnknown: true });
    }
    const base = new URL(baseUrl);
    if (parsed.origin !== base.origin || parsed.pathname !== expectedPath || parsed.search || parsed.hash || parsed.username || parsed.password) {
        throw providerError('PROVIDER_UNKNOWN', { message: 'Provider task URL did not match the submitted task', submissionUnknown: true });
    }
}

function normalizePollAfterMs(body, response, fallback = POLL_FALLBACK_MS) {
    const bodyDelay = body?.poll_after_ms;
    if (typeof bodyDelay === 'number' && Number.isFinite(bodyDelay) && bodyDelay >= 0) return Math.floor(bodyDelay);
    // 缺头时 `headers.get()` 返回 null，而 Number(null) 是 0——直接转换会把"没有建议间隔"
    // 读成"立刻重试"，这里显式区分"缺失"与"明确给了 0"。
    const header = response?.headers?.get('retry-after');
    const retryAfter = header === null || header === undefined ? Number.NaN : Number(header);
    return Number.isFinite(retryAfter) && retryAfter >= 0 ? Math.floor(retryAfter * 1000) : fallback;
}

function parseResult(body) {
    const data = body?.data;
    if (!Array.isArray(data) || data.length !== 1 || !data[0] || typeof data[0] !== 'object') {
        throw providerError('RESULT_INVALID', { message: 'Provider result must contain exactly one image' });
    }
    const image = data[0];
    if (typeof image.url === 'string' && image.url.trim() !== '') {
        return { mediaType: 'image', resultUrl: image.url };
    }
    if (typeof image.b64_json === 'string' && image.b64_json.length > 0) {
        const encoded = image.b64_json;
        if (encoded.length > Math.ceil(MAX_IMAGE_BYTES * 4 / 3) + 4 || !/^(?:[A-Za-z0-9+/]{4})*(?:[A-Za-z0-9+/]{2}==|[A-Za-z0-9+/]{3}=)?$/.test(encoded)) {
            throw providerError('RESULT_INVALID', { message: 'Provider returned invalid or oversized base64 image data' });
        }
        const bytes = Buffer.from(encoded, 'base64');
        if (bytes.length === 0 || bytes.length > MAX_IMAGE_BYTES || bytes.toString('base64') !== encoded) {
            throw providerError('RESULT_INVALID', { message: 'Provider returned invalid or oversized base64 image data' });
        }
        return { mediaType: 'image', bytes, sizeBytes: bytes.length };
    }
    throw providerError('RESULT_INVALID', { message: 'Provider result did not contain a URL or base64 image' });
}

function stableRequestKey(taskId, requestId) {
    if (typeof requestId === 'string' && requestId.trim()) return `pt_${requestId.replace(/[^A-Za-z0-9._:-]/g, '').slice(0, 96)}`;
    const digest = createHash('sha256').update(String(taskId || '')).digest('hex').slice(0, 40);
    return `pt_${digest}`;
}

function normalizeInput(input, upstreamModel, bounds = IMAGE_SIZE_BOUNDS) {
    if (!input || typeof input !== 'object' || Array.isArray(input)) {
        throw providerError('INVALID_REQUEST', { message: 'Image task input is required' });
    }
    const logicalModelId = typeof input.logicalModelId === 'string' ? input.logicalModelId : '';
    if (!MODEL_NAME_PATTERN.test(logicalModelId)) {
        throw providerError('INVALID_REQUEST', { message: 'logicalModelId must be a provider model name' });
    }
    if (typeof upstreamModel !== 'string' || !MODEL_NAME_PATTERN.test(upstreamModel)) {
        throw providerError('INVALID_REQUEST', { message: 'upstreamModel must be a provider model name' });
    }
    // 这一层没有 ID 映射：逻辑模型必须与上游模型同名。
    // 否则"任务写的是 A、实际请求打的是 B"会静默发生，事后只能靠账单发现。
    if (upstreamModel !== logicalModelId) {
        throw providerError('INVALID_REQUEST', { message: 'logical model and upstream model must be identical in this adapter slice' });
    }
    if (typeof input.prompt !== 'string' || input.prompt.trim() === '' || input.prompt.length > 20000) {
        throw providerError('INVALID_REQUEST', { message: 'Image prompt is invalid' });
    }
    if (typeof input.size !== 'string' || !/^\d{2,4}x\d{2,4}$/.test(input.size)) {
        throw providerError('INVALID_REQUEST', { message: 'Image size must use widthxheight pixels' });
    }
    const [width, height] = input.size.split('x').map(Number);
    if (width < bounds.minDimension || height < bounds.minDimension
        || width > bounds.maxDimension || height > bounds.maxDimension
        || width * height > bounds.maxPixels) {
        throw providerError('INVALID_REQUEST', { message: `Image size exceeds the ${bounds.maxDimension}px bound` });
    }
    return {
        model: upstreamModel,
        prompt: input.prompt.trim(),
        n: 1,
        size: input.size,
        response_format: 'url',
        quality: 'high',
    };
}

/**
 * 参考图字节的适配器侧校验：只认 Buffer + 白名单 MIME。
 *
 * 不在这里读存储、不认 URL、不认 storage key：把它做成"调用方给字节"的纯函数，
 * fake HTTP 测试才能在不连数据库的情况下覆盖全部提交路径。
 */
function normalizeSourceImage(sourceImage) {
    if (!sourceImage || typeof sourceImage !== 'object' || Array.isArray(sourceImage)) {
        throw providerError('INVALID_REQUEST', { message: 'image.edit requires reference image bytes' });
    }
    const { bytes, mimeType } = sourceImage;
    if (!Buffer.isBuffer(bytes) || bytes.length === 0) {
        throw providerError('INVALID_REQUEST', { message: 'Reference image bytes are empty or unreadable' });
    }
    if (bytes.length > MAX_SOURCE_IMAGE_BYTES) {
        throw providerError('INVALID_REQUEST', { message: `Reference image exceeds the ${MAX_SOURCE_IMAGE_BYTES} byte limit` });
    }
    if (typeof mimeType !== 'string' || !EDIT_MIME_TYPES.includes(mimeType)) {
        throw providerError('INVALID_REQUEST', { message: 'Reference image media type is not supported' });
    }
    return { bytes, mimeType };
}

/**
 * 图生图请求体：生成请求的全部字段 + `images` 数组。
 *
 * 单独抽成纯函数是为了让「参考图怎么装进请求」有唯一的改动点：真实试跑若返回
 * 400/415，只需要改这一个函数，不牵动契约、引用、计价与执行器。
 *
 * 形态已确证（`myvigna-api-guide.md` §7 样例 + §10 通用规则）：JSON、
 * `images[].image_url`，值可以是公网直链，也可以是 image data URL。
 * 选 data URL 是因为 PaintTrack 没有签名 URL 能力——私有存储里的素材无法公网可达。
 */
function buildEditRequestBody(payload, sourceImage) {
    const image = normalizeSourceImage(sourceImage);
    return {
        ...payload,
        images: [{ image_url: `data:${image.mimeType};base64,${image.bytes.toString('base64')}` }],
    };
}

function createMyVignaImageProvider({
    baseUrl = DEFAULT_BASE_URL,
    credential,
    upstreamModel,
    fetchImpl = globalThis.fetch,
    timeoutMs = 30000,
    allowInsecureLoopback = false,
    nodeEnv = process.env.NODE_ENV,
    sizeBounds = IMAGE_SIZE_BOUNDS,
} = {}) {
    if (typeof credential !== 'string' || credential.trim() === '' || /\s/.test(credential)) {
        throw new TypeError('credential must be a non-empty token without whitespace');
    }
    // 模型由可信绑定显式给出，没有默认值：缺省就构造失败，而不是悄悄用某个内置模型。
    if (typeof upstreamModel !== 'string' || !MODEL_NAME_PATTERN.test(upstreamModel)) {
        throw new TypeError('upstreamModel must be a provider model name supplied by the trusted binding');
    }
    if (typeof fetchImpl !== 'function') throw new TypeError('fetchImpl must be a function');
    if (!Number.isInteger(timeoutMs) || timeoutMs < 1 || timeoutMs > 180000) throw new TypeError('timeoutMs must be between 1 and 180000');

    const normalizedBaseUrl = normalizeBaseUrl(baseUrl, { allowInsecureLoopback, nodeEnv });
    const base = new URL(normalizedBaseUrl);
    const allowLoopback = allowInsecureLoopback && nodeEnv !== 'production';
    const provider = {
        name: PROVIDER_NAME,
        version: '1.0.0',
        requestDispatchHooks: true,
        capabilities: Object.freeze({
            modes: Object.freeze(['async']),
            mediaTypes: Object.freeze(['image']),
            operations: Object.freeze({ submit: true, query: true, cancel: false }),
            idempotency: Object.freeze({ submit: 'provider-key' }),
            // 声明本适配器会真的读取参考图字节。路由层要求目录里的 providerModel
            // 也声明同名能力位（`modelRouteResolver` 会比对）——两边都声明才算接上，
            // 只声明一边就会出现「任务说要参考图、适配器静默按文生图发出去」。
            inputAssets: Object.freeze(['source_image']),
        }),
        async submit(request, { signal, beforeRequest } = {}) {
            // 缺省按文生图处理：历史调用方不传 taskType，行为保持不变。
            const taskType = request?.taskType === undefined ? 'image.generate' : request.taskType;
            if (!IMAGE_TASK_TYPES.includes(taskType)) {
                throw providerError('INVALID_REQUEST', { message: 'Unsupported image task type' });
            }
            if (typeof request?.idempotencyKey !== 'string' || request.idempotencyKey.trim() === '') {
                throw providerError('INVALID_REQUEST', { message: 'Idempotency key is required' });
            }
            // 以下三步全部在派发前完成：缺参考图/超限/编码失败都必须是"没有发出请求"，
            // 而不是"可能发出去了但结果未知"——后者会冻结任务并需要人工对账。
            const baseBody = normalizeInput(request?.input, upstreamModel, sizeBounds);
            const isEdit = taskType === 'image.edit';
            const body = isEdit ? buildEditRequestBody(baseBody, request?.sourceImage) : baseBody;
            const path = isEdit ? EDIT_PATH : GENERATE_PATH;
            const controller = requestSignal(signal, timeoutMs);
            try {
                await beforeRequest?.(request?.taskId);
                const response = await fetchImpl(`${normalizedBaseUrl}${path.slice(3)}`, {
                    method: 'POST',
                    redirect: 'error',
                    headers: {
                        Authorization: `Bearer ${credential}`,
                        'Content-Type': 'application/json',
                        'Idempotency-Key': request.idempotencyKey,
                    },
                    body: JSON.stringify(body),
                    signal: controller.signal,
                });
                if (!response.ok && response.status !== 202) throw mapHttpError(response.status, 'submit');
                const payload = await readJson(response, { phase: 'submit' });
                const providerJobId = payload.task_id;
                if (typeof providerJobId !== 'string' || !/^[-A-Za-z0-9_]{1,200}$/.test(providerJobId)) {
                    throw providerError('PROVIDER_UNKNOWN', { message: 'Provider acceptance response omitted a valid task id', submissionUnknown: true });
                }
                const expectedPath = taskPath(providerJobId);
                // 指南给的字段名是 `poll_url`；但既有的可用工具读的是 `status_url`，
                // 说明网关可能按别名返回。两个都认：这一层只做交叉校验（「上游指回的
                // 是不是我们刚提交的那个任务」），真正的轮询地址由 task_id 本地派生，
                // 从不采用上游给的 URL。字段缺失时校验直接跳过（见 validateAdvertisedUrl），
                // 所以多认一个别名只会让校验更有效，不会改变成功路径。
                validateAdvertisedUrl(
                    payload.poll_url === undefined ? payload.status_url : payload.poll_url,
                    expectedPath,
                    normalizedBaseUrl,
                );
                validateAdvertisedUrl(payload.result_url, `${expectedPath}/result`, normalizedBaseUrl);
                const state = payload.status;
                if (state !== 'queued' && state !== 'running') {
                    throw providerError('PROVIDER_UNKNOWN', { message: 'Provider acceptance response returned an unsupported state', submissionUnknown: true });
                }
                return {
                    kind: 'accepted',
                    providerJobId,
                    providerState: state,
                    pollAfterMs: normalizePollAfterMs(payload, response),
                };
            } catch (error) {
                if (error?.code) throw error;
                if (controller.timedOut()) {
                    throw providerError('NETWORK_TIMEOUT', { retryable: true, submissionUnknown: true });
                }
                if (abortError(signal)) throw providerError('ABORTED');
                throw providerError('NETWORK_UNAVAILABLE', { retryable: true, submissionUnknown: true });
            } finally {
                controller.cleanup();
            }
        },
        async query({ providerJobId, taskId } = {}, { signal, beforeRequest } = {}) {
            const path = taskPath(providerJobId);
            const controller = requestSignal(signal, timeoutMs);
            try {
                await beforeRequest?.(taskId);
                const response = await fetchImpl(`${normalizedBaseUrl}${path.slice(3)}`, {
                    method: 'GET',
                    redirect: 'error',
                    headers: { Authorization: `Bearer ${credential}` },
                    signal: controller.signal,
                });
                if (response.status === 202) {
                    const pending = await readJson(response);
                    return { providerJobId, state: 'running', pollAfterMs: normalizePollAfterMs(pending, response), result: null };
                }
                if (!response.ok) throw mapHttpError(response.status, 'query');
                const payload = await readJson(response);
                const state = payload.status;
                if (state === 'queued' || state === 'running' || state === 'uncertain') {
                    return {
                        providerJobId,
                        state: state === 'uncertain' ? 'running' : state,
                        pollAfterMs: normalizePollAfterMs(payload, response),
                        result: null,
                    };
                }
                if (state === 'failed') {
                    return { providerJobId, state: 'failed', pollAfterMs: 0, result: null };
                }
                if (state !== 'success' && state !== 'succeeded') {
                    throw providerError('PROVIDER_UNKNOWN', { message: 'Provider returned an unsupported task state' });
                }
                const resultPath = `${path}/result`;
                await beforeRequest?.(taskId);
                const resultResponse = await fetchImpl(`${base.origin}${resultPath}`, {
                    method: 'GET',
                    redirect: 'error',
                    headers: { Authorization: `Bearer ${credential}` },
                    signal: controller.signal,
                });
                if (resultResponse.status === 202) {
                    const pending = await readJson(resultResponse);
                    return { providerJobId, state: 'running', pollAfterMs: normalizePollAfterMs(pending, resultResponse), result: null };
                }
                if (!resultResponse.ok) throw mapHttpError(resultResponse.status, 'result');
                const resultBody = await readJson(resultResponse, { maxBytes: MAX_JSON_BYTES, phase: 'result' });
                return {
                    providerJobId,
                    state: 'succeeded',
                    pollAfterMs: 0,
                    result: parseResult(resultBody),
                };
            } catch (error) {
                if (error?.code) throw error;
                if (controller.timedOut()) throw providerError('NETWORK_TIMEOUT', { retryable: true });
                if (abortError(signal)) throw providerError('ABORTED');
                throw providerError('NETWORK_UNAVAILABLE', { retryable: true });
            } finally {
                controller.cleanup();
            }
        },
        async cancel() {
            throw providerError('CANCEL_UNSUPPORTED');
        },
        toString() {
            return `[provider ${PROVIDER_NAME}]`;
        },
    };
    return Object.freeze(provider);
}

module.exports = {
    DEFAULT_BASE_URL,
    EDIT_PATH,
    GENERATE_PATH,
    IMAGE_SIZE_BOUNDS,
    MAX_SOURCE_IMAGE_BYTES,
    MODEL_NAME_PATTERN,
    MAX_IMAGE_BYTES,
    PROVIDER_NAME,
    buildEditRequestBody,
    createMyVignaImageProvider,
    normalizeBaseUrl,
    normalizeInput,
    normalizeSourceImage,
    parseResult,
};
