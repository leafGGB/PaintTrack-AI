'use strict';

const crypto = require('node:crypto');
const { sql } = require('drizzle-orm');
const { getDatabase } = require('./db');

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;
const KEY = /^[A-Za-z0-9._:-]{16,128}$/;
const REQUEST_ID = /^[A-Za-z0-9._:-]{1,128}$/;
const CURSOR_TIME = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{6}Z$/;
const OUTCOMES = new Set(['still_unknown', 'task_action_conflict']);
const DATABASE_OUTCOMES = new Set([...OUTCOMES, 'idempotency_key_conflict']);
const STATUSES = new Set(['unknown', 'missing', 'queued', 'running', 'succeeded', 'failed', 'cancelled']);

class AdminTaskReviewError extends Error {
    constructor(code, status = 400) { super(code); this.code = code; this.status = status; }
}
function invalid() { throw new AdminTaskReviewError('INVALID_ADMIN_TASK_REVIEW', 400); }
function errorChain(error) {
    const entries = [];
    const seen = new Set();
    for (let value = error; value && typeof value === 'object' && !seen.has(value) && entries.length < 6; value = value.cause) {
        seen.add(value);
        entries.push({ code: typeof value.code === 'string' ? value.code : null, message: String(value.message || '') });
    }
    return entries;
}
function hasMessage(entries, fragment) { return entries.some(entry => entry.message.includes(fragment)); }
function projectEvent(row) {
    if (!row || !UUID.test(row.id || '') || !OUTCOMES.has(row.outcome) || typeof row.reason !== 'string'
        || row.reason.length > 1000 || !(row.evidence_ref === null || (typeof row.evidence_ref === 'string' && row.evidence_ref.length <= 256))
        || !STATUSES.has(row.before_status) || !STATUSES.has(row.after_status)
        || typeof row.cursor_time !== 'string' || !CURSOR_TIME.test(row.cursor_time)) throw new AdminTaskReviewError('ADMIN_TASK_AUDIT_UNAVAILABLE', 503);
    return { id: row.id, outcome: row.outcome, reason: row.reason, evidenceRef: row.evidence_ref,
        beforeStatus: row.before_status, afterStatus: row.after_status,
        createdAt: new Date(row.created_at).toISOString(), cursorTime: row.cursor_time };
}
function createAdminTaskReview({ database = getDatabase } = {}) {
    const dbValue = () => typeof database === 'function' ? database() : database;
    return Object.freeze({
        async execute({ actorId, requestId, idempotencyKey, body }) {
            if (!UUID.test(actorId || '') || !REQUEST_ID.test(requestId || '') || !KEY.test(idempotencyKey || '')
                || !body || typeof body !== 'object' || Array.isArray(body)
                || Object.keys(body).some(key => !['taskId', 'reason', 'evidenceRef'].includes(key))
                || !UUID.test(body.taskId || '') || typeof body.reason !== 'string'
                || (body.evidenceRef !== undefined && body.evidenceRef !== null && typeof body.evidenceRef !== 'string')) invalid();
            const reason = body.reason.normalize('NFC').trim();
            const evidenceRef = body.evidenceRef == null ? null : body.evidenceRef.normalize('NFC').trim() || null;
            if (!reason || [...reason].length > 1000 || Buffer.byteLength(reason, 'utf8') > 4000
                || (evidenceRef !== null && ([...evidenceRef].length > 256 || /[\u0000-\u001f\u007f]/.test(evidenceRef)))) invalid();
            const taskId = body.taskId.toLowerCase();
            const requestHash = crypto.createHash('sha256').update(JSON.stringify({ actorId: actorId.toLowerCase(), action: 'review_note', taskId, reason, evidenceRef }), 'utf8').digest('hex');
            try {
                const result = await dbValue().execute(sql`SELECT * FROM public.admin_task_review_note(
                    ${actorId}::uuid, ${taskId}::uuid, ${idempotencyKey}::text, ${requestHash}::text,
                    ${reason}::text, ${evidenceRef}::text, ${requestId}::text)`);
                const row = result.rows[0];
                if (!row || !DATABASE_OUTCOMES.has(row.outcome) || typeof row.conflict !== 'boolean') {
                    throw new AdminTaskReviewError('ADMIN_TASK_REVIEW_UNAVAILABLE', 503);
                }
                if (row.outcome === 'idempotency_key_conflict') {
                    throw new AdminTaskReviewError('IDEMPOTENCY_KEY_REUSED', 409);
                }
                if (!OUTCOMES.has(row.outcome) || !STATUSES.has(row.task_status) || !UUID.test(row.event_id || '')
                    || !Number.isFinite(new Date(row.created_at).getTime()) || typeof row.replayed !== 'boolean') {
                    throw new AdminTaskReviewError('ADMIN_TASK_REVIEW_UNAVAILABLE', 503);
                }
                return { outcome: row.outcome, eventId: row.event_id, taskStatus: row.task_status,
                    createdAt: new Date(row.created_at).toISOString(), replayed: row.replayed,
                    conflict: row.outcome === 'task_action_conflict' };
            } catch (error) {
                if (error instanceof AdminTaskReviewError) throw error;
                const entries = errorChain(error);
                if (hasMessage(entries, 'ADMIN_TASK_REVIEW_INVALID')) invalid();
                if (hasMessage(entries, 'ADMIN_TASK_REVIEW_UNAVAILABLE')) throw new AdminTaskReviewError('ADMIN_TASK_REVIEW_UNAVAILABLE', 503);
                throw new AdminTaskReviewError('ADMIN_TASK_REVIEW_UNAVAILABLE', 503);
            }
        },
        async read({ taskId, cursorTime = null, cursorId = null, limit = 20 }) {
            if (!UUID.test(taskId || '') || !Number.isInteger(limit) || limit < 1 || limit > 20
                || ((cursorTime === null) !== (cursorId === null))
                || (cursorTime !== null && (!CURSOR_TIME.test(cursorTime) || !UUID.test(cursorId || '')))) invalid();
            const normalizedTaskId = taskId.toLowerCase();
            try {
                const result = await dbValue().execute(sql`SELECT * FROM public.admin_task_action_events_read(
                    ${normalizedTaskId}::uuid, ${cursorTime}::timestamptz, ${cursorId}::uuid, ${limit + 1}::integer)`);
                const rows = Array.isArray(result.rows) ? result.rows : [];
                const truncated = rows.length > limit;
                const items = rows.slice(0, limit).map(projectEvent);
                const last = items.at(-1);
                return { taskId: normalizedTaskId, items, nextCursor: truncated && last ? { time: last.cursorTime, id: last.id } : null,
                    asOf: new Date().toISOString() };
            } catch (error) {
                if (error instanceof AdminTaskReviewError) throw error;
                throw new AdminTaskReviewError('ADMIN_TASK_AUDIT_UNAVAILABLE', 503);
            }
        },
    });
}

module.exports = { AdminTaskReviewError, createAdminTaskReview, projectEvent };
