'use strict';

// 后台任务运营只读 transport。
// 只接受服务端已投影的字段；任何越界或缺失都整包拒绝，不做"尽量渲染"。

const CONTRACT_VERSION = 'admin_tasks_read_v1';
const UUID = /^[0-9a-f]{8}-(?:[0-9a-f]{4}-){3}[0-9a-f]{12}$/;
const STATUSES = new Set(['queued', 'running', 'succeeded', 'failed', 'cancelled']);
const MEDIA_TYPES = new Set(['image', 'video']);
const TASK_TYPE = /^[a-z][a-z0-9._-]{2,63}$/;
const MODEL_ID = /^[a-z0-9][a-z0-9._-]{1,127}$/;
const CURSOR = /^[A-Za-z0-9_-]{1,1024}$/;
const ISO = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{3}Z$/;

function invalid() { throw new Error('后台任务列表响应结构无效'); }
function isoOrNull(value) {
    if (value === null) return null;
    if (typeof value !== 'string' || !ISO.test(value) || !Number.isFinite(Date.parse(value))) invalid();
    return value;
}
function isoRequired(value) {
    if (typeof value !== 'string' || !ISO.test(value) || !Number.isFinite(Date.parse(value))) invalid();
    return value;
}
function count(value, max) {
    if (!Number.isInteger(value) || value < 0 || value > max) invalid();
    return value;
}

function adaptItem(row) {
    if (!row || typeof row !== 'object' || typeof row.taskId !== 'string' || !UUID.test(row.taskId)
        || typeof row.taskType !== 'string' || !TASK_TYPE.test(row.taskType) || !STATUSES.has(row.status)) invalid();
    const owner = row.owner;
    if (!owner || typeof owner !== 'object' || typeof owner.userId !== 'string' || !UUID.test(owner.userId)
        || typeof owner.emailMasked !== 'string' || owner.emailMasked.length > 260 || !owner.emailMasked.includes('***@')) invalid();

    let result = null;
    if (row.result !== null) {
        const raw = row.result;
        if (!raw || typeof raw !== 'object' || !MEDIA_TYPES.has(raw.mediaType)) invalid();
        const sizeBytes = raw.sizeBytes === null ? null : count(raw.sizeBytes, Number.MAX_SAFE_INTEGER);
        const archive = raw.archive === null ? null : (typeof raw.archive === 'string' && raw.archive.length <= 32 ? raw.archive : invalid());
        const assetId = raw.assetId === null ? null : (typeof raw.assetId === 'string' && UUID.test(raw.assetId) ? raw.assetId : invalid());
        result = { mediaType: raw.mediaType, sizeBytes, archive, assetId };
    }

    let lastError = null;
    if (row.lastError !== null) {
        const raw = row.lastError;
        if (!raw || typeof raw !== 'object' || typeof raw.text !== 'string' || raw.text.length > 200
            || typeof raw.truncated !== 'boolean') invalid();
        lastError = { text: raw.text, truncated: raw.truncated };
    }

    return {
        taskId: row.taskId,
        taskType: row.taskType,
        status: row.status,
        attempts: count(row.attempts, 1000000),
        maxAttempts: count(row.maxAttempts, 1000000),
        resumeCount: count(row.resumeCount, 1000000),
        createdAt: isoRequired(row.createdAt),
        updatedAt: isoRequired(row.updatedAt),
        completedAt: isoOrNull(row.completedAt),
        cancelRequestedAt: isoOrNull(row.cancelRequestedAt),
        leaseExpiresAt: isoOrNull(row.leaseExpiresAt),
        logicalModelId: row.logicalModelId === null ? null
            : (typeof row.logicalModelId === 'string' && MODEL_ID.test(row.logicalModelId) ? row.logicalModelId : invalid()),
        routeSnapshotVersion: row.routeSnapshotVersion === null ? null : count(row.routeSnapshotVersion, 2147483647),
        owner: { userId: owner.userId, emailMasked: owner.emailMasked },
        result,
        lastError,
    };
}

function adaptAdminTasks(payload) {
    const { data, meta } = payload || {};
    if (payload?.ok !== true || payload.error !== null || !data || !Array.isArray(data.items) || data.items.length > 50
        || !(data.nextCursor === null || (typeof data.nextCursor === 'string' && CURSOR.test(data.nextCursor)))
        || (data.nextCursor !== null && data.items.length === 0)
        || meta?.contractVersion !== CONTRACT_VERSION || meta.source !== 'api' || meta.mock !== false
        || meta.writesAvailable !== false || meta.timeZone !== 'UTC'
        || meta.capabilities?.tasksRead !== true || meta.capabilities?.providerCallsRead !== false
        || meta.capabilities?.taskActions !== false
        || typeof meta.requestId !== 'string' || !meta.requestId || payload.requestId !== meta.requestId) {
        invalid();
    }
    const asOf = isoRequired(meta.asOf);
    const items = data.items.map(adaptItem);
    return { source: 'api', mock: false, writesAvailable: false, items, nextCursor: data.nextCursor, asOf, requestId: meta.requestId };
}

async function loadAdminTasks({ status = 'all', taskType = 'all', ownerEmail = '', review = 'all', limit = 20, cursor = null, signal, fetcher = globalThis.fetch } = {}) {
    const params = new URLSearchParams({ status, taskType, limit: String(limit) });
    const email = ownerEmail.trim();
    if (email) params.set('ownerEmail', email);
    // 只在需要时带 review：服务端只接受 `frozen`，"全部"就用"不带参数"表达，
    // 避免语义上多一个 `review=all` 合法值。
    if (review === 'frozen') params.set('review', 'frozen');
    if (cursor !== null) params.set('cursor', cursor);
    const response = await fetcher(`/api/admin/tasks?${params}`, {
        method: 'GET', credentials: 'same-origin', cache: 'no-store', headers: { Accept: 'application/json' }, signal,
    });
    if (!response.ok) throw new Error(`任务列表读取失败（HTTP ${response.status}）`);
    return adaptAdminTasks(await response.json());
}

const statusLabels = { queued: '排队中', running: '执行中', succeeded: '成功', failed: '失败', cancelled: '已取消' };
const taskTypeLabels = { 'image.generate': '图片生成', 'video.generate': '视频生成' };

module.exports = { adaptAdminTasks, adaptItem, loadAdminTasks, statusLabels, taskTypeLabels };
