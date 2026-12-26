'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const {
    MAX_KEYS, AuditQueryError, parseQuery, projectRow, auditPageEnvelope, createAdminAuditProjectionRead,
} = require('../lib/server/adminAuditProjectionRead');

const EVENT_ID = '11111111-1111-4111-8111-111111111111';
const ACTOR_ID = '33333333-3333-4333-8333-333333333333';
const RESOURCE_ID = '22222222-2222-4222-8222-222222222222';

function row(overrides = {}) {
    return {
        id: EVENT_ID,
        actor_user_id: ACTOR_ID,
        actor_email_masked: 'ad***@example.test',
        resource_type: 'logical_model',
        resource_id: RESOURCE_ID,
        action: 'disable',
        config_version_before: 7,
        config_version_after: 8,
        outcome: 'succeeded',
        reason_code: 'MAINTENANCE',
        request_id: 'req-abc',
        change_summary_keys: ['enabled', 'updatedAt'],
        created_at: new Date('2026-11-30T08:00:00.000Z'),
        cursor_time: '2026-11-30T08:00:00.000000Z',
        ...overrides,
    };
}

function params(input = {}) {
    const search = new URLSearchParams();
    for (const [key, value] of Object.entries(input)) search.set(key, value);
    return search;
}

test('查询参数默认值：全部动作、全部资源、全部结果、20 条、无游标', () => {
    const query = parseQuery(params());
    assert.equal(query.action, null);
    assert.equal(query.resourceType, null);
    assert.equal(query.outcome, null);
    assert.equal(query.limit, 20);
    assert.equal(query.cursor, null);
});

test('筛选条件参与指纹，任一条件变化都会让复用游标失效', () => {
    const base = parseQuery(params({ action: 'disable' }));
    assert.equal(base.action, 'disable');
    assert.notEqual(base.fingerprint, parseQuery(params({ action: 'enable' })).fingerprint);
    assert.notEqual(base.fingerprint, parseQuery(params({ action: 'disable', outcome: 'rejected' })).fingerprint);
    assert.notEqual(base.fingerprint, parseQuery(params({ action: 'disable', resourceType: 'binding' })).fingerprint);
});

test('非法筛选、未知参数与重复参数一律拒绝', () => {
    const invalid = [
        params({ action: 'promote' }),
        params({ resourceType: 'user' }),
        params({ outcome: 'unknown' }),
        params({ limit: '0' }),
        params({ limit: '51' }),
        params({ limit: '2.5' }),
        params({ unexpected: '1' }),
    ];
    for (const search of invalid) assert.throws(() => parseQuery(search), AuditQueryError);
    assert.throws(() => parseQuery(new URLSearchParams('action=disable&action=disable')), AuditQueryError);
    assert.throws(() => parseQuery(null), AuditQueryError);
});

test('游标必须与当前筛选条件绑定，跨筛选或结构非法均拒绝', () => {
    const fingerprint = parseQuery(params({ action: 'disable' })).fingerprint;
    const encoded = Buffer.from(JSON.stringify({
        v: 1, f: fingerprint, t: '2026-11-30T08:00:00.000000Z', i: EVENT_ID,
    })).toString('base64url');
    assert.deepEqual(parseQuery(params({ action: 'disable', cursor: encoded })).cursor,
        { cursorTime: '2026-11-30T08:00:00.000000Z', id: EVENT_ID });
    assert.throws(() => parseQuery(params({ action: 'enable', cursor: encoded })), AuditQueryError);

    const malformed = [
        { v: 2, f: fingerprint, t: '2026-11-30T08:00:00.000000Z', i: EVENT_ID },
        { v: 1, f: fingerprint, t: '2026-11-30T08:00:00Z', i: EVENT_ID },
        { v: 1, f: fingerprint, t: '2026-11-30T08:00:00.000000Z', i: 'not-a-uuid' },
        { v: 1, f: 'enable||', t: '2026-11-30T08:00:00.000000Z', i: EVENT_ID },
    ];
    for (const payload of malformed) {
        const bad = Buffer.from(JSON.stringify(payload)).toString('base64url');
        assert.throws(() => parseQuery(params({ action: 'disable', cursor: bad })), AuditQueryError);
    }
    assert.throws(() => parseQuery(params({ action: 'disable', cursor: 'not*cursor' })), AuditQueryError);
});

test('投影只输出白名单字段，变更摘要只给键名不给值', () => {
    const item = projectRow(row());
    assert.deepEqual(Object.keys(item).sort(), [
        'action', 'actor', 'changeSummaryKeys', 'configVersionAfter', 'configVersionBefore',
        'createdAt', 'eventId', 'outcome', 'reasonCode', 'requestId', 'resourceId', 'resourceType',
    ]);
    assert.deepEqual(item.actor, { userId: ACTOR_ID, emailMasked: 'ad***@example.test' });
    assert.deepEqual(item.changeSummaryKeys, ['enabled', 'updatedAt']);
    assert.equal(item.createdAt, '2026-11-30T08:00:00.000Z');
    // 任何情况下都不应该出现值字段。
    assert.equal(Object.hasOwn(item, 'changeSummary'), false);
    assert.equal(Object.hasOwn(item, 'actorEmail'), false);
});

test('无操作人的事件（actor 为 null）不携带邮箱，且不因此报错', () => {
    const item = projectRow(row({ actor_user_id: null, actor_email_masked: null, reason_code: null, request_id: null }));
    assert.equal(item.actor, null);
    assert.equal(item.reasonCode, null);
    assert.equal(item.requestId, null);
    // actor 为空却带回邮箱，说明掩码列与 id 列不一致，必须拒绝而不是忽略。
    assert.throws(() => projectRow(row({ actor_user_id: null, actor_email_masked: 'ad***@example.test' })),
        /ADMIN_AUDIT_DATA_INVALID/);
});

test('版本号必须是正整数，0 与负数视为行损坏', () => {
    assert.equal(projectRow(row({ config_version_before: null })).configVersionBefore, null);
    assert.throws(() => projectRow(row({ config_version_before: 0 })), /ADMIN_AUDIT_DATA_INVALID/);
    assert.throws(() => projectRow(row({ config_version_after: -3 })), /ADMIN_AUDIT_DATA_INVALID/);
    assert.throws(() => projectRow(row({ config_version_after: 1.5 })), /ADMIN_AUDIT_DATA_INVALID/);
});

test('损坏的行数据整包拒绝，不做降级渲染', () => {
    const broken = [
        row({ id: 'not-a-uuid' }),
        row({ resource_id: 'x' }),
        row({ resource_type: 'user' }),
        row({ action: 'promote' }),
        row({ outcome: 'maybe' }),
        row({ actor_user_id: 'x' }),
        row({ actor_email_masked: 'leaked@example.test' }),
        row({ reason_code: 'has space' }),
        row({ request_id: 'x'.repeat(65) }),
        row({ change_summary_keys: 'enabled' }),
        row({ change_summary_keys: Array.from({ length: MAX_KEYS + 1 }, (_, i) => `k${i}`) }),
        row({ change_summary_keys: ['ok', 'bad key'] }),
        row({ cursor_time: '2026-11-30 08:00:00' }),
    ];
    for (const item of broken) assert.throws(() => projectRow(item), /ADMIN_AUDIT_DATA_INVALID/);
});

test('信封声明只读、不开放变更值，并给出字段边界', () => {
    const envelope = auditPageEnvelope({ items: [projectRow(row())], nextCursor: null }, 'req-1', '2026-11-30T08:10:00.000Z');
    assert.equal(envelope.ok, true);
    assert.equal(envelope.error, null);
    assert.equal(envelope.meta.source, 'api');
    assert.equal(envelope.meta.mock, false);
    assert.equal(envelope.meta.writesAvailable, false);
    assert.equal(envelope.meta.contractVersion, 'admin_audit_read_v1');
    assert.deepEqual(envelope.meta.capabilities, { auditRead: true, changeSummaryValuesRead: false, auditActions: false });
    assert.equal(envelope.meta.fieldBoundary.changeSummary, 'keysOnly');
    assert.equal(envelope.meta.fieldBoundary.actorEmailMasked, true);
    assert.ok(envelope.meta.fieldBoundary.excluded.includes('changeSummaryValues'));
});

test('读取多取一条用于判断下一页，并以只读可重复读事务执行', async () => {
    const rows = [row(), row({ id: '44444444-4444-4444-8444-444444444444', cursor_time: '2026-11-30T07:59:00.000000Z' })];
    let options = null;
    let calls = 0;
    const database = {
        transaction: async (run, settings) => {
            options = settings;
            return run({
                execute: async () => {
                    calls += 1;
                    // 第一次是 SET LOCAL statement_timeout，第二次才是查询。
                    return calls === 1 ? { rows: [] } : { rows };
                },
            });
        },
    };
    const projection = createAdminAuditProjectionRead({ database });
    const page = await projection.read(params({ limit: '1' }));
    assert.deepEqual(options, { isolationLevel: 'repeatable read', accessMode: 'read only' });
    assert.equal(page.data.items.length, 1);
    assert.equal(typeof page.data.nextCursor, 'string');
    const next = await projection.read(params({ limit: '1', cursor: page.data.nextCursor }));
    assert.equal(next.data.items.length, 1);
});
