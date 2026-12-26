const { canonicalJson, sha256CanonicalJson } = require('../jsonCanonicalization');
const { ASPECT_RATIOS, AUTO_SIZE, QUALITY_TIERS, parseCustomSize, sizeForPreset } = require('./imagePayload');

// 5.2 只开放两种能力型任务；真正调用的供应商由 Worker 侧决定。
// 当前阶段由 mock Provider 承担执行，真实 Provider 适配仍按用户决定后置。
const SUPPORTED_TASK_TYPES = Object.freeze(['image.generate', 'video.generate']);

/**
 * I2V / V2V 首版输入契约：一个操作只接受一个素材角色，字段名固定。
 *
 * 这张表是「参数形状」的事实来源，不是启用开关。任务类型仍在 `SUPPORTED_TASK_TYPES` 之外，
 * 所以下面两个 validator 目前不可经 HTTP 到达；启用必须把白名单、
 * `taskInputAssets.TASK_TYPE_INPUT_ROLES`、计价与 Provider 输入映射同批提交。
 *
 * 素材 ID 必须进 payload：幂等指纹只覆盖 taskType + payload，若把 assetId 放在 payload 之外，
 * 同一个幂等键换一张图会静默重放旧任务。
 */
const VIDEO_INPUT_OPERATIONS = Object.freeze({
    'video.generate_from_image': Object.freeze({ assetKey: 'imageAssetId', inputRole: 'source_image' }),
    'video.edit': Object.freeze({ assetKey: 'videoAssetId', inputRole: 'source_video' }),
});

/**
 * 图生图（image.edit）的 payload 字段集合：封闭。
 *
 * 输出参数与文生图完全一致（同样的比例 × 清晰度 → size 规则、单结果限制），因为上游
 * `/v1/images/tasks/edits` 只是在生成请求上多带参考图，输出侧并不新增维度。
 * 唯一的增量是 `imageAssetId`——只收 PaintTrack 私有资产 ID，不接受 URL、data URL
 * 或 storage key；字节由 Worker 按任务 owner 从存储里读，客户端无从指定读哪里。
 */
const IMAGE_EDIT_KEYS = Object.freeze([
    'logicalModelId', 'prompt', 'aspectRatio', 'qualityTier', 'size', 'outputCount', 'imageAssetId',
]);

const ASSET_ID_PATTERN = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;
const IDEMPOTENCY_KEY_PATTERN = /^[A-Za-z0-9._:-]{8,128}$/;
const MAX_BODY_BYTES = 64 * 1024;
const MAX_PAYLOAD_BYTES = 32 * 1024;
const MAX_PAYLOAD_DEPTH = 8;
const MAX_PAYLOAD_NODES = 1000;
const MAX_STRING_LENGTH = 4096;
const FORBIDDEN_KEYS = new Set([
    '__proto__', 'constructor', 'prototype',
    'providerId', 'providerInstanceId', 'providerModelId', 'providerName', 'baseUrl',
    'upstreamModel', 'upstreamModelName', 'bindingId', 'adapterType', 'operationProfile',
    'credentialRef', 'credentialVersion', 'secret', 'apiKey', 'authorization',
    'routeSnapshot', 'routeSnapshotHash', 'routeSnapshotVersion',
    // Reserved for a trusted workflow service; never accepted from ordinary task callers.
    '_workflow',
]);

class TaskApiError extends Error {
    constructor(code, status, message = code) {
        super(message);
        this.name = 'TaskApiError';
        this.code = code;
        this.status = status;
    }
}

function isPlainObject(value) {
    if (!value || typeof value !== 'object' || Array.isArray(value)) return false;
    const prototype = Object.getPrototypeOf(value);
    return prototype === Object.prototype || prototype === null;
}

function parseIdempotencyKey(value) {
    if (value === null || value === undefined || value === '') {
        throw new TaskApiError('IDEMPOTENCY_KEY_REQUIRED', 400);
    }
    if (typeof value !== 'string' || !IDEMPOTENCY_KEY_PATTERN.test(value)) {
        throw new TaskApiError('INVALID_IDEMPOTENCY_KEY', 400);
    }
    return value;
}

function assertBoundedJson(value, path, state, depth) {
    if (depth > MAX_PAYLOAD_DEPTH) {
        throw new TaskApiError('INVALID_TASK_PAYLOAD', 400);
    }
    state.nodes += 1;
    if (state.nodes > MAX_PAYLOAD_NODES) {
        throw new TaskApiError('INVALID_TASK_PAYLOAD', 400);
    }

    if (value === null || typeof value === 'boolean') return;
    if (typeof value === 'number') {
        if (!Number.isFinite(value)) throw new TaskApiError('INVALID_TASK_PAYLOAD', 400);
        return;
    }
    if (typeof value === 'string') {
        if (value.length > MAX_STRING_LENGTH) throw new TaskApiError('INVALID_TASK_PAYLOAD', 400);
        return;
    }
    if (Array.isArray(value)) {
        for (const [index, entry] of value.entries()) {
            assertBoundedJson(entry, `${path}[${index}]`, state, depth + 1);
        }
        return;
    }
    if (!isPlainObject(value)) {
        // undefined、函数、Date、Buffer 等都不是合法 JSON 输入。
        throw new TaskApiError('INVALID_TASK_PAYLOAD', 400);
    }
    for (const [key, entry] of Object.entries(value)) {
        if (FORBIDDEN_KEYS.has(key)) throw new TaskApiError('INVALID_TASK_PAYLOAD', 400);
        if (key.length > 128) throw new TaskApiError('INVALID_TASK_PAYLOAD', 400);
        assertBoundedJson(entry, `${path}.${key}`, state, depth + 1);
    }
}

function assertPositiveSafeInteger(value, code = 'INVALID_TASK_PAYLOAD') {
    if (!Number.isSafeInteger(value) || value <= 0) throw new TaskApiError(code, 400);
}

/**
 * I2V / V2V 的 payload 校验：字段集合封闭，多一个键就拒绝。
 *
 * 封闭集合在这里不是洁癖：`payload` 会被整体写入 `generation_tasks.payload` 并参与幂等指纹，
 * 任何"先收下、以后可能用得上"的字段都会变成没有计价依据、没有 Provider 映射的黑盒数据。
 *
 * 时长额外要求整秒：上游 `seconds` 是整数，7.5 秒会被四舍五入成 8 秒，
 * 等于静默改变用户请求（价格也随之改变）。T2V 目前把这件事留给适配器拒绝，
 * 新类型在提交侧就拦住，避免建完任务才发现要失败。
 */
function validateVideoInputPayload(payload, spec) {
    const required = ['logicalModelId', 'prompt', 'durationMs', spec.assetKey];
    if (Object.keys(payload).length !== required.length || required.some((key) => !Object.hasOwn(payload, key))) {
        throw new TaskApiError('INVALID_TASK_PAYLOAD', 400);
    }
    if (typeof payload.prompt !== 'string' || payload.prompt.trim() === '' || payload.prompt.length > 20000) {
        throw new TaskApiError('INVALID_TASK_PAYLOAD', 400);
    }
    assertPositiveSafeInteger(payload.durationMs);
    if (payload.durationMs % 1000 !== 0) throw new TaskApiError('INVALID_TASK_PAYLOAD', 400);
    if (typeof payload[spec.assetKey] !== 'string' || !ASSET_ID_PATTERN.test(payload[spec.assetKey])) {
        throw new TaskApiError('INVALID_TASK_PAYLOAD', 400);
    }
}

/**
 * 图像类任务的输出参数校验：文生图与图生图共用。
 *
 * 抽出来不是为了少写几行，而是为了让「图生图与文生图输出契约一致」成为代码事实。
 * 两边各自复制一份的话，改了一边忘另一边，就会出现「同一尺寸在文生图合法、在图生图
 * 被悄悄接受或拒绝」的漂移。
 *
 * 尺寸由 `aspectRatio` 与 `qualityTier` 共同决定，`size` 必须是这条规则的产物：
 *   - preset（1:1 / 16:9 / 9:16 / 4:3 / 3:4）：size 必须等于 sizeForPreset(比例, 档位)
 *   - auto：size 固定为 AUTO_SIZE，由上游决定
 *   - custom：size 由调用方给出，只校验整数与 256–4096 的边界
 *
 * `size` 一律要显式传、且要与模式自洽。留着「按比例自动补 size」会让同一个 payload
 * 在服务端补齐后与幂等指纹不一致（指纹按收到的 payload 算），重放时匹配不上。
 */
function validateImagePricingParams(payload) {
    if (typeof payload.aspectRatio !== 'string'
        || !ASPECT_RATIOS.includes(payload.aspectRatio)
        || !QUALITY_TIERS.includes(payload.qualityTier)) {
        throw new TaskApiError('INVALID_TASK_PAYLOAD', 400);
    }
    if (payload.aspectRatio === 'custom') {
        if (parseCustomSize(payload.size) === null) throw new TaskApiError('INVALID_TASK_PAYLOAD', 400);
    } else if (payload.aspectRatio === 'auto') {
        if (payload.size !== AUTO_SIZE) throw new TaskApiError('INVALID_TASK_PAYLOAD', 400);
    } else if (payload.size !== sizeForPreset(payload.aspectRatio, payload.qualityTier)) {
        throw new TaskApiError('INVALID_TASK_PAYLOAD', 400);
    }
    assertPositiveSafeInteger(payload.outputCount);
    if (payload.outputCount !== 1) throw new TaskApiError('UNSUPPORTED_OUTPUT_COUNT', 409);
}

function validateImageOutputParams(payload) {
    if (typeof payload.prompt !== 'string' || payload.prompt.trim() === '' || payload.prompt.length > 20000) {
        throw new TaskApiError('INVALID_TASK_PAYLOAD', 400);
    }
    validateImagePricingParams(payload);
}

/**
 * 图生图 payload 校验：先比字段集合是否**完全相等**，再校验内容。
 *
 * 用法是「键数相等 + 每个期望键都存在」，等价于既不许少也不许多。多一个键就拒绝，
 * 是因为 payload 会整体入库并参与幂等指纹：任何"先收下以后可能用得上"的字段都会
 * 变成没有计价依据、也没有 Provider 映射的黑盒数据。
 */
function validateImageEditPayload(payload) {
    if (Object.keys(payload).length !== IMAGE_EDIT_KEYS.length
        || IMAGE_EDIT_KEYS.some((key) => !Object.hasOwn(payload, key))) {
        throw new TaskApiError('INVALID_TASK_PAYLOAD', 400);
    }
    validateImageOutputParams(payload);
    if (typeof payload.imageAssetId !== 'string' || !ASSET_ID_PATTERN.test(payload.imageAssetId)) {
        throw new TaskApiError('INVALID_TASK_PAYLOAD', 400);
    }
}

function validatePayload(payload, taskType) {
    if (!isPlainObject(payload) || Object.keys(payload).length === 0) {
        throw new TaskApiError('INVALID_TASK_PAYLOAD', 400);
    }
    assertBoundedJson(payload, 'payload', { nodes: 0 }, 0);
    if (typeof payload.logicalModelId !== 'string'
        || !/^[a-z0-9][a-z0-9._-]{1,127}$/.test(payload.logicalModelId)) {
        throw new TaskApiError('LOGICAL_MODEL_REQUIRED', 400);
    }
    if (taskType === 'image.generate') {
        validateImageOutputParams(payload);
    }
    if (taskType === 'image.edit') {
        validateImageEditPayload(payload);
    }
    if (taskType === 'video.generate') {
        if (typeof payload.prompt !== 'string' || payload.prompt.trim() === '' || payload.prompt.length > 20000) {
            throw new TaskApiError('INVALID_TASK_PAYLOAD', 400);
        }
        assertPositiveSafeInteger(payload.durationMs);
        // fps 不是上游字段（帧率由上游模型决定），只有显式提供时才校验，
        // 避免为了凑契约让调用方传一个对生成结果不起作用的数字。
        if (Object.hasOwn(payload, 'fps')) assertPositiveSafeInteger(payload.fps);
    }
    const videoInput = VIDEO_INPUT_OPERATIONS[taskType];
    if (videoInput) validateVideoInputPayload(payload, videoInput);
    if (Buffer.byteLength(JSON.stringify(payload)) > MAX_PAYLOAD_BYTES) {
        throw new TaskApiError('TASK_PAYLOAD_TOO_LARGE', 413);
    }
    return payload;
}

/**
 * `image.edit` 不在默认白名单里：它只在**显式承认图生图的宿主**上开放（受控试跑档，或显式启用图生图的普通 Mock 档，
 * 由 `createTaskHandler({ extraTaskTypes })` 逐请求注入）。
 *
 * 为什么不直接加进 `SUPPORTED_TASK_TYPES`：那张表是「所有宿主都接受」的集合。加进去
 * 意味着生产免费提交路径（无目录、无路由快照）也会建出 `image.edit` 任务——它永远不会
 * 被带可信路由的 Worker 领取，用户看到的是「排着队、没有进度、额度也没扣」的僵尸任务。
 * 而能力开放该由宿主决定，不该由一张全局常量决定。
 */
function allowedTaskTypesFrom(extraTaskTypes) {
    if (extraTaskTypes === undefined || extraTaskTypes === null) return SUPPORTED_TASK_TYPES;
    if (!Array.isArray(extraTaskTypes)) throw new TypeError('extraTaskTypes must be an array');
    if (extraTaskTypes.length === 0) return SUPPORTED_TASK_TYPES;
    for (const value of extraTaskTypes) {
        if (typeof value !== 'string' || value.trim() === '') throw new TypeError('extraTaskTypes must contain task type names');
    }
    return Object.freeze([...new Set([...SUPPORTED_TASK_TYPES, ...extraTaskTypes.map(value => value.trim())])]);
}

function validateCreateTaskRequest(body, { allowedTaskTypes = SUPPORTED_TASK_TYPES } = {}) {
    if (!isPlainObject(body)) throw new TaskApiError('INVALID_TASK_REQUEST', 400);
    const keys = Object.keys(body);
    if (keys.length !== 2 || !Object.hasOwn(body, 'taskType') || !Object.hasOwn(body, 'payload')) {
        throw new TaskApiError('INVALID_TASK_REQUEST', 400);
    }
    if (typeof body.taskType !== 'string' || !allowedTaskTypes.includes(body.taskType)) {
        throw new TaskApiError('UNSUPPORTED_TASK_TYPE', 400);
    }
    return Object.freeze({
        taskType: body.taskType,
        payload: validatePayload(body.payload, body.taskType),
    });
}

// 保持历史任务指纹的规范化字节格式，同时拒绝不可表示为 JSON 的 JS 值。
function stableStringify(value) {
    return canonicalJson(value);
}

/**
 * 幂等指纹 = 「这次请求的规范化内容」的哈希，仅此而已。
 *
 * 它**不做白名单判定**：白名单是入口（HTTP 层）的职责，指纹层再判一次会让
 * 「宿主显式注入的额外任务类型」在建任务时被第二次挡下——而且是抛同一个
 * `UNSUPPORTED_TASK_TYPE`，看起来像入口没生效，实际是这里重复判了一次。
 *
 * 指纹的严格性来自 `validatePayload`：它仍然会按 taskType 校验 payload 形状，
 * 所以「同一幂等键必须对应完全相同的请求」这条约束没有放松。
 */
function requestFingerprint({ taskType, payload } = {}) {
    if (typeof taskType !== 'string' || taskType.trim() === '') {
        throw new TaskApiError('UNSUPPORTED_TASK_TYPE', 400);
    }
    const normalized = { taskType, payload: validatePayload(payload, taskType) };
    return sha256CanonicalJson(normalized);
}

module.exports = {
    IDEMPOTENCY_KEY_PATTERN,
    IMAGE_EDIT_KEYS,
    MAX_BODY_BYTES,
    MAX_PAYLOAD_BYTES,
    SUPPORTED_TASK_TYPES,
    TaskApiError,
    allowedTaskTypesFrom,
    VIDEO_INPUT_OPERATIONS,
    parseIdempotencyKey,
    requestFingerprint,
    stableStringify,
    validateCreateTaskRequest,
    validateImageEditPayload,
    validateImagePricingParams,
    validatePayload,
};
