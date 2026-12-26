'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const {
    BillingQueryError, parseAccountsQuery, parseEventsQuery, projectAccount, projectEvent,
    addTenths, createAdminBillingAccountsRead, createAdminBillingEventsRead,
} = require('../lib/server/adminBillingProjectionRead');

const USER_A = '11111111-1111-4111-8111-111111111111';
const USER_B = '22222222-2222-4222-8222-222222222222';
const TASK_ID = '33333333-3333-4333-8333-333333333333';
const EVENT_ID = '44444444-4444-4444-8444-444444444444';

const params = object => new URLSearchParams(object);

// 顺序敏感：读取层在事务里先发 SET LOCAL，再发真实查询。
function fakeDb(responses) {
    const queue = [...responses];
    return {
        transaction: async fn => fn({ execute: async () => (queue.length ? queue.shift() : { rows: [] }) }),
    };
}
const rows = list => ({ rows: list });

function accountRow(over = {}) {
    return { user_id: USER_A, available_tenths: '100', reserved_tenths: '20', unit_version: 'credit_tenths_v1', email_masked: 'ab***@example.test', ...over };
}
function eventRow(over = {}) {
    return {
        event_id: EVENT_ID, kind: 'reserve', credit_tenths: '30', source_type: 'task', created_at: '2026-11-30T08:00:00.000Z',
        task_id: TASK_ID, user_id: USER_A, task_type: 'image.generate', task_status: 'running',
        email_masked: 'ab***@example.test', cursor_time: '2026-11-30T08:00:00.000000Z',
        total_count: 1, total_tenths: '30', ...over,
    };
}
function summaryRow(over = {}) {
    return { account_count: 1, total_available: '100', total_reserved: '20', ...over };
}

test('账户参数白名单：未知键、重复键、越界 limit、非法邮箱一律拒绝', () => {
    assert.deepEqual({ ...parseAccountsQuery(params({})) }, { ownerEmail: null, limit: 20 });
    assert.equal(parseAccountsQuery(params({ limit: '50' })).limit, 50);
    for (const bad of ['limit=0', 'limit=51', 'limit=abc', 'ownerEmail=nope', 'ownerEmail=a@b', 'filter=1']) {
        assert.throws(() => parseAccountsQuery(params(Object.fromEntries(new URLSearchParams(bad)))), BillingQueryError, bad);
    }
    assert.throws(() => parseAccountsQuery(new URLSearchParams('limit=5&limit=6')), BillingQueryError);
    assert.throws(() => parseAccountsQuery('limit=5'), BillingQueryError);
});

test('流水参数白名单与游标指纹：换筛选条件复用同一游标必须拒绝', () => {
    const search = params({ kind: 'reserve', userId: USER_A, limit: '10' });
    const parsed = parseEventsQuery(search);
    assert.equal(parsed.kind, 'reserve');
    assert.equal(parsed.limit, 10);

    const cursor = Buffer.from(JSON.stringify({
        v: 1, f: parsed.fingerprint, t: '2026-11-30T08:00:00.000000Z', i: EVENT_ID,
    })).toString('base64url');
    assert.doesNotThrow(() => parseEventsQuery(params({ kind: 'reserve', userId: USER_A, limit: '10', cursor })));
    // 换 kind / 换用户 / 换 limit 都会改变指纹。
    assert.throws(() => parseEventsQuery(params({ kind: 'settle', userId: USER_A, limit: '10', cursor })), BillingQueryError);
    assert.throws(() => parseEventsQuery(params({ kind: 'reserve', userId: USER_B, limit: '10', cursor })), BillingQueryError);
    assert.throws(() => parseEventsQuery(params({ kind: 'reserve', userId: USER_A, limit: '11', cursor })), BillingQueryError);
    // 结构/格式非法的游标：版本、指纹、时间格式、ID 形态任一不符即拒绝。
    // 注意游标不签名（与任务列表一致）：客户端可重编码出合法结构并指定落点，
    // 但取数仍受筛选条件与 SQL 权限约束，不会越出可见范围，因此这里不声称能检测"改时间"。
    for (const bad of [
        { v: 2, f: parsed.fingerprint, t: '2026-11-30T08:00:00.000000Z', i: EVENT_ID },
        { v: 1, f: 'other-fingerprint', t: '2026-11-30T08:00:00.000000Z', i: EVENT_ID },
        { v: 1, f: parsed.fingerprint, t: '2026-11-30T08:00:00Z', i: EVENT_ID },
        { v: 1, f: parsed.fingerprint, t: '2026-11-30T08:00:00.000000Z', i: 'not-a-uuid' },
    ]) {
        const badCursor = Buffer.from(JSON.stringify(bad)).toString('base64url');
        assert.throws(() => parseEventsQuery(params({ kind: 'reserve', userId: USER_A, limit: '10', cursor: badCursor })), BillingQueryError);
    }
    assert.throws(() => parseEventsQuery(params({ kind: 'reserve', cursor: 'not*cursor' })), BillingQueryError);
    for (const bad of ['kind=unknown', 'userId=not-uuid', 'limit=99', 'extra=1']) {
        assert.throws(() => parseEventsQuery(params(Object.fromEntries(new URLSearchParams(bad)))), BillingQueryError, bad);
    }
});

test('账户投影：合计由可用+冻结相加，金额只能是十进制整数字符串', () => {
    const project = projectAccount(accountRow());
    assert.equal(project.availableTenths, '100');
    assert.equal(project.reservedTenths, '20');
    assert.equal(project.totalTenths, '120');
    assert.equal(project.emailMasked, 'ab***@example.test');

    // 数量级超过 2^53 仍必须精确。
    const big = projectAccount(accountRow({ available_tenths: '9223372036854775800', reserved_tenths: '7' }));
    assert.equal(big.totalTenths, '9223372036854775807');

    assert.throws(() => projectAccount(accountRow({ available_tenths: '1e5' })), /ADMIN_BILLING_DATA_INVALID/);
    assert.throws(() => projectAccount(accountRow({ available_tenths: '1.0' })), /ADMIN_BILLING_DATA_INVALID/);
    assert.throws(() => projectAccount(accountRow({ available_tenths: '-1' })), /ADMIN_BILLING_DATA_INVALID/);
    assert.throws(() => projectAccount(accountRow({ unit_version: 'credit_cents_v1' })), /ADMIN_BILLING_DATA_INVALID/);
    assert.throws(() => projectAccount(accountRow({ email_masked: 'plain@example.test' })), /ADMIN_BILLING_DATA_INVALID/);
    assert.throws(() => projectAccount(accountRow({ user_id: 'nope' })), /ADMIN_BILLING_DATA_INVALID/);
    // 相加溢出 int8 上限必须拒绝，而不是静默截断。
    assert.throws(() => addTenths('9223372036854775807', '1'), /ADMIN_BILLING_DATA_INVALID/);
});

test('流水投影：发放类不带任务，任务类必须带完整任务上下文，金额不得为 0', () => {
    const reserved = projectEvent(eventRow());
    assert.equal(reserved.kind, 'reserve');
    assert.equal(reserved.task.taskId, TASK_ID);
    assert.equal(reserved.task.taskType, 'image.generate');

    const grant = projectEvent(eventRow({
        kind: 'grant', source_type: 'signup', task_id: null, task_type: null, task_status: null,
    }));
    assert.equal(grant.task, null);

    // 与库内 shape check 同构的四类反例。
    assert.throws(() => projectEvent(eventRow({ kind: 'grant', source_type: 'signup' })), /ADMIN_BILLING_DATA_INVALID/);
    assert.throws(() => projectEvent(eventRow({ task_id: null, task_type: null, task_status: null })), /ADMIN_BILLING_DATA_INVALID/);
    assert.throws(() => projectEvent(eventRow({ credit_tenths: '0' })), /ADMIN_BILLING_DATA_INVALID/);
    assert.throws(() => projectEvent(eventRow({ kind: 'refund' })), /ADMIN_BILLING_DATA_INVALID/);
    assert.throws(() => projectEvent(eventRow({ source_type: 'system' })), /ADMIN_BILLING_DATA_INVALID/);
    assert.throws(() => projectEvent(eventRow({ task_status: 'weird' })), /ADMIN_BILLING_DATA_INVALID/);
    // 发布类事件若带了 task_type 也视为矛盾。
    assert.throws(() => projectEvent(eventRow({ kind: 'grant', source_type: 'manual', task_id: null, task_status: null })), /ADMIN_BILLING_DATA_INVALID/);
});

test('账户读取层：正常分页、truncated 判定与空库归零', async () => {
    const reader = createAdminBillingAccountsRead({
        database: fakeDb([rows([]), rows([summaryRow()]), rows([accountRow(), accountRow({ user_id: USER_B })])]),
    });
    const envelope = await reader.read(params({ limit: '1' }));
    assert.equal(envelope.ok, true);
    assert.equal(envelope.data.accounts.length, 1);
    assert.equal(envelope.data.truncated, true);
    assert.equal(envelope.data.summary.accountCount, 1);
    assert.equal(envelope.data.summary.totalTenths, '120');
    assert.equal(envelope.meta.contractVersion, 'admin_billing_read_v1');
    assert.equal(envelope.meta.capabilities.reservationsRead, false);
    assert.equal(envelope.meta.capabilities.settlementsRead, false);
    assert.equal(envelope.meta.capabilities.billingActions, false);
    assert.equal(envelope.meta.writesAvailable, false);
    assert.equal(envelope.meta.unitVersion, 'credit_tenths_v1');
    assert.deepEqual(envelope.meta.fieldBoundary.excluded, ['sourceId', 'idempotencyKey', 'actor']);

    const empty = createAdminBillingAccountsRead({
        database: fakeDb([rows([]), rows([summaryRow({ account_count: 0, total_available: '0', total_reserved: '0' })]), rows([])]),
    });
    const emptyEnvelope = await empty.read(params({}));
    assert.deepEqual(emptyEnvelope.data.accounts, []);
    assert.equal(emptyEnvelope.data.truncated, false);
    assert.equal(emptyEnvelope.data.summary.totalTenths, '0');
});

test('流水读取层：窗口汇总、nextCursor 与空结果归零', async () => {
    const two = [
        eventRow({ total_count: 2, total_tenths: '60' }),
        eventRow({ event_id: '55555555-5555-4555-8555-555555555555', cursor_time: '2026-11-30T07:00:00.000000Z', total_count: 2, total_tenths: '60' }),
    ];
    const reader = createAdminBillingEventsRead({ database: fakeDb([rows([]), rows(two)]) });
    const envelope = await reader.read(params({ limit: '1' }));
    assert.equal(envelope.data.items.length, 1);
    assert.ok(typeof envelope.data.nextCursor === 'string');
    // 汇总代表筛选后的全量，不是当前页。
    assert.equal(envelope.data.summary.eventCount, 2);
    assert.equal(envelope.data.summary.totalTenths, '60');

    // 游标必须能在下一轮通过指纹校验（服务端自己产出的游标必须自洽）。
    const next = new URLSearchParams({ limit: '1', cursor: envelope.data.nextCursor });
    assert.doesNotThrow(() => parseEventsQuery(next));

    const empty = createAdminBillingEventsRead({ database: fakeDb([rows([]), rows([])]) });
    const emptyEnvelope = await empty.read(params({}));
    assert.deepEqual(emptyEnvelope.data.items, []);
    assert.equal(emptyEnvelope.data.nextCursor, null);
    assert.deepEqual(emptyEnvelope.data.summary, { eventCount: 0, totalTenths: '0' });
});

test('两个读取层都在 repeatable read + read only 事务中运行', async () => {
    const options = [];
    const makeDb = responses => {
        const queue = [...responses];
        return {
            transaction: async (fn, opts) => {
                options.push(opts);
                return fn({ execute: async () => (queue.length ? queue.shift() : rows([])) });
            },
        };
    };
    const accounts = await createAdminBillingAccountsRead({
        database: makeDb([rows([]), rows([summaryRow()]), rows([accountRow()])]),
    }).read(params({}));
    const events = await createAdminBillingEventsRead({
        database: makeDb([rows([]), rows([eventRow()])]),
    }).read(params({}));
    assert.equal(accounts.data.accounts.length, 1);
    assert.equal(events.data.items.length, 1);
    assert.equal(options.length, 2);
    for (const entry of options) {
        assert.equal(entry.isolationLevel, 'repeatable read');
        assert.equal(entry.accessMode, 'read only');
    }
});
