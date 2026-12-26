'use strict';

const { createHash } = require('node:crypto');
const { allowedTaskTypesFrom, stableStringify, validateCreateTaskRequest, validateImagePricingParams } = require('./taskSubmission');

// 图片按张计价（文生图与图生图同价），查价键只有张数：
// `qualityTier` 与 `size` 仍然进快照，因为它们决定「这一单请求了多大的图」，
// 事后复算、对账、排查都靠它们；但它们不参与定价——上游对图片是按张收的，
// 档位与像素尺寸都不改变上游成本，拿它当价格键等于凭空造一个无成本依据的价差。
// 另外上游实测不遵守 `size`（请求 1024 交付 1254），按尺寸定价会卖出无法交付的承诺。
const IMAGE_PRICING_KEYS = Object.freeze([
    'logicalModelId', 'prompt', 'aspectRatio', 'qualityTier', 'size', 'outputCount',
]);

const MAX_ATOMS = BigInt(Number.MAX_SAFE_INTEGER);
const MAX_INTERMEDIATE = (1n << 256n) - 1n;
const MAX_TIME_US = 253402300799999999n;
const DEFAULT_VALIDITY_MS = 30 * 60 * 1000;
const CLOCK_SOURCE = 'postgresql.clock_timestamp';
// 历史独立于单版本档位的256项上限；超过容量须先扩展实现，绝不截断历史或回退旧头。
const MAX_PRICING_VERSIONS = 10000;

class PricingError extends Error {
    constructor(reason) {
        super('PRICING_UNAVAILABLE');
        this.name = 'PricingError';
        this.code = 'PRICING_UNAVAILABLE';
        Object.defineProperty(this, 'reason', { value: reason });
    }

    toJSON() { return { code: this.code }; }
}

function fail(reason = 'CONFIG_INVALID') { throw new PricingError(reason); }

function object(value) {
    if (!value || typeof value !== 'object' || Array.isArray(value)
        || ![Object.prototype, null].includes(Object.getPrototypeOf(value))) fail();
}

function keys(value, required, optional = []) {
    object(value);
    if (required.some(key => !Object.hasOwn(value, key))
        || Object.keys(value).some(key => !required.includes(key) && !optional.includes(key))) fail();
}

// 拒绝访问器、循环和非 JSON 值；复制后才验证，外部原地修改不能改写报价依据。
function copyJson(value, state = { nodes: 0 }, depth = 0) {
    if (++state.nodes > 20000 || depth > 12) fail();
    if (value === null || typeof value === 'boolean') return value;
    if (typeof value === 'string' && value.length <= 20000) return value;
    if (typeof value === 'number' && Number.isSafeInteger(value) && !Object.is(value, -0)) return value;
    if (typeof value !== 'object' || value === null) fail();
    if (!Array.isArray(value)) object(value);
    const result = Array.isArray(value) ? [] : {};
    for (const key of Reflect.ownKeys(value)) {
        if (Array.isArray(value) && key === 'length') continue;
        if (typeof key !== 'string' || ['__proto__', 'constructor', 'prototype'].includes(key)) fail();
        const descriptor = Object.getOwnPropertyDescriptor(value, key);
        if (!descriptor.enumerable || !Object.hasOwn(descriptor, 'value')) fail();
        result[key] = copyJson(descriptor.value, state, depth + 1);
    }
    if (Array.isArray(value) && (result.length !== value.length
        || Object.keys(result).length !== value.length)) fail();
    return result;
}

function freezeDeep(value) {
    if (value && typeof value === 'object') {
        for (const child of Object.values(value)) freezeDeep(child);
        Object.freeze(value);
    }
    return value;
}

function hash(value) { return createHash('sha256').update(stableStringify(value)).digest('hex'); }

function copyFrozenQuoteSnapshot(value) { return freezeDeep(copyJson(value)); }

function integer(value, minimum = 1) {
    if (!Number.isSafeInteger(value) || value < minimum || Object.is(value, -0)) fail();
    return value;
}

// 金额、比例与时间只接收规范十进制整数字符串，不接收浮点或指数表示。
function decimal(value, maximum = MAX_ATOMS) {
    if (typeof value !== 'string' || value.length > 18 || !/^(0|[1-9][0-9]*)$/.test(value)) fail();
    const parsed = BigInt(value);
    if (parsed > maximum) fail();
    return parsed;
}

function timestamp(value) { return decimal(value, MAX_TIME_US); }
function nullableTime(value) { return value === null ? null : timestamp(value); }

function identifier(value, model = false) {
    if (typeof value !== 'string' || !(model ? /^[a-z0-9][a-z0-9._-]{1,127}$/
        : /^[A-Za-z0-9][A-Za-z0-9._:/-]{0,127}$/).test(value)) fail();
}

function enabled(value) { if (typeof value !== 'boolean') fail(); }

function list(value) { if (!Array.isArray(value) || value.length === 0 || value.length > 256) fail(); }

function unique(values) { if (new Set(values).size !== values.length) fail(); }

function validateBands(bands, start, end, validateItem) {
    list(bands);
    for (const band of bands) {
        object(band);
        integer(band.start, 0);
        integer(band.end);
        validateItem(band);
    }
    bands.sort((a, b) => a.start - b.start);
    let cursor = start;
    for (const band of bands) {
        if (band.start !== cursor || band.end <= band.start) fail();
        cursor = band.end;
    }
    if (cursor !== end) fail();
}

function validateConfig(config) {
    const common = ['modelId', 'modelVersion', 'pricingVersion', 'enabled', 'templateType',
        'currencyUnit', 'roundingMode', 'precisionVersion', 'roundingModeVersion'];
    const optional = ['quoteValidityMs'];
    if (config.templateType === 'image_resolution_quantity') {
        keys(config, [...common, 'quantityMode', 'maxOutputCount', 'resolutions'], optional);
        integer(config.maxOutputCount);
        if (config.maxOutputCount === Number.MAX_SAFE_INTEGER) fail();
        if (!['per_unit', 'base_plus_increment', 'tiered_total'].includes(config.quantityMode)) fail('TEMPLATE_MISMATCH');
        list(config.resolutions);
        for (const item of config.resolutions) {
            const priceFields = config.quantityMode === 'per_unit' ? ['unitPriceTenths']
                : config.quantityMode === 'base_plus_increment' ? ['basePriceTenths', 'incrementPriceTenths'] : ['quantityBands'];
            keys(item, ['resolutionKey', 'enabled', ...priceFields]);
            if (typeof item.resolutionKey !== 'string' || !/^[1-9][0-9]{0,7}x[1-9][0-9]{0,7}$/.test(item.resolutionKey)) fail();
            enabled(item.enabled);
            if (config.quantityMode === 'tiered_total') {
                validateBands(item.quantityBands, 1, config.maxOutputCount + 1, band => {
                    keys(band, ['start', 'end', 'totalPriceTenths']);
                    decimal(band.totalPriceTenths);
                });
            } else for (const field of priceFields) decimal(item[field]);
        }
        unique(config.resolutions.map(item => item.resolutionKey));
        config.resolutions.sort((a, b) => a.resolutionKey < b.resolutionKey ? -1 : a.resolutionKey > b.resolutionKey ? 1 : 0);
    } else if (config.templateType === 'image_unit_quantity') {
        // 按张计费，单价与清晰度档、像素尺寸都无关。
        // 上游对图片是按张收费且文生图/图生图同价，档位只是请求参数，不构成价格维度。
        keys(config, [...common, 'maxOutputCount', 'unitPriceTenths'], optional);
        integer(config.maxOutputCount);
        if (config.maxOutputCount === Number.MAX_SAFE_INTEGER) fail();
        decimal(config.unitPriceTenths);
    } else if (config.templateType === 'video_duration_fps') {
        keys(config, [...common, 'durationMode', 'minDurationMs', 'maxDurationMs', 'durationBands', 'fpsRates'],
            [...optional, 'frameRemainderMode']);
        integer(config.minDurationMs);
        integer(config.maxDurationMs);
        if (config.maxDurationMs < config.minDurationMs || config.maxDurationMs === Number.MAX_SAFE_INTEGER) fail();
        if (!['per_second', 'band_total', 'per_frame'].includes(config.durationMode)) fail('TEMPLATE_MISMATCH');
        if (config.durationMode === 'per_frame') {
            if (config.frameRemainderMode !== 'require_exact') fail('TEMPLATE_MISMATCH');
        } else if (Object.hasOwn(config, 'frameRemainderMode')) fail();
        validateBands(config.durationBands, config.minDurationMs, config.maxDurationMs + 1, band => {
            keys(band, ['start', 'end', 'enabled', 'unitPriceTenths']);
            enabled(band.enabled);
            decimal(band.unitPriceTenths);
        });
        list(config.fpsRates);
        for (const rate of config.fpsRates) {
            keys(rate, ['fps', 'enabled', 'numerator', 'denominator']);
            integer(rate.fps);
            enabled(rate.enabled);
            decimal(rate.numerator);
            if (decimal(rate.denominator) === 0n) fail();
        }
        unique(config.fpsRates.map(rate => rate.fps));
        config.fpsRates.sort((a, b) => a.fps - b.fps);
    } else fail('TEMPLATE_MISMATCH');
    identifier(config.modelId, true);
    integer(config.modelVersion);
    identifier(config.pricingVersion);
    enabled(config.enabled);
    // 本切片的精度版本是毫秒/1000 精确有理数，舍入版本只允许最终 ceil。
    if (config.currencyUnit !== 'credit_tenths' || config.roundingMode !== 'ceil_to_atom'
        || config.precisionVersion !== 'integer_rational_ms_v1' || config.roundingModeVersion !== 'ceil_to_atom_v1') fail();
    if (Object.hasOwn(config, 'quoteValidityMs')) {
        integer(config.quoteValidityMs);
        if (config.quoteValidityMs < 300000 || config.quoteValidityMs > 86400000) fail();
    }
    return freezeDeep(config);
}

function prepareVersion(record) {
    keys(record, ['config', 'publishedAtUs', 'effectiveFromUs', 'revokedAtUs', 'cancelledAtUs'], ['publicationMode']);
    // 缺模式的历史记录仍按预约规则验证，不给旧数据隐式放宽时间精度。
    const mode = Object.hasOwn(record, 'publicationMode') ? record.publicationMode : 'scheduled';
    if (!['scheduled', 'immediate'].includes(mode)) fail();
    object(record.config);
    const published = nullableTime(record.publishedAtUs);
    const effective = timestamp(record.effectiveFromUs);
    const revoked = nullableTime(record.revokedAtUs);
    const cancelled = nullableTime(record.cancelledAtUs);
    if ((mode === 'scheduled' && effective % 1000000n !== 0n)
        || (mode === 'immediate' && (published === null || published !== effective))
        || (published !== null && published > effective)
        || (revoked !== null && cancelled !== null)
        || (revoked !== null && (published === null || revoked < published))
        || (cancelled !== null && (published === null || cancelled < published || cancelled >= effective))) fail();
    const config = validateConfig(record.config);
    return freezeDeep({ ...record, config, configHash: hash(config) });
}

function databaseSample(value) {
    keys(value, ['source', 'epochMicroseconds']);
    if (value.source !== CLOCK_SOURCE) fail('DATABASE_TIME_REQUIRED');
    return timestamp(value.epochMicroseconds);
}

function selectVersion(versions, modelId, selectionAt) {
    // 必须先选唯一时间轴头，随后判撤销，禁止撤销后回退旧价。
    const candidates = versions.filter(version => version.config.modelId === modelId
        && version.publishedAtUs !== null && timestamp(version.publishedAtUs) <= selectionAt
        && timestamp(version.effectiveFromUs) <= selectionAt && version.cancelledAtUs === null);
    candidates.sort((a, b) => a.effectiveFromUs === b.effectiveFromUs ? 0
        : timestamp(a.effectiveFromUs) > timestamp(b.effectiveFromUs) ? -1 : 1);
    const head = candidates[0];
    if (!head || !head.config.enabled || (head.revokedAtUs !== null && timestamp(head.revokedAtUs) <= selectionAt)) fail('NO_ACTIVE_VERSION');
    return head;
}

function multiply(...values) {
    let result = 1n;
    for (const value of values) {
        result *= value;
        if (result > MAX_INTERMEDIATE) fail('RESULT_OVERFLOW');
    }
    return result;
}

function calculate(config, taskType, payload) {
    if (taskType === 'image.generate' || taskType === 'image.edit') {
        if (config.templateType === 'image_unit_quantity') {
            if (payload.outputCount !== 1) fail('OUTPUT_COUNT_INVALID');
            if (payload.outputCount > config.maxOutputCount) fail('OUTPUT_COUNT_EXCEEDS_LIMIT');
            // 快照把档位与尺寸一起记下：它们不是价格键，而是「这一单请求了多大的图」的唯一证据。
            // 漏记的话，事后既没法回答用户「我买的 4K 交付了吗」，也没法跟上游对账。
            return { input: { qualityTier: payload.qualityTier, resolutionKey: payload.size,
                outputCount: payload.outputCount, outputCountSource: 'server_task_type_image_unit_v1' },
            numerator: decimal(config.unitPriceTenths), denominator: 1n };
        }
        if (config.templateType !== 'image_resolution_quantity') fail('TEMPLATE_MISMATCH');
        if (payload.outputCount !== 1) fail('OUTPUT_COUNT_INVALID');
        if (payload.outputCount > config.maxOutputCount) fail('OUTPUT_COUNT_EXCEEDS_LIMIT');
        const item = config.resolutions.find(item => item.resolutionKey === payload.size && item.enabled);
        if (!item) fail('RESOLUTION_UNMAPPED');
        const n = BigInt(payload.outputCount);
        let numerator;
        if (config.quantityMode === 'per_unit') numerator = multiply(decimal(item.unitPriceTenths), n);
        else if (config.quantityMode === 'base_plus_increment') {
            numerator = decimal(item.basePriceTenths) + multiply(decimal(item.incrementPriceTenths), n - 1n);
        } else numerator = decimal(item.quantityBands.find(band => payload.outputCount >= band.start
            && payload.outputCount < band.end).totalPriceTenths);
        return { input: { resolutionKey: payload.size, outputCount: payload.outputCount,
            outputCountSource: 'server_task_type_image_generate_single_v1' }, numerator, denominator: 1n };
    }
    if (taskType !== 'video.generate' || config.templateType !== 'video_duration_fps') fail('TEMPLATE_MISMATCH');
    if (payload.durationMs < config.minDurationMs || payload.durationMs > config.maxDurationMs) fail('DURATION_INVALID');
    const band = config.durationBands.find(band => payload.durationMs >= band.start && payload.durationMs < band.end && band.enabled);
    if (!band) fail('DURATION_UNMAPPED');
    const rate = config.fpsRates.find(rate => rate.fps === payload.fps && rate.enabled);
    if (!rate) fail('FPS_UNMAPPED');
    let units = 1n;
    let divisor = 1n;
    if (config.durationMode === 'per_second') { units = BigInt(payload.durationMs); divisor = 1000n; }
    if (config.durationMode === 'per_frame') {
        const frameNumerator = multiply(BigInt(payload.durationMs), BigInt(payload.fps));
        if (frameNumerator % 1000n !== 0n) fail('DURATION_INVALID');
        units = frameNumerator / 1000n;
    }
    return { input: { durationMs: payload.durationMs, fps: payload.fps },
        numerator: multiply(decimal(band.unitPriceTenths), units, decimal(rate.numerator)),
        denominator: multiply(divisor, decimal(rate.denominator)) };
}

function roundedCreditTenths(numerator, denominator) {
    const atoms = numerator / denominator + (numerator % denominator === 0n ? 0n : 1n);
    if (atoms > MAX_ATOMS) fail('RESULT_OVERFLOW');
    return atoms.toString();
}

/**
 * 仅可信服务端宿主装配；versions 不得来自客户端。没有 HTTP 接线。
 * pricingPersistence 内部宿主在同一事务持有模型锁后读完整时间轴，再采样 clock_timestamp() 调用。
 * 本接口只能校验采样形状，无法证明调用方实际持锁、时间来源可信或配置已持久化。
 * task/quote/reserve 原子写入及派发前历史 intent/到期裁决均由未来事务协调器负责。
 */
function createPricingMethods({ versions, extraTaskTypes } = {}) {
    if (!Array.isArray(versions) || versions.length === 0) fail();
    if (versions.length > MAX_PRICING_VERSIONS) fail('VERSION_HISTORY_LIMIT');
    if (Reflect.ownKeys(versions).length !== versions.length + 1) fail();
    const prepared = [];
    for (let index = 0; index < versions.length; index++) {
        const descriptor = Object.getOwnPropertyDescriptor(versions, String(index));
        if (!descriptor?.enumerable || !Object.hasOwn(descriptor, 'value')) fail();
        // 每个版本各自受JSON节点/深度限制，避免累计历史触发单个配置的节点预算。
        prepared.push(prepareVersion(copyJson(descriptor.value)));
    }
    unique(prepared.map(record => `${record.config.modelId}:${record.config.pricingVersion}`));
    unique(prepared.filter(record => record.publishedAtUs !== null)
        .map(record => `${record.config.modelId}:${record.effectiveFromUs}`));
    freezeDeep(prepared);
    // 报价必须与提交共用同一份任务类型白名单。`image.edit` 只在受控宿主开放，
    // 报价侧若写死全局白名单，图生图会被判成 INPUT_INVALID——和 #97 撞的是同一类坑：
    // 同一份严格性被抄成两份，放宽了入口却忘了放宽下游，表象还跟「入口没生效」一模一样。
    const allowedTaskTypes = allowedTaskTypesFrom(extraTaskTypes);
    function inspectImagePrice(args, withEstimate) {
        const copied = copyJson(args);
        keys(copied, ['modelId', 'modelVersion', 'taskType', 'databaseTime', ...(withEstimate ? ['parameters'] : [])]);
        identifier(copied.modelId, true);
        integer(copied.modelVersion);
        if (!['image.generate', 'image.edit'].includes(copied.taskType) || !allowedTaskTypes.includes(copied.taskType)) {
            fail('INPUT_INVALID');
        }
        const { config } = selectVersion(prepared, copied.modelId, databaseSample(copied.databaseTime));
        if (config.modelVersion !== copied.modelVersion) fail('MODEL_VERSION_MISMATCH');
        if (!['image_unit_quantity', 'image_resolution_quantity'].includes(config.templateType)) fail('TEMPLATE_MISMATCH');
        const common = { modelId: config.modelId, taskType: copied.taskType, modelVersion: config.modelVersion,
            pricingVersion: config.pricingVersion, currencyUnit: config.currencyUnit };
        if (!withEstimate) {
            // 报价配置没有可选档位交集的证据：宁可不报起价，也不把不可选的价格当作下界。
            if (config.templateType === 'image_unit_quantity') {
                return Object.freeze({ ...common, kind: 'per_image', unitCreditTenths: config.unitPriceTenths });
            }
            if (!config.resolutions.some(item => item.enabled)) fail('NO_ACTIVE_VERSION');
            return Object.freeze({ ...common, kind: 'by_resolution' });
        }
        const { parameters } = copied;
        try {
            keys(parameters, ['aspectRatio', 'qualityTier', 'size', 'outputCount']);
            validateImagePricingParams(parameters);
        } catch { fail('INPUT_INVALID'); }
        const { numerator, denominator } = calculate(config, copied.taskType, parameters);
        return Object.freeze({ ...common, estimatedCreditTenths: roundedCreditTenths(numerator, denominator) });
    }
    return Object.freeze({
        // modelVersion 和 taskType 由未来可信目录适配器核定，不代表客户端声明已获模型许可。
        summarizeImagePrice(args) { return inspectImagePrice(args, false); },
        estimateImagePrice(args) { return inspectImagePrice(args, true); },
        quote(args) {
            const copied = copyJson(args);
            keys(copied, ['request', 'databaseTime']);
            const selectionAt = databaseSample(copied.databaseTime);
            let request;
            try {
                request = validateCreateTaskRequest(copied.request, { allowedTaskTypes });
                let fields;
                if (request.taskType === 'image.generate') fields = IMAGE_PRICING_KEYS;
                else if (request.taskType === 'image.edit') fields = [...IMAGE_PRICING_KEYS, 'imageAssetId'];
                else fields = ['logicalModelId', 'prompt', 'durationMs', 'fps'];
                keys(request.payload, fields);
            } catch { fail('INPUT_INVALID'); }
            const version = selectVersion(prepared, request.payload.logicalModelId, selectionAt);
            const config = version.config;
            const { input, numerator, denominator } = calculate(config, request.taskType, request.payload);
            const creditTenths = roundedCreditTenths(numerator, denominator);
            const validityMs = config.quoteValidityMs ?? DEFAULT_VALIDITY_MS;
            const expiresAt = selectionAt + BigInt(validityMs) * 1000n;
            if (expiresAt > MAX_TIME_US) fail('RESULT_OVERFLOW');
            const snapshot = {
                snapshotVersion: 1, taskType: request.taskType, modelId: config.modelId,
                modelVersion: config.modelVersion, pricingVersion: config.pricingVersion,
                configHash: version.configHash, pricingConfig: config,
                normalizedInput: input, currencyUnit: config.currencyUnit,
                precisionVersion: config.precisionVersion, roundingMode: config.roundingMode,
                roundingModeVersion: config.roundingModeVersion,
                exactResult: { numerator: numerator.toString(), denominator: denominator.toString() },
                credit_tenths: creditTenths,
                databaseTime: { source: CLOCK_SOURCE, unit: 'unix_microseconds', sampledAtUs: selectionAt.toString(),
                    requiredContext: 'after_model_lock_in_creation_transaction' },
                createdAtUs: selectionAt.toString(), expiresAtUs: expiresAt.toString(), quoteValidityMs: validityMs,
                expiryPolicy: 'before_first_dispatch_intent_only_no_auto_requote',
                versionLifecycle: { publishedAtUs: version.publishedAtUs, effectiveFromUs: version.effectiveFromUs,
                    revokedAtUs: version.revokedAtUs, cancelledAtUs: version.cancelledAtUs,
                    ...(Object.hasOwn(version, 'publicationMode') ? { publicationMode: version.publicationMode } : {}) },
            };
            return freezeDeep({ ...snapshot, snapshotHash: hash(snapshot) });
        },
    });
}

// 持久化宿主复用同一配置校验与规范化，不能另造宽松的发布规则。
function preparePricingVersion(record) { return prepareVersion(copyJson(record)); }

function createTrustedQuoteService(options) {
    const { quote } = createPricingMethods(options);
    return Object.freeze({ quote });
}

function createTrustedImagePriceReader(options) {
    const { summarizeImagePrice, estimateImagePrice } = createPricingMethods(options);
    return Object.freeze({ summarizeImagePrice, estimateImagePrice });
}

module.exports = { createTrustedQuoteService, createTrustedImagePriceReader, preparePricingVersion, copyFrozenQuoteSnapshot, PricingError };
