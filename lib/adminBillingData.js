'use strict';

// 后台额度与账务只读 transport。
// 只接受服务端已投影的字段；任何越界或缺失都整包拒绝，不做"尽量渲染"。
// 金额一律是 tenths 整数（credit_tenths_v1），换算只发生在展示层且不改变传输口径。

const CONTRACT_VERSION = 'admin_billing_read_v1';
const UUID = /^[0-9a-f]{8}-(?:[0-9a-f]{4}-){3}[0-9a-f]{12}$/;
const KINDS = new Set(['reserve', 'settle', 'release', 'grant']);
const SOURCE_TYPES = new Set(['task', 'signup', 'manual']);
const TASK_STATUSES = new Set(['queued', 'running', 'succeeded', 'failed', 'cancelled']);
const TASK_TYPE = /^[a-z][a-z0-9._-]{2,63}$/;
const TENHTS = /^(?:0|[1-9][0-9]{0,18})$/;
const CURSOR = /^[A-Za-z0-9_-]{1,1024}$/;
const ISO = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{3}Z$/;

function invalid() { throw new Error('后台账务响应结构无效'); }
function tenths(value) {
    if (typeof value !== 'string' || !TENHTS.test(value)) invalid();
    return value;
}
function isoRequired(value) {
    if (typeof value !== 'string' || !ISO.test(value) || !Number.isFinite(Date.parse(value))) invalid();
    return value;
}
function masked(value) {
    if (typeof value !== 'string' || value.length > 260 || !value.includes('***@')) invalid();
    return value;
}

function assertMeta(meta, requestId) {
    if (meta?.contractVersion !== CONTRACT_VERSION || meta.source !== 'api' || meta.mock !== false
        || meta.writesAvailable !== false || meta.timeZone !== 'UTC' || meta.unitVersion !== 'credit_tenths_v1'
        || meta.capabilities?.billingRead !== true || meta.capabilities?.accountsRead !== true
        || meta.capabilities?.eventsRead !== true || meta.capabilities?.reservationsRead !== false
        || meta.capabilities?.settlementsRead !== false || meta.capabilities?.billingActions !== false
        || typeof meta.requestId !== 'string' || !meta.requestId || requestId !== meta.requestId) {
        invalid();
    }
    return isoRequired(meta.asOf);
}

function adaptAccount(row) {
    if (!row || typeof row !== 'object' || typeof row.userId !== 'string' || !UUID.test(row.userId)) invalid();
    if (row.unitVersion !== 'credit_tenths_v1') invalid();
    const availableTenths = tenths(row.availableTenths);
    const reservedTenths = tenths(row.reservedTenths);
    const totalTenths = tenths(row.totalTenths);
    // 服务端已算合计；前端复核一次，防止展示一个自相矛盾的数字。
    if (BigInt(totalTenths) !== BigInt(availableTenths) + BigInt(reservedTenths)) invalid();
    return {
        userId: row.userId,
        emailMasked: masked(row.emailMasked),
        availableTenths,
        reservedTenths,
        totalTenths,
        unitVersion: row.unitVersion,
    };
}

function adaptEvent(row) {
    if (!row || typeof row !== 'object' || typeof row.eventId !== 'string' || !UUID.test(row.eventId)) invalid();
    if (!KINDS.has(row.kind) || !SOURCE_TYPES.has(row.sourceType)) invalid();
    const user = row.user;
    if (!user || typeof user !== 'object' || typeof user.userId !== 'string' || !UUID.test(user.userId)) invalid();
    let task = null;
    if (row.task !== null) {
        const raw = row.task;
        if (!raw || typeof raw !== 'object' || typeof raw.taskId !== 'string' || !UUID.test(raw.taskId)
            || typeof raw.taskType !== 'string' || !TASK_TYPE.test(raw.taskType) || !TASK_STATUSES.has(raw.status)) invalid();
        task = { taskId: raw.taskId, taskType: raw.taskType, status: raw.status };
    }
    if ((row.kind === 'grant') !== (task === null)) invalid();
    const creditTenths = tenths(row.creditTenths);
    if (creditTenths === '0') invalid();
    return {
        eventId: row.eventId,
        kind: row.kind,
        creditTenths,
        sourceType: row.sourceType,
        createdAt: isoRequired(row.createdAt),
        user: { userId: user.userId, emailMasked: masked(user.emailMasked) },
        task,
    };
}

function adaptSummary(raw) {
    if (!raw || typeof raw !== 'object' || !Number.isInteger(raw.accountCount) || raw.accountCount < 0) invalid();
    const totalAvailableTenths = tenths(raw.totalAvailableTenths);
    const totalReservedTenths = tenths(raw.totalReservedTenths);
    const totalTenths = tenths(raw.totalTenths);
    if (BigInt(totalTenths) !== BigInt(totalAvailableTenths) + BigInt(totalReservedTenths)) invalid();
    return { accountCount: raw.accountCount, totalAvailableTenths, totalReservedTenths, totalTenths };
}

function adaptAccounts(payload) {
    const { data, meta } = payload || {};
    if (payload?.ok !== true || payload.error !== null || !data || !Array.isArray(data.accounts)
        || data.accounts.length > 50 || typeof data.truncated !== 'boolean'
        || (data.truncated && data.accounts.length === 0)) invalid();
    const asOf = assertMeta(meta, payload.requestId);
    const accounts = data.accounts.map(adaptAccount);
    if (data.truncated && accounts.length === 0) invalid();
    return { source: 'api', mock: false, writesAvailable: false, summary: adaptSummary(data.summary), accounts, truncated: data.truncated, asOf, requestId: meta.requestId };
}

function adaptEvents(payload) {
    const { data, meta } = payload || {};
    if (payload?.ok !== true || payload.error !== null || !data || !Array.isArray(data.items)
        || data.items.length > 50
        || !(data.nextCursor === null || (typeof data.nextCursor === 'string' && CURSOR.test(data.nextCursor)))
        || (data.nextCursor !== null && data.items.length === 0)) invalid();
    const asOf = assertMeta(meta, payload.requestId);
    const raw = data.summary;
    if (!raw || typeof raw !== 'object' || !Number.isInteger(raw.eventCount) || raw.eventCount < 0) invalid();
    const summary = { eventCount: raw.eventCount, totalTenths: tenths(raw.totalTenths) };
    const items = data.items.map(adaptEvent);
    // 首页为空时汇总必须同时为空，避免"没有记录但合计不为零"的自相矛盾展示。
    if (items.length === 0 && (summary.eventCount !== 0 || summary.totalTenths !== '0')) invalid();
    return { source: 'api', mock: false, writesAvailable: false, items, nextCursor: data.nextCursor, summary, asOf, requestId: meta.requestId };
}

async function request(path, signal, fetcher) {
    const response = await fetcher(path, {
        method: 'GET', credentials: 'same-origin', cache: 'no-store', headers: { Accept: 'application/json' }, signal,
    });
    if (!response.ok) throw new Error(`账务数据读取失败（HTTP ${response.status}）`);
    return response.json();
}

async function loadAdminBillingAccounts({ ownerEmail = '', limit = 20, signal, fetcher = globalThis.fetch } = {}) {
    const params = new URLSearchParams({ limit: String(limit) });
    const email = ownerEmail.trim();
    if (email) params.set('ownerEmail', email);
    return adaptAccounts(await request(`/api/admin/billing/accounts?${params}`, signal, fetcher));
}

async function loadAdminBillingEvents({ kind = 'all', userId = '', ownerEmail = '', limit = 20, cursor = null, signal, fetcher = globalThis.fetch } = {}) {
    const params = new URLSearchParams({ kind, limit: String(limit) });
    if (userId) params.set('userId', userId);
    const email = ownerEmail.trim();
    if (email) params.set('ownerEmail', email);
    if (cursor !== null) params.set('cursor', cursor);
    return adaptEvents(await request(`/api/admin/billing/events?${params}`, signal, fetcher));
}

const kindLabels = { reserve: '冻结', settle: '结算扣费', release: '释放', grant: '发放' };
const kindHints = {
    reserve: '任务提交时预扣，尚未定案',
    settle: '任务成功，按报价最终扣费',
    release: '任务失败或取消，预扣退回',
    grant: '注册赠送或人工发放，不绑定任务',
};
const sourceTypeLabels = { task: '任务', signup: '注册赠送', manual: '人工发放' };

// tenths → 额度（10 tenths = 1 额度）。纯十进制整除，不引入任何汇率或计价换算。
function formatTenths(value) {
    const total = BigInt(value);
    const whole = total / 10n;
    const frac = total % 10n;
    return frac === 0n ? whole.toString() : `${whole}.${frac}`;
}

module.exports = {
    adaptAccounts, adaptEvents, adaptAccount, adaptEvent, formatTenths,
    loadAdminBillingAccounts, loadAdminBillingEvents,
    kindLabels, kindHints, sourceTypeLabels,
};
