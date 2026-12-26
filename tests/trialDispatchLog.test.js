'use strict';

// #170 派发日志的离线验证：用假连接池，不连数据库。
// 覆盖：写入参数、序号冲突、驱动错误折算、参数校验、不泄露驱动消息。

const test = require('node:test');
const assert = require('node:assert/strict');

const { TRIAL_DISPATCH_LOG_CODES, createTrialDispatchLog } = require('../lib/server/providers/trialDispatchLog');

function fakePool(handler) {
    const queries = [];
    return {
        queries,
        async query(text, params) {
            queries.push({ text, params });
            return handler ? handler(text, params) : { rowCount: 1, rows: [] };
        },
    };
}

test('每次派发写入一行，permitId 去除首尾空白', async () => {
    const pool = fakePool();
    const log = createTrialDispatchLog({ pool });

    await log.record({ permitId: '  trial-2026-11-24-1  ', operation: 'query', sequence: 2 });

    assert.equal(pool.queries.length, 1);
    assert.deepEqual(pool.queries[0].params, ['trial-2026-11-24-1', null, 'query', 2]);
    assert.match(pool.queries[0].text, /INSERT INTO trial_dispatch_log/i);
    assert.match(pool.queries[0].text, /VALUES \(\$1, \$2, \$3, \$4\)/);
    // 回归护栏：`ON CONFLICT` 的推断需要 Worker 没有的表权限（真实 PG 上 42501），
    // 一旦有人把它加回来，Worker 就会在派发前被 fail-closed 挡死。
    assert.doesNotMatch(pool.queries[0].text, /ON CONFLICT/i);
});

test('合法 taskId 原样写入，供与 provider_calls.task_id 对账', async () => {
    const pool = fakePool();
    const log = createTrialDispatchLog({ pool });
    const taskId = '2b5c1f30-9d47-4a61-8c0e-1f7a6d5b3e92';

    await log.record({ permitId: 'permit-task', taskId, operation: 'submit', sequence: 1 });

    assert.deepEqual(pool.queries[0].params, ['permit-task', taskId, 'submit', 1]);
});

test('taskId 非法或缺失时降级为 NULL，绝不因此阻断派发', async () => {
    const pool = fakePool();
    const log = createTrialDispatchLog({ pool });

    // 这里刻意不抛错：策略层把 record 的错误视为"记账失败"并整轮停机，
    // 若对账字段能触发停机，等于用一个辅助列把真实请求憋回去。
    await log.record({ permitId: 'p', taskId: 'job-1', operation: 'submit', sequence: 1 });
    await log.record({ permitId: 'p', taskId: 42, operation: 'query', sequence: 1 });
    await log.record({ permitId: 'p', operation: 'download', sequence: 1 });

    assert.deepEqual(pool.queries.map((q) => q.params[1]), [null, null, null]);
    assert.equal(pool.queries.length, 3);
});

test('序号冲突（0 行受影响）报 SEQUENCE_CONFLICT，不静默放过', async () => {
    const log = createTrialDispatchLog({ pool: fakePool(() => ({ rowCount: 0, rows: [] })) });

    await assert.rejects(
        log.record({ permitId: 'permit-a', operation: 'submit', sequence: 1 }),
        { code: TRIAL_DISPATCH_LOG_CODES.SEQUENCE_CONFLICT },
    );
});

test('唯一约束冲突（23505）折算为 SEQUENCE_CONFLICT，而不是"数据库不可用"', async () => {
    // 没有 ON CONFLICT 之后，并发/重放的冲突由唯一索引抛出 23505 来表达。
    const conflict = new Error('duplicate key value violates unique constraint "trial_dispatch_log_dispatch_unique"');
    conflict.code = '23505';
    const log = createTrialDispatchLog({ pool: fakePool(() => { throw conflict; }) });

    await assert.rejects(
        log.record({ permitId: 'permit-dup', operation: 'submit', sequence: 1 }),
        { code: TRIAL_DISPATCH_LOG_CODES.SEQUENCE_CONFLICT },
    );
});

test('驱动未返回 rowCount 时不臆测为冲突', async () => {
    const log = createTrialDispatchLog({ pool: fakePool(() => ({})) });
    assert.deepEqual(await log.record({ permitId: 'permit-b', operation: 'download', sequence: 1 }), { recorded: true });
});

test('数据库错误折算为稳定错误码，且不把驱动消息带出去', async () => {
    const leaky = new Error('password=should-not-leak host=127.0.0.1');
    leaky.code = 'ECONNREFUSED';
    const log = createTrialDispatchLog({ pool: fakePool(() => { throw leaky; }) });

    await assert.rejects(
        log.record({ permitId: 'permit-c', operation: 'submit', sequence: 1 }),
        (error) => {
            assert.equal(error.code, TRIAL_DISPATCH_LOG_CODES.UNAVAILABLE);
            assert.equal(error.message, 'TRIAL_DISPATCH_LOG_UNAVAILABLE');
            assert.equal(error.retryable, false);
            // 原始错误不进 message、不进 cause：这条路径的错误会写日志。
            assert.equal(error.cause, undefined);
            assert.ok(!error.message.includes('password'));
            return true;
        },
    );
});

test('参数非法直接拒绝，不产生数据库调用', async () => {
    const pool = fakePool();
    const log = createTrialDispatchLog({ pool });

    await assert.rejects(log.record({ permitId: '   ', operation: 'submit', sequence: 1 }), TypeError);
    await assert.rejects(log.record({ permitId: 'x'.repeat(129), operation: 'submit', sequence: 1 }), TypeError);
    await assert.rejects(log.record({ permitId: 'p', operation: 'cancel', sequence: 1 }), TypeError);
    await assert.rejects(log.record({ permitId: 'p', operation: 'submit', sequence: 0 }), TypeError);
    await assert.rejects(log.record({ permitId: 'p', operation: 'submit', sequence: 1.5 }), TypeError);
    assert.deepEqual(pool.queries, []);
});

test('缺少可用的连接池时构造即失败', () => {
    assert.throws(() => createTrialDispatchLog(), TypeError);
    assert.throws(() => createTrialDispatchLog({ pool: {} }), TypeError);
});
