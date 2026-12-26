'use strict';

// 后台「风险与审计」只读 transport。
// 只接受服务端已投影的字段；任何越界或缺失都整包拒绝，不做"尽量渲染"。
// 契约能力位必须精确匹配：`changeSummaryValuesRead` 若被服务端说成 true，说明投影被放宽了，
// 这里直接拒绝而不是悄悄展示。

const CONTRACT_VERSION = 'admin_audit_read_v1';
const UUID = /^[0-9a-f]{8}-(?:[0-9a-f]{4}-){3}[0-9a-f]{12}$/;
const CURSOR = /^[A-Za-z0-9_-]{1,1024}$/;
const ISO = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{3}Z$/;
const KEY = /^[A-Za-z0-9_]{1,64}$/;
const ACTIONS = new Set(['create', 'update', 'enable', 'disable', 'credential_rotate', 'validate', 'bind', 'make_primary', 'delete_rejected']);
const RESOURCE_TYPES = new Set(['provider_instance', 'provider_model', 'logical_model', 'binding']);
const OUTCOMES = new Set(['succeeded', 'rejected']);
const MAX_KEYS = 32;

function invalid() { throw new Error('后台审计列表响应结构无效'); }
function isoRequired(value) {
    if (typeof value !== 'string' || !ISO.test(value) || !Number.isFinite(Date.parse(value))) invalid();
    return value;
}
function nullableVersion(value) {
    if (value === null) return null;
    if (!Number.isInteger(value) || value < 1 || value > 2147483647) invalid();
    return value;
}

function adaptItem(row) {
    if (!row || typeof row !== 'object' || typeof row.eventId !== 'string' || !UUID.test(row.eventId)
        || !RESOURCE_TYPES.has(row.resourceType) || typeof row.resourceId !== 'string' || !UUID.test(row.resourceId)
        || !ACTIONS.has(row.action) || !OUTCOMES.has(row.outcome)) invalid();

    let actor = null;
    if (row.actor !== null) {
        const raw = row.actor;
        if (!raw || typeof raw !== 'object' || typeof raw.userId !== 'string' || !UUID.test(raw.userId)
            || typeof raw.emailMasked !== 'string' || raw.emailMasked.length > 260 || !raw.emailMasked.includes('***@')) invalid();
        actor = { userId: raw.userId, emailMasked: raw.emailMasked };
    }

    const reasonCode = row.reasonCode === null ? null
        : (typeof row.reasonCode === 'string' && KEY.test(row.reasonCode) ? row.reasonCode : invalid());
    const requestId = row.requestId === null ? null
        : (typeof row.requestId === 'string' && /^[A-Za-z0-9._:-]{1,64}$/.test(row.requestId) ? row.requestId : invalid());

    if (!Array.isArray(row.changeSummaryKeys) || row.changeSummaryKeys.length > MAX_KEYS
        || row.changeSummaryKeys.some(key => typeof key !== 'string' || !KEY.test(key))) invalid();

    return {
        eventId: row.eventId,
        actor,
        resourceType: row.resourceType,
        resourceId: row.resourceId,
        action: row.action,
        configVersionBefore: nullableVersion(row.configVersionBefore),
        configVersionAfter: nullableVersion(row.configVersionAfter),
        outcome: row.outcome,
        reasonCode,
        requestId,
        changeSummaryKeys: [...row.changeSummaryKeys],
        createdAt: isoRequired(row.createdAt),
    };
}

function adaptAdminAudit(payload) {
    const { data, meta } = payload || {};
    if (payload?.ok !== true || payload.error !== null || !data || !Array.isArray(data.items) || data.items.length > 50
        || !(data.nextCursor === null || (typeof data.nextCursor === 'string' && CURSOR.test(data.nextCursor)))
        || (data.nextCursor !== null && data.items.length === 0)
        || meta?.contractVersion !== CONTRACT_VERSION || meta.source !== 'api' || meta.mock !== false
        || meta.writesAvailable !== false || meta.timeZone !== 'UTC'
        || meta.capabilities?.auditRead !== true || meta.capabilities?.changeSummaryValuesRead !== false
        || meta.capabilities?.auditActions !== false
        || typeof meta.requestId !== 'string' || !meta.requestId || payload.requestId !== meta.requestId) {
        invalid();
    }
    const asOf = isoRequired(meta.asOf);
    const items = data.items.map(adaptItem);
    return { source: 'api', mock: false, writesAvailable: false, items, nextCursor: data.nextCursor, asOf, requestId: meta.requestId };
}

async function loadAdminAudit({ action = 'all', resourceType = 'all', outcome = 'all', limit = 20, cursor = null, signal, fetcher = globalThis.fetch } = {}) {
    const params = new URLSearchParams({ action, resourceType, outcome, limit: String(limit) });
    if (cursor !== null) params.set('cursor', cursor);
    const response = await fetcher(`/api/admin/audit?${params}`, {
        method: 'GET', credentials: 'same-origin', cache: 'no-store', headers: { Accept: 'application/json' }, signal,
    });
    if (!response.ok) throw new Error(`审计列表读取失败（HTTP ${response.status}）`);
    return adaptAdminAudit(await response.json());
}

const actionLabels = {
    create: '创建', update: '更新', enable: '启用', disable: '停用', credential_rotate: '轮换凭据',
    validate: '校验', bind: '绑定', make_primary: '设为主路由', delete_rejected: '拒绝删除',
};
const resourceTypeLabels = {
    provider_instance: 'Provider 实例', provider_model: '上游模型', logical_model: '逻辑模型', binding: '路由绑定',
};
const outcomeLabels = { succeeded: '成功', rejected: '被拒绝' };

module.exports = {
    adaptAdminAudit, adaptItem, loadAdminAudit, actionLabels, resourceTypeLabels, outcomeLabels,
};
