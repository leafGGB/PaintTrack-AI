'use strict';

// 后台「风险与审计」只读投影读取层。
//
// 权限前提（已实测）：runtime 角色对 `provider_config_audit_events` 的 SELECT 与 INSERT
// 都是 false，因此**必须**经 0040 的 SECURITY DEFINER 函数 `admin_audit_events_read`
// 读取，不能在本层直接查表、也不能顺手 join。这一层只负责参数白名单、游标指纹、
// 逐字段 DTO 校验与信封组装；SQL 过滤与掩码都在函数里做。
//
// 字段边界：`change_summary` 的值可能含配置片段，函数只回**顶层键名**（≤32 个，按字典序），
// 这里也只接受键名数组。actor 邮箱在 SQL 内掩码，明文永不进入本进程。

const { sql } = require('drizzle-orm');
const { getDatabase } = require('./db');

const CONTRACT_VERSION = 'admin_audit_read_v1';
const UUID = /^[0-9a-f]{8}-(?:[0-9a-f]{4}-){3}[0-9a-f]{12}$/;
const CURSOR_TIME = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{6}Z$/;
const ACTIONS = new Set(['create', 'update', 'enable', 'disable', 'credential_rotate', 'validate', 'bind', 'make_primary', 'delete_rejected']);
const RESOURCE_TYPES = new Set(['provider_instance', 'provider_model', 'logical_model', 'binding']);
const OUTCOMES = new Set(['succeeded', 'rejected']);
const MAX_KEYS = 32;
const KEY_PATTERN = /^[A-Za-z0-9_]{1,64}$/;
const MAX_LIMIT = 50;

class AuditQueryError extends Error {
    constructor() {
        super('INVALID_ADMIN_AUDIT_QUERY');
        this.name = 'AuditQueryError';
        // 稳定错误码必须挂在实例上；HTTP 层直接用它构造响应。
        this.code = 'INVALID_ADMIN_AUDIT_QUERY';
    }
}
function invalidData() { throw new Error('ADMIN_AUDIT_DATA_INVALID'); }
function matches(value, pattern) { return typeof value === 'string' && pattern.test(value); }

function encodeCursor(fingerprint, cursorTime, id) {
    return Buffer.from(JSON.stringify({ v: 1, f: fingerprint, t: cursorTime, i: id })).toString('base64url');
}

function parseQuery(params) {
    if (!(params instanceof URLSearchParams)) throw new AuditQueryError();
    const allowed = new Set(['action', 'resourceType', 'outcome', 'limit', 'cursor']);
    for (const key of params.keys()) {
        if (!allowed.has(key) || params.getAll(key).length !== 1) throw new AuditQueryError();
    }
    const action = params.get('action') ?? 'all';
    const resourceType = params.get('resourceType') ?? 'all';
    const outcome = params.get('outcome') ?? 'all';
    const limit = params.get('limit') ?? '20';
    if ((action !== 'all' && !ACTIONS.has(action))
        || (resourceType !== 'all' && !RESOURCE_TYPES.has(resourceType))
        || (outcome !== 'all' && !OUTCOMES.has(outcome))
        || !/^(?:[1-9]|[1-4][0-9]|50)$/.test(limit)) throw new AuditQueryError();

    const fingerprint = [action, resourceType, outcome].join('|');
    const encoded = params.get('cursor');
    let cursor = null;
    if (encoded !== null) {
        if (encoded.length > 512 || !/^[A-Za-z0-9_-]+$/.test(encoded)) throw new AuditQueryError();
        let parsed;
        try {
            parsed = JSON.parse(Buffer.from(encoded, 'base64url').toString('utf8'));
        } catch {
            throw new AuditQueryError();
        }
        // 游标不带签名：只要结构合法且与当前筛选条件绑定即可，重编码等价即接受。
        if (parsed?.v !== 1 || parsed.f !== fingerprint || !matches(parsed.t, CURSOR_TIME) || !matches(parsed.i, UUID)
            || encoded !== encodeCursor(fingerprint, parsed.t, parsed.i)) {
            throw new AuditQueryError();
        }
        cursor = { cursorTime: parsed.t, id: parsed.i };
    }
    return {
        action: action === 'all' ? null : action,
        resourceType: resourceType === 'all' ? null : resourceType,
        outcome: outcome === 'all' ? null : outcome,
        limit: Number(limit),
        cursor,
        fingerprint,
    };
}

function iso(value, nullable = true) {
    if (value === null || value === undefined) {
        if (nullable) return null;
        invalidData();
    }
    const date = value instanceof Date ? value : new Date(value);
    if (!Number.isFinite(date.getTime())) invalidData();
    return date.toISOString();
}
function nullableString(value, pattern, max) {
    if (value === null || value === undefined) return null;
    if (typeof value !== 'string' || (pattern && !pattern.test(value)) || (max && value.length > max)) invalidData();
    return value;
}
function nullableVersion(value) {
    if (value === null || value === undefined) return null;
    // 版本号是正数（1 起）；0 或负数说明行已损坏，不能当作"无版本"渲染。
    if (!Number.isInteger(value) || value < 1 || value > 2147483647) invalidData();
    return value;
}

function projectRow(row) {
    if (!row || !matches(row.id, UUID) || !matches(row.resource_id, UUID)
        || !RESOURCE_TYPES.has(row.resource_type) || !ACTIONS.has(row.action) || !OUTCOMES.has(row.outcome)
        || !matches(row.cursor_time, CURSOR_TIME)) {
        invalidData();
    }
    const reasonCode = nullableString(row.reason_code, KEY_PATTERN, 64);
    const requestId = nullableString(row.request_id, /^[A-Za-z0-9._:-]{1,64}$/, 64);

    let actor = null;
    if (row.actor_user_id !== null && row.actor_user_id !== undefined) {
        if (!matches(row.actor_user_id, UUID)) invalidData();
        if (typeof row.actor_email_masked !== 'string' || row.actor_email_masked.length > 260
            || !row.actor_email_masked.includes('***@')) invalidData();
        actor = { userId: row.actor_user_id, emailMasked: row.actor_email_masked };
    } else if (row.actor_email_masked !== null && row.actor_email_masked !== undefined) {
        // actor 为空却带回邮箱，说明掩码列与 id 列的取舍不一致。
        invalidData();
    }

    const keys = row.change_summary_keys === null || row.change_summary_keys === undefined ? [] : row.change_summary_keys;
    if (!Array.isArray(keys) || keys.length > MAX_KEYS
        || keys.some(key => typeof key !== 'string' || !KEY_PATTERN.test(key))) {
        invalidData();
    }

    return {
        eventId: row.id,
        actor,
        resourceType: row.resource_type,
        resourceId: row.resource_id,
        action: row.action,
        configVersionBefore: nullableVersion(row.config_version_before),
        configVersionAfter: nullableVersion(row.config_version_after),
        outcome: row.outcome,
        reasonCode,
        requestId,
        changeSummaryKeys: keys,
        createdAt: iso(row.created_at, false),
    };
}

function auditPageEnvelope(page, requestId, asOf) {
    if (!Array.isArray(page.items) || (page.nextCursor !== null && typeof page.nextCursor !== 'string')) invalidData();
    return {
        ok: true,
        data: { items: page.items, nextCursor: page.nextCursor },
        error: null,
        meta: {
            source: 'api', mock: false, writesAvailable: false, contractVersion: CONTRACT_VERSION,
            requestId, timeZone: 'UTC', asOf,
            orderBy: ['createdAt:desc', 'id:desc'],
            capabilities: { auditRead: true, changeSummaryValuesRead: false, auditActions: false },
            fieldBoundary: {
                changeSummary: 'keysOnly',
                changeSummaryKeysMax: MAX_KEYS,
                actorEmailMasked: true,
                excluded: ['changeSummaryValues', 'actorEmail'],
            },
        },
    };
}

function createAdminAuditProjectionRead({ database = getDatabase } = {}) {
    return Object.freeze({
        async read(params) {
            const query = parseQuery(params);
            const db = typeof database === 'function' ? database() : database;
            const rows = await db.transaction(async tx => {
                await tx.execute(sql`SET LOCAL statement_timeout = '5s'`);
                const result = await tx.execute(sql`
                    SELECT a.id, a.actor_user_id, a.actor_email_masked, a.resource_type, a.resource_id,
                        a.action, a.config_version_before, a.config_version_after, a.outcome, a.reason_code,
                        a.request_id, a.change_summary_keys, a.created_at, a.cursor_time
                    FROM public.admin_audit_events_read(
                        ${query.action}::text,
                        ${query.resourceType}::text,
                        ${query.outcome}::text,
                        ${query.cursor?.cursorTime ?? null}::timestamptz,
                        ${query.cursor?.id ?? null}::uuid,
                        ${query.limit + 1}::integer
                    ) AS a
                `);
                return Array.isArray(result?.rows) ? result.rows : [];
            }, { isolationLevel: 'repeatable read', accessMode: 'read only' });

            const hasMore = rows.length > query.limit;
            const page = hasMore ? rows.slice(0, query.limit) : rows;
            const items = page.map(projectRow);
            const last = page.at(-1);
            const nextCursor = hasMore && last ? encodeCursor(query.fingerprint, last.cursor_time, last.id) : null;
            return auditPageEnvelope({ items, nextCursor }, null, new Date().toISOString());
        },
    });
}

module.exports = {
    MAX_KEYS, MAX_LIMIT, AuditQueryError, parseQuery, projectRow, auditPageEnvelope, createAdminAuditProjectionRead,
};
