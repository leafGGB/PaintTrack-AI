'use strict';

const { sha256CanonicalJson, canonicalJson } = require('../jsonCanonicalization');
const { QUALITY_TIERS } = require('./imagePayload');

const LOGICAL_MODEL_ID_PATTERN = /^[a-z0-9][a-z0-9._-]{1,127}$/;
const UUID_OR_OPAQUE_PATTERN = /^[a-zA-Z0-9][a-zA-Z0-9_.:/-]{0,255}$/;
const SNAPSHOT_VERSION = 1;

class ModelRouteError extends Error {
    constructor(code, message = code, status = 409) {
        super(message);
        this.name = 'ModelRouteError';
        this.code = code;
        this.status = status;
    }
}

function isPlainObject(value) {
    if (!value || typeof value !== 'object' || Array.isArray(value)) return false;
    const prototype = Object.getPrototypeOf(value);
    return prototype === Object.prototype || prototype === null;
}

function stableStringify(value) {
    return canonicalJson(value);
}

function freezeDeep(value) {
    if (!value || typeof value !== 'object' || Object.isFrozen(value)) return value;
    for (const child of Object.values(value)) freezeDeep(child);
    return Object.freeze(value);
}

function requiredOpaque(value, name) {
    if (typeof value !== 'string' || !UUID_OR_OPAQUE_PATTERN.test(value)) {
        throw new ModelRouteError('MODEL_ROUTE_INVALID', `${name} is invalid`, 503);
    }
    return value;
}

function requiredPositiveInteger(value, name) {
    if (!Number.isSafeInteger(value) || value <= 0) {
        throw new ModelRouteError('MODEL_ROUTE_INVALID', `${name} is invalid`, 503);
    }
    return value;
}

function operationFor(taskType) {
    if (taskType === 'image.generate' || taskType === 'image.edit'
        || taskType === 'video.generate' || taskType === 'video.generate_from_image'
        || taskType === 'video.edit') return taskType;
    throw new ModelRouteError('MODEL_ROUTE_UNSUPPORTED_OPERATION', 'Task operation is not routable', 400);
}

function assertRouteEntry(entry) {
    if (!isPlainObject(entry)) throw new ModelRouteError('MODEL_ROUTE_INVALID', 'Route entry is invalid', 503);
    const logicalModelId = requiredOpaque(entry.logicalModelId, 'logicalModelId');
    if (!LOGICAL_MODEL_ID_PATTERN.test(logicalModelId)) {
        throw new ModelRouteError('MODEL_ROUTE_INVALID', 'logicalModelId is invalid', 503);
    }
    if (entry.enabled !== true) throw new ModelRouteError('MODEL_UNAVAILABLE', 'Logical model is disabled', 409);
    if (!['image', 'video'].includes(entry.mediaType)) {
        throw new ModelRouteError('MODEL_ROUTE_INVALID', 'mediaType is invalid', 503);
    }
    const operations = Array.isArray(entry.supportedOperations) ? entry.supportedOperations : [];
    const bindings = Array.isArray(entry.bindings) ? entry.bindings : [];
    return { entry, logicalModelId, operations, bindings };
}

function usableBinding(binding, logicalModel, operation) {
    if (!isPlainObject(binding) || binding.enabled !== true || binding.isPrimary !== true) return false;
    const provider = binding.providerInstance;
    const providerModel = binding.providerModel;
    return isPlainObject(provider) && provider.enabled === true
        && isPlainObject(providerModel) && providerModel.enabled === true
        && providerModel.validationState === 'verified'
        && providerModel.mediaType === logicalModel.mediaType
        && providerModel.capabilities && isPlainObject(providerModel.capabilities)
        && Array.isArray(providerModel.capabilities.operations)
        && providerModel.capabilities.operations.includes(operation);
}

function createRouteSnapshot({ logicalModel, binding, operation }) {
    const provider = binding.providerInstance;
    const providerModel = binding.providerModel;
    const snapshot = {
        snapshotVersion: SNAPSHOT_VERSION,
        logicalModelId: logicalModel.logicalModelId,
        logicalModelVersion: requiredPositiveInteger(logicalModel.catalogVersion, 'catalogVersion'),
        providerInstanceId: requiredOpaque(provider.id, 'providerInstanceId'),
        providerConfigVersion: requiredPositiveInteger(provider.configVersion, 'providerConfigVersion'),
        credentialRefVersion: requiredPositiveInteger(provider.credentialVersion, 'credentialVersion'),
        providerModelId: requiredOpaque(providerModel.id, 'providerModelId'),
        upstreamModelName: requiredOpaque(providerModel.upstreamModelName, 'upstreamModelName'),
        adapterType: requiredOpaque(provider.adapterType, 'adapterType'),
        adapterVersion: requiredOpaque(providerModel.adapterVersion, 'adapterVersion'),
        operationProfile: requiredOpaque(providerModel.operationProfile, 'operationProfile'),
        bindingId: requiredOpaque(binding.id, 'bindingId'),
        bindingVersion: requiredPositiveInteger(binding.bindingVersion, 'bindingVersion'),
        requestMappingVersion: requiredPositiveInteger(providerModel.requestMappingVersion, 'requestMappingVersion'),
        responseMappingVersion: requiredPositiveInteger(providerModel.responseMappingVersion, 'responseMappingVersion'),
        capabilitySnapshot: {
            operation,
            mediaType: logicalModel.mediaType,
        },
    };
    const routeSnapshotHash = sha256CanonicalJson(snapshot);
    return Object.freeze({
        logicalModelPk: requiredOpaque(logicalModel.id, 'logicalModelPk'),
        routeSnapshot: freezeDeep(snapshot),
        routeSnapshotVersion: SNAPSHOT_VERSION,
        routeSnapshotHash,
    });
}

// 只解释本切片需要的整数 schema 子集；未知约束不可静默忽略。
function acceptsInteger(schema, value, { enumeration = false } = {}) {
    if (!isPlainObject(schema) || schema.type !== 'integer'
        || Object.keys(schema).some(key => !['type', 'enum', 'minimum', 'maximum', 'multipleOf'].includes(key))) return false;
    if (!Number.isSafeInteger(value) || value <= 0) return false;
    if (enumeration || Object.hasOwn(schema, 'enum')) {
        if (!Array.isArray(schema.enum) || schema.enum.length === 0
            || !schema.enum.every(entry => Number.isSafeInteger(entry) && entry > 0)
            || !schema.enum.includes(value)) return false;
    } else if (!Number.isSafeInteger(schema.minimum) || schema.minimum <= 0
        || !Number.isSafeInteger(schema.maximum) || schema.maximum < schema.minimum) return false;
    if (Object.hasOwn(schema, 'minimum') && (!Number.isSafeInteger(schema.minimum) || value < schema.minimum)) return false;
    if (Object.hasOwn(schema, 'maximum') && (!Number.isSafeInteger(schema.maximum) || value > schema.maximum)) return false;
    if (Object.hasOwn(schema, 'multipleOf') && (!Number.isSafeInteger(schema.multipleOf)
        || schema.multipleOf <= 0 || value % schema.multipleOf !== 0)) return false;
    return true;
}

/**
 * 清晰度档必须由绑定显式声明，缺声明一律拒绝。
 *
 * 档位不是全局枚举，而是**模型名的属性**：上游 `-flare` / `-sunburst` / 无后缀的
 * `gpt-image-2.5` 只出 1K、没有超分，2K/4K 要用带 `（4k）`/`（稳定）`/`（原生…）`
 * 后缀的完整模型名（myvigna-api-guide §10 档位表）。
 *
 * 若这里放行「没声明就按默认档通过」，用户选 2K 会被原样发出去：上游要么 400，
 * 要么静默降档。前者让任务白跑一次，后者让用户付了 2K 的钱拿到 1K 的图——
 * 两种都不报错，只能靠声明位在路由阶段拦住。声明值本身也要受 `QUALITY_TIERS`
 * 约束，否则目录里写个上游不认识的 `8k` 会变成永远命中不了的死配置。
 */
function acceptsDeclaredQualityTier(capabilities, qualityTier) {
    const declared = capabilities.qualityTiers;
    if (!Array.isArray(declared) || declared.length === 0) return false;
    if (!declared.every(tier => QUALITY_TIERS.includes(tier))) return false;
    return declared.includes(qualityTier);
}

function assertGenerationParameters(logicalModel, binding, operation, payload) {
    if (operation === 'image.generate' || operation === 'image.edit') {
        // 当前执行器/归档/真实适配器均为单结果，不因目录声称多图而放行。
        if (payload.outputCount !== 1) throw new ModelRouteError('MODEL_PARAMETERS_UNSUPPORTED');
        if (!acceptsDeclaredQualityTier(binding.providerModel.capabilities, payload.qualityTier)) {
            throw new ModelRouteError('MODEL_PARAMETERS_UNSUPPORTED');
        }
        // 图生图额外要求适配器**显式声明**接受参考图。
        // 只看 `operations` 里有没有 image.edit 不够：那说明"这个模型能编辑"，
        // 却没说明"这个适配器会读参考图字节"。缺少这一位时，适配器会忽略 imageAssetId
        // 按文生图的形状发出去——用户以为在做图生图，实际付钱买了一张同 prompt 的文生图，
        // 而且任务会显示成功。这类静默降级只能靠声明位在路由阶段拦住。
        if (operation === 'image.edit') {
            const inputAssets = binding.providerModel.capabilities?.inputAssets;
            if (!Array.isArray(inputAssets) || !inputAssets.includes('source_image')) {
                throw new ModelRouteError('MODEL_PARAMETERS_UNSUPPORTED');
            }
        }
        if (logicalModel.parameterSchema != null && (!Number.isSafeInteger(logicalModel.parameterSchemaVersion)
            || logicalModel.parameterSchemaVersion <= 0
            || !acceptsInteger(logicalModel.parameterSchema.properties?.outputCount, payload.outputCount))) {
            throw new ModelRouteError('MODEL_PARAMETERS_UNSUPPORTED');
        }
        return;
    }
    // I2V / V2V 仍没有目录 schema 与适配器能力声明，必须失败关闭。
    // 此前这里写的是 `if (operation !== 'video.generate') return;`，等于对未实现的
    // operation 静默放行——只要白名单一开，这些任务就会带着完全未经校验的 payload
    // 直奔 Worker。宁可现在拒绝，也不要等到有流量时才发现一次校验都没做。
    if (operation !== 'video.generate') {
        throw new ModelRouteError('MODEL_PARAMETERS_UNSUPPORTED');
    }
    const schema = logicalModel.parameterSchema;
    const parameters = binding.providerModel.capabilities.parameters;
    // 安全边界从"只放行 mock 适配器"改为"参数必须被目录 schema 与适配器能力双方声明"：
    // adapterType 是部署分类，不是参数事实；真实视频适配器同样必须证明它能接受这个 payload。
    // durationMs 必填；fps 不是上游必填字段（帧率由上游模型决定），payload 带才校验，带则双方都必须声明。
    if (!Number.isSafeInteger(logicalModel.parameterSchemaVersion) || logicalModel.parameterSchemaVersion <= 0
        || !isPlainObject(schema) || schema.type !== 'object' || !isPlainObject(schema.properties)
        || Object.keys(schema).some(key => !['type', 'properties', 'required', 'additionalProperties'].includes(key))
        || !Array.isArray(schema.required) || !schema.required.includes('durationMs')
        || !schema.required.every(key => typeof key === 'string' && Object.hasOwn(payload, key))
        || (Object.hasOwn(schema, 'additionalProperties') && typeof schema.additionalProperties !== 'boolean')
        || (schema.additionalProperties === false && Object.keys(payload).some(key => !Object.hasOwn(schema.properties, key)))
        || !isPlainObject(parameters)
        || !acceptsInteger(schema.properties.durationMs, payload.durationMs)
        || !acceptsInteger(parameters.durationMs, payload.durationMs)) {
        throw new ModelRouteError('MODEL_PARAMETERS_UNSUPPORTED');
    }
    if (Object.hasOwn(payload, 'fps')
        && !(acceptsInteger(schema.properties.fps, payload.fps, { enumeration: true })
            && acceptsInteger(parameters.fps, payload.fps, { enumeration: true }))) {
        throw new ModelRouteError('MODEL_PARAMETERS_UNSUPPORTED');
    }
}

function createModelRouteResolver({ catalog } = {}) {
    if (!catalog || typeof catalog.getLogicalModel !== 'function') {
        throw new TypeError('trusted model catalog is required');
    }

    return Object.freeze({
        async resolve({ taskType, payload } = {}) {
            if (!isPlainObject(payload) || typeof payload.logicalModelId !== 'string'
                || !LOGICAL_MODEL_ID_PATTERN.test(payload.logicalModelId)) {
                throw new ModelRouteError('LOGICAL_MODEL_REQUIRED', 'A logical model is required', 400);
            }
            const operation = operationFor(taskType);
            if ((operation === 'image.generate' && payload.outputCount !== 1)
                || (operation === 'video.generate' && !(Number.isSafeInteger(payload.durationMs) && payload.durationMs > 0))
                || (operation === 'video.generate' && Object.hasOwn(payload, 'fps')
                    && !(Number.isSafeInteger(payload.fps) && payload.fps > 0))) {
                throw new ModelRouteError('MODEL_PARAMETERS_UNSUPPORTED');
            }
            const logicalModel = await catalog.getLogicalModel(payload.logicalModelId);
            if (!logicalModel) throw new ModelRouteError('MODEL_UNAVAILABLE', 'Logical model is unavailable', 409);
            if (logicalModel.logicalModelId !== payload.logicalModelId) throw new ModelRouteError('MODEL_ROUTE_INVALID');
            const { entry, operations, bindings } = assertRouteEntry(logicalModel);
            if (!operations.includes(operation)) {
                throw new ModelRouteError('MODEL_OPERATION_UNSUPPORTED', 'Logical model does not support this operation', 409);
            }
            const candidates = bindings.filter((binding) => usableBinding(binding, entry, operation));
            if (candidates.length > 1) throw new ModelRouteError('MODEL_ROUTE_AMBIGUOUS');
            const primary = candidates[0];
            if (!primary) throw new ModelRouteError('MODEL_ROUTE_UNAVAILABLE', 'No enabled primary route is available', 409);
            assertGenerationParameters(entry, primary, operation, payload);
            return createRouteSnapshot({ logicalModel: entry, binding: primary, operation });
        },
    });
}

module.exports = {
    ModelRouteError,
    SNAPSHOT_VERSION,
    acceptsDeclaredQualityTier,
    createModelRouteResolver,
    assertGenerationParameters,
    stableStringify,
};
