'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const {
    MAX_LIMIT, ProviderCallsQueryError, parseQuery, projectRow, providerCallsEnvelope, createAdminProviderCallsRead,
} = require('../lib/server/adminProviderCallsRead');

const TASK_ID = '11111111-1111-4111-8111-111111111111';
const CALL_ID = '22222222-2222-4222-8222-222222222222';

function row(overrides = {}) {
    return {
        id: CALL_ID,
        task_id: TASK_ID,
        attempt_no: 1,
        provider_name: 'myvigna',
        provider_job_id: 'job-abc',
        status: 'succeeded',
        recovery_attempts: 0,
        last_error_code: null,
        adapter_type: 'myvigna-image',
        adapter_version: '1.2.0',
        upstream_model_name: 'gpt-image-2.6-flare',
        operation_profile: 'image.generate',
        logical_model_id: 'image.generate',
        binding_version: 3,
        credential_ref_version: 0,
        provider_config_version: 2,
        lease_expires_at: null,
        available_at: new Date('2026-12-01T02:00:00.000Z'),
        created_at: new Date('2026-12-01T02:00:00.000Z'),
        updated_at: new Date('2026-12-01T02:01:00.000Z'),
        ...overrides,
    };
}

function params(input = {}) {
    const search = new URLSearchParams();
    for (const [key, value] of Object.entries(input)) search.set(key, value);
    return search;
}

function databaseOf(rows) {
    const calls = [];
    return {
        calls,
        db: {
            transaction: async (run, options) => {
                calls.push({ kind: 'transaction', options });
                let executed = 0;
                return run({
                    execute: async () => {
                        executed += 1;
                        calls.push({ kind: 'execute', index: executed });
                        // 第一条是 SET LOCAL statement_timeout，第二条才是真正的投影查询。
                        return { rows: executed === 1 ? [] : rows };
                    },
                });
            },
        },
    };
}

test('taskId 必填：缺省、非 uuid、重复、未知参数一律拒绝', () => {
    assert.equal(parseQuery(params({ taskId: TASK_ID })).limit, 20);
    const invalid = [
        params(),
        params({ limit: '10' }),
        params({ taskId: 'not-a-uuid' }),
        params({ taskId: TASK_ID, limit: '0' }),
        params({ taskId: TASK_ID, limit: '51' }),
        params({ taskId: TASK_ID, limit: '2.5' }),
        params({ taskId: TASK_ID, unexpected: '1' }),
    ];
    for (const search of invalid) assert.throws(() => parseQuery(search), ProviderCallsQueryError);
    assert.throws(() => parseQuery(new URLSearchParams(`taskId=${TASK_ID}&taskId=${TASK_ID}`)), ProviderCallsQueryError);
    assert.throws(() => parseQuery(null), ProviderCallsQueryError);
});

test('projectRow 逐字段映射并拒绝损坏行（尝试序号 0、未知状态、非法错误码）', () => {
    const item = projectRow(row());
    assert.equal(item.callId, CALL_ID);
    assert.equal(item.attemptNo, 1);
    assert.equal(item.adapterType, 'myvigna-image');
    assert.equal(item.bindingVersion, 3);
    assert.equal(item.credentialRefVersion, 0);
    assert.equal(item.providerConfigVersion, 2);
    assert.equal(item.availableAt, '2026-12-01T02:00:00.000Z');
    assert.equal(item.leaseExpiresAt, null);

    for (const broken of [
        row({ attempt_no: 0 }),
        row({ status: 'retrying' }),
        row({ last_error_code: 'lowercase_code' }),
        row({ id: 'nope' }),
        row({ binding_version: 0 }),
        row({ updated_at: null }),
    ]) {
        assert.throws(() => projectRow(broken), /ADMIN_PROVIDER_CALLS_DATA_INVALID/);
    }
});

test('信封显式声明能力位与字段边界，且不含幂等键/租约令牌/宿主机身份', () => {
    const envelope = providerCallsEnvelope({ items: [], truncated: false }, 'req-1', '2026-12-01T02:00:00.000Z',
        { taskId: TASK_ID, limit: 20 });
    assert.equal(envelope.data.taskId, TASK_ID);
    assert.deepEqual(envelope.meta.capabilities, { providerCallsRead: true, taskActions: false });
    assert.equal(envelope.meta.writesAvailable, false);
    for (const key of ['idempotencyKey', 'leaseToken', 'workerId']) {
        assert.ok(envelope.meta.fieldBoundary.excluded.includes(key), `字段边界必须声明排除 ${key}`);
    }
    const text = JSON.stringify(envelope);
    assert.ok(!text.includes('idempotency_key'));
    assert.ok(!text.includes('lease_token'));
    assert.ok(!text.includes('worker_id'));
});

test('读取走只读事务，多取一行用于判断截断', async () => {
    const { db, calls } = databaseOf([row(), row({ id: '33333333-3333-4333-8333-333333333333', attempt_no: 2 })]);
    const result = await createAdminProviderCallsRead({ database: db }).read(params({ taskId: TASK_ID, limit: '1' }));
    assert.equal(result.data.items.length, 1);
    assert.equal(result.data.truncated, true);
    const transaction = calls.find(call => call.kind === 'transaction');
    assert.deepEqual(transaction.options, { isolationLevel: 'repeatable read', accessMode: 'read only' });
    // 第一条执行必须是语句超时，别让慢查询把连接池占住。
    assert.equal(calls.filter(call => call.kind === 'execute').length, 2);
});

test('不足一页时 truncated 为 false；驱动未返回行数组时按空页处理（与任务列表口径一致）', async () => {
    const ok = await createAdminProviderCallsRead({ database: databaseOf([row()]).db })
        .read(params({ taskId: TASK_ID, limit: String(MAX_LIMIT) }));
    assert.equal(ok.data.truncated, false);
    assert.equal(ok.data.items.length, 1);

    // 这是"该任务从未派发"的正常形态，与服务端其余只读投影保持一致，不额外 raise。
    const empty = await createAdminProviderCallsRead({ database: databaseOf(undefined).db })
        .read(params({ taskId: TASK_ID }));
    assert.deepEqual(empty.data.items, []);
    assert.equal(empty.data.truncated, false);
});
