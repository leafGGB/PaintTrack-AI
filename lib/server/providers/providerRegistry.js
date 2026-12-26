'use strict';

// 阶段 5.3：Worker 进程的 Provider 选择。
// 只允许显式配置；未配置或未知模式一律 fail-closed，让 Worker 拒绝启动，
// 而不是先领取任务再因为"不会调用"把用户任务烧成失败。
const { createMockProvider } = require('./mockProvider');
const { MODEL_NAME_PATTERN, createMyVignaImageProvider } = require('./myvignaImageProvider');
const { createMyVignaVideoProvider } = require('./myvignaVideoProvider');

const ENV_MODE = 'PAINTTRACK_WORKER_PROVIDER';
const ENV_BASE_URL = 'PAINTTRACK_PROVIDER_BASE_URL';
const ENV_UPSTREAM_MODEL = 'PAINTTRACK_PROVIDER_MODEL';

const MODE = Object.freeze({
    NONE: 'none',
    MOCK: 'mock',
    MYVIGNA_IMAGE: 'myvigna-image',
    MYVIGNA_VIDEO: 'myvigna-video',
});

class ProviderUnavailableError extends Error {
    constructor(code, message) {
        super(message);
        this.name = 'ProviderUnavailableError';
        this.code = code;
    }
}

function resolveWorkerProvider({ env = process.env, mockProviderFactory = createMockProvider } = {}) {
    const raw = env ? env[ENV_MODE] : undefined;
    const mode = typeof raw === 'string' && raw.trim() !== '' ? raw.trim().toLowerCase() : MODE.NONE;

    if (mode === MODE.NONE) {
        throw new ProviderUnavailableError(
            'PROVIDER_NOT_CONFIGURED',
            `${ENV_MODE} 未设置；Worker 不会启动，任务保持在队列中`,
        );
    }
    if (mode === MODE.MOCK) {
        // mock 只返回占位结果，不能在生产环境冒充真实生成能力。
        if (env && env.NODE_ENV === 'production') {
            throw new ProviderUnavailableError(
                'PROVIDER_MODE_FORBIDDEN',
                `${ENV_MODE}=mock 禁止在生产环境使用：mock 只会产出占位结果`,
            );
        }
        return mockProviderFactory();
    }
    if (mode === MODE.MYVIGNA_IMAGE || mode === MODE.MYVIGNA_VIDEO) {
        throw new ProviderUnavailableError(
            'PROVIDER_ENV_CREDENTIAL_RETIRED',
            '同步环境凭据 Provider 路径已退役；请使用可信宿主和显式 secretResolver',
        );
    }
    throw new ProviderUnavailableError(
        'PROVIDER_MODE_UNSUPPORTED',
        '同步 Provider 选择仅支持非生产 mock；真实 Provider 需要可信宿主和显式 secretResolver',
    );
}

const reject = code => new ProviderUnavailableError(code, code);

// Pure preflight shared by the deployment file loader and the credential resolver.
function validateWorkerProviderBinding(descriptor, approvedBindings) {
    const baseFields = ['providerInstanceId', 'credentialRef', 'credentialVersion', 'adapterType', 'baseUrl', 'upstreamModel'];
    // 视频多一个 `video`：时长/清晰度/比例属于"这次试跑测什么"，随绑定固化，
    // 不从任务 payload 重新解释，因此必须和其余绑定字段一起被批准与比对。
    const videoFields = [...baseFields, 'video'];
    const fieldsFor = (value) => (value && value.adapterType === MODE.MYVIGNA_VIDEO ? videoFields : baseFields);
    const validVideo = (video) => Boolean(video) && Object.getPrototypeOf(video) === Object.prototype
        && Object.keys(video).sort().join(',') === ['aspectRatio', 'maxSeconds', 'minSeconds', 'size'].sort().join(',')
        && typeof video.size === 'string' && video.size.trim() !== ''
        && typeof video.aspectRatio === 'string' && video.aspectRatio.trim() !== ''
        && Number.isSafeInteger(video.minSeconds) && video.minSeconds > 0
        && Number.isSafeInteger(video.maxSeconds) && video.maxSeconds >= video.minSeconds;
    const valid = (value) => {
        if (!value || Object.getPrototypeOf(value) !== Object.prototype) return false;
        const allowed = fieldsFor(value);
        return Object.keys(value).sort().join(',') === [...allowed].sort().join(',')
            && ['providerInstanceId', 'credentialRef'].every((field) => typeof value[field] === 'string'
                && /^[a-zA-Z0-9][a-zA-Z0-9_.:-]{0,127}$/.test(value[field]))
            && Number.isSafeInteger(value.credentialVersion) && value.credentialVersion > 0
            && (value.adapterType === MODE.MYVIGNA_IMAGE || value.adapterType === MODE.MYVIGNA_VIDEO)
            && typeof value.upstreamModel === 'string'
            && MODEL_NAME_PATTERN.test(value.upstreamModel)
            && typeof value.baseUrl === 'string'
            && (value.adapterType !== MODE.MYVIGNA_VIDEO || validVideo(value.video));
    };
    if (!valid(descriptor) || !Array.isArray(approvedBindings) || !approvedBindings.every(valid)) {
        throw reject('PROVIDER_CONFIG_INVALID');
    }
    // Copy before awaiting: later caller mutations cannot redirect a resolved credential.
    const binding = Object.freeze({ ...descriptor });
    const approvedFields = fieldsFor(binding);
    try {
        const url = new URL(binding.baseUrl);
        if (url.protocol !== 'https:' || url.username || url.password || url.search || url.hash
            || (url.port && url.port !== '443') || url.pathname !== '/v1') throw new Error();
    } catch { throw reject('PROVIDER_CONFIG_INVALID'); }
    if (!approvedBindings.some((approved) => approvedFields.every((field) => (field === 'video'
        ? JSON.stringify(approved[field]) === JSON.stringify(binding[field])
        : approved[field] === binding[field])))) {
        throw reject('PROVIDER_BINDING_DENIED');
    }
    return binding;
}

// 真实 Provider 仅通过可信宿主的显式绑定与 resolver 构造。
// approvedBindings 和 secretResolver 不得来自任务或客户端 payload。
async function resolveWorkerProviderWithSecrets({ descriptor, approvedBindings, secretResolver,
    adapterFactory = createMyVignaImageProvider, videoAdapterFactory = createMyVignaVideoProvider,
    videoAdapterOptions = null } = {}) {
    const binding = validateWorkerProviderBinding(descriptor, approvedBindings);
    if (typeof secretResolver !== 'function') throw reject('PROVIDER_SECRET_RESOLVER_REQUIRED');
    if (typeof adapterFactory !== 'function' || typeof videoAdapterFactory !== 'function') {
        throw reject('PROVIDER_CONFIG_INVALID');
    }
    let credential;
    try {
        credential = await secretResolver(Object.freeze({ providerInstanceId: binding.providerInstanceId,
            credentialRef: binding.credentialRef, credentialVersion: binding.credentialVersion }));
    } catch { throw reject('PROVIDER_SECRET_UNAVAILABLE'); }
    if (typeof credential !== 'string' || !credential.trim() || credential.length > 4096
        || /[\r\n\x00]/.test(credential)) throw reject('PROVIDER_SECRET_INVALID');
    try {
        if (binding.adapterType === MODE.MYVIGNA_VIDEO) {
            // 只透传传输层预算这一项：适配器其余构造参数必须来自可信绑定，
            // 不能让调用方借"额外选项"改写 baseUrl / credential / 模型。
            const contentTimeoutMs = videoAdapterOptions && videoAdapterOptions.contentTimeoutMs;
            return videoAdapterFactory({ credential, baseUrl: binding.baseUrl,
                upstreamModel: binding.upstreamModel, video: binding.video,
                ...(Number.isInteger(contentTimeoutMs) ? { contentTimeoutMs } : {}) });
        }
        return adapterFactory({ credential, baseUrl: binding.baseUrl, upstreamModel: binding.upstreamModel });
    } catch { throw reject('PROVIDER_CONFIG_INVALID'); }
}

module.exports = {
    validateWorkerProviderBinding,
    resolveWorkerProviderWithSecrets,
    ENV_MODE,
    MODE,
    ENV_BASE_URL,
    ENV_UPSTREAM_MODEL,
    ProviderUnavailableError,
    resolveWorkerProvider,
};
