'use strict';

const crypto = require('node:crypto');
const { sql } = require('drizzle-orm');
const { getDatabase } = require('./db');

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;
const IDEMPOTENCY_KEY = /^[A-Za-z0-9_-]{22,128}$/;

class AdminModelToggleError extends Error {
    constructor(code, status = 400) { super(code); this.code = code; this.status = status; }
}

function invalid() { throw new AdminModelToggleError('INVALID_ADMIN_MODEL_TOGGLE', 400); }

// drizzle 的 db.execute() 会把驱动异常包装成 DrizzleQueryError：顶层没有 code，
// message 变成 "Failed query: ... params: ..."，真实 SQLSTATE 与业务消息只在 cause 链上。
// 因此按 cause 链逐层取 code/message，且不把任何一层原文回传调用方。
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
function hasCode(entries, code) { return entries.some(entry => entry.code === code); }

function parseToggleBody(body) {
    if (!body || typeof body !== 'object' || Array.isArray(body)) invalid();
    const allowed = new Set(['modelPk', 'enabled', 'expectedVersion', 'reason']);
    if (Object.keys(body).some(key => !allowed.has(key)) || !UUID.test(body.modelPk || '')
        || typeof body.enabled !== 'boolean' || !Number.isSafeInteger(body.expectedVersion) || body.expectedVersion < 1
        || typeof body.reason !== 'string') invalid();
    const reason = body.reason.normalize('NFC').trim();
    if (!reason || [...reason].length > 500 || Buffer.byteLength(reason, 'utf8') > 2000) invalid();
    return Object.freeze({ modelPk: body.modelPk.toLowerCase(), enabled: body.enabled, expectedVersion: body.expectedVersion, reason });
}

function createAdminModelToggle({ database = getDatabase } = {}) {
    return Object.freeze({
        async preview(modelPk) {
            if (typeof modelPk !== 'string' || !UUID.test(modelPk)) invalid();
            const db = typeof database === 'function' ? database() : database;
            // 预览走固定 SECURITY DEFINER 投影函数：Web 角色不需要 SELECT provider_* 与绑定表，
            // 且主路由判定与 admin_model_toggle 内部一致，避免预览放行、提交换拒。
            let row;
            try {
                const result = await db.execute(sql`SELECT public.admin_model_toggle_preview(${modelPk}::uuid) AS result`);
                row = result.rows[0]?.result;
            } catch (error) {
                const entries = errorChain(error);
                if (hasMessage(entries, 'ADMIN_MODEL_NOT_FOUND')) throw new AdminModelToggleError('ADMIN_MODEL_NOT_FOUND', 404);
                if (hasMessage(entries, 'ADMIN_MODEL_TOGGLE_INVALID')) throw new AdminModelToggleError('INVALID_ADMIN_MODEL_TOGGLE', 400);
                throw new AdminModelToggleError('ADMIN_MODEL_TOGGLE_UNAVAILABLE', 503);
            }
            if (!row || typeof row !== 'object' || typeof row.logicalModelId !== 'string' || !row.logicalModelId
                || typeof row.displayName !== 'string' || !row.displayName.trim()
                || typeof row.enabled !== 'boolean' || !Number.isSafeInteger(Number(row.catalogVersion))
                || Number(row.catalogVersion) < 1 || !Number.isSafeInteger(Number(row.availabilityVersion))
                || Number(row.availabilityVersion) < 1 || typeof row.routeAvailable !== 'boolean') {
                throw new AdminModelToggleError('ADMIN_MODEL_TOGGLE_UNAVAILABLE', 503);
            }
            return Object.freeze({
                modelPk: row.modelPk,
                logicalModelId: row.logicalModelId,
                displayName: row.displayName,
                enabled: row.enabled,
                catalogVersion: Number(row.catalogVersion),
                availabilityVersion: Number(row.availabilityVersion),
                nextEnabled: !row.enabled,
                routeAvailable: row.routeAvailable,
                effect: row.enabled ? 'stops_new_catalog_visibility' : 'adds_to_catalog_if_route_valid',
                existingTaskSnapshotsChanged: false,
                canEnable: row.enabled || row.routeAvailable,
            });
        },
        async execute({ actorId, requestId, idempotencyKey, body }) {
            if (!UUID.test(actorId || '') || typeof requestId !== 'string' || !requestId || requestId.length > 128
                || !IDEMPOTENCY_KEY.test(idempotencyKey || '')) invalid();
            const input = parseToggleBody(body);
            const canonical = JSON.stringify({ actorId: actorId.toLowerCase(), operation: 'logical_model.toggle', ...input });
            const requestHash = crypto.createHash('sha256').update(canonical, 'utf8').digest('hex');
            const db = typeof database === 'function' ? database() : database;
            try {
                const result = await db.execute(sql`SELECT public.admin_model_toggle(
                    ${actorId}::uuid, ${input.modelPk}::uuid, ${input.enabled}::boolean,
                    ${input.expectedVersion}::integer, ${input.reason}::text,
                    ${idempotencyKey}::text, ${requestHash}::text, ${requestId}::text) AS result`);
                const value = result.rows[0]?.result;
                if (!value || value.modelId !== input.modelPk || value.enabled !== input.enabled
                    || !Number.isSafeInteger(Number(value.catalogVersion)) || !Number.isSafeInteger(Number(value.availabilityVersion))
                    || typeof value.auditEventId !== 'string') {
                    throw new Error('ADMIN_MODEL_TOGGLE_RESULT_INVALID');
                }
                return Object.freeze({ ...value, replayed: value.requestId !== requestId });
            } catch (error) {
                const entries = errorChain(error);
                if (hasMessage(entries, 'ADMIN_MODEL_NOT_FOUND')) throw new AdminModelToggleError('ADMIN_MODEL_NOT_FOUND', 404);
                if (hasMessage(entries, 'ADMIN_MODEL_VERSION_CONFLICT') || hasCode(entries, '40001')) throw new AdminModelToggleError('ADMIN_MODEL_VERSION_CONFLICT', 409);
                if (hasMessage(entries, 'ADMIN_MODEL_TOGGLE_IDEMPOTENCY_CONFLICT') || hasCode(entries, '23505')) throw new AdminModelToggleError('IDEMPOTENCY_KEY_REUSED', 409);
                if (hasMessage(entries, 'ADMIN_MODEL_TOGGLE_NO_CHANGE')) throw new AdminModelToggleError('ADMIN_MODEL_STATE_UNCHANGED', 409);
                if (hasMessage(entries, 'ADMIN_MODEL_PRIMARY_ROUTE_UNAVAILABLE') || hasCode(entries, '23514')) throw new AdminModelToggleError('ADMIN_MODEL_PRIMARY_ROUTE_REQUIRED', 409);
                if (hasMessage(entries, 'ADMIN_MODEL_TOGGLE_INVALID') || hasCode(entries, '22023')) throw new AdminModelToggleError('INVALID_ADMIN_MODEL_TOGGLE', 400);
                // 42501 在这里只会来自数据库侧权限或 owner 未准备，属服务端配置问题，不下发具体原因。
                throw new AdminModelToggleError('ADMIN_MODEL_TOGGLE_UNAVAILABLE', 503);
            }
        },
    });
}

module.exports = { AdminModelToggleError, createAdminModelToggle, parseToggleBody };
