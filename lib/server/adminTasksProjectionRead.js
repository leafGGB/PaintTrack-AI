'use strict';

// 后台「任务运营」只读投影。
//
// 权限前提（已核对，不需新增迁移）：runtime 角色已有 `GRANT SELECT ON generation_tasks`
// 与 `GRANT SELECT ON users` 表级权限，`logical_models` 也有列级 SELECT。
// 因此本模块**不新增任何授权**，也不需要 SECURITY DEFINER 函数。
//
// 关键边界：runtime **没有** `provider_calls` 的 SELECT（只有 Worker 有）。
// 所以这里刻意不 join provider_calls。上游调用明细由另一条受限投影提供
// （0041 `admin_provider_calls_read` + `/api/admin/tasks/calls`，按 task_id 懒加载）。
// 本信封的 `meta.capabilities.providerCallsRead=false` 表示"**这份列表响应**不含调用明细"，
// 不代表该能力不存在——明细端点自己的信封里该位是 true。两个位分属两个契约，不要合并。
//
// 字段最小化：payload（含用户 prompt）与 idempotency_key / request_fingerprint /
// lease_token / route_snapshot 全文一律不返回；last_error 截断到 200 字符并标记是否截断；
// owner 邮箱在 SQL 内掩码，明文不进入进程外。

const { sql } = require('drizzle-orm');
const { getDatabase } = require('./db');

const CONTRACT_VERSION = 'admin_tasks_read_v1';
// §4.3.10 的冻结态判定：`generation_tasks.last_error` 存的是固定错误码，
// 但历史上出现过 `CODE: 细节` / `CODE 细节` 的写法，所以用**正则**（下划线在 LIKE 里是通配符，
// 用 LIKE 'PROVIDER_SUBMISSION_UNKNOWN%' 会漏/误配）匹配"码本身或其后紧跟分隔符"。
// 客户端 `lib/adminTasksReview.js` 的 `isFrozenOutcomeCode` 必须与这条保持同一口径。
const FROZEN_OUTCOME_CODE = 'PROVIDER_SUBMISSION_UNKNOWN';
// Match the client classifier: permit leading whitespace, then require the exact code followed
// by end-of-string, colon, or whitespace. A next token without a separator must not match.
const FROZEN_OUTCOME_SQL = `^[[:space:]]*${FROZEN_OUTCOME_CODE}([[:space:]:]|$)`;
const REVIEW_FILTERS = Object.freeze(['frozen']);
const UUID = /^[0-9a-f]{8}-(?:[0-9a-f]{4}-){3}[0-9a-f]{12}$/;
const STATUSES = new Set(['queued', 'running', 'succeeded', 'failed', 'cancelled']);
const MEDIA_TYPES = new Set(['image', 'video']);
const TASK_TYPE_PATTERN = /^[a-z][a-z0-9._-]{2,63}$/;
const MODEL_ID_PATTERN = /^[a-z0-9][a-z0-9._-]{1,127}$/;
const CURSOR_TIME = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{6}Z$/;
const EMAIL = /^[^\s@]{1,64}@[^\s@]{1,186}\.[A-Za-z]{2,}$/;
const MAX_ERROR_CHARS = 200;
const TASK_TYPE_BY_MEDIA = { image: 'image.generate', video: 'video.generate' };

class TasksQueryError extends Error {
    constructor() {
        super('INVALID_ADMIN_TASK_QUERY');
        this.name = 'TasksQueryError';
        // 稳定错误码必须挂在实例上：HTTP 层直接用它构造响应，缺了会让错误信封构造失败。
        this.code = 'INVALID_ADMIN_TASK_QUERY';
    }
}
function invalidData() { throw new Error('ADMIN_TASKS_DATA_INVALID'); }
function matches(value, pattern) { return typeof value === 'string' && pattern.test(value); }

function encodeCursor(fingerprint, cursorTime, id) {
    return Buffer.from(JSON.stringify({ v: 1, f: fingerprint, t: cursorTime, i: id })).toString('base64url');
}

function parseQuery(params) {
    if (!(params instanceof URLSearchParams)) throw new TasksQueryError();
    const allowed = new Set(['status', 'taskType', 'ownerEmail', 'limit', 'cursor', 'review']);
    for (const key of params.keys()) {
        if (!allowed.has(key) || params.getAll(key).length !== 1) throw new TasksQueryError();
    }
    const status = params.get('status') ?? 'all';
    const media = params.get('taskType') ?? 'all';
    const ownerEmail = params.get('ownerEmail');
    const limit = params.get('limit') ?? '20';
    if ((status !== 'all' && !STATUSES.has(status)) || (media !== 'all' && !MEDIA_TYPES.has(media))
        || !/^(?:[1-9]|[1-4][0-9]|50)$/.test(limit)) throw new TasksQueryError();
    if (ownerEmail !== null && (!matches(ownerEmail, EMAIL) || ownerEmail.length > 254)) throw new TasksQueryError();
    // 只接受 `frozen`（缺省 = 不限定）。刻意不支持 `review=all`：多一个合法值就多一套
    // "空字符串算不算"的歧义，客户端不传即可表达"全部"。
    const review = params.get('review');
    if (review !== null && !REVIEW_FILTERS.includes(review)) throw new TasksQueryError();

    const fingerprint = [status, media, ownerEmail ?? '', review ?? ''].join('|');
    const encoded = params.get('cursor');
    let cursor = null;
    if (encoded !== null) {
        if (encoded.length > 512 || !/^[A-Za-z0-9_-]+$/.test(encoded)) throw new TasksQueryError();
        let parsed;
        try {
            parsed = JSON.parse(Buffer.from(encoded, 'base64url').toString('utf8'));
        } catch {
            throw new TasksQueryError();
        }
        if (parsed?.v !== 1 || parsed.f !== fingerprint || !matches(parsed.t, CURSOR_TIME) || !matches(parsed.i, UUID)
            || encoded !== encodeCursor(fingerprint, parsed.t, parsed.i)) {
            throw new TasksQueryError();
        }
        cursor = { cursorTime: parsed.t, id: parsed.i };
    }
    return {
        status: status === 'all' ? null : status,
        taskType: media === 'all' ? null : TASK_TYPE_BY_MEDIA[media],
        ownerEmail: ownerEmail ?? null,
        review: review === 'frozen' ? 'frozen' : null,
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
function count(value, max = Number.MAX_SAFE_INTEGER) {
    if (!Number.isSafeInteger(value) || value < 0 || value > max) invalidData();
    return value;
}

function projectRow(row) {
    if (!matches(row?.id, UUID) || !matches(row.task_type, TASK_TYPE_PATTERN) || !STATUSES.has(row.status)
        || !matches(row.owner_id, UUID) || !matches(row.cursor_time, CURSOR_TIME)
        || !Number.isInteger(row.attempts) || !Number.isInteger(row.max_attempts) || !Number.isInteger(row.resume_count)) {
        invalidData();
    }
    if (typeof row.owner_email_masked !== 'string' || row.owner_email_masked.length > 260
        || !row.owner_email_masked.includes('***@')) invalidData();

    const resultMediaType = nullableString(row.result_media_type, null, 32);
    let result = null;
    if (resultMediaType !== null) {
        if (!MEDIA_TYPES.has(resultMediaType)) invalidData();
        let sizeBytes = null;
        if (row.result_size_bytes !== null && row.result_size_bytes !== undefined) {
            const text = String(row.result_size_bytes);
            if (!/^(?:0|[1-9][0-9]{0,15})$/.test(text)) invalidData();
            sizeBytes = Number(text);
            if (!Number.isSafeInteger(sizeBytes)) invalidData();
        }
        result = {
            mediaType: resultMediaType,
            sizeBytes,
            archive: nullableString(row.result_archive, null, 32),
            assetId: nullableString(row.result_asset_id, UUID, 36),
        };
    }

    const lastError = row.last_error === null || row.last_error === undefined ? null : (() => {
        if (typeof row.last_error !== 'string' || row.last_error.length > MAX_ERROR_CHARS) invalidData();
        return { text: row.last_error, truncated: row.last_error_truncated === true };
    })();

    return {
        taskId: row.id,
        taskType: row.task_type,
        status: row.status,
        attempts: count(row.attempts, 1000000),
        maxAttempts: count(row.max_attempts, 1000000),
        resumeCount: count(row.resume_count, 1000000),
        createdAt: iso(row.created_at, false),
        updatedAt: iso(row.updated_at, false),
        completedAt: iso(row.completed_at),
        cancelRequestedAt: iso(row.cancel_requested_at),
        leaseExpiresAt: iso(row.lease_expires_at),
        logicalModelId: nullableString(row.logical_model_id, MODEL_ID_PATTERN, 128),
        routeSnapshotVersion: row.route_snapshot_version === null || row.route_snapshot_version === undefined
            ? null : (() => {
                // 快照版本是正数（1 起的整数）；0 或负数说明行的身份字段已损坏，不能当作"无快照"渲染。
                const value = count(row.route_snapshot_version, 2147483647);
                if (value < 1) invalidData();
                return value;
            })(),
        owner: { userId: row.owner_id, emailMasked: row.owner_email_masked },
        result,
        lastError,
    };
}

function tasksPageEnvelope(page, requestId, asOf) {
    if (!Array.isArray(page.items) || (page.nextCursor !== null && typeof page.nextCursor !== 'string')) invalidData();
    return {
        ok: true,
        data: { items: page.items, nextCursor: page.nextCursor },
        error: null,
        meta: {
            source: 'api', mock: false, writesAvailable: false, contractVersion: CONTRACT_VERSION,
            requestId, timeZone: 'UTC', asOf,
            orderBy: ['createdAt:desc', 'id:desc'],
            capabilities: { tasksRead: true, providerCallsRead: false, taskActions: false },
            fieldBoundary: {
                lastErrorTruncatedAt: MAX_ERROR_CHARS,
                ownerEmailMasked: true,
                excluded: ['payload', 'idempotencyKey', 'requestFingerprint', 'leaseToken', 'routeSnapshot'],
            },
        },
    };
}

function createAdminTasksProjectionRead({ database = getDatabase } = {}) {
    return Object.freeze({
        async read(params) {
            const query = parseQuery(params);
            const db = typeof database === 'function' ? database() : database;
            const rows = await db.transaction(async tx => {
                await tx.execute(sql`SET LOCAL statement_timeout = '5s'`);
                const result = await tx.execute(sql`
                    SELECT t.id, t.task_type, t.status, t.attempts, t.max_attempts, t.resume_count,
                        t.created_at, t.updated_at, t.completed_at, t.cancel_requested_at, t.lease_expires_at,
                        COALESCE(t.route_snapshot->>'logicalModelId', lm.logical_model_id) AS logical_model_id,
                        t.route_snapshot_version,
                        t.result->>'mediaType' AS result_media_type,
                        NULLIF(t.result->>'sizeBytes', '') AS result_size_bytes,
                        t.result->>'archive' AS result_archive,
                        t.result->>'assetId' AS result_asset_id,
                        left(t.last_error, ${MAX_ERROR_CHARS}::integer) AS last_error,
                        (t.last_error IS NOT NULL AND length(t.last_error) > ${MAX_ERROR_CHARS}::integer) AS last_error_truncated,
                        u.id AS owner_id,
                        left(split_part(u.email, '@', 1), 2) || '***@' || split_part(u.email, '@', 2) AS owner_email_masked,
                        to_char(t.created_at AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.US"Z"') AS cursor_time
                    FROM generation_tasks AS t
                    JOIN users AS u ON u.id = t.owner_id
                    LEFT JOIN logical_models AS lm ON lm.id = t.logical_model_pk
                    WHERE (${query.status}::text IS NULL OR t.status = ${query.status}::text)
                        AND (${query.taskType}::text IS NULL OR t.task_type = ${query.taskType}::text)
                        AND (${query.ownerEmail}::text IS NULL OR lower(u.email) = lower(${query.ownerEmail}::text))
                        AND (${query.review}::text IS NULL
                            OR (t.status = 'failed' AND t.last_error ~ ${FROZEN_OUTCOME_SQL}))
                        AND (${query.cursor?.cursorTime ?? null}::timestamptz IS NULL
                            OR (t.created_at, t.id) < (${query.cursor?.cursorTime ?? null}::timestamptz, ${query.cursor?.id ?? null}::uuid))
                    ORDER BY t.created_at DESC, t.id DESC
                    LIMIT ${query.limit + 1}::integer
                `);
                return Array.isArray(result?.rows) ? result.rows : [];
            }, { isolationLevel: 'repeatable read', accessMode: 'read only' });

            const hasMore = rows.length > query.limit;
            const page = hasMore ? rows.slice(0, query.limit) : rows;
            const items = page.map(projectRow);
            const last = page.at(-1);
            const nextCursor = hasMore && last
                ? encodeCursor(query.fingerprint, last.cursor_time, last.id)
                : null;
            return tasksPageEnvelope({ items, nextCursor }, null, new Date().toISOString());
        },
    });
}

module.exports = {
    MAX_ERROR_CHARS, TasksQueryError, parseQuery, projectRow, tasksPageEnvelope, createAdminTasksProjectionRead,
    FROZEN_OUTCOME_CODE, FROZEN_OUTCOME_SQL, REVIEW_FILTERS,
};
