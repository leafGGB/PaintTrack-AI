'use strict';

// `--reopen-provider-unknown` 的准入边界：默认关闭，只有显式开启才允许把
// "我们无法归类"的失败开回 accepted。这组用例守的是"默认不变松"这条线——
// 一旦有人把它改成无条件放行，这里会立刻红。
const test = require('node:test');
const assert = require('node:assert/strict');

const {
    RESUME_CODES,
    TaskResumeError,
    isLocalOnlyFailure,
    requeueTaskForResume,
} = require('../lib/server/worker/taskResume');

const TASK_ID = '67c5cd88-daab-4f91-b631-a8520dc83fa5';

function taskRow(overrides = {}) {
    return {
        id: TASK_ID,
        status: 'failed',
        attempts: 1,
        max_attempts: 3,
        resume_count: 0,
        cancel_requested_at: null,
        last_error: 'PROVIDER_UNKNOWN',
        ...overrides,
    };
}

function callRow(overrides = {}) {
    return {
        id: 'call-video-1',
        status: 'failed',
        provider_job_id: 'task_ADjv2Y30yjxCeqqECWUzLWtLaHToccIg',
        last_error_code: 'PROVIDER_UNKNOWN',
        worker_id: null,
        available_at: new Date(Date.now() - 60_000),
        lease_expires_at: null,
        ...overrides,
    };
}

function fakeDatabase({ task = taskRow(), call = callRow() } = {}) {
    const statements = [];
    const client = {
        async query(text, params) {
            const trimmed = text.trim();
            statements.push({ text: trimmed, params });
            if (/^(BEGIN|COMMIT|ROLLBACK)$/i.test(trimmed)) return { rowCount: null, rows: [] };
            if (/FROM generation_tasks/i.test(trimmed)) return { rowCount: 1, rows: [task] };
            if (/FROM provider_calls/i.test(trimmed)) return { rowCount: 1, rows: [call] };
            if (/UPDATE provider_calls/i.test(trimmed)) {
                return { rowCount: 1, rows: [{ id: call.id, status: 'accepted' }] };
            }
            if (/UPDATE generation_tasks/i.test(trimmed)) {
                return {
                    rowCount: 1,
                    rows: [{ id: TASK_ID, status: 'queued', attempts: task.attempts, resume_count: task.resume_count + 1 }],
                };
            }
            throw new Error(`unexpected SQL: ${trimmed}`);
        },
        release() {},
    };
    return { statements, async connect() { return client; } };
}

test('默认不认 PROVIDER_UNKNOWN：本地原因白名单没有被放宽', () => {
    assert.equal(isLocalOnlyFailure('PROVIDER_UNKNOWN'), false);
    assert.equal(isLocalOnlyFailure('PROVIDER_UNKNOWN', { allowUnclassified: false }), false);
});

test('显式开启后才认 PROVIDER_UNKNOWN，其余错误码行为不变', () => {
    assert.equal(isLocalOnlyFailure('PROVIDER_UNKNOWN', { allowUnclassified: true }), true);
    assert.equal(isLocalOnlyFailure('RESULT_FETCH_FAILED', { allowUnclassified: true }), true);
    // 上游明确判死的码即使开了开关也不能重开，否则会把"上游失败"这个事实涂掉。
    assert.equal(isLocalOnlyFailure('AUTH_CONFIGURATION', { allowUnclassified: true }), false);
    assert.equal(isLocalOnlyFailure('', { allowUnclassified: true }), false);
});

test('不带开关时，failed + PROVIDER_UNKNOWN 的调用仍被拒绝恢复', async () => {
    const database = fakeDatabase();

    await assert.rejects(
        requeueTaskForResume(database, { taskId: TASK_ID }),
        (error) => error instanceof TaskResumeError && error.code === RESUME_CODES.CALL_NOT_RESUMABLE,
    );
    // 被拒绝时不得留下任何写操作：只有事务包裹，没有 UPDATE。
    assert.equal(database.statements.some((s) => /^UPDATE/i.test(s.text)), false);
});

test('带开关时开回 accepted 并放回队列，且提交额度仍为 0（不碰 provider_job_id）', async () => {
    const database = fakeDatabase();

    const outcome = await requeueTaskForResume(database, { taskId: TASK_ID, allowUnclassified: true });

    assert.equal(outcome.committed, true);
    assert.equal(outcome.status, 'queued');
    assert.equal(outcome.providerJobId, 'task_ADjv2Y30yjxCeqqECWUzLWtLaHToccIg');
    assert.deepEqual(outcome.reopened, { from: 'failed', errorCode: 'PROVIDER_UNKNOWN' });
    // 重开语句只改状态与租约字段，绝不写 provider_job_id —— 写它等于换一个作业。
    const reopen = database.statements.find((s) => /UPDATE provider_calls/i.test(s.text));
    assert.ok(reopen, '必须真的执行了重开语句');
    assert.doesNotMatch(reopen.text, /provider_job_id\s*=/i);
});

test('开关不改变其它拒绝条件：调用已 succeeded 时依然不可恢复', async () => {
    const database = fakeDatabase({ call: callRow({ status: 'succeeded' }) });

    await assert.rejects(
        requeueTaskForResume(database, { taskId: TASK_ID, allowUnclassified: true }),
        (error) => error.code === RESUME_CODES.CALL_NOT_RESUMABLE,
    );
});

test('开关不改变恢复次数上限：resume_count 已达 max_attempts 时仍拒绝', async () => {
    const database = fakeDatabase({ task: taskRow({ resume_count: 3 }) });

    await assert.rejects(
        requeueTaskForResume(database, { taskId: TASK_ID, allowUnclassified: true }),
        (error) => error.code === RESUME_CODES.RESUME_BUDGET_EXHAUSTED,
    );
});
