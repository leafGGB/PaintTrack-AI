'use strict';

// 后台「额度与账务」只读投影。
//
// 权限前提（已用 runtime 角色在开发库实证通过，不需新增迁移）：
//   credit_accounts       列级 SELECT：user_id, available_tenths, reserved_tenths, unit_version
//   credit_ledger_events  列级 SELECT：id, user_id, task_id, kind, credit_tenths, source_type, created_at
//   users / generation_tasks 表级 SELECT
//
// 明确读不到（实测 42501，故本模块不查询也不伪造）：
//   credit_accounts.created_at、credit_ledger_events.actor / idempotency_key、
//   credit_reservations 整表、credit_settlements 整表。
// 因此"冻结明细行"与"结算终态行"不在本切片；但 reserve/settle/release 三类事件
// 本身就在流水里（shape check 保证每任务至多各一条），足以重建每个任务的资金轨迹。
//
// 金额口径：一律以 tenths 整数（unit_version = credit_tenths_v1）传输，不换算成"元"或"点数"，
// 避免在中途丢失精度或引入未定义的单位换算。

const { sql } = require('drizzle-orm');
const { getDatabase } = require('./db');

const CONTRACT_VERSION = 'admin_billing_read_v1';
const UUID = /^[0-9a-f]{8}-(?:[0-9a-f]{4}-){3}[0-9a-f]{12}$/;
const KINDS = new Set(['reserve', 'settle', 'release', 'grant']);
const SOURCE_TYPES = new Set(['task', 'signup', 'manual']);
const TASK_STATUSES = new Set(['queued', 'running', 'succeeded', 'failed', 'cancelled']);
const TASK_TYPE_PATTERN = /^[a-z][a-z0-9._-]{2,63}$/;
const UNIT_VERSION_PATTERN = /^[a-z][a-z0-9_]{2,63}$/;
const CURSOR_TIME = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{6}Z$/;
const EMAIL = /^[^\s@]{1,64}@[^\s@]{1,186}\.[A-Za-z]{2,}$/;
const TENHTS_PATTERN = /^(?:0|[1-9][0-9]{0,18})$/;
const MAX_PAGE = 50;
// 与 credit_accounts / credit_ledger_events 的 CHECK 上界一致（int8 上限）。
const MAX_TENTHS = 9223372036854775807n;

class BillingQueryError extends Error {
    constructor() {
        super('INVALID_ADMIN_BILLING_QUERY');
        this.name = 'BillingQueryError';
        this.code = 'INVALID_ADMIN_BILLING_QUERY';
    }
}
function invalidData() { throw new Error('ADMIN_BILLING_DATA_INVALID'); }
function matches(value, pattern) { return typeof value === 'string' && pattern.test(value); }

function encodeCursor(fingerprint, cursorTime, id) {
    return Buffer.from(JSON.stringify({ v: 1, f: fingerprint, t: cursorTime, i: id })).toString('base64url');
}

function parseLimit(raw) {
    const limit = raw ?? '20';
    if (!/^(?:[1-9]|[1-4][0-9]|50)$/.test(limit)) throw new BillingQueryError();
    return Number(limit);
}

function parseOwnerEmail(raw) {
    if (raw === null) return null;
    if (!matches(raw, EMAIL) || raw.length > 254) throw new BillingQueryError();
    return raw;
}

function assertOnlyKeys(params, allowed) {
    if (!(params instanceof URLSearchParams)) throw new BillingQueryError();
    for (const key of params.keys()) {
        if (!allowed.has(key) || params.getAll(key).length !== 1) throw new BillingQueryError();
    }
}

function parseAccountsQuery(params) {
    assertOnlyKeys(params, new Set(['ownerEmail', 'limit']));
    return {
        ownerEmail: parseOwnerEmail(params.get('ownerEmail')),
        limit: parseLimit(params.get('limit')),
    };
}

function parseEventsQuery(params) {
    assertOnlyKeys(params, new Set(['kind', 'userId', 'ownerEmail', 'limit', 'cursor']));
    const kind = params.get('kind') ?? 'all';
    if (kind !== 'all' && !KINDS.has(kind)) throw new BillingQueryError();
    const userId = params.get('userId');
    if (userId !== null && !matches(userId, UUID)) throw new BillingQueryError();
    const ownerEmail = parseOwnerEmail(params.get('ownerEmail'));
    const limit = parseLimit(params.get('limit'));
    // 指纹绑定全部有效查询参数（含 limit）：前端把不同条件下得到的游标混用会立刻被拒，
    // 而不是悄悄按新页大小继续翻页。
    const fingerprint = [kind, userId ?? '', ownerEmail ?? '', String(limit)].join('|');

    const encoded = params.get('cursor');
    let cursor = null;
    if (encoded !== null) {
        if (encoded.length > 512 || !/^[A-Za-z0-9_-]+$/.test(encoded)) throw new BillingQueryError();
        let parsed;
        try {
            parsed = JSON.parse(Buffer.from(encoded, 'base64url').toString('utf8'));
        } catch {
            throw new BillingQueryError();
        }
        // 重编码比对：拒绝任何被改写过的游标（含换筛选条件复用）。
        if (parsed?.v !== 1 || parsed.f !== fingerprint || !matches(parsed.t, CURSOR_TIME)
            || !matches(parsed.i, UUID) || encoded !== encodeCursor(fingerprint, parsed.t, parsed.i)) {
            throw new BillingQueryError();
        }
        cursor = { cursorTime: parsed.t, id: parsed.i };
    }
    return {
        kind: kind === 'all' ? null : kind,
        userId: userId ?? null,
        ownerEmail,
        limit,
        cursor,
        fingerprint,
    };
}

function tenths(value, { nullable = false } = {}) {
    if (value === null || value === undefined) {
        if (nullable) return null;
        invalidData();
    }
    // numeric 经 ::text 传输：只接受非负整数，杜绝 "1e5" / "1.0" 这类被悄悄改写的形态。
    const text = String(value);
    if (!TENHTS_PATTERN.test(text)) invalidData();
    return text;
}

function addTenths(left, right) {
    const sum = BigInt(left) + BigInt(right);
    if (sum > MAX_TENTHS) invalidData();
    return sum.toString();
}

function iso(value) {
    if (value === null || value === undefined) invalidData();
    const date = value instanceof Date ? value : new Date(value);
    if (!Number.isFinite(date.getTime())) invalidData();
    return date.toISOString();
}

function maskOf(row) {
    if (typeof row.email_masked !== 'string' || row.email_masked.length > 260 || !row.email_masked.includes('***@')) invalidData();
    return row.email_masked;
}

function projectAccount(row) {
    if (!matches(row?.user_id, UUID)) invalidData();
    const availableTenths = tenths(row.available_tenths);
    const reservedTenths = tenths(row.reserved_tenths);
    if (!matches(row.unit_version, UNIT_VERSION_PATTERN) || row.unit_version !== 'credit_tenths_v1') invalidData();
    return {
        userId: row.user_id,
        emailMasked: maskOf(row),
        availableTenths,
        reservedTenths,
        totalTenths: addTenths(availableTenths, reservedTenths),
        unitVersion: row.unit_version,
    };
}

function projectEvent(row) {
    if (!matches(row?.event_id, UUID) || !KINDS.has(row.kind) || !SOURCE_TYPES.has(row.source_type)
        || !matches(row.user_id, UUID) || !matches(row.cursor_time, CURSOR_TIME)) {
        invalidData();
    }
    const creditTenths = tenths(row.credit_tenths);
    // 库内 CHECK 保证事件金额 >= 1；出现 0 说明行的金额已被破坏，不能当作合法流水渲染。
    if (creditTenths === '0') invalidData();
    const taskId = row.task_id === null || row.task_id === undefined ? null : row.task_id;
    if (taskId !== null && !matches(taskId, UUID)) invalidData();

    // 任务类事件必须带任务上下文，发放类事件必须不带；与库内 shape check 保持同构。
    let task = null;
    if (taskId !== null) {
        if (!matches(row.task_type, TASK_TYPE_PATTERN) || !TASK_STATUSES.has(row.task_status)) invalidData();
        task = { taskId, taskType: row.task_type, status: row.task_status };
    } else if (row.task_type !== null && row.task_type !== undefined) {
        invalidData();
    }
    if ((row.kind === 'grant') !== (taskId === null)) invalidData();

    return {
        eventId: row.event_id,
        kind: row.kind,
        creditTenths,
        sourceType: row.source_type,
        createdAt: iso(row.created_at),
        user: { userId: row.user_id, emailMasked: maskOf(row) },
        task,
    };
}

function accountsEnvelope({ summary, accounts, truncated }, requestId, asOf) {
    if (!summary || !Array.isArray(accounts) || typeof truncated !== 'boolean') invalidData();
    // 这里的 summary 是已归一化的驼峰 DTO，不是原始行；按行字段名（account_count）校验会恒失败。
    const accountCount = summary.accountCount;
    if (!Number.isInteger(accountCount) || accountCount < 0) invalidData();
    if (truncated && accounts.length === 0) invalidData();
    return {
        ok: true,
        data: { summary, accounts, truncated },
        error: null,
        meta: {
            source: 'api', mock: false, writesAvailable: false, contractVersion: CONTRACT_VERSION,
            requestId, timeZone: 'UTC', asOf,
            unitVersion: 'credit_tenths_v1',
            // 汇总恒为全库口径，不受 ownerEmail 筛选影响；筛选只收窄 accounts 列表。
            summaryScope: 'all-accounts',
            orderBy: ['reservedTenths:desc', 'availableTenths:desc', 'userId:asc'],
            capabilities: {
                billingRead: true, accountsRead: true, eventsRead: true,
                reservationsRead: false, settlementsRead: false, billingActions: false,
            },
            fieldBoundary: {
                ownerEmailMasked: true,
                excluded: ['sourceId', 'idempotencyKey', 'actor'],
                unreadable: ['credit_reservations', 'credit_settlements', 'credit_accounts.created_at', 'credit_ledger_events.actor'],
            },
        },
    };
}

function eventsEnvelope({ items, nextCursor, summary }, requestId, asOf) {
    if (!Array.isArray(items) || (nextCursor !== null && typeof nextCursor !== 'string') || !summary) invalidData();
    return {
        ok: true,
        data: { items, nextCursor, summary },
        error: null,
        meta: {
            source: 'api', mock: false, writesAvailable: false, contractVersion: CONTRACT_VERSION,
            requestId, timeZone: 'UTC', asOf,
            unitVersion: 'credit_tenths_v1',
            orderBy: ['createdAt:desc', 'id:desc'],
            capabilities: {
                billingRead: true, accountsRead: true, eventsRead: true,
                reservationsRead: false, settlementsRead: false, billingActions: false,
            },
            fieldBoundary: {
                ownerEmailMasked: true,
                excluded: ['sourceId', 'idempotencyKey', 'actor'],
                unreadable: ['credit_reservations', 'credit_settlements', 'credit_accounts.created_at', 'credit_ledger_events.actor'],
            },
        },
    };
}

function normalizeSummaryRow(row) {
    if (!row) invalidData();
    const accountCount = row.account_count;
    if (!Number.isInteger(accountCount) || accountCount < 0) invalidData();
    const totalAvailableTenths = tenths(row.total_available);
    const totalReservedTenths = tenths(row.total_reserved);
    return {
        accountCount,
        totalAvailableTenths,
        totalReservedTenths,
        totalTenths: addTenths(totalAvailableTenths, totalReservedTenths),
    };
}

function createAdminBillingAccountsRead({ database = getDatabase } = {}) {
    return Object.freeze({
        async read(params) {
            const query = parseAccountsQuery(params);
            const db = typeof database === 'function' ? database() : database;
            const result = await db.transaction(async tx => {
                await tx.execute(sql`SET LOCAL statement_timeout = '5s'`);
                const summaryRows = await tx.execute(sql`
                    SELECT count(*)::int AS account_count,
                        COALESCE(sum(available_tenths), 0)::text AS total_available,
                        COALESCE(sum(reserved_tenths), 0)::text AS total_reserved
                    FROM credit_accounts
                `);
                const listRows = await tx.execute(sql`
                    SELECT a.user_id, a.available_tenths::text AS available_tenths, a.reserved_tenths::text AS reserved_tenths,
                        a.unit_version,
                        left(split_part(u.email, '@', 1), 2) || '***@' || split_part(u.email, '@', 2) AS email_masked
                    FROM credit_accounts AS a
                    JOIN users AS u ON u.id = a.user_id
                    WHERE (${query.ownerEmail}::text IS NULL OR lower(u.email) = lower(${query.ownerEmail}::text))
                    ORDER BY a.reserved_tenths DESC, a.available_tenths DESC, a.user_id
                    LIMIT ${query.limit + 1}::integer
                `);
                return {
                    summary: summaryRows?.rows?.[0] ?? null,
                    rows: Array.isArray(listRows?.rows) ? listRows.rows : [],
                };
            }, { isolationLevel: 'repeatable read', accessMode: 'read only' });

            const hasMore = result.rows.length > query.limit;
            const page = hasMore ? result.rows.slice(0, query.limit) : result.rows;
            return accountsEnvelope({
                summary: normalizeSummaryRow(result.summary),
                accounts: page.map(projectAccount),
                truncated: hasMore,
            }, null, new Date().toISOString());
        },
    });
}

function createAdminBillingEventsRead({ database = getDatabase } = {}) {
    return Object.freeze({
        async read(params) {
            const query = parseEventsQuery(params);
            const db = typeof database === 'function' ? database() : database;
            const rows = await db.transaction(async tx => {
                await tx.execute(sql`SET LOCAL statement_timeout = '5s'`);
                const result = await tx.execute(sql`
                    SELECT e.id AS event_id, e.kind, e.credit_tenths::text AS credit_tenths, e.source_type, e.created_at,
                        e.task_id, e.user_id,
                        t.task_type, t.status AS task_status,
                        left(split_part(u.email, '@', 1), 2) || '***@' || split_part(u.email, '@', 2) AS email_masked,
                        to_char(e.created_at AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.US"Z"') AS cursor_time,
                        count(*) OVER ()::int AS total_count,
                        (sum(e.credit_tenths) OVER ())::text AS total_tenths
                    FROM credit_ledger_events AS e
                    JOIN users AS u ON u.id = e.user_id
                    LEFT JOIN generation_tasks AS t ON t.id = e.task_id
                    WHERE (${query.kind}::text IS NULL OR e.kind = ${query.kind}::text)
                        AND (${query.userId}::text IS NULL OR e.user_id = ${query.userId}::uuid)
                        AND (${query.ownerEmail}::text IS NULL OR lower(u.email) = lower(${query.ownerEmail}::text))
                        AND (${query.cursor?.cursorTime ?? null}::timestamptz IS NULL
                            OR (e.created_at, e.id) < (${query.cursor?.cursorTime ?? null}::timestamptz, ${query.cursor?.id ?? null}::uuid))
                    ORDER BY e.created_at DESC, e.id DESC
                    LIMIT ${query.limit + 1}::integer
                `);
                return Array.isArray(result?.rows) ? result.rows : [];
            }, { isolationLevel: 'repeatable read', accessMode: 'read only' });

            const hasMore = rows.length > query.limit;
            const page = hasMore ? rows.slice(0, query.limit) : rows;
            const items = page.map(projectEvent);
            const last = page.at(-1);
            const nextCursor = hasMore && last ? encodeCursor(query.fingerprint, last.cursor_time, last.event_id) : null;

            // 汇总取当前筛选条件下的全量（窗口函数在 LIMIT 之前求值），空结果集时归零。
            const head = rows[0];
            const summary = head
                ? { eventCount: Number.isInteger(head.total_count) ? head.total_count : invalidData(), totalTenths: tenths(head.total_tenths) }
                : { eventCount: 0, totalTenths: '0' };
            if (summary.eventCount < 0) invalidData();

            return eventsEnvelope({ items, nextCursor, summary }, null, new Date().toISOString());
        },
    });
}

module.exports = {
    CONTRACT_VERSION, MAX_PAGE, BillingQueryError,
    parseAccountsQuery, parseEventsQuery, projectAccount, projectEvent,
    accountsEnvelope, eventsEnvelope, addTenths,
    createAdminBillingAccountsRead, createAdminBillingEventsRead,
};
