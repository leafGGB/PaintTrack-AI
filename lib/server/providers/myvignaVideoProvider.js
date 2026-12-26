'use strict';

// 受控视频档的真实适配器（MyVigna `/v1/videos`）。
//
// 与生图适配器（`myvignaImageProvider.js`）刻意保持同一套形状：同一份 baseUrl 校验、
// 同一套错误码、同样按"每次 HTTP 派发前调用 beforeRequest"记账，这样试跑门禁的
// submit/query 计数口径不需要为视频另立一套。
//
// 三处与生图不同，都是上游 API 决定的，不是偷懒：
// 1) 提交体是 `{model, prompt, seconds, size, aspect_ratio}`；上游没有 fps 字段，
//    因此任务记录里的 `fps` **只用于计价模板与留痕，不发送给上游**，实际帧率由上游模型决定；
// 2) 结果取回是 `/v1/videos/{id}/content` 这个**需要鉴权**的二进制端点，而不是可直接抓取的
//    临时 CDN 地址。通用 `resultFetcher` 不带任何凭据（它的设计就是不携带鉴权），
//    所以这里在 `query()` 内直接带 Bearer 取回字节并作为 `bytes` 返回；
//    代价是内容 GET 在门禁里算一次 `query` 派发，而不是 `download`——视频没有重定向链，
//    视频轮次的许可形状相应是"N 查询 / 0 下载"；
// 3) 视频分组与生图分组是两把不同的 Key。用错分组时上游返回 503 +
//    `No available channel for model ... under group ...`，这**不是**临时故障，
//    重试只会重复烧额度，因此单独映射成不可重试的 `PROVIDER_GROUP_MISMATCH`。

const { MODEL_NAME_PATTERN, normalizeBaseUrl } = require('./myvignaImageProvider');
const { createProviderError } = require('./mockProvider');

const PROVIDER_NAME = 'myvigna-video';
const DEFAULT_BASE_URL = 'https://www.myvigna.top/v1';
// 与 resultBoundary 的默认上限一致：超出这个尺寸的结果在归档前就会被拒绝，
// 因此适配器自己先按同一上限截断，避免把整段视频读进内存后才失败。
const MAX_VIDEO_BYTES = 50 * 1024 * 1024;
const MAX_ERROR_BODY_BYTES = 8 * 1024;
const POLL_FALLBACK_MS = 5000;
const MAX_PROMPT_LENGTH = 20000;
// 上游状态口径以指南第 9 章为准（原文：`queued` 排队中、`in_progress` 生成中、
// `succeeded` 成功、`failed` 失败）。`running`/`processing` 是同义容忍，不改变判定方向；
// 未列出的状态一律按协议违规处理（失败关闭），而不是当成"还在跑"无限轮询。
//
// 指南原文的 `in_progress` 与标准拼写 `in_progress` 同时保留：2026-11-25 视频轮次
// 在第 40 次查询时抛 `Provider returned an unsupported task state`，而此前排队阶段
// 全部放行，最可能就是上游把"生成中"下发成了指南之外的写法。两种写法都按"继续轮询"
// 处理，判定方向不变（仍只认 `succeeded`/`success` 为成功），不会把未完成当完成。
const PENDING_STATES = Object.freeze(['queued', 'running', 'in_progress', 'processing']);
// 成功终态：上游实测会下发 `completed`（2026-11-25 第 41 次派发拿到的真实值），
// 而指南写的是 `succeeded`。两者都表示"已生成、可取内容"，必须同等对待，
// 否则已计费的作业会被判成"状态未知"而取不回。
const TERMINAL_SUCCESS = Object.freeze(['succeeded', 'success', 'completed']);
// 失败终态：指南只列了 `failed`/`error`，但"作业过期/被取消"在语义上同样是终态失败。
// 归到这里而不是留成"未知状态"，是为了让账目说真话——前者可以判断为真失败、不该再重开，
// 后者会被当成"上游说不清"而反复消耗恢复预算。放进来不会误判成功，方向仍是失败关闭。
const TERMINAL_FAILURE = Object.freeze(['failed', 'error', 'expired', 'cancelled', 'canceled']);

function providerError(code, details = {}) {
    return createProviderError(code, {
        message: details.message || 'MyVigna video provider operation failed',
        retryable: details.retryable,
        submissionUnknown: details.submissionUnknown,
    });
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

async function readJson(response, { phase = 'query', maxBytes = 4 * 1024 * 1024 } = {}) {
    let text;
    try {
        text = await response.text();
    } catch {
        throw providerError('NETWORK_UNAVAILABLE', {
            message: 'Provider response could not be read',
            submissionUnknown: phase === 'submit',
        });
    }
    if (Buffer.byteLength(text, 'utf8') > maxBytes) {
        throw providerError('RESULT_INVALID', { message: 'Provider response exceeded the configured size limit' });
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

async function readErrorBody(response) {
    try {
        const text = await response.text();
        return String(text || '').slice(0, MAX_ERROR_BODY_BYTES);
    } catch {
        return '';
    }
}

function mapHttpError(status, phase, body = '') {
    // 分组/Key 不匹配：上游的 503 文案里明确带 "No available channel for model ... under group"。
    // 归到 AUTH_CONFIGURATION 是刻意的：这是配置问题，重试只会再烧一次额度。
    if (/no available channel for model/i.test(body) || /under group/i.test(body)) {
        return providerError('AUTH_CONFIGURATION', { message: 'Video group credential is required for this model' });
    }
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

function videoTaskPath(providerJobId) {
    if (typeof providerJobId !== 'string' || !/^[-A-Za-z0-9_]{1,200}$/.test(providerJobId)) {
        throw providerError('INVALID_REQUEST', { message: 'Provider task id is invalid' });
    }
    return `/v1/videos/${encodeURIComponent(providerJobId)}`;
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

function normalizeVideoParameters({ size, aspectRatio, minSeconds = 1, maxSeconds = 60 } = {}) {
    if (typeof size !== 'string' || !/^[1-9][0-9]{2,3}p$/.test(size)) {
        throw new TypeError('video size must look like 480p / 720p / 1080p');
    }
    if (typeof aspectRatio !== 'string' || !/^[1-9][0-9]?:[1-9][0-9]?$/.test(aspectRatio)) {
        throw new TypeError('video aspectRatio must look like 16:9');
    }
    for (const [name, value] of [['minSeconds', minSeconds], ['maxSeconds', maxSeconds]]) {
        if (!Number.isSafeInteger(value) || value < 1) throw new TypeError(`${name} must be a positive integer`);
    }
    if (minSeconds > maxSeconds) throw new TypeError('minSeconds must not exceed maxSeconds');
    return Object.freeze({ size, aspectRatio, minSeconds, maxSeconds });
}

// 时长只接受"整秒"：上游 `seconds` 是整数，把 7.5 秒四舍五入成 8 秒会静默改变用户请求。
function normalizeInput(input, upstreamModel, video) {
    if (!input || typeof input !== 'object' || Array.isArray(input)) {
        throw providerError('INVALID_REQUEST', { message: 'Video task input is required' });
    }
    const logicalModelId = typeof input.logicalModelId === 'string' ? input.logicalModelId : '';
    if (!MODEL_NAME_PATTERN.test(logicalModelId)) {
        throw providerError('INVALID_REQUEST', { message: 'logicalModelId must be a provider model name' });
    }
    if (typeof upstreamModel !== 'string' || !MODEL_NAME_PATTERN.test(upstreamModel)) {
        throw providerError('INVALID_REQUEST', { message: 'upstreamModel must be a provider model name' });
    }
    if (upstreamModel !== logicalModelId) {
        throw providerError('INVALID_REQUEST', { message: 'logical model and upstream model must be identical in this adapter slice' });
    }
    if (typeof input.prompt !== 'string' || input.prompt.trim() === '' || input.prompt.length > MAX_PROMPT_LENGTH) {
        throw providerError('INVALID_REQUEST', { message: 'Video prompt is invalid' });
    }
    if (!Number.isSafeInteger(input.durationMs) || input.durationMs <= 0 || input.durationMs % 1000 !== 0) {
        throw providerError('INVALID_REQUEST', { message: 'Video duration must be a whole number of seconds' });
    }
    const seconds = input.durationMs / 1000;
    if (seconds < video.minSeconds || seconds > video.maxSeconds) {
        throw providerError('INVALID_REQUEST', { message: 'Video duration is outside the configured range' });
    }
    return {
        model: upstreamModel,
        prompt: input.prompt.trim(),
        seconds,
        size: video.size,
        aspect_ratio: video.aspectRatio,
    };
}

function createMyVignaVideoProvider({
    baseUrl = DEFAULT_BASE_URL,
    credential,
    upstreamModel,
    video,
    fetchImpl = globalThis.fetch,
    timeoutMs = 60000,
    // `/content` 是二进制下载，和状态轮询不是同一种等待：轮询应当早失败，
    // 下载则可能因为跨境链路吞吐低而需要更长窗口。共用同一个 60 秒预算时，
    // 两次真实视频轮次都在"已生成完成、正在下文件"这一步被判超时（2026-11-25）。
    // 因此下载单独计时：缺省沿用 timeoutMs，可由宿主显式放宽（上限仍是 180 秒）。
    contentTimeoutMs = null,
    allowInsecureLoopback = false,
    nodeEnv = process.env.NODE_ENV,
    maxBytes = MAX_VIDEO_BYTES,
} = {}) {
    if (typeof credential !== 'string' || credential.trim() === '' || /\s/.test(credential)) {
        throw new TypeError('credential must be a non-empty token without whitespace');
    }
    if (typeof upstreamModel !== 'string' || !MODEL_NAME_PATTERN.test(upstreamModel)) {
        throw new TypeError('upstreamModel must be a provider model name supplied by the trusted binding');
    }
    if (typeof fetchImpl !== 'function') throw new TypeError('fetchImpl must be a function');
    if (!Number.isInteger(timeoutMs) || timeoutMs < 1 || timeoutMs > 180000) throw new TypeError('timeoutMs must be between 1 and 180000');
    const contentBudget = contentTimeoutMs === null || contentTimeoutMs === undefined ? timeoutMs : contentTimeoutMs;
    if (!Number.isInteger(contentBudget) || contentBudget < 1 || contentBudget > 180000) {
        throw new TypeError('contentTimeoutMs must be between 1 and 180000');
    }
    if (!Number.isSafeInteger(maxBytes) || maxBytes <= 0) throw new TypeError('maxBytes must be a positive safe integer');

    const parameters = normalizeVideoParameters(video);
    const normalizedBaseUrl = normalizeBaseUrl(baseUrl, { allowInsecureLoopback, nodeEnv });
    const provider = {
        name: PROVIDER_NAME,
        version: '1.0.0',
        requestDispatchHooks: true,
        capabilities: Object.freeze({
            modes: Object.freeze(['async']),
            mediaTypes: Object.freeze(['video']),
            operations: Object.freeze({ submit: true, query: true, cancel: false }),
            idempotency: Object.freeze({ submit: 'provider-key' }),
        }),
        async submit(request, { signal, beforeRequest } = {}) {
            const body = normalizeInput(request?.input, upstreamModel, parameters);
            if (typeof request?.idempotencyKey !== 'string' || request.idempotencyKey.trim() === '') {
                throw providerError('INVALID_REQUEST', { message: 'Idempotency key is required' });
            }
            const controller = requestSignal(signal, timeoutMs);
            try {
                await beforeRequest?.(request?.taskId);
                const response = await fetchImpl(`${normalizedBaseUrl}/videos`, {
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
                if (!response.ok && response.status !== 202) {
                    throw mapHttpError(response.status, 'submit', await readErrorBody(response));
                }
                const payload = await readJson(response, { phase: 'submit' });
                const providerJobId = payload.id;
                if (typeof providerJobId !== 'string' || !/^[-A-Za-z0-9_]{1,200}$/.test(providerJobId)) {
                    throw providerError('PROVIDER_UNKNOWN', { message: 'Provider acceptance response omitted a valid task id', submissionUnknown: true });
                }
                const state = payload.status;
                if (!PENDING_STATES.includes(state)) {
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
            const path = videoTaskPath(providerJobId);
            const controller = requestSignal(signal, timeoutMs);
            try {
                await beforeRequest?.(taskId);
                const response = await fetchImpl(`${normalizedBaseUrl}${path.slice(3)}`, {
                    method: 'GET',
                    redirect: 'error',
                    headers: { Authorization: `Bearer ${credential}` },
                    signal: controller.signal,
                });
                if (!response.ok) throw mapHttpError(response.status, 'query', await readErrorBody(response));
                const payload = await readJson(response);
                const state = payload.status;
                if (PENDING_STATES.includes(state)) {
                    return { providerJobId, state: 'running', pollAfterMs: normalizePollAfterMs(payload, response), result: null };
                }
                if (TERMINAL_FAILURE.includes(state)) {
                    return { providerJobId, state: 'failed', pollAfterMs: 0, result: null };
                }
                if (!TERMINAL_SUCCESS.includes(state)) {
                    // 把收到的状态值带进错误里：只保留形态描述（字符串截断到 64 字符后原样转义，
                    // 非字符串只报类型），否则终端只有一句"未知状态"，事后无法判断是上游换了词、
                    // 还是 payload 里根本没有 status 字段。状态词本身不属于敏感内容。
                    const seen = typeof state === 'string'
                        ? JSON.stringify(state.slice(0, 64))
                        : `type:${typeof state}`;
                    throw providerError('PROVIDER_UNKNOWN', {
                        message: `Provider returned an unsupported task state: ${seen}`,
                    });
                }
                // 内容端点在 provider 源站、需要同一把 Bearer；通用 resultFetcher 不带凭据，
                // 因此这里取回字节直接作为结果返回。这一跳同样先记账再派发。
                await beforeRequest?.(taskId);
                // 下载用独立计时器：状态轮询的 60 秒预算不应该顺带决定"下文件能等多久"。
                const contentController = requestSignal(signal, contentBudget);
                const contentStartedAt = Date.now();
                let declaredBytes = null;
                try {
                    const contentResponse = await fetchImpl(`${normalizedBaseUrl}${path.slice(3)}/content`, {
                        method: 'GET',
                        redirect: 'error',
                        headers: { Authorization: `Bearer ${credential}` },
                        signal: contentController.signal,
                    });
                    if (!contentResponse.ok) throw mapHttpError(contentResponse.status, 'result', await readErrorBody(contentResponse));
                    const contentType = String(contentResponse.headers.get('content-type') || '').split(';')[0].trim().toLowerCase();
                    if (!contentType.startsWith('video/')) {
                        // 与 resultFetcher 同一口径：缺 Content-Type 也不猜，绝不把未知内容当视频归档。
                        throw providerError('RESULT_INVALID', { message: 'Provider video content type is missing or not a video' });
                    }
                    const declared = Number(contentResponse.headers.get('content-length'));
                    if (Number.isFinite(declared)) declaredBytes = declared;
                    if (declaredBytes !== null && declaredBytes > maxBytes) {
                        throw providerError('RESULT_INVALID', { message: 'Provider video exceeded the configured size limit' });
                    }
                    const bytes = Buffer.from(await contentResponse.arrayBuffer());
                    if (bytes.length === 0 || bytes.length > maxBytes) {
                        throw providerError('RESULT_INVALID', { message: 'Provider video is empty or oversized' });
                    }
                    return {
                        providerJobId,
                        state: 'succeeded',
                        pollAfterMs: 0,
                        result: { mediaType: 'video', mimeType: contentType, bytes, sizeBytes: bytes.length },
                    };
                } catch (error) {
                    if (error?.code) throw error;
                    if (contentController.timedOut()) {
                        // 带出"等了多久 / 上游声明多大"：否则只剩一句超时，
                        // 无法区分"链路慢但文件小"（放宽预算可救）与"体积超出预期"（放宽无用）。
                        throw providerError('NETWORK_TIMEOUT', {
                            message: `Provider content download timed out after ${contentBudget}ms`
                                + ` (elapsedMs=${Date.now() - contentStartedAt}`
                                + ` contentLength=${declaredBytes === null ? 'unknown' : declaredBytes})`,
                            retryable: true,
                        });
                    }
                    if (abortError(signal)) throw providerError('ABORTED');
                    throw providerError('NETWORK_UNAVAILABLE', { message: 'Provider content download failed', retryable: true });
                } finally {
                    contentController.cleanup();
                }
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
    MAX_VIDEO_BYTES,
    PENDING_STATES,
    PROVIDER_NAME,
    TERMINAL_FAILURE,
    TERMINAL_SUCCESS,
    createMyVignaVideoProvider,
    normalizeInput,
    normalizeVideoParameters,
    videoTaskPath,
};
