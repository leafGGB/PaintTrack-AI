'use strict';

// `--reclaim-content` 的准入边界：作业已经产出、只是本地没把文件取回来时，
// 允许再排一次队取回内容，且**不占恢复预算**（它不是"再执行一次"）。
// 这组用例守两条线：① 只有显式开启才走这条路；② 调用一旦被判失败，绝不开回 accepted。
const test = require('node:test');
const assert = require('node:assert/strict');

const {
    RESUME_CODES,
    TaskResumeError,
    requeueTaskForResume,
} = require('../lib/server/worker/taskResume');

const TASK_ID = '67c5cd88-daab-4f91-b631-a8520dc83fa5';

function taskRow(overrides = {}) {
    return {
        id: TASK_ID,
        status: 'failed',
        attempts: 5,
        max_attempts: 3,
        // 恢复预算已经用满：这正是需要"只取回内容"这条窄路的场景。
        resume_count: 3,
        cancel_requested_at: null,
        last_error: 'TRIAL_RUN_STOPPED',
        ...overrides,
    };
}

function callRow(overrides = {}) {
    return {
        id: 'call-video-1',
        status: 'accepted',
        provider_job_id: 'task_ADjv2Y30yjxCeqqECWUzLWtLaHToccIg',
        last_error_code: 'NETWORK_TIMEOUT',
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
                const reclaim = params[3] === true;
                const grantSlot = params[4] === true;
                return {
                    rowCount: 1,
                    rows: [{
                        id: TASK_ID,
                        status: 'queued',
                        attempts: task.attempts,
                        resume_count: reclaim ? task.resume_count : task.resume_count + 1,
                        max_attempts: grantSlot ? task.max_attempts + 1 : task.max_attempts,
                    }],
                };
            }
            throw new Error(`unexpected SQL: ${trimmed}`);
        },
        release() {},
    };
    return { statements, async connect() { return client; } };
}

function taskUpdate(statements) {
    return statements.find(statement => /UPDATE generation_tasks/i.test(statement.text));
}

test('预算用满时，显式内容取回仍然放行，且不递增恢复次数', async () => {
    const database = fakeDatabase();
    const outcome = await requeueTaskForResume(database, {
        taskId: TASK_ID,
        commit: false,
        reclaimContent: true,
    });

    assert.equal(outcome.status, 'queued');
    assert.equal(outcome.contentReclaim, true);
    // 递增与否由 SQL 里的 CASE 决定：这里同时校验语句与参数，防止有人把 CASE 删掉。
    const update = taskUpdate(database.statements);
    assert.match(update.text, /resume_count = CASE WHEN \$4::boolean THEN resume_count ELSE resume_count \+ 1 END/);
    // 这条记录还有余量（attempts 5 - resume_count 3 = 2 < max_attempts 3），不需要补名额。
    assert.equal(outcome.claimSlotGranted, false);
    assert.deepEqual(update.params, [TASK_ID, 'queued', 'failed', true, false]);
});

// 真实事故：attempts=6 / resume_count=3 / max_attempts=3，恰好顶在
// `attempts <= max_attempts + resume_count` 这个 CHECK 上。过去的 reclaim 只把状态改回 queued，
// 领取查询 `attempts - resume_count < max_attempts` 依然查不到它，Worker 空转十分钟、零次上游请求，
// 看起来像轮询坏了。这里守住"额满时必须补一个领取名额"。
test('额满的内容取回会补一个领取名额，且只补一个', async () => {
    const database = fakeDatabase({ task: taskRow({ attempts: 6, resume_count: 3 }) });
    const outcome = await requeueTaskForResume(database, {
        taskId: TASK_ID,
        commit: false,
        reclaimContent: true,
    });

    assert.equal(outcome.claimSlotGranted, true);
    assert.equal(outcome.maxAttempts, 4);
    // 恢复次数如实不动：取回内容不是"再执行一次"。
    assert.equal(outcome.resumeCount, 3);
    const update = taskUpdate(database.statements);
    assert.match(update.text, /max_attempts = CASE WHEN \$5::boolean THEN max_attempts \+ 1 ELSE max_attempts END/);
    assert.deepEqual(update.params, [TASK_ID, 'queued', 'failed', true, true]);
    // 补完之后领取条件成立：6 - 3 = 3 < 4；领取一次后 7 - 3 = 4，第二次就领不动了。
    assert.ok(6 - 3 < 4);
    assert.equal(7 - 3 < 4, false);
});

test('额满的普通恢复不补名额（它递增 resume_count，靠恢复次数自己抬上限）', async () => {
    const database = fakeDatabase({ task: taskRow({ attempts: 5, resume_count: 2 }) });
    const outcome = await requeueTaskForResume(database, { taskId: TASK_ID, commit: false });

    assert.equal(outcome.claimSlotGranted, false);
    const update = taskUpdate(database.statements);
    assert.deepEqual(update.params, [TASK_ID, 'queued', 'failed', false, false]);
});

// 真实事故现场：回收过一次、状态已经是 queued，但额满让它一步都领不出来。
// 这种行不改库就只能等人工 SQL，所以内容取回必须能二次进入并补名额。
test('僵尸行：已经 queued 但额满，内容取回仍然补一个领取名额', async () => {
    const database = fakeDatabase({ task: taskRow({ status: 'queued', attempts: 6, resume_count: 3 }) });
    const outcome = await requeueTaskForResume(database, {
        taskId: TASK_ID,
        commit: false,
        reclaimContent: true,
    });

    assert.equal(outcome.status, 'queued');
    assert.equal(outcome.claimSlotGranted, true);
    assert.equal(outcome.maxAttempts, 4);
    const update = taskUpdate(database.statements);
    // 并发守卫用读到的原状态（queued），而不是写死 failed，否则这条 UPDATE 永远命中 0 行。
    assert.deepEqual(update.params, [TASK_ID, 'queued', 'queued', true, true]);
});

test('已经在队列里且还有名额时，内容取回被拒绝并给出正确指引', async () => {
    // 3 - 0 = 3 恰好额满，所以这里必须用 attempts=2 才代表"还有名额"的普通排队任务。
    const database = fakeDatabase({ task: taskRow({ status: 'queued', attempts: 2, resume_count: 0 }) });
    await assert.rejects(
        requeueTaskForResume(database, { taskId: TASK_ID, commit: false, reclaimContent: true }),
        (error) => {
            assert.equal(error.code, RESUME_CODES.TASK_NOT_FAILED);
            assert.match(error.message, /直接启动 Worker 即可/);
            return true;
        },
    );
    assert.equal(taskUpdate(database.statements), undefined);
});

test('同一个任务不开内容取回时，预算用满仍然拒绝', async () => {
    const database = fakeDatabase();
    await assert.rejects(
        requeueTaskForResume(database, { taskId: TASK_ID, commit: false }),
        (error) => {
            assert.ok(error instanceof TaskResumeError);
            assert.equal(error.code, RESUME_CODES.RESUME_BUDGET_EXHAUSTED);
            return true;
        },
    );
    assert.equal(taskUpdate(database.statements), undefined);
});

test('内容取回只接受仍为 accepted 的调用：被判失败的调用绝不开回', async () => {
    const database = fakeDatabase({
        call: callRow({ status: 'failed', last_error_code: 'AUTH_CONFIGURATION' }),
    });
    await assert.rejects(
        requeueTaskForResume(database, { taskId: TASK_ID, commit: false, reclaimContent: true }),
        (error) => {
            assert.equal(error.code, RESUME_CODES.CALL_NOT_RESUMABLE);
            assert.match(error.message, /内容取回只接受仍处于 accepted 的调用/);
            return true;
        },
    );
    // 关键：既没有重开调用，也没有把任务放回队列。
    assert.equal(database.statements.some(statement => /UPDATE provider_calls/i.test(statement.text)), false);
    assert.equal(taskUpdate(database.statements), undefined);
});

test('reclaimContent 必须是布尔值，避免"传了字符串就算开启"', async () => {
    const database = fakeDatabase();
    await assert.rejects(
        requeueTaskForResume(database, { taskId: TASK_ID, reclaimContent: 'yes' }),
        TypeError,
    );
});
