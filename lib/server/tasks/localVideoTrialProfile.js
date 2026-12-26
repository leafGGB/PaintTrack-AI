'use strict';

// 本机受控**视频**试跑档（生图档 `localImageTrialProfile.js` 的视频支线）。
//
// 与生图档共用同一套可信路由、队列、Worker 与归档链路，差别在：
// 1) 操作是 `video.generate`，参数域是 `durationMs`（可选 `fps`），不是 `outputCount`；
// 2) 结果取回走需要鉴权的 `/v1/videos/{id}/content`，在门禁里计 `query` 而不是 `download`；
// 3) 视频分组的 Key 与生图分组是两把不同的 Key（上游用错分组返回 503）。
//
// 这里刻意**不设默认模型名**：视频各档位的分辨率写法、时长范围、是否接受 fps 都不一样，
// 猜一个默认值最容易在真实轮次里撞 `invalid_resolution` 并白烧额度。模型名、时长、
// 清晰度、比例全部由宿主显式给出，缺失即拒绝启动。

const { MODEL_NAME_PATTERN } = require('../providers/myvignaImageProvider');

const ENV = Object.freeze({
    MODEL: 'PAINTTRACK_VIDEO_MODEL',
    DURATION_MS: 'PAINTTRACK_VIDEO_DURATION_MS',
    RESOLUTION: 'PAINTTRACK_VIDEO_RESOLUTION',
    ASPECT_RATIO: 'PAINTTRACK_VIDEO_ASPECT_RATIO',
    FPS: 'PAINTTRACK_VIDEO_FPS',
});
// 帧率是唯一允许有默认值的视频参数：它**不发给上游**（上游由模型决定帧率），
// 只用于参数域声明与留痕，猜错不会烧额度。默认值取 Studio 视频面板的初始值，
// 让"不改任何参数直接提交"也能通过路由；改成别的值会在本地被拒（不发请求）。
const DEFAULT_FPS = 24;
const MAX_FPS = 240;

const VIDEO_MODEL_PK = '9d3b7e14-6c2a-4f58-8b31-5a7e0c4d2f91';
const VIDEO_FIXTURE_EMAIL = 'video-trial@example.test';
const VIDEO_PROVIDER_INSTANCE_ID = 'local-myvigna-video-trial';
const VIDEO_CREDENTIAL_REF = 'myvigna-video-primary';
const VIDEO_CREDENTIAL_VERSION = 1;
const VIDEO_BASE_URL = 'https://www.myvigna.top/v1';
// 清晰度写法按指南分族：h3 系用 `480p`/`768p`/`1080p`/`2k` 枚举（不能写 `1920x1080`），
// sd/seedance 系常见 `1280x720`。两种形态都放行，其余字符串一律拒绝。
const RESOLUTION_PATTERN = /^(?:\d{3,4}p|2k|\d{3,4}x\d{3,4})$/i;
const ASPECT_RATIO_PATTERN = /^\d{1,2}:\d{1,2}$/;
const MAX_DURATION_MS = 60_000;

class VideoTrialProfileError extends Error {
    constructor(code) {
        super(code);
        this.name = 'VideoTrialProfileError';
        this.code = code;
    }
}

function requiredString(environment, key, requiredCode, invalidCode, pattern) {
    const raw = environment ? environment[key] : undefined;
    const value = typeof raw === 'string' ? raw.trim() : '';
    if (value === '') throw new VideoTrialProfileError(requiredCode);
    if (pattern && !pattern.test(value)) throw new VideoTrialProfileError(invalidCode);
    return value;
}

function durationMs(environment) {
    const raw = environment ? environment[ENV.DURATION_MS] : undefined;
    const value = typeof raw === 'string' ? raw.trim() : '';
    if (value === '') throw new VideoTrialProfileError('VIDEO_TRIAL_DURATION_REQUIRED');
    if (!/^[0-9]+$/.test(value)) throw new VideoTrialProfileError('VIDEO_TRIAL_DURATION_INVALID');
    const parsed = Number(value);
    // 上游 `seconds` 是整数：非整千毫秒会被适配器拒绝，这里提前给出更明确的错误码。
    if (!Number.isSafeInteger(parsed) || parsed <= 0 || parsed % 1000 !== 0 || parsed > MAX_DURATION_MS) {
        throw new VideoTrialProfileError('VIDEO_TRIAL_DURATION_INVALID');
    }
    return parsed;
}

// 帧率：可选，缺省取 Studio 面板初始值。上游没有这个字段，值不参与请求体，
// 因此这里只做"必须是一个正整数"的形态校验，不声称上游支持某个区间。
function fps(environment) {
    const raw = environment ? environment[ENV.FPS] : undefined;
    const value = typeof raw === 'string' ? raw.trim() : '';
    if (value === '') return DEFAULT_FPS;
    if (!/^[0-9]+$/.test(value)) throw new VideoTrialProfileError('VIDEO_TRIAL_FPS_INVALID');
    const parsed = Number(value);
    if (!Number.isSafeInteger(parsed) || parsed <= 0 || parsed > MAX_FPS) {
        throw new VideoTrialProfileError('VIDEO_TRIAL_FPS_INVALID');
    }
    return parsed;
}

// 只允许"这一个时长"：schema 与适配器区间都收窄成单点，避免试跑时因为宽松区间
// 让调用方提交一个和许可里写的时长不一致的值。帧率同样收窄成单点：Studio 每次都会
// 带 fps，敞开区间等于允许调用方在试跑里换一个没被批准的值。
function videoParameters(profile) {
    return {
        durationMs: { type: 'integer', enum: [profile.durationMs] },
        fps: { type: 'integer', enum: [profile.fps] },
    };
}

function buildVideoProfile(environment = process.env) {
    const logicalModelId = requiredString(environment, ENV.MODEL,
        'VIDEO_TRIAL_MODEL_REQUIRED', 'VIDEO_TRIAL_MODEL_INVALID', MODEL_NAME_PATTERN);
    const resolution = requiredString(environment, ENV.RESOLUTION,
        'VIDEO_TRIAL_RESOLUTION_REQUIRED', 'VIDEO_TRIAL_RESOLUTION_INVALID', RESOLUTION_PATTERN);
    const aspectRatio = requiredString(environment, ENV.ASPECT_RATIO,
        'VIDEO_TRIAL_ASPECT_RATIO_REQUIRED', 'VIDEO_TRIAL_ASPECT_RATIO_INVALID', ASPECT_RATIO_PATTERN);
    const profile = {
        logicalModelId,
        durationMs: durationMs(environment),
        fps: fps(environment),
        resolution,
        aspectRatio,
    };
    const parameters = videoParameters(profile);
    const seconds = profile.durationMs / 1000;

    // 逻辑模型与上游模型同名：这一层不做 ID 映射，错配会在适配器入口被拒绝。
    const descriptor = Object.freeze({
        providerInstanceId: VIDEO_PROVIDER_INSTANCE_ID,
        credentialRef: VIDEO_CREDENTIAL_REF,
        credentialVersion: VIDEO_CREDENTIAL_VERSION,
        adapterType: 'myvigna-video',
        baseUrl: VIDEO_BASE_URL,
        upstreamModel: logicalModelId,
        // 时长/清晰度/比例属于"这次试跑测什么"，随绑定一起固化，不从任务 payload 重新解释。
        video: Object.freeze({
            size: resolution,
            aspectRatio,
            minSeconds: seconds,
            maxSeconds: seconds,
        }),
    });

    const catalog = Object.freeze({
        async getLogicalModel(id) {
            if (id !== logicalModelId) return null;
            return {
                id: VIDEO_MODEL_PK,
                logicalModelId,
                enabled: true,
                mediaType: 'video',
                catalogVersion: 1,
                supportedOperations: ['video.generate'],
                parameterSchemaVersion: 1,
                parameterSchema: { type: 'object', required: ['durationMs'], properties: structuredClone(parameters) },
                bindings: [{
                    id: 'video-trial-binding',
                    enabled: true,
                    isPrimary: true,
                    bindingVersion: 1,
                    providerInstance: {
                        id: descriptor.providerInstanceId,
                        enabled: true,
                        configVersion: 1,
                        credentialVersion: descriptor.credentialVersion,
                        adapterType: descriptor.adapterType,
                    },
                    providerModel: {
                        id: 'video-trial-model',
                        enabled: true,
                        validationState: 'verified',
                        mediaType: 'video',
                        upstreamModelName: descriptor.upstreamModel,
                        capabilities: { operations: ['video.generate'], parameters: structuredClone(parameters) },
                        adapterVersion: '1',
                        operationProfile: 'video.generate',
                        requestMappingVersion: 1,
                        responseMappingVersion: 1,
                    },
                }],
            };
        },
    });

    const publicModel = Object.freeze({
        logicalModelId,
        displayName: `Local Trial Video (${logicalModelId})`,
        providerDisplayName: 'MyVigna',
        mediaType: 'video',
        operations: ['video.generate'],
        studioModeIds: ['t2v'],
        capabilityTemplate: null,
        parameterSchemaVersion: 1,
        catalogVersion: 1,
        availability: 'available',
        description: 'Local single-video trial against the real provider. Counts against the approved per-run quota.',
        iconKey: null,
        sortOrder: 0,
    });

    return Object.freeze({
        mode: 'video',
        logicalModelId,
        modelPk: VIDEO_MODEL_PK,
        durationMs: profile.durationMs,
        fps: profile.fps,
        resolution,
        aspectRatio,
        descriptor,
        catalog,
        publicModel,
        fixtureEmail: VIDEO_FIXTURE_EMAIL,
    });
}

function resolveVideoProfile(environment = process.env) {
    return environment && environment.PAINTTRACK_LOCAL_REAL_VIDEO === '1'
        ? buildVideoProfile(environment)
        : null;
}

module.exports = {
    ENV,
    MAX_DURATION_MS,
    VIDEO_CREDENTIAL_REF,
    VIDEO_FIXTURE_EMAIL,
    VIDEO_MODEL_PK,
    VIDEO_PROVIDER_INSTANCE_ID,
    VideoTrialProfileError,
    buildVideoProfile,
    resolveVideoProfile,
};
