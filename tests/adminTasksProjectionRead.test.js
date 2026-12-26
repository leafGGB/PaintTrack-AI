'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const {
    MAX_ERROR_CHARS, TasksQueryError, parseQuery, projectRow, tasksPageEnvelope, createAdminTasksProjectionRead,
} = require('../lib/server/adminTasksProjectionRead');

const TASK_ID = '11111111-1111-4111-8111-111111111111';
const OWNER_ID = '33333333-3333-4333-8333-333333333333';
const ASSET_ID = '22222222-2222-4222-8222-222222222222';

function row(overrides = {}) {
    return {
        id: TASK_ID,
        task_type: 'image.generate',
        status: 'succeeded',
        attempts: 1,
        max_attempts: 3,
        resume_count: 0,
        created_at: new Date('2026-11-30T08:00:00.000Z'),
        updated_at: new Date('2026-11-30T08:00:05.000Z'),
        completed_at: new Date('2026-11-30T08:00:05.000Z'),
        cancel_requested_at: null,
        lease_expires_at: null,
        logical_model_id: 'local-mock-image',
        route_snapshot_version: 1,
        result_media_type: 'image',
        result_size_bytes: '2048',
        result_archive: 'ready',
        result_asset_id: ASSET_ID,
        last_error: null,
        last_error_truncated: false,
        owner_id: OWNER_ID,
        owner_email_masked: 'us***@example.test',
        cursor_time: '2026-11-30T08:00:00.000000Z',
        ...overrides,
    };
}

function params(input = {}) {
    const search = new URLSearchParams();
    for (const [key, value] of Object.entries(input)) search.set(key, value);
    return search;
}

test('查询参数默认值：全部状态、全部类型、20 条、无游标', () => {
    const query = parseQuery(params());
    assert.equal(query.status, null);
    assert.equal(query.taskType, null);
    assert.equal(query.ownerEmail, null);
    assert.equal(query.limit, 20);
    assert.equal(query.cursor, null);
});

test('任务类型按媒体映射到真实 task_type，筛选指纹随条件变化', () => {
    assert.equal(parseQuery(params({ taskType: 'image' })).taskType, 'image.generate');
    assert.equal(parseQuery(params({ taskType: 'video' })).taskType, 'video.generate');
    const a = parseQuery(params({ status: 'failed' }));
    const b = parseQuery(params({ status: 'running' }));
    assert.notEqual(a.fingerprint, b.fingerprint);
});

test('非法筛选、未知参数与重复参数一律拒绝', () => {
    const invalid = [
        params({ status: 'unknown' }),
        params({ taskType: 'audio' }),
        params({ limit: '0' }),
        params({ limit: '51' }),
        params({ limit: '2.5' }),
        params({ ownerEmail: 'not-an-email' }),
        params({ ownerEmail: 'a@b' }),
        params({ unexpected: '1' }),
    ];
    for (const search of invalid) assert.throws(() => parseQuery(search), TasksQueryError);
    const repeated = new URLSearchParams('status=all&status=all');
    assert.throws(() => parseQuery(repeated), TasksQueryError);
    assert.throws(() => parseQuery(null), TasksQueryError);
});

test('游标必须与当前筛选条件绑定，跨筛选或篡改均拒绝', () => {
    const first = parseQuery(params({ status: 'failed' }));
    const fingerprint = first.fingerprint;
    const encoded = Buffer.from(JSON.stringify({
        v: 1, f: fingerprint, t: '2026-11-30T08:00:00.000000Z', i: TASK_ID,
    })).toString('base64url');
    const parsed = parseQuery(params({ status: 'failed', cursor: encoded }));
    assert.deepEqual(parsed.cursor, { cursorTime: '2026-11-30T08:00:00.000000Z', id: TASK_ID });

    // 换一个筛选条件复用同一游标：必须拒绝，否则会跳行或重复。
    assert.throws(() => parseQuery(params({ status: 'running', cursor: encoded })), TasksQueryError);
    // 结构/格式非法的游标：版本、时间格式、ID 形态或编码字符集任一不符即拒绝。
    const malformed = [
        { v: 2, f: fingerprint, t: '2026-11-30T08:00:00.000000Z', i: TASK_ID },
        { v: 1, f: fingerprint, t: '2026-11-30T08:00:00Z', i: TASK_ID },
        { v: 1, f: fingerprint, t: '2026-11-30T08:00:00.000000Z', i: 'not-a-uuid' },
        { v: 1, f: 'failed|x|', t: '2026-11-30T08:00:00.000000Z', i: TASK_ID },
    ];
    for (const payload of malformed) {
        const bad = Buffer.from(JSON.stringify(payload)).toString('base64url');
        assert.throws(() => parseQuery(params({ status: 'failed', cursor: bad })), TasksQueryError);
    }
    assert.throws(() => parseQuery(params({ status: 'failed', cursor: 'not*cursor' })), TasksQueryError);
});

test('核对范围只接受 frozen，参与游标指纹绑定', () => {
    assert.equal(parseQuery(params()).review, null);
    assert.equal(parseQuery(params({ review: 'frozen' })).review, 'frozen');
    // 刻意不支持 review=all：客户端不传参数即"全部"，避免多一个合法值带来歧义。
    for (const bad of ['all', 'frozenx', 'FROZEN', '']) {
        assert.throws(() => parseQuery(params({ review: bad })), TasksQueryError, bad);
    }
    assert.notEqual(parseQuery(params({ status: 'failed' })).fingerprint, parseQuery(params({ review: 'frozen' })).fingerprint);

    const frozen = parseQuery(params({ review: 'frozen' }));
    const encoded = Buffer.from(JSON.stringify({
        v: 1, f: frozen.fingerprint, t: '2026-11-30T08:00:00.000000Z', i: TASK_ID,
    })).toString('base64url');
    assert.doesNotThrow(() => parseQuery(params({ review: 'frozen', cursor: encoded })));
    // 同一游标去掉 review 复用必须拒绝，否则会跳行/重复。
    assert.throws(() => parseQuery(params({ cursor: encoded })), TasksQueryError);
});

test('投影只输出白名单字段，且不包含 payload、幂等键、租约令牌与路由快照', () => {
    const item = projectRow(row());
    assert.deepEqual(Object.keys(item).sort(), [
        'attempts', 'cancelRequestedAt', 'completedAt', 'createdAt', 'lastError', 'leaseExpiresAt',
        'logicalModelId', 'maxAttempts', 'owner', 'result', 'resumeCount', 'routeSnapshotVersion',
        'status', 'taskId', 'taskType', 'updatedAt',
    ]);
    assert.deepEqual(item.owner, { userId: OWNER_ID, emailMasked: 'us***@example.test' });
    assert.deepEqual(item.result, { mediaType: 'image', sizeBytes: 2048, archive: 'ready', assetId: ASSET_ID });
    assert.equal(item.lastError, null);
    assert.equal(item.createdAt, '2026-11-30T08:00:00.000Z');
});

test('最后错误按 200 字符截断并标记，结果缺失时为 null', () => {
    const long = projectRow(row({
        status: 'failed', result_media_type: null, result_size_bytes: null,
        result_archive: null, result_asset_id: null,
        last_error: 'x'.repeat(MAX_ERROR_CHARS), last_error_truncated: true,
    }));
    assert.equal(long.result, null);
    assert.equal(long.lastError.text.length, MAX_ERROR_CHARS);
    assert.equal(long.lastError.truncated, true);
    assert.throws(() => projectRow(row({ last_error: 'y'.repeat(MAX_ERROR_CHARS + 1) })), /ADMIN_TASKS_DATA_INVALID/);
});

test('损坏的行数据整包拒绝，不做降级渲染', () => {
    const broken = [
        row({ id: 'not-a-uuid' }),
        row({ status: 'done' }),
        row({ attempts: -1 }),
        row({ owner_id: 'x' }),
        row({ owner_email_masked: 'leaked@example.test' }),
        row({ cursor_time: '2026-11-30 08:00:00' }),
        row({ result_media_type: 'audio' }),
        row({ result_size_bytes: '12.5' }),
        row({ result_asset_id: 'not-a-uuid' }),
        row({ logical_model_id: 'Bad Model' }),
        row({ route_snapshot_version: 0 }),
    ];
    for (const item of broken) assert.throws(() => projectRow(item), /ADMIN_TASKS_DATA_INVALID/);
});

test('信封声明只读、不暴露上游调用明细，并给出字段边界', () => {
    const envelope = tasksPageEnvelope({ items: [projectRow(row())], nextCursor: null }, 'req-1', '2026-11-30T08:10:00.000Z');
    assert.equal(envelope.ok, true);
    assert.equal(envelope.error, null);
    assert.equal(envelope.meta.source, 'api');
    assert.equal(envelope.meta.mock, false);
    assert.equal(envelope.meta.writesAvailable, false);
    assert.equal(envelope.meta.contractVersion, 'admin_tasks_read_v1');
    assert.deepEqual(envelope.meta.capabilities, { tasksRead: true, providerCallsRead: false, taskActions: false });
    assert.equal(envelope.meta.fieldBoundary.ownerEmailMasked, true);
    assert.ok(envelope.meta.fieldBoundary.excluded.includes('payload'));
});

test('读取多取一条用于判断下一页，并以只读可重复读事务执行', async () => {
    const rows = [row(), row({ id: '44444444-4444-4444-8444-444444444444', cursor_time: '2026-11-30T07:59:00.000000Z' })];
    let options = null;
    let selects = 0;
    const database = {
        transaction: async (run, settings) => {
            options = settings;
            return run({
                execute: async () => {
                    selects += 1;
                    return selects === 1 ? { rows: [] } : { rows };
                },
            });
        },
    };
    const projection = createAdminTasksProjectionRead({ database });
    const page = await projection.read(params({ limit: '1' }));
    assert.deepEqual(options, { isolationLevel: 'repeatable read', accessMode: 'read only' });
    assert.equal(page.data.items.length, 1);
    assert.equal(typeof page.data.nextCursor, 'string');
    // 游标只能在同一筛选条件下复用。
    const next = await projection.read(params({ limit: '1', cursor: page.data.nextCursor }));
    assert.equal(next.data.items.length, 1);
});
