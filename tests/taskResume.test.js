const test = require('node:test');
const assert = require('node:assert/strict');

const { RESUME_CODES, TaskResumeError, requeueTaskForResume } = require('../lib/server/worker/taskResume');

const TASK_ID = '4cbf02f1-e818-4a61-9115-83e2526708cb';

function taskRow(overrides = {}) {
    return {
        id: TASK_ID,
        status: 'failed',
        attempts: 1,
        max_attempts: 3,
        resume_count: 0,
        cancel_requested_at: null,
        last_error: 'RESULT_FETCH_FAILED',
        ...overrides,
    };
}

function callRow(overrides = {}) {
    return {
        id: 'call-1',
        status: 'accepted',
        provider_job_id: 'imgtask_540193859a5b6316300c1730182dba4da06e00c9',
        last_error_code: null,
        worker_id: null,
        available_at: new Date(Date.now() - 60_000),
        lease_expires_at: null,
        ...overrides,
    };
}

// 只做 SQL 路由的假连接：记录每条语句，便于断言"改了什么、没改什么"。
function fakeDatabase({ task = taskRow(), call = callRow(), updateRowCount = 1, reopenRowCount = 1, releaseRowCount = 1 } = {}) {
    const statements = [];
    let released = 0;
    const client = {
        async query(text, params) {
            const trimmed = text.trim();
            statements.push({ text: trimmed, params });
            if (/^(BEGIN|COMMIT|ROLLBACK)$/i.test(trimmed)) return { rowCount: null, rows: [] };
            if (/FROM generation_tasks/i.test(trimmed)) {
                return task ? { rowCount: 1, rows: [task] } : { rowCount: 0, rows: [] };
            }
            if (/FROM provider_calls/i.test(trimmed)) {
                return call ? { rowCount: 1, rows: [call] } : { rowCount: 0, rows: [] };
            }
            if (/UPDATE provider_calls/i.test(trimmed)) {
                // 两条语句都叫 UPDATE provider_calls：靠"是否校验租约到期"区分，
                // 免得测试把释放过期租约和"开回 accepted"混为一谈。
                const rowCount = /lease_expires_at <= now\(\)/.test(trimmed) ? releaseRowCount : reopenRowCount;
                return rowCount === 1
                    ? { rowCount: 1, rows: [{ id: 'call-1', status: 'accepted' }] }
                    : { rowCount: 0, rows: [] };
            }
            if (/UPDATE generation_tasks/i.test(trimmed)) {
                return updateRowCount === 1
                    ? {
                        rowCount: 1,
                        rows: [{
                            id: TASK_ID,
                            status: 'queued',
                            attempts: task.attempts,
                            resume_count: (task.resume_count ?? 0) + 1,
                        }],
                    }
                    : { rowCount: 0, rows: [] };
            }
            throw new Error(`unexpected SQL: ${trimmed}`);
        },
        release() { released += 1; },
    };
    return {
        statements,
        async connect() { return client; },
        get released() { return released; },
    };
}

function transactionNames(database) {
    return database.statements
        .map((statement) => statement.text)
        .filter((text) => /^(BEGIN|COMMIT|ROLLBACK)$/i.test(text));
}

test('恢复失败任务：把任务放回队列并保留已受理调用', async () => {
    const database = fakeDatabase();
    const outcome = await requeueTaskForResume(database, { taskId: TASK_ID });

    assert.equal(outcome.committed, true);
    assert.equal(outcome.status, 'queued');
    assert.equal(outcome.callId, 'call-1');
    assert.equal(outcome.providerJobId, 'imgtask_540193859a5b6316300c1730182dba4da06e00c9');
    // 旧原因码从任务行搬到这里，供操作者留存；审计记录仍在 provider_calls 上。
    assert.equal(outcome.previousError, 'RESULT_FETCH_FAILED');
    assert.deepEqual(transactionNames(database), ['BEGIN', 'COMMIT']);

    const update = database.statements.find((statement) => /UPDATE generation_tasks/i.test(statement.text));
    assert.ok(update, '应当更新任务状态');
    // accepted 档只动任务行：provider_calls 一个字节都不写，避免任何"重提"的嫌疑。
    assert.equal(database.statements.some((statement) => /UPDATE provider_calls/i.test(statement.text)), false);
    assert.equal(outcome.reopened, null);
    assert.deepEqual(update.params, [TASK_ID, 'queued', 'failed', false, false]);
    assert.match(update.text, /lease_token = NULL/i);
    assert.match(update.text, /completed_at = NULL/i);
    // 状态条件写在 UPDATE 里：即便期间有人改了状态，也不会被这次恢复覆盖。
    assert.match(update.text, /WHERE id = \$1::uuid AND status = \$3/i);
});

test('预演不落库：同一路径校验后整体回滚', async () => {
    const database = fakeDatabase();
    const outcome = await requeueTaskForResume(database, { taskId: TASK_ID, commit: false });

    assert.equal(outcome.committed, false);
    assert.equal(outcome.providerJobId, 'imgtask_540193859a5b6316300c1730182dba4da06e00c9');
    // 预演走的是同一条 UPDATE，只是最后回滚，所以结论可信。
    assert.equal(database.statements.some((statement) => /UPDATE generation_tasks/i.test(statement.text)), true);
    assert.deepEqual(transactionNames(database), ['BEGIN', 'ROLLBACK']);
});

test('拒绝非 failed 任务', async () => {
    for (const status of ['queued', 'running', 'succeeded', 'cancelled']) {
        const database = fakeDatabase({ task: taskRow({ status }) });
        await assert.rejects(
            requeueTaskForResume(database, { taskId: TASK_ID }),
            (error) => error instanceof TaskResumeError && error.code === RESUME_CODES.TASK_NOT_FAILED,
            `status=${status} 必须被拒绝`,
        );
        assert.equal(database.statements.some((statement) => /UPDATE generation_tasks/i.test(statement.text)), false);
    }
});

test('拒绝不存在的任务', async () => {
    const database = fakeDatabase({ task: null });
    await assert.rejects(
        requeueTaskForResume(database, { taskId: TASK_ID }),
        (error) => error.code === RESUME_CODES.TASK_NOT_FOUND,
    );
});

test('带取消意图只允许窄范围取回仍 accepted 的原作业', async () => {
    const database = fakeDatabase({ task: taskRow({ cancel_requested_at: new Date() }) });
    const outcome = await requeueTaskForResume(database, { taskId: TASK_ID, reclaimContent: true });

    assert.equal(outcome.status, 'queued');
    assert.equal(outcome.contentReclaim, true);
    assert.equal(outcome.providerJobId, callRow().provider_job_id);
    assert.equal(database.statements.some(statement => /UPDATE provider_calls/i.test(statement.text)), false);
    assert.ok(database.statements.some(statement => /UPDATE generation_tasks/i.test(statement.text)));

    const ordinary = fakeDatabase({ task: taskRow({ cancel_requested_at: new Date() }) });
    await assert.rejects(requeueTaskForResume(ordinary, { taskId: TASK_ID }),
        error => error instanceof TaskResumeError && error.code === RESUME_CODES.CANCEL_REQUESTED);
});

test('取消任务的内容取回拒绝 unknown 与 submitting，即使记录了 provider job id', async () => {
    for (const status of ['unknown', 'submitting']) {
        const database = fakeDatabase({ task: taskRow({ cancel_requested_at: new Date() }),
            call: callRow({ status, provider_job_id: 'uncertain-job' }) });
        await assert.rejects(requeueTaskForResume(database, { taskId: TASK_ID, reclaimContent: true }),
            error => error.code === RESUME_CODES.CALL_NOT_RESUMABLE, `status=${status}`);
        assert.equal(database.statements.some(statement => /UPDATE generation_tasks/i.test(statement.text)), false);
    }
});

// 0035 之前这条会被拒（依据是 attempts 已用尽），但那恰恰是最需要恢复的情形：
// 那次失败可能跟上游毫无关系（Worker 卡死、宿主停机），不该因此失去取回付费结果的机会。
test('执行次数已用尽仍然允许恢复：自动预算用尽不等于不能人工介入', async () => {
    const database = fakeDatabase({ task: taskRow({ attempts: 3, max_attempts: 3, resume_count: 0 }) });
    const outcome = await requeueTaskForResume(database, { taskId: TASK_ID });

    assert.equal(outcome.status, 'queued');
    assert.equal(outcome.resumeCount, 1);
    // 恢复本身不改 attempts：它只把执行额度上限抬高 1（0035 的 CHECK 允许 attempts <= max + resume）。
    const update = database.statements.find((statement) => /UPDATE generation_tasks/i.test(statement.text));
    // 普通恢复默认递增：CASE 只在显式内容取回（$4=true）时才跳过递增。
    assert.match(update.text, /CASE WHEN \$4::boolean THEN resume_count ELSE resume_count \+ 1 END/);
    assert.deepEqual(update.params, [TASK_ID, 'queued', 'failed', false, false]);
    // 只允许改 max_attempts（补领取名额那一列），执行计数器 attempts 本身绝不能被人工改写。
    // 断言要排除 `max_attempts = `，否则这条守卫会被列名里的子串误伤。
    assert.doesNotMatch(update.text, /(?<!max_)attempts = /);
    assert.deepEqual(transactionNames(database), ['BEGIN', 'COMMIT']);
});

test('人工恢复次数达到上限后拒绝，避免恢复变成无限重试', async () => {
    const database = fakeDatabase({ task: taskRow({ attempts: 6, max_attempts: 3, resume_count: 3 }) });
    await assert.rejects(
        requeueTaskForResume(database, { taskId: TASK_ID }),
        (error) => error.code === RESUME_CODES.RESUME_BUDGET_EXHAUSTED,
    );
    assert.equal(database.statements.some((statement) => /UPDATE generation_tasks/i.test(statement.text)), false);
});

test('只接受带供应商任务号的已受理调用', async () => {
    // unknown 意味着上游结果是否成立都不确定，续接就等于赌二次提交。
    for (const call of [
        callRow({ status: 'unknown' }),
        callRow({ status: 'submitting' }),
        callRow({ status: 'accepted', provider_job_id: null }),
        callRow({ status: 'accepted', provider_job_id: '' }),
    ]) {
        const database = fakeDatabase({ call });
        await assert.rejects(
            requeueTaskForResume(database, { taskId: TASK_ID }),
            (error) => error.code === RESUME_CODES.CALL_NOT_RESUMABLE,
            `call=${call.status}/${call.provider_job_id} 必须被拒绝`,
        );
    }
});

test('拒绝仍被别人持有租约的调用', async () => {
    const database = fakeDatabase({ call: callRow({ worker_id: 'worker-other' }) });
    await assert.rejects(
        requeueTaskForResume(database, { taskId: TASK_ID }),
        (error) => error.code === RESUME_CODES.CALL_IN_FLIGHT,
    );
});

test('拒绝仍在退避窗口内的调用', async () => {
    const database = fakeDatabase({ call: callRow({ available_at: new Date(Date.now() + 60_000) }) });
    await assert.rejects(
        requeueTaskForResume(database, { taskId: TASK_ID }),
        (error) => error.code === RESUME_CODES.CALL_NOT_DUE,
    );
});

test('任务状态在恢复途中被改动时明确失败', async () => {
    const database = fakeDatabase({ updateRowCount: 0 });
    await assert.rejects(
        requeueTaskForResume(database, { taskId: TASK_ID }),
        (error) => error.code === RESUME_CODES.UPDATE_REJECTED,
    );
    assert.deepEqual(transactionNames(database), ['BEGIN', 'ROLLBACK']);
});

test('参数校验：taskId 必须是 UUID', async () => {
    const database = fakeDatabase();
    await assert.rejects(requeueTaskForResume(database, { taskId: 'not-a-uuid' }), TypeError);
    await assert.rejects(requeueTaskForResume(database, { taskId: TASK_ID, commit: 'yes' }), TypeError);
    await assert.rejects(requeueTaskForResume({}, { taskId: TASK_ID }), TypeError);
});

// 下面三条覆盖「调用被本地原因误判成 failed」的修复：
// 上游作业还在（有任务号），失败原因是本地动作，正确状态是 accepted 而不是 failed。
test('本地原因失败的调用会被开回 accepted，并保留原错误码作为审计', async () => {
    const database = fakeDatabase({ call: callRow({ status: 'failed', last_error_code: 'RESULT_FETCH_HTTP_STATUS' }) });
    const outcome = await requeueTaskForResume(database, { taskId: TASK_ID });

    assert.equal(outcome.committed, true);
    assert.deepEqual(outcome.reopened, { from: 'failed', errorCode: 'RESULT_FETCH_HTTP_STATUS' });
    const reopen = database.statements.find((statement) => /UPDATE provider_calls/i.test(statement.text));
    assert.ok(reopen, '本地原因失败必须把调用开回 accepted');
    assert.match(reopen.text, /SET status = 'accepted'/i);
    // 乐观并发：状态与原错误码同时匹配才改，别人已经改过就整笔失败。
    assert.match(reopen.text, /AND status = 'failed'/i);
    assert.match(reopen.text, /last_error_code IS NOT DISTINCT FROM \$2/i);
    assert.deepEqual(reopen.params, ['call-1', 'RESULT_FETCH_HTTP_STATUS']);
    // 开回 accepted 不等于重提：绝不能碰 provider_job_id。
    assert.equal(/provider_job_id\s*=/i.test(reopen.text), false);
    assert.deepEqual(transactionNames(database), ['BEGIN', 'COMMIT']);
});

test('门禁中断（PROVIDER_GATE_*）同样属于本地原因', async () => {
    for (const code of ['PROVIDER_GATE_REVOKED', 'PROVIDER_GATE_CLOSED', 'PROVIDER_GATE_ABORTED', 'PROVIDER_GATE_DRAINING']) {
        const database = fakeDatabase({ call: callRow({ status: 'failed', last_error_code: code }) });
        const outcome = await requeueTaskForResume(database, { taskId: TASK_ID });
        assert.deepEqual(outcome.reopened, { from: 'failed', errorCode: code }, code);
    }
});

test('上游判死的失败绝不开回：那会把供应商结论涂成本地抖动', async () => {
    for (const code of ['PROVIDER_REJECTED', 'PROVIDER_INVALID_REQUEST', 'PROVIDER_BAD_RESPONSE', 'TASK_CANCELLED']) {
        const database = fakeDatabase({ call: callRow({ status: 'failed', last_error_code: code }) });
        await assert.rejects(
            requeueTaskForResume(database, { taskId: TASK_ID }),
            (error) => error.code === RESUME_CODES.CALL_NOT_RESUMABLE,
            `code=${code} 必须被拒绝`,
        );
        assert.equal(database.statements.some((statement) => /UPDATE provider_calls/i.test(statement.text)), false);
    }
});

test('调用被并发改动时重开失败并回滚', async () => {
    const database = fakeDatabase({
        call: callRow({ status: 'failed', last_error_code: 'RESULT_FETCH_FAILED' }),
        reopenRowCount: 0,
    });
    await assert.rejects(
        requeueTaskForResume(database, { taskId: TASK_ID }),
        (error) => error.code === RESUME_CODES.UPDATE_REJECTED,
    );
    assert.deepEqual(transactionNames(database), ['BEGIN', 'ROLLBACK']);
});

// 真实事故（2026-11-24 第 6 次试跑）：任务被护栏判失败，调用记录停在上一任 Worker 的
// accepted 上，worker_id/lease_token 都还在，但租约早已过期。只看"有没有 worker_id"
// 会把这条本可续接的付费作业永久判成 CALL_IN_FLIGHT。
test('已受理调用的租约过期后，恢复会清掉过期持有者并放行', async () => {
    const expiredAt = new Date(Date.now() - 8 * 60 * 60 * 1000);
    const database = fakeDatabase({
        call: callRow({ worker_id: 'worker-4904', lease_expires_at: expiredAt }),
    });
    const outcome = await requeueTaskForResume(database, { taskId: TASK_ID });

    assert.equal(outcome.status, 'queued');
    assert.equal(outcome.released.previousWorkerId, 'worker-4904');
    assert.equal(outcome.released.leaseExpiredAt, expiredAt.toISOString());

    const release = database.statements.find((statement) => /lease_expires_at <= now\(\)/i.test(statement.text));
    assert.ok(release, '必须释放过期租约');
    assert.match(release.text, /SET worker_id = NULL,\s*lease_token = NULL,\s*lease_expires_at = NULL/);
    // 释放必须发生在任务回到队列之前，否则 Worker 认领时会看到"还挂在别人名下"。
    const releaseIndex = database.statements.indexOf(release);
    const taskUpdateIndex = database.statements.findIndex((statement) => /UPDATE generation_tasks/i.test(statement.text));
    assert.ok(releaseIndex < taskUpdateIndex);
    assert.deepEqual(transactionNames(database), ['BEGIN', 'COMMIT']);
});

test('租约仍然有效时拒绝恢复，不抢别人的调用', async () => {
    const database = fakeDatabase({
        call: callRow({ worker_id: 'worker-live', lease_expires_at: new Date(Date.now() + 30_000) }),
    });
    await assert.rejects(
        requeueTaskForResume(database, { taskId: TASK_ID }),
        (error) => error.code === RESUME_CODES.CALL_IN_FLIGHT,
    );
    assert.equal(database.statements.some((statement) => /UPDATE provider_calls/i.test(statement.text)), false);
});

test('租约到期时间未知时按"有人持有"处理', async () => {
    const database = fakeDatabase({
        call: callRow({ worker_id: 'worker-unknown', lease_expires_at: null }),
    });
    await assert.rejects(
        requeueTaskForResume(database, { taskId: TASK_ID }),
        (error) => error.code === RESUME_CODES.CALL_IN_FLIGHT,
    );
});

test('释放过期租约时行已被改动则回滚', async () => {
    const database = fakeDatabase({
        call: callRow({ worker_id: 'worker-4904', lease_expires_at: new Date(Date.now() - 60_000) }),
        releaseRowCount: 0,
    });
    await assert.rejects(
        requeueTaskForResume(database, { taskId: TASK_ID }),
        (error) => error.code === RESUME_CODES.UPDATE_REJECTED,
    );
    assert.deepEqual(transactionNames(database), ['BEGIN', 'ROLLBACK']);
});
