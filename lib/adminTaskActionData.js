'use strict';

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;
const ISO = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{3}Z$/;
const CURSOR = /^[A-Za-z0-9_-]{1,512}$/;
const OUTCOMES = new Set(['still_unknown', 'task_action_conflict']);
const STATUSES = new Set(['unknown', 'missing', 'queued', 'running', 'succeeded', 'failed', 'cancelled']);
const KEY = /^[A-Za-z0-9._:-]{16,128}$/;
function invalid() { throw new Error('任务核查记录响应结构无效'); }
function encodeBase64Url(value) {
    const bytes = new TextEncoder().encode(value);
    let binary = '';
    for (const byte of bytes) binary += String.fromCharCode(byte);
    const encoded = typeof btoa === 'function' ? btoa(binary) : Buffer.from(bytes).toString('base64');
    return encoded.replace(/=/g, '').replace(/\+/g, '-').replace(/\//g, '_');
}
function decodeBase64Url(value) {
    const base64 = value.replace(/-/g, '+').replace(/_/g, '/') + '='.repeat((4 - value.length % 4) % 4);
    if (typeof atob === 'function') {
        const binary = atob(base64);
        return new TextDecoder('utf-8', { fatal: true }).decode(Uint8Array.from(binary, char => char.charCodeAt(0)));
    }
    return Buffer.from(base64, 'base64').toString('utf8');
}
function encodeCursor(taskId, time, id) { return encodeBase64Url(JSON.stringify({ v: 1, taskId, t: time, i: id })); }
function adaptEvent(row) {
    if (!row || typeof row !== 'object' || !UUID.test(row.id || '') || !OUTCOMES.has(row.outcome)
        || typeof row.reason !== 'string' || row.reason.length < 1 || row.reason.length > 1000
        || !(row.evidenceRef === null || (typeof row.evidenceRef === 'string' && row.evidenceRef.length <= 256))
        || !STATUSES.has(row.beforeStatus) || !STATUSES.has(row.afterStatus)
        || typeof row.createdAt !== 'string' || !ISO.test(row.createdAt) || !Number.isFinite(Date.parse(row.createdAt))) invalid();
    if (row.outcome === 'still_unknown' && (row.beforeStatus !== 'unknown' || row.afterStatus !== 'unknown')) invalid();
    if (row.outcome === 'task_action_conflict' && row.beforeStatus !== row.afterStatus) invalid();
    return { id: row.id, outcome: row.outcome, reason: row.reason, evidenceRef: row.evidenceRef,
        beforeStatus: row.beforeStatus, afterStatus: row.afterStatus, createdAt: row.createdAt };
}
function adaptAudit(payload, taskId) {
    const { data, meta } = payload || {};
    if (payload?.ok !== true || payload.error !== null || !data || data.taskId !== taskId
        || !Array.isArray(data.items) || data.items.length > 20
        || !(data.nextCursor === null || (typeof data.nextCursor === 'string' && CURSOR.test(data.nextCursor)))
        || meta?.contractVersion !== 'admin_task_action_events_read_v1' || meta.source !== 'api' || meta.mock !== false
        || meta.writesAvailable !== false || meta.timeZone !== 'UTC' || meta.capabilities?.taskActionEventsRead !== true
        || meta.capabilities?.taskActions !== false || typeof meta.requestId !== 'string' || payload.requestId !== meta.requestId
        || typeof meta.asOf !== 'string' || !ISO.test(meta.asOf)) invalid();
    return { taskId, items: data.items.map(adaptEvent), nextCursor: data.nextCursor, asOf: meta.asOf, requestId: meta.requestId };
}
async function loadAdminTaskAudit({ taskId, cursor = null, limit = 20, signal, fetcher = globalThis.fetch } = {}) {
    if (!UUID.test(taskId || '') || !Number.isInteger(limit) || limit < 1 || limit > 20
        || !(cursor === null || (typeof cursor === 'string' && CURSOR.test(cursor)))) invalid();
    if (cursor !== null) {
        let decoded;
        try { decoded = JSON.parse(decodeBase64Url(cursor)); } catch { invalid(); }
        if (!decoded || Object.keys(decoded).sort().join(',') !== 'i,t,taskId,v' || decoded.v !== 1
            || decoded.taskId !== taskId || typeof decoded.t !== 'string' || typeof decoded.i !== 'string'
            || encodeCursor(taskId, decoded.t, decoded.i) !== cursor) invalid();
    }
    const params = new URLSearchParams({ taskId, limit: String(limit) });
    if (cursor !== null) params.set('cursor', cursor);
    const response = await fetcher(`/api/admin/tasks/audit?${params}`, {
        method: 'GET', credentials: 'same-origin', cache: 'no-store', headers: { Accept: 'application/json' }, signal,
    });
    if (!response.ok) throw new Error(`核查记录读取失败（HTTP ${response.status}）`);
    return adaptAudit(await response.json(), taskId);
}
async function submitAdminTaskReview({ taskId, reason, evidenceRef = null, idempotencyKey, signal, fetcher = globalThis.fetch } = {}) {
    if (!UUID.test(taskId || '') || typeof reason !== 'string' || !reason.trim() || reason.trim().length > 1000
        || !(evidenceRef === null || (typeof evidenceRef === 'string' && evidenceRef.length <= 256)) || !KEY.test(idempotencyKey || '')) invalid();
    const response = await fetcher('/api/admin/tasks/review', {
        method: 'POST', credentials: 'same-origin', cache: 'no-store', signal,
        headers: { Accept: 'application/json', 'Content-Type': 'application/json', 'Idempotency-Key': idempotencyKey },
        body: JSON.stringify({ taskId, reason: reason.trim(), evidenceRef }),
    });
    const payload = await response.json();
    if (!response.ok) throw new Error(payload?.error?.code || payload?.code || `核查备注提交失败（HTTP ${response.status}）`);
    const data = payload?.data;
    if (payload?.ok !== true || !data || !OUTCOMES.has(data.outcome) || !STATUSES.has(data.taskStatus)
        || !UUID.test(data.eventId || '') || typeof data.replayed !== 'boolean' || typeof data.conflict !== 'boolean'
        || typeof data.createdAt !== 'string' || !ISO.test(data.createdAt)) invalid();
    return data;
}
module.exports = { adaptAudit, adaptEvent, encodeCursor, loadAdminTaskAudit, submitAdminTaskReview };
