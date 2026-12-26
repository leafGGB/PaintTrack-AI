'use strict';

/**
 * 任务输入素材（I2V/V2V）的引用事实与读取边界。
 *
 * 0043 建立了 `task_input_assets` 表与「有活跃引用就拒绝软删除」的触发器。本模块是它在
 * 应用层的唯一入口，负责三件事：
 *
 *   1. 提交事务内**先锁后写**：对本次引用的素材行加 `FOR SHARE`，再插入引用行。
 *      锁必须覆盖「校验素材可用」到「引用行落库」之间的整个窗口；否则用户在这段间隙里
 *      软删除素材，引用会指向一个已不可读的对象，任务执行到一半才发现。
 *   2. 终态释放：把 `released_at` / `release_reason` 一次写入，引用行本身保留为审计依据。
 *   3. Worker 读取：只认任务与素材同属一个 owner，且必须经任务行反查，不信任调用方传参。
 *
 * 错误语义：提交侧错误复用 `TaskApiError`，因此 HTTP 层无需再登记一份白名单；
 * 素材归属不符、已删除、未就绪统一折叠成 `INPUT_ASSET_UNAVAILABLE`，避免用不同错误码
 * 反推「这个 ID 是否存在」。媒体类型不符单独给码——调用方本来就是素材的所有者。
 */

const { TaskApiError } = require('./taskSubmission');

const UUID_PATTERN = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;

// 输入角色 → 可接受的素材媒体类型。首版每个角色只允许一个素材（表主键是 task_id + input_role），
// 因此在进入 SQL 之前就拒绝重复角色，而不是等主键冲突抛 23505。
const INPUT_ROLE_MEDIA_TYPE = Object.freeze({
    source_image: 'image',
    source_video: 'video',
});
const INPUT_ROLES = Object.freeze(Object.keys(INPUT_ROLE_MEDIA_TYPE));
const RELEASE_REASONS = Object.freeze(['succeeded', 'failed', 'cancelled']);
const CONTRACT_VERSION = 1;

/**
 * 单张参考图的体积上限：1.4 MB。
 *
 * 这个数字来自上游自己的说明，不是从请求体上限倒推的。`myvigna-api-guide.md` §10
 * 注意事项第 2 条：「参考图建议单张 ≤1.4 MB、单边 ≤2048；过大的图先压缩，否则容易
 * 400 或超时」。
 *
 * 曾经的 8 MiB 是另一个口径的产物——按 20 MB 请求体上限减去 base64 的 4/3 膨胀倒推。
 * 那个推导本身没错（8 MiB 确实进得去），但它算的是「请求体能不能装下」，而真正决定
 * 成败的是上游对参考图的建议上限。两者混用会出现「我们的门禁放行、上游直接 400」：
 * 数字对、判据错。
 *
 * 参考图是这条链上唯一可能把任务从「确定派发」变成「带病派发」的输入，所以宁可
 * 在提交时就以 413 拒绝并让用户压缩，也不要让一个注定失败的请求体消耗一次任务。
 *
 * 只在**作为参考图提交**这条路径上生效，不改资产库本身的存储上限——用户存高清原图
 * 是合理需求，不该被参考图规则连带限制。
 *
 * 已知产品缺口：目前没有客户端压缩。超过 1.4 MB 的原始照片会被挡住，用户得自己压。
 */
const MAX_SOURCE_IMAGE_BYTES = Math.floor(1.4 * 1024 * 1024);

/**
 * 任务类型 → 允许的输入角色。
 *
 * `image.edit` 已在此声明：图生图的参数契约、引用角色与提交侧派生逻辑都已就位。
 * 但它**仍不在** `taskSubmission.SUPPORTED_TASK_TYPES` 里，所以经 HTTP 提交还会在
 * 请求校验的第一关被 `UNSUPPORTED_TASK_TYPE` 拒绝——声明契约不等于开放能力。
 *
 * 开放（把 `image.edit` 加进白名单）必须与计价规则同批：图生图按参考图与质量档计费，
 * 不能沿用文生图单价，否则等于用错误价格调用真实上游。适配器映射也要同批，
 * 否则任务会被 Worker 领走却构造不出正确的上游请求。
 *
 * 另有一条硬要求：**assetId 必须进 payload**。幂等指纹只覆盖 taskType + payload，
 * 而运行身份对 `task_input_assets` 只有 INSERT 没有 SELECT，提交时无法比对已有引用；
 * 素材 ID 若留在 payload 之外，同一个幂等键换一张图会静默重放旧任务。
 */
const TASK_TYPE_INPUT_ROLES = Object.freeze({
    'image.edit': Object.freeze(['source_image']),
});

/**
 * 任务类型 → payload 里承载素材 ID 的字段名。
 *
 * 提交侧只从 payload 派生引用，**不接受调用方另传一份 inputAssets**。两份数据只要
 * 允许存在，就会出现「引用的是 B、执行意图是 A」：引用 B 会锁住 B、阻止 B 被删，
 * 而 Worker 按 payload 里的 A 去构造请求，两边对不上还都自以为正确。
 */
const TASK_TYPE_ASSET_KEY = Object.freeze({
    'image.edit': 'imageAssetId',
});

function assertUuid(value, name) {
    if (typeof value !== 'string' || !UUID_PATTERN.test(value)) {
        throw new TypeError(`${name} must be a UUID`);
    }
}

/**
 * 归一化调用方给出的输入素材列表。
 * 返回按 assetId 排序的冻结数组：固定顺序是加锁顺序的前提，否则两个任务交叉引用同一批
 * 素材时可能互相等待（A 锁 img1 等 img2，B 锁 img2 等 img1）。
 */
function normalizeInputAssets(inputAssets) {
    if (inputAssets === undefined || inputAssets === null) return Object.freeze([]);
    if (!Array.isArray(inputAssets)) throw new TypeError('inputAssets must be an array');
    if (inputAssets.length > INPUT_ROLES.length) throw new TypeError('inputAssets has too many entries');

    const seenRoles = new Set();
    const normalized = inputAssets.map((entry, index) => {
        if (!entry || typeof entry !== 'object' || Array.isArray(entry)) {
            throw new TypeError(`inputAssets[${index}] must be an object`);
        }
        const keys = Object.keys(entry);
        if (keys.length !== 2 || !Object.hasOwn(entry, 'role') || !Object.hasOwn(entry, 'assetId')) {
            throw new TypeError(`inputAssets[${index}] must contain exactly role and assetId`);
        }
        if (!INPUT_ROLES.includes(entry.role)) throw new TypeError(`inputAssets[${index}].role is invalid`);
        if (seenRoles.has(entry.role)) throw new TypeError(`inputAssets has a duplicate ${entry.role}`);
        seenRoles.add(entry.role);
        assertUuid(entry.assetId, `inputAssets[${index}].assetId`);
        return Object.freeze({ role: entry.role, assetId: entry.assetId.toLowerCase() });
    });

    return Object.freeze(normalized.sort((left, right) => (left.assetId < right.assetId ? -1 : 1)));
}

function assertOwnerId(ownerId) {
    assertUuid(ownerId, 'ownerId');
}

/**
 * 提交入口的能力闸门：任务类型没有声明输入能力时，带任何素材都直接拒绝。
 * 反面做法是「先存下来，等以后有人用」——那会在没有计价、没有执行链的情况下
 * 长期占用用户的素材，还会让「提交成功」被误解成「这个能力可用」。
 */
function assertTaskTypeInputs(taskType, inputAssets) {
    const ordered = normalizeInputAssets(inputAssets);
    if (ordered.length === 0) return ordered;
    const allowed = TASK_TYPE_INPUT_ROLES[taskType];
    if (!Array.isArray(allowed)) throw new TaskApiError('TASK_INPUTS_UNSUPPORTED', 409);
    for (const entry of ordered) {
        if (!allowed.includes(entry.role)) throw new TaskApiError('TASK_INPUT_ROLE_UNSUPPORTED', 400);
    }
    return ordered;
}

/**
 * 从**已校验的 payload** 派生输入素材列表。这是引用的唯一可信来源。
 *
 * 为什么不由调用方传入 `inputAssets`：HTTP 层原本就从未传过它，引用链在真实请求路径上
 * 一直是死的；就算补上，独立的第二份数据也可以和 payload 不一致。让 payload 当唯一事实
 * 来源后，幂等指纹、引用行、Worker 执行意图三者天然对齐，不需要额外的一致性校验。
 *
 * 未声明输入能力的任务类型返回空数组（它本来就不该带素材，多了会被 validatePayload 拒）。
 */
function inputAssetsFromPayload(taskType, payload) {
    const roles = TASK_TYPE_INPUT_ROLES[taskType];
    const assetKey = TASK_TYPE_ASSET_KEY[taskType];
    if (!Array.isArray(roles) || typeof assetKey !== 'string') return Object.freeze([]);
    if (!payload || typeof payload !== 'object' || Array.isArray(payload)) {
        throw new TaskApiError('INVALID_TASK_PAYLOAD', 400);
    }
    const assetId = payload[assetKey];
    // payload 已过 validatePayload；这里再断言一次是为了让本函数能被独立调用
    // （例如 Worker 侧或测试），而不是假定调用顺序永远正确。
    if (typeof assetId !== 'string' || !UUID_PATTERN.test(assetId)) {
        throw new TaskApiError('INVALID_TASK_PAYLOAD', 400);
    }
    return normalizeInputAssets(roles.map((role) => ({ role, assetId })));
}

/**
 * 在调用方的事务里锁定并校验输入素材。
 *
 * `ORDER BY id` 写在 `FOR SHARE` 之前不是装饰：PostgreSQL 的 LockRows 位于 Sort 之上，
 * 因此行锁按排序后的顺序获取，多素材提交之间不会形成环。
 * 查询条件里带 owner_id，别人的素材在这一步就表现为「不存在」，不会区分 404 与 403。
 */
async function lockInputAssets(client, { ownerId, inputAssets } = {}) {
    if (!client || typeof client.query !== 'function') throw new TypeError('client is required');
    assertOwnerId(ownerId);
    const ordered = normalizeInputAssets(inputAssets);
    if (ordered.length === 0) return ordered;

    const result = await client.query(
        `SELECT id, media_type, status, deleted_at, size_bytes
           FROM assets
          WHERE owner_id = $1::uuid AND id = ANY($2::uuid[])
          ORDER BY id
          FOR SHARE`,
        [ownerId, ordered.map((entry) => entry.assetId)],
    );
    const byId = new Map(result.rows.map((row) => [String(row.id).toLowerCase(), row]));

    for (const entry of ordered) {
        const row = byId.get(entry.assetId);
        // 不存在 / 非本人 / 已删除 / 未就绪 一律折叠：这些状态对调用方都是「这份素材不能用作输入」。
        if (!row || row.status !== 'ready' || row.deleted_at != null) {
            throw new TaskApiError('INPUT_ASSET_UNAVAILABLE', 409);
        }
        if (row.media_type !== INPUT_ROLE_MEDIA_TYPE[entry.role]) {
            throw new TaskApiError('INPUT_ASSET_MEDIA_MISMATCH', 400);
        }
        // size_bytes 允许为 null（历史资产与先建行后写字节的上传流程）。
        // null 不能当 0 放行，也不能当未知就拒绝：真正的权威校验在 Worker 读字节时
        // 由 assertSourceImageBytes 完成，这里只拦「已经知道就明显超限」的情况，
        // 目的是让用户在提交时立刻拿到 413，而不是等任务建好、额度预扣后才失败。
        if (entry.role === 'source_image' && row.size_bytes != null
            && Number(row.size_bytes) > MAX_SOURCE_IMAGE_BYTES) {
            throw new TaskApiError('INPUT_ASSET_TOO_LARGE', 413);
        }
    }
    return ordered;
}

/**
 * Worker 侧对参考图字节的权威校验：断言的是**真实读到的字节长度**，不是元数据。
 *
 * 提交侧只能看 `assets.size_bytes`，而那一列可能缺失、可能是上传前的占位值。
 * 等到 Worker 把对象读进内存时，长度才无可争辩；此时拒绝，任务记为可信失败，
 * 不会带着一个注定被上游 413 拒绝的请求体去消耗额度。
 */
function assertSourceImageBytes(bytes) {
    if (!Buffer.isBuffer(bytes)) throw new TypeError('bytes must be a Buffer');
    if (bytes.length === 0) throw new TaskApiError('INPUT_ASSET_UNREADABLE', 409);
    if (bytes.length > MAX_SOURCE_IMAGE_BYTES) throw new TaskApiError('INPUT_ASSET_TOO_LARGE', 413);
    return bytes.length;
}

/**
 * 写入引用行。必须在同一事务、且在 `lockInputAssets` 之后调用。
 * 不返回行、不用 ON CONFLICT：调用方只在任务确实新建时进入这里，
 * 主键冲突说明同一任务的同一角色被引用了两次，属于程序错误，应当直接失败而不是覆盖。
 */
async function attachInputAssets(client, { taskId, ownerId, inputAssets } = {}) {
    if (!client || typeof client.query !== 'function') throw new TypeError('client is required');
    assertUuid(taskId, 'taskId');
    assertOwnerId(ownerId);
    const ordered = normalizeInputAssets(inputAssets);

    for (const entry of ordered) {
        await client.query(
            `INSERT INTO task_input_assets (task_id, owner_id, asset_id, input_role, contract_version)
             VALUES ($1::uuid, $2::uuid, $3::uuid, $4, $5)`,
            [taskId, ownerId, entry.assetId, entry.role, CONTRACT_VERSION],
        );
    }
    return ordered.length;
}

/**
 * 任务进入终态后释放引用。只写 released_at / release_reason，不删除引用行：
 * 恢复、审计与「这份素材当时被哪个任务用过」都依赖这些行仍然存在。
 * 幂等：重复释放命中 0 行，不视为错误。
 */
async function releaseInputAssets(queryable, { taskId, ownerId, reason } = {}) {
    if (!queryable || typeof queryable.query !== 'function') throw new TypeError('queryable is required');
    assertUuid(taskId, 'taskId');
    assertOwnerId(ownerId);
    if (!RELEASE_REASONS.includes(reason)) throw new TypeError('reason is invalid');

    const result = await queryable.query(
        `UPDATE task_input_assets
            SET released_at = now(), release_reason = $3
          WHERE task_id = $1::uuid AND owner_id = $2::uuid AND released_at IS NULL`,
        [taskId, ownerId, reason],
    );
    return result.rowCount ?? 0;
}

/**
 * Worker 侧读取：素材归属由任务行反查，不再信任 payload 里的任何地址或键。
 * 三处过滤缺一不可：
 *   - 任务与引用同 owner（复合外键已保证，这里再查一次是为了让读取语句自身可验证）；
 *   - 引用未释放（已释放说明任务终态，晚到的重试不该再读这份字节）；
 *   - 素材仍 ready 且未删除（清理器可能已经把对象删掉）。
 * 返回 `null` 表示「没有可用的该角色输入」，由调用方决定是失败还是跳过。
 */
async function loadTaskInputAsset(queryable, { taskId, ownerId, inputRole } = {}) {
    if (!queryable || typeof queryable.query !== 'function') throw new TypeError('queryable is required');
    assertUuid(taskId, 'taskId');
    assertOwnerId(ownerId);
    if (!INPUT_ROLES.includes(inputRole)) throw new TypeError('inputRole is invalid');

    const result = await queryable.query(
        `SELECT r.asset_id, r.input_role, r.contract_version,
                a.media_type, a.mime_type, a.size_bytes, a.storage_key
           FROM task_input_assets AS r
           JOIN generation_tasks AS t
             ON t.id = r.task_id AND t.owner_id = r.owner_id
           JOIN assets AS a
             ON a.id = r.asset_id AND a.owner_id = r.owner_id
          WHERE r.task_id = $1::uuid AND r.owner_id = $2::uuid AND r.input_role = $3
            AND r.released_at IS NULL
            AND a.status = 'ready' AND a.deleted_at IS NULL`,
        [taskId, ownerId, inputRole],
    );
    return result.rows[0] ?? null;
}

module.exports = {
    CONTRACT_VERSION,
    INPUT_ROLES,
    INPUT_ROLE_MEDIA_TYPE,
    MAX_SOURCE_IMAGE_BYTES,
    RELEASE_REASONS,
    TASK_TYPE_ASSET_KEY,
    TASK_TYPE_INPUT_ROLES,
    assertSourceImageBytes,
    assertTaskTypeInputs,
    attachInputAssets,
    inputAssetsFromPayload,
    loadTaskInputAsset,
    lockInputAssets,
    normalizeInputAssets,
    releaseInputAssets,
};
