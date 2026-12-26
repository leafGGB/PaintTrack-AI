'use strict';

// 本机受控单图宿主的"配置档"：#169 合成档 与 #170 真实档 共用同一套
// 可信路由、队列、Worker 与归档链路，差别只在 descriptor 和目录条目。
//
// 真实档只在本机开发、显式开关（PAINTTRACK_LOCAL_REAL_TRIAL=1）时生效；
// 它不改变合成档的任何行为，也不在 Next/Worker 启动时自动启用。
//
// 模型名不写死在适配器里：本档从 `PAINTTRACK_TRIAL_MODEL` 读取，缺省为当前
// 要测的 `gpt-image-2.6-flare`。适配器只做名字形态校验、不维护白名单，
// 因此换模型只需改环境变量，不需要改代码。

const synthetic = require('./controlledImageDevelopment');
const { MODEL_NAME_PATTERN } = require('../providers/myvignaImageProvider');
const { qualityTiersForModelName } = require('./modelQualityTiers');

const DEFAULT_TRIAL_MODEL = 'gpt-image-2.6-flare';
const TRIAL_MODEL_ENV = 'PAINTTRACK_TRIAL_MODEL';
const REAL_MODEL_PK = '7c1f4a52-3b8e-4d61-9a0f-2d5c8e1b6f34';
const REAL_FIXTURE_EMAIL = 'real-trial@example.test';

// 与 docs/ImplementationPlan/myvigna-api-guide.md 一致：
// OpenAI 兼容 Base URL 到 /v1，鉴权为 Authorization: Bearer <token>。
const REAL_PROVIDER_INSTANCE_ID = 'local-myvigna-trial';
const REAL_CREDENTIAL_REF = 'myvigna-image-primary';
const REAL_CREDENTIAL_VERSION = 1;
const REAL_BASE_URL = 'https://www.myvigna.top/v1';

function trialModel(environment = process.env) {
    const raw = environment ? environment[TRIAL_MODEL_ENV] : undefined;
    const value = typeof raw === 'string' ? raw.trim() : '';
    if (value === '') return DEFAULT_TRIAL_MODEL;
    if (!MODEL_NAME_PATTERN.test(value)) throw new TypeError('PAINTTRACK_TRIAL_MODEL_INVALID');
    return value;
}

function buildRealProfile(environment = process.env) {
    // 逻辑模型与上游模型同名：这一层不做 ID 映射，错配会在适配器入口被拒绝。
    const logicalModelId = trialModel(environment);
    // 档位只算一次，绑定能力位与目录 DTO 共用同一个数组：
    // 各算一次的话，两边漂移就会变成「面板给出 2K、路由拒绝 2K」，而错误只在提交时才出现。
    const qualityTiers = qualityTiersForModelName(logicalModelId);

    const descriptor = Object.freeze({
        providerInstanceId: REAL_PROVIDER_INSTANCE_ID,
        credentialRef: REAL_CREDENTIAL_REF,
        credentialVersion: REAL_CREDENTIAL_VERSION,
        adapterType: 'myvigna-image',
        baseUrl: REAL_BASE_URL,
        upstreamModel: logicalModelId,
    });

    const catalog = Object.freeze({
        async getLogicalModel(id) {
            if (id !== logicalModelId) return null;
            // 本档同时声明 `image.generate` 与 `image.edit`，但**这不等于图生图已开放**：
            // 真正决定能不能提交的是 `SUPPORTED_TASK_TYPES`，决定 Worker 会不会起来的是
            // `worker/index.js` 的 `approvedTaskType`（仍是生图/生视频）。目录先声明，
            // 是为了让「开放」那一步只改闸门、不必再动目录与能力位。
            //
            // 档位由模型名算：`-flare` 这类只出 1K（myvigna-api-guide §10），
            // 所以默认的 `gpt-image-2.6-flare` 只声明 1k。选 2K/4K 会被路由拒绝，
            // 而不是把 2048×2048 发给一个不支持超分的模型。
            return {
                id: REAL_MODEL_PK,
                logicalModelId,
                enabled: true,
                mediaType: 'image',
                catalogVersion: 1,
                supportedOperations: ['image.generate', 'image.edit'],
                bindings: [{
                    id: 'trial-binding',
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
                        id: 'trial-model',
                        enabled: true,
                        validationState: 'verified',
                        mediaType: 'image',
                        upstreamModelName: descriptor.upstreamModel,
                        capabilities: {
                            operations: ['image.generate', 'image.edit'],
                            inputAssets: ['source_image'],
                            qualityTiers,
                        },
                        adapterVersion: '1',
                        operationProfile: 'image.generate',
                        requestMappingVersion: 1,
                        responseMappingVersion: 1,
                    },
                }],
            };
        },
    });

    const publicModel = Object.freeze({
        logicalModelId,
        displayName: `Local Trial Image (${logicalModelId})`,
        providerDisplayName: 'MyVigna',
        mediaType: 'image',
        operations: ['image.generate', 'image.edit'],
        studioModeIds: ['t2i', 'i2i'],
        // 公开目录要给出面板可选的档位：前端只呈现这里列出的档位。
        // 缺这个字段时前端会保守降级为只有 1K（见 studio taskClient 的 normalizeImageCatalog），
        // 因此「忘了加」的后果是能力少给，不是把无效档位发出去。
        qualityTiers,
        capabilityTemplate: null,
        parameterSchemaVersion: null,
        catalogVersion: 1,
        availability: 'available',
        description: 'Local single-image trial against the real provider. Counts against the approved per-run quota.',
        iconKey: null,
        sortOrder: 0,
    });

    return Object.freeze({
        mode: 'real',
        logicalModelId,
        modelPk: REAL_MODEL_PK,
        descriptor,
        catalog,
        publicModel,
        fixtureEmail: REAL_FIXTURE_EMAIL,
    });
}

const SYNTHETIC_PROFILE = Object.freeze({
    mode: 'synthetic',
    logicalModelId: synthetic.logicalModelId,
    modelPk: synthetic.modelPk,
    descriptor: synthetic.descriptor,
    catalog: synthetic.catalog,
    publicModel: synthetic.publicModel,
    fixtureEmail: synthetic.fixtureEmail,
});

function resolveProfile(environment = process.env) {
    return environment && environment.PAINTTRACK_LOCAL_REAL_TRIAL === '1'
        ? buildRealProfile(environment)
        : SYNTHETIC_PROFILE;
}

module.exports = {
    DEFAULT_TRIAL_MODEL,
    REAL_FIXTURE_EMAIL,
    REAL_MODEL_PK,
    SYNTHETIC_PROFILE,
    TRIAL_MODEL_ENV,
    buildRealProfile,
    resolveProfile,
    trialModel,
};
