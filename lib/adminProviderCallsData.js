'use strict';

// 后台任务运营 · 上游调用明细 transport。
// 只接受服务端已投影的字段；任何越界、缺失或多余能力位都整包拒绝，不做"尽量渲染"。

const CONTRACT_VERSION = 'admin_provider_calls_read_v1';
const UUID = /^[0-9a-f]{8}-(?:[0-9a-f]{4}-){3}[0-9a-f]{12}$/;
const CALL_STATUSES = new Set(['submitting', 'unknown', 'accepted', 'succeeded', 'failed', 'cancelled']);
const ERROR_CODE = /^[A-Z][A-Z0-9_]{0,63}$/;
const ADAPTER_TYPE = /^[a-z][a-z0-9-]{2,63}$/;
const ADAPTER_VERSION = /^[a-zA-Z0-9][a-zA-Z0-9._-]{0,63}$/;
const MODEL_ID = /^[a-z0-9][a-z0-9._-]{1,127}$/;
const OPERATION_PROFILE = /^[a-z0-9][a-z0-9._-]{0,63}$/;
const PROVIDER_NAME = /^[a-z0-9][a-z0-9._-]{0,63}$/;
const ISO = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{3}Z$/;

function invalid() { throw new Error('上游调用明细响应结构无效'); }
function isoOrNull(value) {
    if (value === null) return null;
    if (typeof value !== 'string' || !ISO.test(value) || !Number.isFinite(Date.parse(value))) invalid();
    return value;
}
function isoRequired(value) {
    if (typeof value !== 'string' || !ISO.test(value) || !Number.isFinite(Date.parse(value))) invalid();
    return value;
}
function optional(value, test) {
    return value === null ? null : (test(value) ? value : invalid());
}
const int = (min, max) => value => Number.isSafeInteger(value) && value >= min && value <= max;
const str = (pattern, max) => value => typeof value === 'string' && value.length <= max && (!pattern || pattern.test(value));

function adaptCall(row) {
    if (!row || typeof row !== 'object' || typeof row.callId !== 'string' || !UUID.test(row.callId)
        || typeof row.taskId !== 'string' || !UUID.test(row.taskId) || !CALL_STATUSES.has(row.status)
        || typeof row.providerName !== 'string' || !PROVIDER_NAME.test(row.providerName)) invalid();
    return {
        callId: row.callId,
        taskId: row.taskId,
        attemptNo: int(1, 1000000)(row.attemptNo) ? row.attemptNo : invalid(),
        providerName: row.providerName,
        providerJobId: optional(row.providerJobId, str(null, 256)),
        status: row.status,
        recoveryAttempts: int(0, 1000000)(row.recoveryAttempts) ? row.recoveryAttempts : invalid(),
        lastErrorCode: optional(row.lastErrorCode, str(ERROR_CODE, 64)),
        adapterType: optional(row.adapterType, str(ADAPTER_TYPE, 64)),
        adapterVersion: optional(row.adapterVersion, str(ADAPTER_VERSION, 64)),
        upstreamModelName: optional(row.upstreamModelName, str(null, 128)),
        operationProfile: optional(row.operationProfile, str(OPERATION_PROFILE, 64)),
        logicalModelId: optional(row.logicalModelId, str(MODEL_ID, 128)),
        bindingVersion: optional(row.bindingVersion, int(1, 2147483647)),
        credentialRefVersion: optional(row.credentialRefVersion, int(0, 2147483647)),
        providerConfigVersion: optional(row.providerConfigVersion, int(1, 2147483647)),
        leaseExpiresAt: isoOrNull(row.leaseExpiresAt),
        availableAt: isoRequired(row.availableAt),
        createdAt: isoRequired(row.createdAt),
        updatedAt: isoRequired(row.updatedAt),
    };
}

function adaptAdminProviderCalls(payload) {
    const { data, meta } = payload || {};
    if (payload?.ok !== true || payload.error !== null || !data || typeof data.taskId !== 'string' || !UUID.test(data.taskId)
        || !Array.isArray(data.items) || data.items.length > 50 || typeof data.truncated !== 'boolean'
        || (data.truncated && data.items.length === 0)
        || meta?.contractVersion !== CONTRACT_VERSION || meta.source !== 'api' || meta.mock !== false
        || meta.writesAvailable !== false || meta.timeZone !== 'UTC'
        || meta.capabilities?.providerCallsRead !== true || meta.capabilities?.taskActions !== false
        || typeof meta.requestId !== 'string' || !meta.requestId || payload.requestId !== meta.requestId) {
        invalid();
    }
    const items = data.items.map(adaptCall);
    if (items.some(item => item.taskId !== data.taskId)) invalid();
    return {
        source: 'api', mock: false, writesAvailable: false,
        taskId: data.taskId, items, truncated: data.truncated,
        asOf: isoRequired(meta.asOf), requestId: meta.requestId,
    };
}

async function loadAdminProviderCalls({ taskId, limit = 20, signal, fetcher = globalThis.fetch } = {}) {
    if (typeof taskId !== 'string' || !UUID.test(taskId)) throw new Error('上游调用明细缺少有效的任务标识');
    const params = new URLSearchParams({ taskId, limit: String(limit) });
    const response = await fetcher(`/api/admin/tasks/calls?${params}`, {
        method: 'GET', credentials: 'same-origin', cache: 'no-store', headers: { Accept: 'application/json' }, signal,
    });
    if (!response.ok) throw new Error(`上游调用明细读取失败（HTTP ${response.status}）`);
    return adaptAdminProviderCalls(await response.json());
}

// 调用级状态与任务级状态刻意分开：`unknown` 在这里的含义是"派发后未取得上游确认"，属冻结态，
// 不能被渲染成普通的"失败"，否则运营会误以为可以直接重试。
const callStatusLabels = {
    submitting: '提交中', unknown: '结果未知（已冻结）', accepted: '已受理',
    succeeded: '成功', failed: '失败', cancelled: '已取消',
};

module.exports = { adaptAdminProviderCalls, adaptCall, loadAdminProviderCalls, callStatusLabels };
