const test = require('node:test');
const assert = require('node:assert/strict');
const {
    TASK_STATUS,
    TaskQueueError,
    abandonTask,
    cancelClaimedTask,
    claimNextTask,
    completeTask,
    failTask,
    heartbeatTask,
    isCancellationRequested,
    recoverExpiredTasks,
} = require('../lib/server/worker/taskQueue');

function scriptedPool(results) {
    const calls = [];
    return {
        calls,
        async query(text, values) {
            calls.push({ text, values });
            const next = results.shift();
            if (next instanceof Error) throw next;
            return next || { rowCount: 0, rows: [] };
        },
        async connect() {
            return {
                async query(text, values) {
                    calls.push({ text, values });
                    if (/^(BEGIN|COMMIT|ROLLBACK)$/.test(text)) {
                        return { rowCount: 0, rows: [] };
                    }
                    const next = results.shift();
                    if (next instanceof Error) throw next;
                    return next || { rowCount: 0, rows: [] };
                },
                release() {},
            };
        },
    };
}

test('claimNextTask recovers expired leases and claims with SKIP LOCKED and a new token', async () => {
    const pool = scriptedPool([
        { rowCount: 1, rows: [{ id: 'expired', status: TASK_STATUS.QUEUED }] },
        { rowCount: 1, rows: [{ id: 'queued', status: TASK_STATUS.QUEUED }] },
        { rowCount: 1, rows: [{ id: 'queued', status: TASK_STATUS.RUNNING, lease_token: 'token' }] },
        { rowCount: 1, rows: [] },
        { rowCount: 1, rows: [] },
    ]);
    const claimed = await claimNextTask(pool, { workerId: 'worker-a', leaseSeconds: 30 });
    assert.equal(claimed.id, 'queued');
    const selectCall = pool.calls.find((call) => /FOR UPDATE SKIP LOCKED/.test(call.text));
    const updateCall = pool.calls.find((call) => /UPDATE generation_tasks/.test(call.text) && /attempts = attempts \+ 1/.test(call.text));
    assert.ok(selectCall);
    assert.ok(updateCall);
    assert.equal(updateCall.values[0], TASK_STATUS.RUNNING);
    assert.equal(updateCall.values[3], 'worker-a');
});

test('claimNextTask binds the fixture task type in the locked queue selection', async () => {
    const pool = scriptedPool([
        { rowCount: 0, rows: [] },
        { rowCount: 1, rows: [{ id: 'cancel-task', status: TASK_STATUS.QUEUED }] },
        { rowCount: 1, rows: [{ id: 'cancel-task', status: TASK_STATUS.RUNNING }] },
    ]);
    const claimed = await claimNextTask(pool, {
        workerId: 'cancel-fixture-worker',
        leaseSeconds: 30,
        taskType: 'task-cancel-fixture',
    });
    assert.equal(claimed.id, 'cancel-task');
    const selection = pool.calls.find((call) => /FOR UPDATE SKIP LOCKED/.test(call.text));
    assert.match(selection.text, /\(\$2::text IS NULL OR task_type = \$2\)/);
    assert.match(selection.text, /\(\$3::uuid IS NULL OR id = \$3::uuid\)/);
    assert.deepEqual(selection.values, [TASK_STATUS.QUEUED, 'task-cancel-fixture', null]);
});

test('trusted scope binds the same complete snapshot list for recovery and locked selection', async () => {
    const pool = scriptedPool([]);
    const approvedRoutes = [{ model_pk: '11111111-1111-4111-8111-111111111111', snapshot_version: 1,
        snapshot_hash: 'a'.repeat(64), snapshot: { logicalModelId: 'trusted-image' },
        owner_id: '22222222-2222-4222-8222-222222222222' }];
    assert.equal(await claimNextTask(pool, { workerId: 'worker-a', approvedRoutes }), null);
    const [, recovery, selection] = pool.calls;
    for (const query of [recovery, selection]) {
        assert.match(query.text, /logical_model_pk = approved\.model_pk/);
        assert.match(query.text, /route_snapshot_version = approved\.snapshot_version/);
        assert.match(query.text, /route_snapshot_hash = approved\.snapshot_hash/);
        assert.match(query.text, /route_snapshot = approved\.snapshot/);
        assert.match(query.text, /generation_tasks\.owner_id = approved\.owner_id/);
        assert.deepEqual(JSON.parse(query.values.at(-1)), approvedRoutes);
    }
    assert.match(recovery.text, /jsonb_to_recordset\(\$4::jsonb\)/);
    assert.match(selection.text, /jsonb_to_recordset\(\$4::jsonb\)/);
    // 可信作用域必须按 task_type 分派载荷形态：写死 image.generate 会让视频任务永远
    // 领不到（payload 没有 outputCount），现场表现是"任务排队到界面超时、门禁计数 0/0/0"。
    for (const query of [recovery, selection]) {
        assert.match(query.text, /WHEN 'image\.generate' THEN generation_tasks\.payload->'outputCount' = '1'::jsonb/);
        assert.match(query.text, /WHEN 'video\.generate' THEN \(generation_tasks\.payload \? 'durationMs'\)/);
        // 图生图必须同时满足单结果与「带素材 ID」：少了后半句，缺 imageAssetId 的任务会被
        // 领走，然后在执行器里以 INPUT_ASSET_UNAVAILABLE 结束——看起来像读图失败，
        // 实际是这个任务本来就不该存在。
        assert.match(query.text, /WHEN 'image\.edit' THEN \(generation_tasks\.payload->'outputCount' = '1'::jsonb/);
        assert.match(query.text, /AND generation_tasks\.payload \? 'imageAssetId'\)/);
        assert.match(query.text, /ELSE false END/);
        assert.ok(!/task_type = 'image\.generate'/.test(query.text));
    }
    assert.ok(pool.calls.every(({ text }) => !text.includes('attempts = attempts + 1')));
    await assert.rejects(claimNextTask(pool, { workerId: 'worker-a', approvedRoutes: [] }), TypeError);
});

test('Mock worker limits both recovery and claim to legacy or Mock snapshots', async () => {
    const pool = scriptedPool([]);
    assert.equal(await claimNextTask(pool, { workerId: 'mock-worker', mockOnly: true }), null);
    const [, recovery, selection] = pool.calls;
    for (const query of [recovery, selection]) {
        assert.match(query.text, /route_snapshot IS NULL OR route_snapshot->>'adapterType' = 'mock'/);
    }
});

const workflowCandidate = {
    id: '33333333-3333-4333-8333-333333333333', task_type: 'image.generate',
    logical_model_pk: '11111111-1111-4111-8111-111111111111', route_snapshot_version: 1,
    route_snapshot_hash: 'c'.repeat(64), route_snapshot: { adapterType: 'mock', logicalModelId: 'db-mock' },
    payload: { _workflow: {}, outputCount: 1, qualityTier: '1k', logicalModelId: 'db-mock' },
};
const approvedWorkflow = {
    workerId: 'worker-a', readinessId: '22222222-2222-4222-8222-222222222222',
    readinessRouteHash: workflowCandidate.route_snapshot_hash,
    approvedRoutes: [{ model_pk: workflowCandidate.logical_model_pk, snapshot_version: workflowCandidate.route_snapshot_version,
        snapshot_hash: workflowCandidate.route_snapshot_hash, snapshot: workflowCandidate.route_snapshot }],
};
const oneRow = row => ({ rowCount: 1, rows: [row] });
const claimUnavailable = { code: 'WORKFLOW_WORKER_READINESS_UNAVAILABLE' };

test('工作流只在锁定候选且门禁返回严格 true 后写入新租约', async () => {
    const pool = scriptedPool([oneRow({ status: TASK_STATUS.QUEUED }), oneRow(workflowCandidate),
        oneRow({ allowed: true }), oneRow({ id: workflowCandidate.id, status: TASK_STATUS.RUNNING })]);
    assert.equal((await claimNextTask(pool, approvedWorkflow)).id, workflowCandidate.id);
    const [begin, recovery, selection, gate, update, commit] = pool.calls;
    assert.equal(pool.calls.length, 6);
    assert.equal(begin.text, 'BEGIN');
    assert.equal(commit.text, 'COMMIT');
    assert.match(recovery.text, /lease_token = NULL/);
    assert.match(selection.text, /FOR UPDATE SKIP LOCKED/);
    for (const call of [recovery, selection]) {
        assert.match(call.text, /OR route_snapshot_hash = \$5/);
        assert.equal(call.values[4], approvedWorkflow.readinessRouteHash);
    }
    assert.match(gate.text, /public\.workflow_worker_readiness_claim_gate\(/);
    assert.deepEqual(gate.values.slice(0, 6), [approvedWorkflow.readinessId, workflowCandidate.id, 'image.generate',
        workflowCandidate.logical_model_pk, 1, approvedWorkflow.readinessRouteHash]);
    assert.deepEqual(JSON.parse(gate.values[6]), workflowCandidate.route_snapshot);
    assert.deepEqual(JSON.parse(gate.values[7]), { taskType: 'image.generate', mediaType: 'image',
        operation: 'image.generate', qualityTiers: ['1k'], outputCount: 1, inputAssets: [] });
    assert.match(update.text, /attempts = attempts \+ 1/);
    assert.match(update.values[1], /^[a-f0-9-]{36}$/);
    assert.equal(update.values[4], workflowCandidate.id);
});

for (const [label, result] of [
    ['false', oneRow({ allowed: false })], ['null', oneRow({ allowed: null })], ['字符串 true', oneRow({ allowed: 'true' })],
    ['空返回', { rows: [] }], ['多行返回', { rows: [{ allowed: true }, { allowed: true }] }],
    ['SQL 拒绝', Object.assign(new Error(claimUnavailable.code), { code: '55000' })],
]) {
    test(`工作流领取门禁 ${label}：回滚同事务的过期回收且不写新租约`, async () => {
        const pool = scriptedPool([oneRow({ status: TASK_STATUS.QUEUED }), oneRow(workflowCandidate), result]);
        await assert.rejects(claimNextTask(pool, approvedWorkflow), result instanceof Error ? error => error === result : claimUnavailable);
        assert.equal(pool.calls.length, 5);
        assert.equal(pool.calls[0].text, 'BEGIN');
        assert.match(pool.calls[1].text, /lease_token = NULL/);
        assert.match(pool.calls[2].text, /FOR UPDATE SKIP LOCKED/);
        assert.match(pool.calls[3].text, /workflow_worker_readiness_claim_gate/);
        assert.equal(pool.calls[4].text, 'ROLLBACK');
    });
}

test('无领取候选时允许提交仅清除旧租约的回收；不调用门禁、不签发新租约', async () => {
    const pool = scriptedPool([oneRow({ status: TASK_STATUS.FAILED })]);
    assert.equal(await claimNextTask(pool, approvedWorkflow), null);
    assert.equal(pool.calls.length, 4);
    assert.match(pool.calls[1].text, /lease_token = NULL/);
    assert.match(pool.calls[2].text, /FOR UPDATE SKIP LOCKED/);
    assert.equal(pool.calls[3].text, 'COMMIT');
});

test('专用工作流候选和过期回收共用同一固定类型及完整路由谓词', async () => {
    const pool = scriptedPool([oneRow({ status: TASK_STATUS.QUEUED }), oneRow(workflowCandidate),
        oneRow({ allowed: true }), oneRow({ id: workflowCandidate.id, status: TASK_STATUS.RUNNING })]);
    assert.equal((await claimNextTask(pool, { ...approvedWorkflow, workflowOnly: true })).status, TASK_STATUS.RUNNING);
    const [, recovery, selection, gate, update, commit] = pool.calls;
    for (const call of [recovery, selection]) {
        assert.match(call.text, /AND COALESCE\(jsonb_typeof\(payload\) = 'object' AND payload \? '_workflow', false\)/);
        assert.match(call.text, /AND generation_tasks\.task_type = \$5::text AND generation_tasks\.route_snapshot_hash = \$6/);
        assert.match(call.text, /logical_model_pk = approved\.model_pk/);
        assert.match(call.text, /route_snapshot_version = approved\.snapshot_version/);
        assert.match(call.text, /route_snapshot_hash = approved\.snapshot_hash/);
        assert.match(call.text, /route_snapshot = approved\.snapshot/);
        assert.doesNotMatch(call.text, /route_snapshot IS NULL|OR route_snapshot_hash|NOT COALESCE/);
        assert.deepEqual(call.values.slice(3), [JSON.stringify(approvedWorkflow.approvedRoutes), 'image.generate', approvedWorkflow.readinessRouteHash]);
    }
    assert.match(selection.text, /FOR UPDATE SKIP LOCKED/);
    assert.match(gate.text, /workflow_worker_readiness_claim_gate/);
    assert.match(update.text, /attempts = attempts \+ 1/);
    assert.equal(commit.text, 'COMMIT');
});

test('工作流专用范围拒绝缺失或错配 readiness、历史路由和 Mock 旁路，不开始事务', async () => {
    const pool = scriptedPool([]);
    const historical = { ...approvedWorkflow.approvedRoutes[0], snapshot_hash: 'b'.repeat(64) };
    for (const overrides of [
        { readinessId: undefined, readinessRouteHash: undefined }, { readinessId: 'invalid' },
        { readinessRouteHash: historical.snapshot_hash },
        { approvedRoutes: [...approvedWorkflow.approvedRoutes, historical] },
        { taskType: 'image.edit' }, { allowedTaskTypes: ['video.generate'] },
        { mockOnly: true }, { localMockWorkflow: true }, { workflowOnly: 'true' },
    ]) {
        await assert.rejects(claimNextTask(pool, { ...approvedWorkflow, workflowOnly: true, ...overrides }), TypeError);
    }
    assert.deepEqual(pool.calls, []);
});

test('专用队列失败关闭：同路由普通候选和异常类型不会写租约，门禁拒绝回滚回收', async () => {
    const options = { ...approvedWorkflow, workflowOnly: true };
    const sameRouteOrdinary = { ...workflowCandidate, payload: { outputCount: 1, logicalModelId: 'db-mock' } };
    for (const task of [sameRouteOrdinary, { ...workflowCandidate, task_type: 'video.generate' }]) {
        const pool = scriptedPool([undefined, oneRow(task)]);
        await assert.rejects(claimNextTask(pool, options), claimUnavailable);
        assert.equal(pool.calls.length, 4);
        assert.equal(pool.calls.at(-1).text, 'ROLLBACK');
    }
    const denied = scriptedPool([oneRow({ status: TASK_STATUS.QUEUED }), oneRow(workflowCandidate), oneRow({ allowed: false })]);
    await assert.rejects(claimNextTask(denied, options), claimUnavailable);
    assert.equal(denied.calls.length, 5);
    assert.match(denied.calls[3].text, /workflow_worker_readiness_claim_gate/);
    assert.equal(denied.calls.at(-1).text, 'ROLLBACK');
    const noCandidate = scriptedPool([oneRow({ status: TASK_STATUS.FAILED })]);
    assert.equal(await claimNextTask(noCandidate, options), null);
    assert.equal(noCandidate.calls.length, 4);
    assert.equal(noCandidate.calls.at(-1).text, 'COMMIT');
});

test('历史批准、普通 Mock 和 NULL 快照保留普通任务，但不单独放行工作流', async () => {
    for (const [scope, snapshot] of [[{ approvedRoutes: approvedWorkflow.approvedRoutes }, workflowCandidate.route_snapshot],
        [{ mockOnly: true }, workflowCandidate.route_snapshot], [{ mockOnly: true }, null]]) {
        const ordinary = { ...workflowCandidate, route_snapshot: snapshot, payload: { outputCount: 1 } };
        const ordinaryPool = scriptedPool([undefined, oneRow(ordinary), oneRow({ ...ordinary, status: TASK_STATUS.RUNNING })]);
        assert.equal((await claimNextTask(ordinaryPool, { workerId: 'worker-a', ...scope })).status, TASK_STATUS.RUNNING);
        for (const call of ordinaryPool.calls.slice(1, 3)) {
            assert.match(call.text, /AND NOT COALESCE\(jsonb_typeof\(payload\) = 'object' AND payload \? '_workflow', false\)/);
        }
        assert.equal(ordinaryPool.calls.some(call => call.text.includes('claim_gate')), false);
        // 模拟替身递来本应被范围排除的候选，明确验证 JS 也会失败关闭。
        const unexpected = scriptedPool([undefined, oneRow({ ...ordinary, payload: { _workflow: null } })]);
        await assert.rejects(claimNextTask(unexpected, { workerId: 'worker-a', ...scope }), claimUnavailable);
        assert.equal(unexpected.calls.length, 4);
        assert.equal(unexpected.calls.at(-1).text, 'ROLLBACK');
    }
});

test('只有显式本地合成 Mock 范围和固定身份才能不走工作流领取门禁', async () => {
    const identity = { logicalModelId: 'local-mock-image', adapterType: 'mock', providerInstanceId: 'local-mock-provider',
        bindingId: 'synthetic-image-binding', providerModelId: 'synthetic-image-model' };
    const synthetic = { ...workflowCandidate, logical_model_pk: 'c1111111-1111-4111-8111-111111111111', route_snapshot: identity };
    const scope = { workerId: 'worker-a', mockOnly: true, localMockWorkflow: true, allowedTaskTypes: ['image.generate'] };
    const pool = scriptedPool([undefined, oneRow(synthetic), oneRow({ ...synthetic, status: TASK_STATUS.RUNNING })]);
    assert.equal((await claimNextTask(pool, scope)).status, TASK_STATUS.RUNNING);
    for (const call of pool.calls.slice(1, 3)) {
        assert.match(call.text, /task_type = \$5::text\s+AND logical_model_pk = \$6::uuid AND route_snapshot @> \$7::jsonb/);
        assert.deepEqual(call.values.slice(3), [scope.allowedTaskTypes, 'image.generate', synthetic.logical_model_pk, JSON.stringify(identity)]);
    }
    assert.equal(pool.calls.some(call => call.text.includes('claim_gate')), false);
    for (const candidate of [workflowCandidate, { ...synthetic, route_snapshot: null },
        { ...synthetic, route_snapshot: { ...identity, bindingId: 'different-binding' } }]) {
        const denied = scriptedPool([undefined, oneRow(candidate)]);
        await assert.rejects(claimNextTask(denied, scope), claimUnavailable);
        assert.equal(denied.calls.length, 4);
        assert.equal(denied.calls.at(-1).text, 'ROLLBACK');
    }
    const invalid = scriptedPool([]);
    await assert.rejects(claimNextTask(invalid, { ...scope, mockOnly: false }), /explicit Mock queue scope/);
    await assert.rejects(claimNextTask(invalid, { ...approvedWorkflow, readinessRouteHash: 'd'.repeat(64) }), /identify an approved route/);
    assert.deepEqual(invalid.calls, []);
});

test('Mock worker task allowlist excludes image.edit by default and includes it only when enabled', async () => {
    for (const allowedTaskTypes of [
        ['image.generate', 'video.generate'],
        ['image.generate', 'image.edit', 'video.generate'],
    ]) {
        const pool = scriptedPool([]);
        assert.equal(await claimNextTask(pool, {
            workerId: 'mock-worker', mockOnly: true, allowedTaskTypes,
        }), null);
        const [, recovery, selection] = pool.calls;
        for (const query of [recovery, selection]) {
            assert.match(query.text, /generation_tasks\.task_type = ANY\(\$4::text\[\]\)/);
            assert.deepEqual(query.values[3], allowedTaskTypes);
        }
    }
});

test('heartbeat, complete, and fail updates fence on the lease token', async () => {
    const pool = scriptedPool([
        { rowCount: 1, rows: [{ id: 'task', status: TASK_STATUS.RUNNING }] },
        { rowCount: 1, rows: [{ id: 'task', status: TASK_STATUS.SUCCEEDED }] },
        { rowCount: 1, rows: [{ id: 'task', status: TASK_STATUS.QUEUED }] },
    ]);
    await heartbeatTask(pool, { taskId: 'task', leaseToken: 'token', leaseSeconds: 20 });
    await completeTask(pool, { taskId: 'task', leaseToken: 'token', result: { kind: 'test' } });
    await failTask(pool, { taskId: 'task', leaseToken: 'token', errorMessage: 'provider unavailable' });
    for (const call of pool.calls) {
        assert.match(call.text, /lease_token = \$\d+::uuid/);
        assert.ok(call.values.includes('token'));
        assert.match(call.text, /status = \$\d+ AND lease_token = \$\d+::uuid AND lease_expires_at > now\(\)/);
        assert.ok(call.values.includes(TASK_STATUS.RUNNING));
    }
});

test('stale lease cannot complete a reclaimed task', async () => {
    const pool = scriptedPool([{ rowCount: 0, rows: [] }]);
    await assert.rejects(
        completeTask(pool, { taskId: 'task', leaseToken: 'old-token', result: { kind: 'test' } }),
        (error) => error instanceof TaskQueueError && error.code === 'LEASE_LOST',
    );
});

test('completion requires a result descriptor and writes it with the success transition', async () => {
    await assert.rejects(
        completeTask(scriptedPool([{ rowCount: 1, rows: [{}] }]), { taskId: 'task', leaseToken: 'token' }),
        /result must be an object/,
    );
    const pool = scriptedPool([{ rowCount: 1, rows: [{ id: 'task', status: TASK_STATUS.SUCCEEDED }] }]);
    await completeTask(pool, { taskId: 'task', leaseToken: 'token', result: { kind: 'mock-asset' } });
    assert.match(pool.calls[0].text, /result = \$\d+::jsonb/);
    assert.match(pool.calls[0].text, /COALESCE\(jsonb_typeof\(payload\) = 'object' AND payload \? '_workflow', false\) = \$5::boolean/);
    assert.equal(pool.calls[0].values[4], false, 'ordinary completion excludes even null workflow markers');
    assert.equal(pool.calls[0].values.at(-1), JSON.stringify({ kind: 'mock-asset' }));
});

for (const operation of [heartbeatTask, completeTask, failTask]) {
    test(`${operation.name} rejects expired or reclaimed leases consistently`, async () => {
        const pool = scriptedPool([{ rowCount: 0, rows: [] }]);
        await assert.rejects(
            operation(pool, {
                taskId: 'task',
                leaseToken: 'stale-token',
                errorMessage: 'late failure',
                result: { kind: 'test' },
            }),
            (error) => error instanceof TaskQueueError && error.code === 'LEASE_LOST',
        );
        assert.equal(pool.calls.length, 1);
        assert.match(pool.calls[0].text, /lease_expires_at > now\(\)/);
    });
}

test('terminal failures skip the remaining retry budget', async () => {
    const pool = scriptedPool([{ rowCount: 1, rows: [{ id: 'task', status: TASK_STATUS.FAILED }] }]);
    await failTask(pool, {
        taskId: 'task',
        leaseToken: 'token',
        errorMessage: 'INVALID_REQUEST',
        terminal: true,
    });
    assert.match(pool.calls[0].text, /CASE\s+WHEN true THEN \$2 ELSE \$1/);
    assert.doesNotMatch(pool.calls[0].text, /cancel_requested_at IS NOT NULL/);
    assert.deepEqual(pool.calls[0].values, ['queued', 'failed', 0, 'INVALID_REQUEST', 'task', 'running', 'token', false]);
    assert.match(pool.calls[0].text, /COALESCE\(completed_at, now\(\)\)/);
});

test('expired tasks are requeued until max attempts, then become failed', async () => {
    const pool = scriptedPool([{ rowCount: 2, rows: [{ id: 'a' }, { id: 'b' }] }]);
    const count = await recoverExpiredTasks({
        query: async (text, values) => {
            // 预算判断必须扣掉人工恢复追加的额度（0035）：只看 attempts 会让"恢复过"的任务提前判死。
            assert.match(text, /attempts - resume_count < max_attempts/);
            assert.doesNotMatch(text, /(?<!- resume_count )attempts < max_attempts/);
            assert.doesNotMatch(text, /cancel_requested_at IS NOT NULL THEN/);
            assert.deepEqual(values, [TASK_STATUS.QUEUED, TASK_STATUS.FAILED, TASK_STATUS.RUNNING]);
            return pool.calls.length ? pool.calls.shift() : { rowCount: 2, rows: [] };
        },
    });
    assert.equal(count, 2);
});

test('过期租约恢复不把取消意图当作上游失败证据', async () => {
    const pool = scriptedPool([{ rowCount: 1, rows: [{ id: 'a', status: TASK_STATUS.QUEUED }] }]);
    await recoverExpiredTasks(pool);
    const sql = pool.calls[0].text;
    // cancel_requested_at 只代表用户意图；重试预算和 Provider 账本决定任务回队列或失败，
    // 后续结算仍由共享 outcome 判定把未决上游调用留在冻结态。
    assert.match(sql, /WHEN attempts - resume_count < max_attempts THEN \$1/);
    assert.doesNotMatch(sql, /cancel_requested_at/);
    assert.deepEqual(pool.calls[0].values, [TASK_STATUS.QUEUED, TASK_STATUS.FAILED, TASK_STATUS.RUNNING]);
});

test('cancellation checks are read-only and fail closed when the lease is gone', async () => {
    const pool = scriptedPool([{ rowCount: 1, rows: [{ requested: true }] }]);
    assert.equal(
        await isCancellationRequested(pool, { taskId: 'task', leaseToken: 'token' }),
        true,
    );
    assert.doesNotMatch(pool.calls[0].text, /UPDATE/);

    const stale = scriptedPool([{ rowCount: 0, rows: [] }]);
    await assert.rejects(
        isCancellationRequested(stale, { taskId: 'task', leaseToken: 'stale' }),
        (error) => error instanceof TaskQueueError && error.code === 'LEASE_LOST',
    );
});

test('cancelClaimedTask only writes cancelled for the current lease holder and leaves last_error alone', async () => {
    const pool = scriptedPool([{ rowCount: 1, rows: [{ id: 'task', status: TASK_STATUS.CANCELLED }] }]);
    const task = await cancelClaimedTask(pool, { taskId: 'task', leaseToken: 'token' });
    assert.equal(task.status, TASK_STATUS.CANCELLED);
    const sql = pool.calls[0].text;
    assert.match(sql, /status = \$\d+/);
    assert.match(sql, /lease_token = \$\d+::uuid AND lease_expires_at > clock_timestamp\(\)/);
    assert.doesNotMatch(sql, /last_error\s*=/);

    const stale = scriptedPool([{ rowCount: 0, rows: [] }]);
    await assert.rejects(
        cancelClaimedTask(stale, { taskId: 'task', leaseToken: 'stale' }),
        (error) => error instanceof TaskQueueError && error.code === 'LEASE_LOST',
    );
});

test('failTask can keep the previous error so a downstream guard cannot bury the root cause', async () => {
    const pool = scriptedPool([{ rowCount: 1, rows: [{ id: 'task', status: TASK_STATUS.FAILED }] }]);
    await failTask(pool, {
        taskId: 'task',
        leaseToken: 'token',
        errorMessage: 'TRIAL_HISTORICAL_CALL_FORBIDDEN',
        terminal: true,
        preservePreviousError: true,
    });
    assert.match(pool.calls[0].text, /last_error = CASE WHEN \$8 THEN COALESCE\(last_error, \$4\) ELSE \$4/);
    assert.doesNotMatch(pool.calls[0].text, /cancel_requested_at IS NOT NULL/);
    assert.equal(pool.calls[0].values[7], true);
});

test('failTask replaces the error by default', async () => {
    const pool = scriptedPool([{ rowCount: 1, rows: [{ id: 'task', status: TASK_STATUS.FAILED }] }]);
    await failTask(pool, {
        taskId: 'task',
        leaseToken: 'token',
        errorMessage: 'PROVIDER_REJECTED',
        terminal: true,
    });
    assert.equal(pool.calls[0].values[7], false);
});

test('abandonTask writes a terminal failure without requiring an unexpired lease', async () => {
    const pool = scriptedPool([{ rowCount: 1, rows: [{ id: 'task', status: TASK_STATUS.FAILED }] }]);
    const task = await abandonTask(pool, { taskId: 'task', leaseToken: 'token', errorCode: 'WORKER_EXECUTE_TIMEOUT' });
    assert.equal(task.status, TASK_STATUS.FAILED);
    const sql = pool.calls[0].text;
    // 放弃时租约通常已经过期，所以不能用 `lease_expires_at > now()` 当写入条件。
    assert.doesNotMatch(sql, /lease_expires_at > now\(\)/);
    assert.match(sql, /lease_token = \$\d+::uuid/);
    // 已有 last_error 说明根因已经记下，不要被"放弃"这个结果覆盖。
    assert.match(sql, /last_error = COALESCE\(last_error, \$2\)/);
    assert.doesNotMatch(sql, /cancel_requested_at IS NOT NULL/);
    assert.deepEqual(pool.calls[0].values, [TASK_STATUS.FAILED, 'WORKER_EXECUTE_TIMEOUT', 'task', TASK_STATUS.RUNNING, 'token']);
});

test('abandonTask refuses to overwrite a task that someone else already holds', async () => {
    const pool = scriptedPool([{ rowCount: 0, rows: [] }]);
    const result = await abandonTask(pool, { taskId: 'task', leaseToken: 'stale', errorCode: 'WORKER_HEARTBEAT_LOST' });
    assert.equal(result, null);
});

// 0035：自动预算 = attempts - resume_count。
// 恢复会把 attempts 顶到 max_attempts 以上（每次都重新领取必然加一），
// 若放弃判断只看 attempts，恢复过一次的任务会在第一次失败时就判死，等于恢复白做。
test('failTask 用 attempts - resume_count 判断放弃，恢复过的任务仍能回队列', async () => {
    const pool = scriptedPool([{ rowCount: 1, rows: [{ id: 'task', status: TASK_STATUS.QUEUED }] }]);
    await failTask(pool, { taskId: 'task', leaseToken: 'token', errorMessage: 'RESULT_FETCH_FAILED' });
    const sql = pool.calls[0].text;
    assert.match(sql, /attempts - resume_count >= max_attempts/);
    // 三处分支（状态、可重试时间、完成时间）必须用同一个判断，否则会写出"回队列但已补 completed_at"的行。
    assert.equal((sql.match(/attempts - resume_count >= max_attempts/g) || []).length, 3);
});

test('领取任务时跳过预算已尽的 queued 行', async () => {
    const pool = scriptedPool([{ rowCount: 0, rows: [] }]);
    assert.equal(await claimNextTask(pool, { workerId: 'worker-a' }), null);
    const claimSql = pool.calls.find((call) => /FROM generation_tasks\s+WHERE status = \$1/i.test(call.text));
    assert.ok(claimSql, '必须发出领取查询');
    // 预算已尽的 queued 行不该被领走：领走会让 attempts 超过 CHECK 上界，表现成写入报错而不是"多跑一次"。
    assert.match(claimSql.text, /attempts - resume_count < max_attempts/);
});

test('终态写入点都在同一条语句里释放输入引用并登记参考图过期', async () => {
    // 为什么用同一条语句：failTask 的最终状态由 SQL 里的 CASE 决定（可能回 queued 重试），
    // JS 侧拿不到「这一轮是否终态」。释放交给数据库判断，重试分支才不会误释放。
    const pool = scriptedPool([
        { rowCount: 1, rows: [{ id: 'task', status: TASK_STATUS.SUCCEEDED }] },
        { rowCount: 1, rows: [{ id: 'task', status: TASK_STATUS.FAILED }] },
        { rowCount: 1, rows: [{ id: 'task', status: TASK_STATUS.CANCELLED }] },
        { rowCount: 1, rows: [{ id: 'task', status: TASK_STATUS.CANCELLED }] },
    ]);
    await completeTask(pool, { taskId: 'task', leaseToken: 'token', result: { kind: 'test' } });
    await failTask(pool, { taskId: 'task', leaseToken: 'token', errorMessage: 'provider unavailable' });
    await abandonTask(pool, { taskId: 'task', leaseToken: 'token', errorCode: 'WORKER_ABANDONED' });
    await cancelClaimedTask(pool, { taskId: 'task', leaseToken: 'token' });

    assert.equal(pool.calls.length, 4);
    for (const call of pool.calls) {
        assert.match(call.text, /WITH updated AS \(/, '终态写入必须用 CTE 包住状态变更');
        assert.match(call.text, /UPDATE task_input_assets AS t/, '必须释放输入引用');
        assert.match(call.text, /SET released_at = now\(\), release_reason = updated\.status/);
        assert.match(call.text, /updated\.status IN \('succeeded', 'failed', 'cancelled'\)/,
            '只在终态释放：回到 queued 的重试分支不能释放');
        // expires_at 只在 NULL 时写：出图结果的 7 天保留期不能被参考图规则改短成 1 小时。
        assert.match(call.text, /SET expires_at = now\(\) \+ interval '1 hour'/);
        assert.match(call.text, /a\.expires_at IS NULL/);
        assert.match(call.text, /SELECT \* FROM updated/);
    }
});

test('失败但仍可重试的分支不会释放引用（由 SQL 的 CASE 决定，不靠 JS 猜）', async () => {
    const pool = scriptedPool([{ rowCount: 1, rows: [{ id: 'task', status: TASK_STATUS.QUEUED }] }]);
    await failTask(pool, { taskId: 'task', leaseToken: 'token', errorMessage: 'transient' });
    // 释放条件写在 SQL 的 WHERE 里，与最终状态同源；这里断言的是"条件存在且以状态为准"。
    assert.match(pool.calls[0].text, /AND updated\.status IN \('succeeded', 'failed', 'cancelled'\)/);
});
