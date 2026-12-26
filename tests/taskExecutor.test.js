const test = require('node:test');
const assert = require('node:assert/strict');
const queue = require('../lib/server/worker/taskQueue');
const ledgerModule = require('../lib/server/providers/providerCallLedger');
const { createMockProvider } = require('../lib/server/providers/mockProvider');
const { TaskExecutionError, executeTask, providerIdempotencyKey } = require('../lib/server/worker/taskExecutor');
const { createTrialTaskProcessor } = require('../lib/server/worker/taskExecutor');
const { createProviderInvocationGate } = require('../lib/server/providers/providerInvocationGate');
const { createTrialRunPolicy } = require('../lib/server/providers/trialRunPolicy');

const { ProviderCallLedgerError } = ledgerModule;
const { TASK_STATUS } = queue;

const CLAIMABLE = ['submitting', 'unknown', 'accepted'];
const taskId = '11111111-1111-4111-8111-111111111111';

function baseTask(overrides = {}) {
    return {
        id: taskId,
        lease_token: 'task-lease-token',
        attempts: 1,
        task_type: 'image.generate',
        payload: { mock: { mode: 'sync' } },
        ...overrides,
    };
}

// 内存版派发日志：只模拟执行器依赖的状态机与租约语义，不模拟真实 SQL。
function createLedgerFake() {
    const rows = new Map();
    let sequence = 0;
    const now = () => new Date();
    const clone = (row) => (row ? { ...row } : null);
    const leaseHeld = (row) => row.worker_id !== null && row.lease_expires_at > now();
    const claimable = (row) => CLAIMABLE.includes(row.status);
    const requireLease = (row, workerId, leaseToken) => {
        if (!row || row.worker_id !== workerId || row.lease_token !== leaseToken) {
            throw new ProviderCallLedgerError('LEASE_LOST', 'Provider call lease is no longer valid');
        }
        return row;
    };
    const ofTask = () => [...rows.values()]
        .filter((row) => row.task_id === taskId)
        .sort((a, b) => a.attempt_no - b.attempt_no);

    return {
        rows,
        ofTask,
        async beginProviderCall(db, options) {
            return this.beginProviderCallInTransaction(db, options);
        },
        async beginProviderCallInTransaction(_client, { taskId: id, attemptNo, providerName, idempotencyKey, workerId }) {
            if (ofTask().some((row) => row.attempt_no === attemptNo)) {
                throw new ProviderCallLedgerError('ATTEMPT_EXISTS', 'Provider call attempt already exists');
            }
            const row = {
                id: `call-${++sequence}`,
                task_id: id,
                attempt_no: attemptNo,
                provider_name: providerName,
                idempotency_key: idempotencyKey,
                provider_job_id: null,
                status: ledgerModule.CALL_STATUS.SUBMITTING,
                worker_id: workerId,
                lease_token: `call-lease-${sequence}`,
                lease_expires_at: new Date(Date.now() + 60_000),
                available_at: now(),
                last_error_code: null,
            };
            rows.set(row.id, row);
            return clone(row);
        },
        async claimProviderCallForRecovery(_db, { workerId }) {
            const row = ofTask().find((candidate) => claimable(candidate) && !leaseHeld(candidate)
                && candidate.available_at <= now());
            if (!row) return null;
            row.worker_id = workerId;
            row.lease_token = `call-lease-recovery-${++sequence}`;
            row.lease_expires_at = new Date(Date.now() + 60_000);
            return clone(row);
        },
        async findActiveProviderCall(_db) {
            return clone(ofTask().filter(claimable).at(-1) || null);
        },
        async heartbeatProviderCall(_db, { callId, workerId, leaseToken }) {
            const row = requireLease(rows.get(callId), workerId, leaseToken);
            row.lease_expires_at = new Date(Date.now() + 60_000);
            return clone(row);
        },
        async acceptProviderCallHolding(_db, { callId, workerId, leaseToken, providerJobId }) {
            const row = requireLease(rows.get(callId), workerId, leaseToken);
            row.status = ledgerModule.CALL_STATUS.ACCEPTED;
            row.provider_job_id = providerJobId;
            return clone(row);
        },
        async markProviderCallUnknown(_db, { callId, workerId, leaseToken, errorCode }) {
            const row = requireLease(rows.get(callId), workerId, leaseToken);
            Object.assign(row, {
                status: ledgerModule.CALL_STATUS.UNKNOWN,
                worker_id: null,
                lease_token: null,
                lease_expires_at: null,
                last_error_code: errorCode,
            });
            return clone(row);
        },
        async markProviderCallSucceeded(_db, { callId, workerId, leaseToken }) {
            const row = requireLease(rows.get(callId), workerId, leaseToken);
            Object.assign(row, {
                status: ledgerModule.CALL_STATUS.SUCCEEDED,
                worker_id: null,
                lease_token: null,
                lease_expires_at: null,
                last_error_code: null,
            });
            return clone(row);
        },
        async markProviderCallTerminal(_db, { callId, workerId, leaseToken, status, errorCode }) {
            const row = requireLease(rows.get(callId), workerId, leaseToken);
            Object.assign(row, {
                status,
                worker_id: null,
                lease_token: null,
                lease_expires_at: null,
                last_error_code: errorCode ?? null,
            });
            return clone(row);
        },
        async deferProviderCall(_db, { callId, workerId, leaseToken, errorCode }) {
            const row = requireLease(rows.get(callId), workerId, leaseToken);
            Object.assign(row, {
                worker_id: null,
                lease_token: null,
                lease_expires_at: null,
                available_at: new Date(Date.now() + 5_000),
                last_error_code: errorCode,
            });
            return clone(row);
        },
    };
}

const LEDGER_METHODS = [
    'claimProviderCallForRecovery',
    'beginProviderCall',
    'beginProviderCallInTransaction',
    'findActiveProviderCall',
    'heartbeatProviderCall',
    'acceptProviderCallHolding',
    'markProviderCallUnknown',
    'markProviderCallSucceeded',
    'markProviderCallTerminal',
    'deferProviderCall',
];

function withStubs({ ledger, onComplete, cancellation = false, lockCancellation = cancellation, onLock }, run) {
    const originalComplete = queue.completeTask;
    const originalCancel = queue.cancelClaimedTask;
    const originalIsCancellationRequested = queue.isCancellationRequested;
    const originalLockClaimedTask = queue.lockClaimedTask;
    const originalLedger = Object.fromEntries(LEDGER_METHODS.map((name) => [name, ledgerModule[name]]));
    const requested = () => (typeof cancellation === 'function' ? cancellation() : cancellation);
    queue.completeTask = async (_client, args) => {
        onComplete(args);
        return { ...args, status: TASK_STATUS.SUCCEEDED };
    };
    queue.cancelClaimedTask = async (_client, args) => ({ ...args, status: TASK_STATUS.CANCELLED });
    // 取消检查与行锁在单测里用桩替代：它们各自有独立的 SQL 与真实库验收，
    // 这里只验证执行器在正确的位置调用它们，并遵守返回的取消意图。
    queue.isCancellationRequested = async () => requested();
    queue.lockClaimedTask = async () => {
        onLock?.();
        return {
            id: taskId,
            status: TASK_STATUS.RUNNING,
            cancel_requested: typeof lockCancellation === 'function' ? lockCancellation() : lockCancellation,
        };
    };
    for (const name of LEDGER_METHODS) {
        ledgerModule[name] = ledger[name];
    }
    const restore = () => {
        queue.completeTask = originalComplete;
        queue.cancelClaimedTask = originalCancel;
        queue.isCancellationRequested = originalIsCancellationRequested;
        queue.lockClaimedTask = originalLockClaimedTask;
        for (const name of LEDGER_METHODS) {
            ledgerModule[name] = originalLedger[name];
        }
    };
    return Promise.resolve().then(run).finally(restore);
}

function createPool({ hasPriorCall = false, maxConnections = Infinity } = {}) {
    let connections = 0;
    return {
        async query() {
            throw new Error('执行器不应直接查询连接池，所有派发日志访问必须走派发日志单位');
        },
        async connect() {
            connections += 1;
            assert.ok(connections <= maxConnections, '抓取失败后不应开启成功归档事务');
            return {
                async query(text) {
                    if (/^(BEGIN|COMMIT|ROLLBACK|(?:ROLLBACK TO )?SAVEPOINT before_asset_archive)$/.test(text)) return { rowCount: 0, rows: [] };
                    if (text.includes('SELECT lease_expires_at FROM provider_calls')) return { rowCount: 1, rows: [{}] };
                    if (text.startsWith('SELECT 1 FROM provider_calls WHERE task_id')) {
                        return { rowCount: Number(hasPriorCall), rows: hasPriorCall ? [{}] : [] };
                    }
                    throw new Error(`事务内出现了未预期的 SQL：${text}`);
                },
                release() {},
            };
        },
    };
}

function sleepRecorder() {
    const delays = [];
    return {
        delays,
        async sleep(milliseconds) {
            delays.push(milliseconds);
        },
    };
}

async function localRoutedTask(media = 'image', payload = {}) {
    const { createLocalMockCatalog } = require('../lib/server/tasks/localMockCatalog');
    const { createModelRouteResolver } = require('../lib/server/tasks/modelRouteResolver');
    const env = { NODE_ENV: 'development', PAINTTRACK_LOCAL_INTERNAL_GUARD: '1', PAINTTRACK_LOCAL_MOCK_ROUTING: '1' };
    const task = baseTask({ task_type: `${media}.generate`, payload: { logicalModelId: `local-mock-${media}`, ...(media === 'image' ? { outputCount: 1, qualityTier: '1k' } : { durationMs: 1000, fps: 1 }), ...payload } });
    const route = await createModelRouteResolver({ catalog: createLocalMockCatalog(env) }).resolve({ taskType: task.task_type, payload: task.payload });
    return { env, task: { ...task, logical_model_pk: route.logicalModelPk, route_snapshot: route.routeSnapshot,
        route_snapshot_version: route.routeSnapshotVersion, route_snapshot_hash: route.routeSnapshotHash } };
}

test('local routed image/video select approved mock and finalize; unknown recovery keeps original key', async () => {
    const { createLocalMockProviderSelector } = require('../lib/server/tasks/localMockCatalog');
    for (const media of ['image', 'video']) {
        const { env, task } = await localRoutedTask(media, { mock: { unknownSubmit: true } });
        const provider = createMockProvider();
        const providerSelector = await createLocalMockProviderSelector({ environment: env, provider });
        const ledger = createLedgerFake();
        await withStubs({ ledger, onComplete: () => {} }, async () => {
            const options = { provider: { name: 'wrong-fallback', submit() { assert.fail(); }, query() { assert.fail(); } }, providerSelector, workerId: 'worker-a' };
            await assert.rejects(executeTask(createPool(), task, options), { code: 'PROVIDER_SUBMISSION_UNKNOWN' });
            const key = ledger.ofTask()[0].idempotency_key;
            const outcome = await executeTask(createPool(), task, options);
            assert.equal(outcome.status, TASK_STATUS.SUCCEEDED);
            assert.equal(outcome.result.provider, 'mock-provider');
            assert.equal(ledger.ofTask().length, 1);
            assert.equal(ledger.ofTask()[0].idempotency_key, key);
        });
    }
});

test('unapproved or partial snapshots and missing selector reject before any database or provider call', async () => {
    const { createLocalMockProviderSelector } = require('../lib/server/tasks/localMockCatalog');
    const { env, task } = await localRoutedTask();
    const provider = createMockProvider();
    const providerSelector = await createLocalMockProviderSelector({ environment: env, provider });
    const pool = { query() { assert.fail('zero SQL'); }, connect() { assert.fail('zero SQL'); } };
    const variants = [
        { ...task, route_snapshot_hash: '0'.repeat(64) }, { ...task, logical_model_pk: null },
        { ...task, route_snapshot_version: 2 }, { ...task, route_snapshot: { ...task.route_snapshot, providerInstanceId: 'other' } },
        { ...task, task_type: 'video.generate' }, { ...task, payload: { logicalModelId: 'unapproved' } },
        baseTask({ route_snapshot_hash: 'partial' }),
    ];
    for (const variant of variants) await assert.rejects(executeTask(pool, variant, { provider, providerSelector, workerId: 'worker-a' }), { code: 'TASK_ROUTE_REJECTED' });
    await assert.rejects(executeTask(pool, task, { provider, workerId: 'worker-a' }), { code: 'TASK_ROUTE_SELECTOR_REQUIRED' });
});

test('historical provider mismatch preserves unknown record and original idempotency key without dispatch', async () => {
    const { createLocalMockProviderSelector } = require('../lib/server/tasks/localMockCatalog');
    const { env, task } = await localRoutedTask('image', { mock: { unknownSubmit: true } });
    const provider = createMockProvider();
    const providerSelector = await createLocalMockProviderSelector({ environment: env, provider });
    const ledger = createLedgerFake();
    await withStubs({ ledger, onComplete: () => assert.fail() }, async () => {
        await assert.rejects(executeTask(createPool(), task, { provider, providerSelector, workerId: 'worker-a' }), { code: 'PROVIDER_SUBMISSION_UNKNOWN' });
        const row = [...ledger.rows.values()][0];
        const key = row.idempotency_key;
        row.provider_name = 'historical-other-provider';
        await assert.rejects(executeTask(createPool(), task, { provider, providerSelector, workerId: 'worker-a' }), { code: 'PROVIDER_ROUTE_MISMATCH' });
        assert.equal(row.status, ledgerModule.CALL_STATUS.UNKNOWN);
        assert.equal(row.idempotency_key, key);
        assert.equal(ledger.rows.size, 1);
    });
});

test('同步完成的调用在成功时同时写入调用记录与任务终态', async () => {
    const ledger = createLedgerFake();
    const provider = createMockProvider();
    const completed = [];
    await withStubs({ ledger, onComplete: (args) => completed.push(args) }, async () => {
        const outcome = await executeTask(createPool(), baseTask(), {
            provider,
            workerId: 'worker-a',
        });
        assert.equal(outcome.finalized, true);
        assert.equal(outcome.status, TASK_STATUS.SUCCEEDED);
        assert.equal(completed.length, 1);
        assert.equal(ledger.ofTask().length, 1);
        assert.equal(ledger.ofTask()[0].status, ledgerModule.CALL_STATUS.SUCCEEDED);
        assert.equal(ledger.ofTask()[0].idempotency_key, providerIdempotencyKey(taskId, 1));
        assert.equal(outcome.result.kind, 'asset');
        assert.equal(outcome.result.archive, 'not_configured');
        assert.equal(outcome.result.provider, 'mock-provider');
        // 结果描述符只保存摘要，图片字节不得进入数据库。
        assert.equal(JSON.stringify(outcome.result).includes('bytes'), false);
    });
});

test('异步受理后轮询到成功，并把轮询间隔限制在配置范围内', async () => {
    const ledger = createLedgerFake();
    const provider = createMockProvider();
    const recorder = sleepRecorder();
    let completed = 0;
    await withStubs({ ledger, onComplete: () => { completed += 1; } }, async () => {
        const outcome = await executeTask(createPool(), baseTask({ payload: { mock: { mode: 'async' } } }), {
            provider,
            workerId: 'worker-a',
            poll: { minDelayMs: 25, maxDelayMs: 50 },
            sleep: recorder.sleep,
        });
        assert.equal(outcome.status, TASK_STATUS.SUCCEEDED);
        assert.equal(completed, 1);
    });
    assert.deepEqual(recorder.delays, [25]);
    assert.equal(ledger.ofTask()[0].status, ledgerModule.CALL_STATUS.SUCCEEDED);
});

test('未知提交不新建轮次，退避后用同一把幂等键恢复', async () => {
    const ledger = createLedgerFake();
    const provider = createMockProvider();
    const task = baseTask({ payload: { mock: { unknownSubmit: true } } });
    await withStubs({ ledger, onComplete: () => {} }, async () => {
        await assert.rejects(
            executeTask(createPool(), task, { provider, workerId: 'worker-a' }),
            (error) => error instanceof TaskExecutionError
                && error.code === 'PROVIDER_SUBMISSION_UNKNOWN'
                && error.taskFailure.terminal === false,
        );
        assert.equal(ledger.ofTask().length, 1);
        assert.equal(ledger.ofTask()[0].status, ledgerModule.CALL_STATUS.UNKNOWN);
        const recovered = await executeTask(createPool(), task, { provider, workerId: 'worker-a' });
        assert.equal(recovered.status, TASK_STATUS.SUCCEEDED);
        // 恢复复用同一条调用记录与同一把幂等键：不产生第二次供应商提交。
        assert.equal(ledger.ofTask().length, 1);
        assert.equal(ledger.ofTask()[0].attempt_no, 1);
    });
});

test('可重试的提交失败会回队列并带上退避，终态失败跳过剩余重试预算', async () => {
    const ledger = createLedgerFake();
    const provider = createMockProvider();
    await withStubs({ ledger, onComplete: () => {} }, async () => {
        await assert.rejects(
            executeTask(createPool(), baseTask({ payload: { mock: { error: 'RATE_LIMITED' } } }), {
                provider, workerId: 'worker-a', retryDelaySeconds: 12,
            }),
            (error) => error.taskFailure.errorMessage === 'RATE_LIMITED'
                && error.taskFailure.retryDelaySeconds === 12
                && error.taskFailure.terminal === false,
        );
        assert.equal(ledger.ofTask()[0].status, ledgerModule.CALL_STATUS.FAILED);

        await assert.rejects(
            executeTask(createPool(), baseTask({ attempts: 2, payload: { mock: { error: 'FORBIDDEN' } } }), {
                provider, workerId: 'worker-a', retryDelaySeconds: 12,
            }),
            (error) => error.taskFailure.errorMessage === 'FORBIDDEN'
                && error.taskFailure.terminal === true
                && error.taskFailure.retryDelaySeconds === 0,
        );
    });
});

test('轮询超过上限时释放租约并退避，不把调用记录误判为失败', async () => {
    const ledger = createLedgerFake();
    const provider = createMockProvider();
    const recorder = sleepRecorder();
    await withStubs({ ledger, onComplete: () => {} }, async () => {
        await assert.rejects(
            executeTask(createPool(), baseTask({ payload: { mock: { mode: 'async', failOnQuery: null } } }), {
                provider,
                workerId: 'worker-a',
                poll: { maxAttempts: 1, minDelayMs: 5, maxDelayMs: 5 },
                sleep: recorder.sleep,
                retryDelaySeconds: 7,
            }),
            (error) => error.code === 'PROVIDER_POLL_TIMEOUT'
                && error.taskFailure.terminal === false
                && error.taskFailure.retryDelaySeconds === 7,
        );
    });
    const call = ledger.ofTask()[0];
    assert.equal(call.status, ledgerModule.CALL_STATUS.ACCEPTED);
    assert.equal(call.lease_token, null);
    assert.equal(call.last_error_code, 'PROVIDER_POLL_TIMEOUT');
});

test('调用租约仍被其他 Worker 持有时拒绝新建提交', async () => {
    const ledger = createLedgerFake();
    const provider = createMockProvider();
    await withStubs({ ledger, onComplete: () => {} }, async () => {
        // 手工构造"已受理、租约仍在别人手上"的调用记录。
        const call = await ledger.beginProviderCall(null, {
            taskId,
            attemptNo: 1,
            providerName: provider.name,
            idempotencyKey: providerIdempotencyKey(taskId, 1),
            workerId: 'worker-other',
        });
        await ledger.acceptProviderCallHolding(null, {
            callId: call.id,
            workerId: 'worker-other',
            leaseToken: call.lease_token,
            providerJobId: 'mock_job_other',
        });
        await assert.rejects(
            executeTask(createPool(), baseTask(), { provider, workerId: 'worker-a' }),
            (error) => error.code === 'PROVIDER_CALL_IN_FLIGHT' && error.taskFailure.terminal === false,
        );
        assert.equal(ledger.ofTask().length, 1);
    });
});

test('调用派发日志租约丢失统一翻译成任务租约丢失', async () => {
    const ledger = createLedgerFake();
    const provider = createMockProvider();
    await withStubs({
        ledger,
        onComplete: () => {},
    }, async () => {
        ledgerModule.heartbeatProviderCall = async () => {
            throw new ProviderCallLedgerError('LEASE_LOST', 'Provider call lease is no longer valid');
        };
        await assert.rejects(
            executeTask(createPool(), baseTask({ payload: { mock: { mode: 'async' } } }), {
                provider, workerId: 'worker-a', sleep: async () => {},
            }),
            (error) => error instanceof queue.TaskQueueError && error.code === 'LEASE_LOST',
        );
    });
});

test('中止信号阻止提交，处理器返回不合契约的结果时按协议错误终止', async () => {
    const ledger = createLedgerFake();
    const provider = createMockProvider();
    const aborted = new AbortController();
    aborted.abort();
    await withStubs({ ledger, onComplete: () => {} }, async () => {
        await assert.rejects(
            executeTask(createPool(), baseTask(), { provider, workerId: 'worker-a', signal: aborted.signal }),
            (error) => error.code === 'WORKER_ABORTED',
        );
        assert.equal(ledger.ofTask().length, 0);
    });

    await withStubs({ ledger, onComplete: () => {} }, async () => {
        const broken = {
            name: 'broken-provider',
            async submit() { return { kind: 'completed', result: {} }; },
            async query() { throw new Error('unused'); },
        };
        await assert.rejects(
            executeTask(createPool(), baseTask(), { provider: broken, workerId: 'worker-a' }),
            (error) => error.code === 'RESULT_INVALID' && error.taskFailure.terminal === true,
        );
    });
});

test('已登记取消的任务在提交前就停止，不创建供应商调用', async () => {
    const ledger = createLedgerFake();
    const provider = createMockProvider();
    await withStubs({ ledger, onComplete: () => {}, cancellation: true }, async () => {
        await assert.rejects(
            executeTask(createPool(), baseTask(), { provider, workerId: 'worker-a' }),
            (error) => error.code === 'TASK_CANCELLED'
                && error.cancelled === true
                // 取消不能复用失败通道：Worker 需要据此写 cancelled 而不是退回队列。
                && error.taskFailure !== undefined,
        );
        assert.equal(ledger.ofTask().length, 0);
    });
});

test('轮询期间收到取消意图后继续查询原作业并写入成功结果', async () => {
    const ledger = createLedgerFake();
    const mock = createMockProvider();
    const jobIds = [];
    let requested = false;
    let completed;
    const provider = {
        ...mock,
        async query(args) {
            jobIds.push(args.providerJobId);
            return mock.query(args);
        },
        async cancel() { assert.fail('只查询原作业'); },
    };
    await withStubs({ ledger, onComplete: (args) => { completed = args; }, cancellation: () => requested }, async () => {
        const outcome = await executeTask(createPool(), baseTask({ payload: { mock: { mode: 'async' } } }), {
            provider,
            workerId: 'worker-a',
            sleep: async () => { requested = true; },
        });
        assert.equal(requested, true);
        assert.equal(outcome.status, TASK_STATUS.SUCCEEDED);
        assert.deepEqual(completed.result, outcome.result);
    });
    const [call] = ledger.ofTask();
    assert.equal(ledger.ofTask().length, 1);
    assert.ok(call.provider_job_id);
    assert.ok(jobIds.length >= 2);
    assert.deepEqual([...new Set(jobIds)], [call.provider_job_id]);
    assert.equal(call.status, ledgerModule.CALL_STATUS.SUCCEEDED);
});

for (const status of ['submitting', 'unknown']) {
    test(`取消后的历史 ${status} 保留原调用与幂等键，阻止重提`, async () => {
        const ledger = createLedgerFake();
        const seed = await ledger.beginProviderCall(null, { taskId, attemptNo: 1, providerName: 'fixture',
            idempotencyKey: 'historical-key', workerId: 'old-worker' });
        Object.assign(ledger.rows.get(seed.id), { status, lease_expires_at: new Date(0) });
        let submissions = 0;
        const provider = {
            name: 'fixture',
            async submit() { submissions += 1; },
            async query() { assert.fail('缺少原作业号'); },
        };
        await withStubs({ ledger, cancellation: true, onComplete: () => assert.fail('上游结果未确认') }, async () => {
            await assert.rejects(executeTask(createPool(), baseTask({ attempts: 2 }), { provider, workerId: 'new-worker' }),
                { code: 'PROVIDER_SUBMISSION_UNKNOWN' });
        });
        assert.equal(submissions, 0);
        assert.equal(ledger.ofTask().length, 1);
        assert.deepEqual(ledger.ofTask().map(call => [call.id, call.status, call.idempotency_key, call.lease_token, call.last_error_code]),
            [[seed.id, 'unknown', 'historical-key', null, 'CANCELLED_SUBMISSION_UNCONFIRMED']]);
    });
}

test('任务行锁读到取消意图且已有终态调用时禁止新增派发', async () => {
    const ledger = createLedgerFake();
    const mock = createMockProvider();
    let submissions = 0;
    const provider = { ...mock, async submit() { submissions += 1; } };
    await withStubs({ ledger, lockCancellation: true, onComplete: () => assert.fail('不应完成新作业') }, async () => {
        await assert.rejects(executeTask(createPool({ hasPriorCall: true }), baseTask({ attempts: 2 }), {
            provider, workerId: 'worker-b',
        }), { code: 'TASK_CANCELLED_NO_NEW_ATTEMPT' });
    });
    assert.equal(submissions, 0);
    assert.equal(ledger.ofTask().length, 0);
});

test('缺少 Provider 或任务字段时在写入任何派发日志前就拒绝', async () => {
    const ledger = createLedgerFake();
    const provider = createMockProvider();
    await withStubs({ ledger, onComplete: () => {} }, async () => {
        await assert.rejects(
            executeTask(createPool(), baseTask(), { workerId: 'worker-a' }),
            /provider with submit and query is required/,
        );
        await assert.rejects(
            executeTask(createPool(), baseTask({ attempts: 0 }), { provider, workerId: 'worker-a' }),
            /task.attempts must be a positive integer/,
        );
    });
    assert.equal(ledger.ofTask().length, 0);
});

// 执行真实 ledger SQL 路径；内存连接池只实现本组回归所需的查询和租约条件。
function createLedgerMemoryPool() {
    const rows = [];
    const queries = [];
    const clone = (row) => ({ ...row });
    const active = (row) => CLAIMABLE.includes(row.status);
    const available = (row) => (!row.lease_expires_at || row.lease_expires_at <= Date.now()) && row.available_at <= Date.now();
    const pool = {
        rows, queries,
        async connect() { return { query: pool.query, release() {} }; },
        async query(text, values = []) {
            queries.push({ text, values });
            if (/^(BEGIN|COMMIT|ROLLBACK|(?:ROLLBACK TO )?SAVEPOINT before_asset_archive)$/.test(text)) return { rowCount: 0, rows: [] };
                    if (text.includes('SELECT lease_expires_at FROM provider_calls')) return { rowCount: 1, rows: [{}] };
            let row;
            if (/INSERT INTO provider_calls/.test(text)) {
                const [id, attempt, provider, key, status, worker, token, seconds] = values;
                assert.equal(rows.some((candidate) => candidate.attempt_no === attempt), false);
                row = { id: `call-${rows.length + 1}`, task_id: id, attempt_no: attempt, provider_name: provider,
                    idempotency_key: key, status, worker_id: worker, lease_token: token,
                    lease_expires_at: Date.now() + seconds * 1000, available_at: Date.now(), recovery_attempts: 0 };
                rows.push(row);
            } else if (/SELECT \* FROM provider_calls/.test(text)) {
                row = rows.find((candidate) => active(candidate) && available(candidate) && candidate.task_id === values[1]);
            } else if (/SELECT id, status/.test(text)) {
                row = rows.find((candidate) => active(candidate) && candidate.task_id === values[0]);
            } else if (/recovery_attempts = recovery_attempts \+ 1/.test(text)) {
                row = rows.find((candidate) => candidate.id === values[3] && candidate.status === values[4] && available(candidate));
                if (row) Object.assign(row, { worker_id: values[0], lease_token: values[1],
                    lease_expires_at: Date.now() + values[2] * 1000, recovery_attempts: row.recovery_attempts + 1 });
            } else if (/SET status = \$1, last_error_code = \$2/.test(text)) {
                const [status, code, id, expected, worker, token] = values;
                row = rows.find((candidate) => candidate.id === id && (Array.isArray(expected) ? expected.includes(candidate.status) : candidate.status === expected)
                    && candidate.worker_id === worker && candidate.lease_token === token && candidate.lease_expires_at > Date.now());
                if (row) Object.assign(row, { status, last_error_code: code, worker_id: null, lease_token: null,
                    lease_expires_at: null, available_at: Date.now() });
            } else if (/SET worker_id = NULL, lease_token = NULL/.test(text)) {
                const [delay, code, id, expected, worker, token] = values;
                row = rows.find((candidate) => candidate.id === id && expected.includes(candidate.status)
                    && candidate.worker_id === worker && candidate.lease_token === token && candidate.lease_expires_at > Date.now());
                if (row) Object.assign(row, { last_error_code: code, worker_id: null, lease_token: null,
                    lease_expires_at: null, available_at: Date.now() + delay * 1000 });
            } else assert.fail(`未实现的内存派发日志 SQL：${text}`);
            return { rowCount: row ? 1 : 0, rows: row ? [clone(row)] : [] };
        },
    };
    return pool;
}

test('真实 gate + executor + ledger：历史 unknown/submitting 被拒发后保留 unknown、租约释放、幂等键不变', async () => {
    for (const status of ['unknown', 'submitting']) {
        for (const action of ['revoke', 'close', 'drain', 'abort', 'sync-revoke']) {
            const pool = createLedgerMemoryPool();
            const seeded = await ledgerModule.beginProviderCall(pool, { taskId, attemptNo: 1, providerName: 'memory-provider',
                idempotencyKey: 'historical-key', workerId: 'crashed-worker' });
            Object.assign(pool.rows[0], { status, lease_expires_at: Date.now() - 1 });
            const keys = [];
            const adapter = { name: 'memory-provider', submit: async (request) => { keys.push(request.idempotencyKey); return { kind: 'unknown' }; },
                query: async () => {}, cancel: async () => {} };
            const gate = createProviderInvocationGate(adapter);
            const caller = new AbortController();
            if (action === 'drain') gate.control.drain(Date.now() + 10000);
            else if (action === 'revoke' || action === 'close') gate.control[action]();
            const provider = { ...gate.provider, submit(request, options) {
                const pending = gate.provider.submit(request, options);
                if (action === 'abort') caller.abort(new Error('同步中止恢复'));
                if (action === 'sync-revoke') gate.control.revoke();
                return pending;
            } };
            await withStubs({ ledger: ledgerModule, onComplete: () => assert.fail('不应结算成功') }, async () => {
                await assert.rejects(executeTask(pool, baseTask({ attempts: 2 }), { provider, workerId: 'worker-b', signal: caller.signal }),
                    (error) => error.taskFailure.terminal === false && error.taskFailure.retryDelaySeconds === 5);
                const row = pool.rows[0];
                assert.equal(row.id, seeded.id);
                assert.equal(row.status, 'unknown', `${status}/${action}`);
                assert.equal(row.lease_token, null);
                assert.equal(row.worker_id, null);
                assert.equal(row.idempotency_key, 'historical-key');
                assert.equal(keys.length, 0);
                assert.equal(pool.queries.some(({ text, values }) => /UPDATE provider_calls/.test(text)
                    && /SET status =/.test(text) && ['failed', 'cancelled', 'succeeded'].includes(values[0])), false);
                await gate.control.close();
                // 模拟下一次崩溃恢复和退避结束，任务 attempts 已前进也不能创建新幂等键。
                row.available_at = Date.now() - 1;
                const reopened = createProviderInvocationGate(adapter);
                try {
                    await assert.rejects(executeTask(pool, baseTask({ attempts: 3 }), { provider: reopened.provider, workerId: 'worker-c' }),
                        (error) => error.code === 'PROVIDER_SUBMISSION_UNKNOWN' && error.taskFailure.terminal === false);
                } finally { await reopened.control.close(); }
                assert.deepEqual(keys, ['historical-key']);
                assert.equal(pool.rows.length, 1);
                assert.equal(row.attempt_no, 1);
                assert.equal(row.status, 'unknown');
                assert.equal(row.recovery_attempts, 2);
                assert.equal(pool.queries.filter(({ text }) => /INSERT INTO provider_calls/.test(text)).length, 1);
            });
        }
    }
});

test('真实 gate + executor + ledger：新调用同步撤销或中止可终结，adapter 零调用', async () => {
    for (const action of ['revoke', 'abort']) {
        const pool = createLedgerMemoryPool();
        let calls = 0;
        const caller = new AbortController();
        const gate = createProviderInvocationGate({ name: 'memory-provider', submit: async () => { calls++; },
            query: async () => {}, cancel: async () => {} });
        const provider = { ...gate.provider, submit(request, options) {
            const pending = gate.provider.submit(request, options);
            if (action === 'revoke') gate.control.revoke();
            else caller.abort(new Error('同步中止'));
            return pending;
        } };
        await withStubs({ ledger: ledgerModule, onComplete: () => assert.fail('不应成功') }, async () => {
            await assert.rejects(executeTask(pool, baseTask(), { provider, workerId: 'worker-a', signal: caller.signal }),
                (error) => error.code === `PROVIDER_GATE_${action === 'revoke' ? 'REVOKED' : 'ABORTED'}` && error.taskFailure.terminal === true);
        });
        assert.equal(calls, 0);
        assert.equal(pool.rows.length, 1);
        assert.equal(pool.rows[0].status, 'failed');
        assert.equal(pool.rows[0].lease_token, null);
        await gate.control.close();
    }
});

test('真实 gate + executor + ledger：旧 gate error 作为已 dispatch 的 abort reason 只能保留 unknown', async () => {
    const previous = createProviderInvocationGate(createMockProvider());
    previous.control.revoke();
    const oldError = await previous.provider.submit({}).catch((error) => error);
    const pool = createLedgerMemoryPool();
    const caller = new AbortController();
    let calls = 0;
    const gate = createProviderInvocationGate({ name: 'memory-provider', submit: async () => {
        calls++;
        caller.abort(oldError);
        return { kind: 'completed', providerJobId: 'late-job', result: {} };
    }, query: async () => {}, cancel: async () => {} });
    await withStubs({ ledger: ledgerModule, onComplete: () => assert.fail('中止后不应接受结果') }, async () => {
        await assert.rejects(executeTask(pool, baseTask(), { provider: gate.provider, workerId: 'worker-a', signal: caller.signal }),
            (error) => error.code === 'PROVIDER_UNKNOWN' && error.taskFailure.terminal === false);
    });
    assert.equal(calls, 1);
    assert.equal(pool.rows[0].status, 'unknown');
    assert.equal(pool.rows[0].lease_token, null);
    assert.equal(pool.rows[0].idempotency_key, providerIdempotencyKey(taskId, 1));
    await gate.control.close();
    await previous.control.close();
});

// 回归：createTaskProcessor 解构参数时会把 pool 从 options 里剥离。
// 一旦本地配置了对象存储，归档器就必须仍能拿到这个连接池，
// 否则每条图片任务都会在结算阶段以 "pool is required" 失败。
for (const cancelDuringArchive of [false, true]) test(cancelDuringArchive
    ? '归档期间收到取消请求时仍保存成功结果与可交付资产'
    : 'createTaskProcessor 把绑定的连接池交给归档器，图片结果可完成 pending→ready 归档', async () => {
    const { createTaskProcessor } = require('../lib/server/worker/taskExecutor');
    const ownerId = '33333333-3333-4333-8333-333333333333';
    const assetId = '44444444-4444-4444-8444-444444444444';
    const statements = [];
    const pool = {
        async query() { throw new Error('执行器不应直接查询连接池'); },
        async connect() {
            return {
                async query(text) {
                    statements.push(text);
                    if (/^(BEGIN|COMMIT|ROLLBACK|(?:ROLLBACK TO )?SAVEPOINT before_asset_archive)$/.test(text)) return { rowCount: 0, rows: [] };
                    if (text.includes('SELECT lease_expires_at FROM provider_calls')) return { rowCount: 1, rows: [{}] };
                    if (text.includes('INSERT INTO assets')) return { rowCount: 1, rows: [{ id: assetId }] };
                    if (text.includes("UPDATE assets SET status='ready'")) return { rowCount: 1, rows: [{ id: assetId }] };
                    throw new Error(`事务内出现了未预期的 SQL：${text}`);
                },
                release() {},
            };
        },
    };
    const objects = new Map();
    const objectStore = {
        async putObject({ key, body, acl }) {
            assert.equal(acl, 'private');
            objects.set(key, Buffer.from(body));
        },
        async deleteObject({ key }) { objects.delete(key); },
    };
    let completed;
    let locks = 0;
    await withStubs({ ledger: createLedgerFake(), onComplete: (args) => { completed = args; },
        lockCancellation: () => cancelDuringArchive && objects.size === 1,
        onLock: () => {
            locks += 1;
            if (locks === 1) {
                assert.equal(objects.size, 0, '派发登记先于对象归档');
            } else {
                assert.equal(objects.size, 1, '必须先完成对象归档，才获取成功终态的任务行锁');
            }
        },
    }, async () => {
        const processTask = createTaskProcessor({
            pool,
            provider: createMockProvider(),
            workerId: 'worker-archive',
            objectStore,
            poll: { minDelayMs: 1, maxDelayMs: 2 },
        });
        const outcome = await processTask({ ...baseTask(), owner_id: ownerId });
        if (cancelDuringArchive) {
            assert.equal(outcome.status, TASK_STATUS.SUCCEEDED);
            assert.equal(outcome.result.archive, 'ready');
            assert.equal(outcome.result.assetId, assetId);
            assert.equal(completed.result.assetId, assetId);
            assert.equal(objects.size, 1);
            assert.equal(locks, 2);
            assert.equal(statements.includes('ROLLBACK TO SAVEPOINT before_asset_archive'), false);
            assert.ok(statements.includes('COMMIT'));
            return;
        }
        assert.equal(locks, 2);
        assert.equal(outcome.status, TASK_STATUS.SUCCEEDED);
        assert.equal(outcome.result.archive, 'ready');
        assert.equal(outcome.result.assetId, assetId);
        assert.equal(outcome.result.resultUrl, `/api/assets/${assetId}/content`);
        assert.deepEqual([...objects.keys()], [`users/${ownerId}/assets/${assetId}`]);
        assert.equal([...objects.values()][0].subarray(0, 8).toString('hex'), '89504e470d0a1a0a');
        assert.equal(completed.result.assetId, assetId);
        assert.ok(statements.some((text) => text.includes('INSERT INTO assets')));
    });
});

const workflowOwnerId = '33333333-3333-4333-8333-333333333333';
const workflowAssetId = '44444444-4444-4444-8444-444444444444';
const workflowRunId = '55555555-5555-4555-8555-555555555555';

// Real archive and queue SQL callers, with no PostgreSQL or upstream traffic.
for (const scenario of ['sync', 'async', 'missing-run', 'unexpected-output', 'commit-unknown']) {
    test(`workflow archive and output completion: ${scenario}`, async () => {
        const events = [];
        const objects = new Map();
        const fakeLedger = createLedgerFake();
        const accepted = fakeLedger.markProviderCallSucceeded;
        const provider = createMockProvider();
        const payload = { mock: { mode: scenario === 'async' ? 'async' : 'sync' }, _workflow: { ownerId: workflowOwnerId } };
        const task = baseTask({ owner_id: workflowOwnerId, payload });
        let finishedResult;
        const client = {
            async query(sql, params) {
                if (sql === 'COMMIT' && finishedResult && scenario === 'commit-unknown') {
                    events.push('commit-attempt');
                    throw new Error('test connection loss after COMMIT');
                }
                if (/^(BEGIN|COMMIT|ROLLBACK|(?:ROLLBACK TO |RELEASE )?SAVEPOINT workflow_task_completion)$/.test(sql)) {
                    events.push(sql);
                    return { rows: [], rowCount: 0 };
                }
                if (sql.includes('SELECT lease_expires_at FROM provider_calls')) return { rows: [{}], rowCount: 1 };
                if (sql.includes('SELECT 1 FROM provider_calls WHERE task_id')) return { rows: [], rowCount: 0 };
                if (sql.includes('INSERT INTO assets')) {
                    assert.equal(params[0], workflowOwnerId);
                    assert.deepEqual(JSON.parse(params[4]), { source: 'provider', provider: provider.name, taskId });
                    events.push('asset-insert');
                    return { rows: [{ id: workflowAssetId }], rowCount: 1 };
                }
                if (sql.includes("UPDATE assets SET status='ready'")) {
                    events.push('asset-ready');
                    return { rows: [{ id: workflowAssetId }], rowCount: 1 };
                }
                if (sql.includes('UPDATE generation_tasks')) {
                    assert.match(sql, /payload \? '_workflow', false\) = \$5::boolean/);
                    assert.deepEqual(params.slice(0, 5), ['succeeded', taskId, 'running', task.lease_token, true]);
                    finishedResult = JSON.parse(params[5]);
                    assert.equal(finishedResult.assetId, workflowAssetId);
                    events.push('task-succeeded');
                    return { rows: [{ id: taskId, owner_id: workflowOwnerId, result: finishedResult }], rowCount: 1 };
                }
                if (sql.includes('public.workflow_run_attach_output(')) {
                    assert.deepEqual(params, [workflowOwnerId, taskId, workflowAssetId]);
                    assert.match(sql, /workflow_run_attach_output\(\$1::uuid,\$2::uuid,\$3::uuid\)/);
                    events.push('attach');
                    if (scenario === 'missing-run') throw Object.assign(new Error('WORKFLOW_RUN_NOT_FOUND'), { code: 'P0002' });
                    const assetId = scenario === 'unexpected-output' ? workflowRunId : workflowAssetId;
                    return { rows: [{ run_id: workflowRunId, output_asset_id: assetId, attached: true }], rowCount: 1 };
                }
                throw new Error(`Unexpected client SQL: ${sql}`);
            },
            release() { events.push('release'); },
        };
        const pool = {
            async query() { assert.fail('completion must not use a pool-level query'); },
            async connect() { return client; },
        };
        fakeLedger.markProviderCallSucceeded = async (tx, args) => {
            assert.equal(tx, client);
            events.push('provider-succeeded');
            return accepted(tx, args);
        };
        const objectStore = {
            async putObject({ key, body }) { objects.set(key, Buffer.from(body)); },
            async deleteObject({ key }) { events.push('discard'); objects.delete(key); },
        };
        await withStubs({ ledger: fakeLedger, onComplete: () => assert.fail('generic completion must not run') }, async () => {
            const execution = executeTask(pool, task, {
                provider: {
                    ...provider,
                    submit(request, options) {
                        assert.deepEqual(request.input, { mock: payload.mock });
                        assert.equal(Object.hasOwn(payload, '_workflow'), true);
                        return provider.submit(request, options);
                    },
                },
                pool, workerId: 'workflow-test', objectStore, sleep: async () => {},
            });
            if (scenario === 'missing-run' || scenario === 'unexpected-output') {
                await assert.rejects(execution, (error) => error.code === 'WORKFLOW_OUTPUT_ATTACH_FAILED'
                    && error.taskFailure.terminal === false
                    && error.cause.code === (scenario === 'missing-run' ? 'P0002' : 'WORKFLOW_OUTPUT_ATTACH_FAILED'));
            } else if (scenario === 'commit-unknown') {
                await assert.rejects(execution, /test connection loss after COMMIT/);
            } else {
                const outcome = await execution;
                assert.equal(outcome.finalized, true);
                assert.equal(outcome.status, 'succeeded');
                assert.deepEqual(outcome.result, finishedResult);
            }
        });
        const fromArchive = events.slice(events.indexOf('asset-insert') - 1);
        assert.deepEqual(fromArchive.slice(0, 7), [
            'BEGIN', 'asset-insert', 'asset-ready', 'provider-succeeded',
            'SAVEPOINT workflow_task_completion', 'task-succeeded', 'attach',
        ]);
        const rejected = ['missing-run', 'unexpected-output'].includes(scenario);
        assert.deepEqual(fromArchive.slice(7), rejected
            ? ['ROLLBACK TO SAVEPOINT workflow_task_completion', 'ROLLBACK', 'release', 'discard']
            : (scenario === 'commit-unknown'
                ? ['RELEASE SAVEPOINT workflow_task_completion', 'commit-attempt', 'ROLLBACK', 'release']
                : ['RELEASE SAVEPOINT workflow_task_completion', 'COMMIT', 'release']));
        assert.equal(objects.size, rejected ? 0 : 1);
    });
}

test('workflow without an archive stops before dispatch or database access', async () => {
    const task = baseTask({ payload: { _workflow: null } });
    const unexpected = () => assert.fail('no database or provider operation expected');
    await assert.rejects(executeTask({ query: unexpected, connect: unexpected }, task, {
        workerId: 'workflow-test', provider: { name: 'synthetic', submit: unexpected, query: unexpected },
    }), (error) => error.code === 'WORKFLOW_OUTPUT_ARCHIVE_REQUIRED' && error.taskFailure.terminal === false);
});

test('workflow rejects a provider asset descriptor without image bytes before starting a success transaction', async () => {
    const ledger = createLedgerFake();
    const task = baseTask({ owner_id: workflowOwnerId, payload: { _workflow: {} } });
    await withStubs({ ledger, onComplete: () => assert.fail('no success completion expected') }, async () => {
        await assert.rejects(executeTask(createPool({ maxConnections: 1 }), task, {
            workerId: 'workflow-test',
            provider: {
                name: 'synthetic',
                async submit() {
                    return { kind: 'completed', providerJobId: 'synthetic-job', result: {
                        asset: { assetId: workflowAssetId, kind: 'asset', mediaType: 'image' },
                    } };
                },
                async query() { assert.fail('no polling expected'); },
            },
            assetArchive: { async archive() { assert.fail('no trusted image to archive'); } },
        }), (error) => error.code === 'WORKFLOW_OUTPUT_IMAGE_REQUIRED');
    });
    assert.equal(ledger.ofTask()[0].status, 'accepted');
});

test('受控单图宿主仅在 Worker 就绪时接受指定会话，提交和领取使用同一冻结目录', async () => {
    const { createControlledImageHost } = require('../lib/server/worker');
    const { randomBytes } = require('node:crypto');
    const ownerId = '33333333-3333-4333-8333-333333333333';
    const otherId = '44444444-4444-4444-8444-444444444444';
    const modelId = 'controlled-image';
    const binding = { providerInstanceId: 'controlled-provider', credentialRef: 'controlled-ref', credentialVersion: 1,
        adapterType: 'myvigna-image', baseUrl: 'https://provider.example.test/v1', upstreamModel: 'gpt-image-2' };
    const model = { id: '77777777-7777-4777-8777-777777777777', logicalModelId: modelId,
        mediaType: 'image', enabled: true, catalogVersion: 1, supportedOperations: ['image.generate'], bindings: [{
            id: 'controlled-binding', enabled: true, isPrimary: true, bindingVersion: 1,
            providerInstance: { id: binding.providerInstanceId, enabled: true, configVersion: 1,
                credentialVersion: 1, adapterType: binding.adapterType },
            providerModel: { id: 'controlled-model', enabled: true, validationState: 'verified', mediaType: 'image',
                upstreamModelName: binding.upstreamModel, capabilities: { operations: ['image.generate'], qualityTiers: ['1k'] },
                adapterVersion: '1', operationProfile: 'image.generate', requestMappingVersion: 1, responseMappingVersion: 1 },
        }] };
    let account = ownerId;
    let row;
    let writes = 0;
    const database = { async execute() { return { rows: [{ id: account, role: 'user', auth_level: 'password' }] }; },
        $client: { async connect() { return { release() {}, async query(sql, params) {
            if (sql.includes('INSERT INTO generation_tasks')) {
                writes++;
                row = { id: taskId, owner_id: params[0], task_type: params[3], payload: JSON.parse(params[4]),
                    logical_model_pk: params[7], route_snapshot: JSON.parse(params[8]), route_snapshot_version: params[9],
                    route_snapshot_hash: params[10], status: 'queued', created_at: new Date(), updated_at: new Date() };
                return { rows: [row], rowCount: 1 };
            }
            assert.match(sql, /^(BEGIN|COMMIT|ROLLBACK|SELECT \*)/);
            return { rows: [], rowCount: 0 };
        } }; } } };
    const origin = 'https://painttrack.example.test';
    const environment = { APP_BASE_URL: origin, NODE_ENV: 'development', PAINTTRACK_LOCAL_INTERNAL_GUARD: '1' };
    const token = randomBytes(32).toString('base64url');
    const post = (host, id = modelId) => host.submit(new Request(`${origin}/api/tasks`, { method: 'POST', headers: {
        origin, cookie: `painttrack_session=${token}`, 'content-type': 'application/json', 'idempotency-key': 'controlled-image-0001',
    }, body: JSON.stringify({ taskType: 'image.generate', payload: { logicalModelId: id, prompt: 'Fixture',
        aspectRatio: '1:1', qualityTier: '1k', size: '1024x1024', outputCount: 1 } }) }));
    const objectStore = { async putObject() { assert.fail('无实际归档'); }, async deleteObject() {} };
    const config = { catalog: { getLogicalModel: async () => model }, logicalModelId: modelId, ownerId, database,
        databaseUrl: 'postgres://unused/worker', environment, descriptor: binding, approvedBindings: [binding],
        secretResolver: async () => 'synthetic-secret', objectStore, sink: { info() {}, warn() {}, error() {} } };
    await assert.rejects(createControlledImageHost({ ...config, objectStore: undefined }), { code: 'CONTROLLED_IMAGE_HOST_CONFIG_INVALID' });
    await assert.rejects(createControlledImageHost({ ...config, environment: { ...environment, PAINTTRACK_CHARGED_SUBMISSION: '1' } }),
        { code: 'CONTROLLED_IMAGE_HOST_CONFIG_INVALID' });
    const adapter = { name: 'controlled-fixture', submit() { assert.fail('无真实上游'); },
        query() { assert.fail('无真实上游'); }, cancel() { assert.fail('无真实上游'); } };
    let revoked = false;
    const host = await createControlledImageHost(config, {
        adapterFactory: () => adapter,
        createTaskProcessor: (options) => options,
        run: (worker) => (async () => {
            assert.equal((await post(host)).status, 503);
            worker.onHostLifecycle({ getState: () => revoked ? 'revoked' : 'running', revoke() { revoked = true; } });
            assert.equal(host.getState(), 'ready');
            account = otherId;
            assert.equal((await post(host)).status, 403);
            account = ownerId;
            assert.equal((await post(host, 'other-image')).status, 409);
            assert.equal(writes, 0);
            assert.equal((await post(host)).status, 201);
            assert.equal(worker.approvedRoutes[0].owner_id, ownerId);
            assert.equal(row.route_snapshot.logicalModelVersion, 1);
            assert.equal(worker.approvedRoutes[0].snapshot_hash, row.route_snapshot_hash);
            const processor = worker.createProcessor({ pool: {} });
            assert.equal(processor.objectStore, objectStore);
            await processor.providerSelector.select(row);
            await assert.rejects(processor.providerSelector.select({ ...row, owner_id: otherId }));
            assert.equal(host.stop(), true);
            assert.equal((await post(host)).status, 503);
        })().then(() => null, (error) => error),
    });
    model.catalogVersion = 2;
    assert.equal((await post(host)).status, 503);
    const runError = await host.run();
    if (runError) throw runError;
    assert.equal(revoked, true);
    assert.equal(host.getState(), 'closed');
    assert.equal((await post(host)).status, 503);
    assert.equal(writes, 1);
});

test('可信单图从 HTTP 入队到私有归档，目录变更不重写快照或提交上游', async () => {
    const { randomBytes } = require('node:crypto');
    const { createRoutedTaskHandler } = require('../lib/server/tasks/taskHttp');
    const { bootstrapWorker } = require('../lib/server/worker');
    const { createTaskProcessor } = require('../lib/server/worker/taskExecutor');
    const ownerId = '33333333-3333-4333-8333-333333333333';
    const assetId = '66666666-6666-4666-8666-666666666666';
    const binding = { providerInstanceId: 'synthetic-image', credentialRef: 'fixture-ref', credentialVersion: 1,
        adapterType: 'myvigna-image', baseUrl: 'https://provider.example.test/v1', upstreamModel: 'gpt-image-2' };
    const model = { id: '77777777-7777-4777-8777-777777777777', logicalModelId: 'trusted-image',
        mediaType: 'image', enabled: true, catalogVersion: 1, supportedOperations: ['image.generate'], bindings: [{
            id: 'synthetic-binding', enabled: true, isPrimary: true, bindingVersion: 1,
            providerInstance: { id: binding.providerInstanceId, enabled: true, configVersion: 1,
                credentialVersion: binding.credentialVersion, adapterType: binding.adapterType },
            providerModel: { id: 'synthetic-model', enabled: true, validationState: 'verified', mediaType: 'image',
                upstreamModelName: binding.upstreamModel, capabilities: { operations: ['image.generate'], qualityTiers: ['1k'] },
                adapterVersion: '1', operationProfile: 'image.generate', requestMappingVersion: 1, responseMappingVersion: 1 },
        }] };
    let catalogVersion = 1;
    const catalog = { async getLogicalModel(id) { return id === model.logicalModelId ? { ...model, catalogVersion } : null; } };
    let storedTask;
    let ready = false;
    const objects = new Map();
    const png = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+/l9sAAAAASUVORK5CYII=', 'base64');
    const pool = {
        async query() { assert.fail('预期所有 SQL 都在连接事务中'); },
        async connect() {
            return { release() {}, async query(sql, params) {
                if (/^(BEGIN|COMMIT|ROLLBACK|SAVEPOINT before_asset_archive)$/.test(sql)) return { rows: [], rowCount: 0 };
                if (sql.includes('SELECT lease_expires_at FROM provider_calls')) return { rowCount: 1, rows: [{}] };
                if (sql.includes('SELECT * FROM generation_tasks')) {
                    const rows = storedTask && storedTask.owner_id === params[0] && storedTask.idempotency_key === params[1] ? [storedTask] : [];
                    return { rows, rowCount: rows.length };
                }
                if (sql.includes('INSERT INTO generation_tasks')) {
                    assert.equal(storedTask, undefined);
                    assert.match(sql, /logical_model_pk, route_snapshot, route_snapshot_version, route_snapshot_hash/);
                    const [owner_id, idempotency_key, request_fingerprint, task_type, payload, , , logical_model_pk,
                        route_snapshot, route_snapshot_version, route_snapshot_hash] = params;
                    storedTask = { id: taskId, owner_id, idempotency_key, request_fingerprint, task_type,
                        payload: JSON.parse(payload), logical_model_pk, route_snapshot: JSON.parse(route_snapshot),
                        route_snapshot_version, route_snapshot_hash, status: TASK_STATUS.QUEUED,
                        created_at: new Date(), updated_at: new Date() };
                    return { rows: [storedTask], rowCount: 1 };
                }
                if (sql.includes('INSERT INTO assets')) {
                    assert.deepEqual(params.slice(0, 4), [ownerId, 'image', 'image/png', png.length]);
                    return { rows: [{ id: assetId }], rowCount: 1 };
                }
                if (sql.includes("UPDATE assets SET status='ready'")) {
                    ready = true;
                    return { rows: [{ id: assetId }], rowCount: 1 };
                }
                assert.fail(`未预期的 SQL: ${sql}`);
            } };
        },
    };
    const origin = 'https://painttrack.example.test';
    const token = randomBytes(32).toString('base64url');
    const handler = createRoutedTaskHandler({ catalog, environment: { APP_BASE_URL: origin },
        sink: { info() {}, warn() {}, error() {} }, database: { $client: pool,
            async execute() { return { rows: [{ id: ownerId, role: 'user', auth_level: 'password' }] }; } } });
    const post = () => handler(new Request(`${origin}/api/tasks`, { method: 'POST', headers: {
        origin, cookie: `painttrack_session=${token}`, 'content-type': 'application/json', 'idempotency-key': 'synthetic-image-0001',
    }, body: JSON.stringify({ taskType: 'image.generate', payload: { logicalModelId: model.logicalModelId,
        prompt: 'An offline fixture', aspectRatio: '1:1', qualityTier: '1k', size: '1024x1024', outputCount: 1 } }) }));
    const response = await post();
    assert.equal(response.status, 201);
    const body = await response.json();
    assert.equal(body.task.id, taskId);
    assert.equal(body.task.routeSnapshot, undefined);
    assert.equal(storedTask.owner_id, ownerId);
    const originalHash = storedTask.route_snapshot_hash;
    catalogVersion = 2;
    const replay = await post();
    assert.equal(replay.status, 200);
    assert.equal(replay.headers.get('Idempotency-Replayed'), 'true');
    assert.equal(storedTask.route_snapshot_hash, originalHash);

    let submissions = 0;
    let completed;
    const ledger = createLedgerFake();
    await withStubs({ ledger, onComplete: (result) => { completed = result; } }, async () => {
        const run = async (historicalCatalogs) => {
            const runError = await bootstrapWorker({ descriptor: binding, approvedBindings: [binding], secretResolver: async () => 'offline-fixture',
                trustedCatalog: catalog, historicalCatalogs, logicalModelId: model.logicalModelId, workerId: 'worker-trusted-image' }, {
            adapterFactory: () => ({ name: 'synthetic-image-adapter', async submit() {
                submissions++;
                return { kind: 'completed', providerJobId: 'offline-image-1', providerState: 'succeeded',
                    result: { mediaType: 'image', mimeType: 'image/png', bytes: png } };
            }, async query() { assert.fail('同步结果不轮询'); }, async cancel() { assert.fail('未请求取消'); } }),
            createTaskProcessor: (config) => createTaskProcessor({ ...config, objectStore: {
                async putObject({ key, body, acl }) { assert.equal(acl, 'private'); objects.set(key, Buffer.from(body)); },
                async deleteObject({ key }) { objects.delete(key); },
            } }),
            run: ({ createProcessor, approvedRoutes, taskType }) => (async () => {
                assert.equal(taskType, 'image.generate');
                assert.equal(approvedRoutes.length, historicalCatalogs ? 2 : 1);
                const processTask = createProcessor({ pool });
                // 从提交层保存的同一行构造领取后的任务，不重新生成快照。
                const claimed = { ...storedTask, status: TASK_STATUS.RUNNING, attempts: 1, lease_token: 'offline-lease' };
                assert.equal(approvedRoutes.some(route => route.snapshot_hash === originalHash), Boolean(historicalCatalogs));
                if (!historicalCatalogs) {
                    await assert.rejects(processTask(claimed), { code: 'TASK_ROUTE_REJECTED' });
                    assert.equal(submissions, 0);
                    assert.equal(ledger.ofTask().length, 0);
                    assert.equal(objects.size, 0);
                    return;
                }
                const outcome = await processTask(claimed);
                assert.equal(outcome.status, TASK_STATUS.SUCCEEDED);
                assert.equal(outcome.result.archive, 'ready');
                assert.equal(outcome.result.resultUrl, `/api/assets/${assetId}/content`);
            })().then(() => null, (error) => error),
            });
            if (runError) throw runError;
        };
        await run();
        await run([{ async getLogicalModel(id) { return id === model.logicalModelId ? model : null; } }]);
    });
    assert.equal(catalogVersion, 2);
    assert.equal(submissions, 1);
    assert.equal(ledger.ofTask().length, 1);
    assert.equal(ready, true);
    assert.equal(completed.result.assetId, assetId);
    assert.deepEqual([...objects], [[`users/${ownerId}/assets/${assetId}`, png]]);
});

// 真实 Provider（如 MyVigna）只返回结果 URL。若不先抓成二进制，
// 任务会成功但资产永远不落盘，Studio 就又变成"完成但没图"。
test('Provider 只给结果 URL 时，执行器先抓取再归档，并把描述符换成授权内容地址', async () => {
    const { createServer } = require('node:http');
    const { createTaskProcessor } = require('../lib/server/worker/taskExecutor');
    const png = Buffer.from(
        'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+/l9sAAAAASUVORK5CYII=',
        'base64',
    );
    let downloads = 0;
    const server = createServer((request, response) => {
        downloads += 1;
        assert.equal(request.url, '/result.png');
        response.writeHead(200, { 'Content-Type': 'image/png' });
        response.end(png);
    });
    await new Promise((resolve, reject) => {
        server.once('error', reject);
        server.listen(0, '127.0.0.1', resolve);
    });
    const { port } = server.address();
    const ownerId = '33333333-3333-4333-8333-333333333333';
    const assetId = '55555555-5555-4555-8555-555555555555';
    const objects = new Map();
    const statements = [];
    const pool = {
        async query() { throw new Error('执行器不应直接查询连接池'); },
        async connect() {
            return {
                async query(text) {
                    statements.push(text);
                    if (/^(BEGIN|COMMIT|ROLLBACK|(?:ROLLBACK TO )?SAVEPOINT before_asset_archive)$/.test(text)) return { rowCount: 0, rows: [] };
                    if (text.includes('SELECT lease_expires_at FROM provider_calls')) return { rowCount: 1, rows: [{}] };
                    if (text.includes('INSERT INTO assets')) return { rowCount: 1, rows: [{ id: assetId }] };
                    if (text.includes("UPDATE assets SET status='ready'")) return { rowCount: 1, rows: [{ id: assetId }] };
                    throw new Error(`事务内出现了未预期的 SQL：${text}`);
                },
                release() {},
            };
        },
    };
    const objectStore = {
        async putObject({ key, body, acl }) {
            assert.equal(acl, 'private');
            objects.set(key, Buffer.from(body));
        },
        async deleteObject({ key }) { objects.delete(key); },
    };
    const provider = {
        name: 'url-provider',
        async submit() {
            return {
                kind: 'completed',
                providerJobId: 'url-job-1',
                providerState: 'succeeded',
                pollAfterMs: 0,
                result: { mediaType: 'image', resultUrl: `http://127.0.0.1:${port}/result.png` },
                usage: null,
            };
        },
        async query() { assert.fail('同步完成不应再轮询'); },
    };
    try {
        let completed;
        await withStubs({ ledger: createLedgerFake(), onComplete: (args) => { completed = args; } }, async () => {
            const processTask = createTaskProcessor({
                pool,
                provider,
                workerId: 'worker-fetch',
                objectStore,
                allowInsecureResultFetch: true,
                poll: { minDelayMs: 1, maxDelayMs: 2 },
            });
            const outcome = await processTask({ ...baseTask(), owner_id: ownerId });
            assert.equal(outcome.status, TASK_STATUS.SUCCEEDED);
            assert.equal(outcome.result.archive, 'ready');
            assert.equal(outcome.result.assetId, assetId);
            // 外部供应商地址不得出现在任务结果里：客户端只能看到授权内容路由。
            assert.equal(outcome.result.resultUrl, `/api/assets/${assetId}/content`);
            assert.equal(completed.result.resultUrl, `/api/assets/${assetId}/content`);
            // 归档的正是下载回来的字节，且 MIME 取自响应头。
            assert.equal([...objects.values()][0].subarray(0, 8).toString('hex'), '89504e470d0a1a0a');
            assert.ok(statements.some((text) => text.includes('INSERT INTO assets')));
            assert.equal(downloads, 1);
        });
    } finally {
        await new Promise((resolve) => server.close(resolve));
    }
});

test('结果 URL 抓取失败时任务按可重试失败，不写入 succeeded，也不落任何对象', async () => {
    const { createServer } = require('node:http');
    const { createTaskProcessor } = require('../lib/server/worker/taskExecutor');
    const ownerId = '33333333-3333-4333-8333-333333333333';
    const server = createServer((request, response) => {
        response.writeHead(404, { 'Content-Type': 'text/plain' });
        response.end('gone');
    });
    await new Promise((resolve, reject) => {
        server.once('error', reject);
        server.listen(0, '127.0.0.1', resolve);
    });
    const { port } = server.address();
    const objects = new Map();
    const pool = createPool({ maxConnections: 1 });
    const objectStore = {
        async putObject({ key, body }) { objects.set(key, Buffer.from(body)); },
        async deleteObject({ key }) { objects.delete(key); },
    };
    const provider = {
        name: 'url-provider',
        async submit() {
            return {
                kind: 'completed',
                providerJobId: 'url-job-2',
                providerState: 'succeeded',
                pollAfterMs: 0,
                result: { mediaType: 'image', resultUrl: `http://127.0.0.1:${port}/missing.png` },
                usage: null,
            };
        },
        async query() { assert.fail('同步完成不应再轮询'); },
    };
    try {
        await withStubs({ ledger: createLedgerFake(), onComplete: () => assert.fail('不应结算成功') }, async () => {
            const processTask = createTaskProcessor({
                pool,
                provider,
                workerId: 'worker-fetch-fail',
                objectStore,
                allowInsecureResultFetch: true,
                poll: { minDelayMs: 1, maxDelayMs: 2 },
            });
            await assert.rejects(
                processTask({ ...baseTask(), owner_id: ownerId }),
                (error) => error instanceof TaskExecutionError
                    && error.code === 'RESULT_FETCH_FAILED'
                    && error.taskFailure.terminal === false
                    && error.cause?.code === 'RESULT_FETCH_HTTP_STATUS',
            );
            assert.equal(objects.size, 0);
        });
    } finally {
        await new Promise((resolve) => server.close(resolve));
    }
});


// ── #170 试跑门禁：只用合成 Provider 与内存派发日志，不联网、不读凭据 ──────────────

function countingProvider(provider) {
    const counts = { submit: 0, query: 0 };
    return {
        counts,
        name: provider.name,
        version: provider.version,
        requestDispatchHooks: true,
        capabilities: provider.capabilities,
        async submit(request, options = {}) {
            await options.beforeRequest?.();
            counts.submit += 1;
            return provider.submit(request, options);
        },
        async query(request, options = {}) {
            await options.beforeRequest?.();
            counts.query += 1;
            return provider.query(request, options);
        },
    };
}

test('试用许可 1 次：只提交一次，配额耗尽后同一轮不再派发', async () => {
    const ledger = createLedgerFake();
    const provider = countingProvider(createMockProvider());
    const policy = createTrialRunPolicy({ permitId: 'offline-1', approvedSubmissions: 1, approvedQueries: 1 });
    await withStubs({ ledger, onComplete: () => {} }, async () => {
        const outcome = await executeTask(createPool(), baseTask(), {
            provider, workerId: 'worker-trial', trialPolicy: policy,
        });
        assert.equal(outcome.status, TASK_STATUS.SUCCEEDED);

        await assert.rejects(
            executeTask(createPool(), baseTask({ attempts: 2 }), {
                provider, workerId: 'worker-trial', trialPolicy: policy,
            }),
            (error) => error instanceof TaskExecutionError
                && error.code === 'TRIAL_QUOTA_EXHAUSTED'
                && error.taskFailure.terminal === true
                && error.taskFailure.retryDelaySeconds === 0,
        );
    });
    assert.equal(provider.counts.submit, 1);
    assert.equal(policy.snapshot().used.submit, 1);
});

test('试用期可重试错误也立即终态：剩余许可作废且不再建立调用记录', async () => {
    const ledger = createLedgerFake();
    const provider = countingProvider(createMockProvider());
    const policy = createTrialRunPolicy({ permitId: 'offline-2', approvedSubmissions: 2, approvedQueries: 2 });
    await withStubs({ ledger, onComplete: () => {} }, async () => {
        await assert.rejects(
            executeTask(createPool(), baseTask({ payload: { mock: { error: 'RATE_LIMITED' } } }), {
                provider, workerId: 'worker-trial', retryDelaySeconds: 30, trialPolicy: policy,
            }),
            (error) => error.code === 'RATE_LIMITED'
                && error.taskFailure.terminal === true
                && error.taskFailure.retryDelaySeconds === 0,
        );
        assert.equal(policy.snapshot().stopped.code, 'RATE_LIMITED');
        assert.equal(policy.snapshot().used.submit, 1);

        const rowsBefore = ledger.rows.size;
        await assert.rejects(
            executeTask(createPool(), baseTask({ attempts: 2 }), {
                provider, workerId: 'worker-trial', trialPolicy: policy,
            }),
            { code: 'TRIAL_RUN_STOPPED' },
        );
        assert.equal(ledger.rows.size, rowsBefore);
    });
    assert.equal(provider.counts.submit, 1);
});

test('试用期结果不明：调用记录保持 unknown，任务立即停且不再重提', async () => {
    const ledger = createLedgerFake();
    const provider = countingProvider(createMockProvider());
    const policy = createTrialRunPolicy({ permitId: 'offline-3', approvedSubmissions: 1, approvedQueries: 1 });
    const task = baseTask({ payload: { mock: { unknownSubmit: true } } });
    await withStubs({ ledger, onComplete: () => {} }, async () => {
        await assert.rejects(
            executeTask(createPool(), task, { provider, workerId: 'worker-trial', trialPolicy: policy }),
            (error) => error.code === 'PROVIDER_SUBMISSION_UNKNOWN'
                && error.taskFailure.terminal === true
                && error.outcomeUnknown === true,
        );
        assert.equal(ledger.ofTask().length, 1);
        assert.equal(ledger.ofTask()[0].status, ledgerModule.CALL_STATUS.UNKNOWN);

        await assert.rejects(
            executeTask(createPool(), task, { provider, workerId: 'worker-trial', trialPolicy: policy }),
            { code: 'TRIAL_RUN_STOPPED' },
        );
        assert.equal(ledger.ofTask().length, 1);
        assert.equal(ledger.ofTask()[0].status, ledgerModule.CALL_STATUS.UNKNOWN);
    });
    assert.equal(provider.counts.submit, 1);
});

test('试用期拒绝恢复历史未知调用：不重提、不改写原记录', async () => {
    const ledger = createLedgerFake();
    const provider = countingProvider(createMockProvider());
    const task = baseTask({ payload: { mock: { unknownSubmit: true } } });
    await withStubs({ ledger, onComplete: () => {} }, async () => {
        // 先证明日常 Worker 的既有行为没有被改动：未知提交仍标记为非终态、允许退避恢复。
        await assert.rejects(
            executeTask(createPool(), task, { provider, workerId: 'worker-default' }),
            (error) => error.code === 'PROVIDER_SUBMISSION_UNKNOWN' && error.taskFailure.terminal === false,
        );

        const policy = createTrialRunPolicy({ permitId: 'offline-4', approvedSubmissions: 1 });
        await assert.rejects(
            executeTask(createPool(), task, { provider, workerId: 'worker-trial', trialPolicy: policy }),
            (error) => {
                assert.equal(error.code, 'TRIAL_HISTORICAL_CALL_FORBIDDEN');
                // 这个码是"下游护栏"：任务多半是上一轮被放弃后重新领取。
                // 必须让队列层保留任务上已有的 last_error，否则真正的原因会被永久覆盖。
                assert.equal(error.taskFailure.preservePreviousError, true);
                return true;
            },
        );
        assert.equal(ledger.ofTask().length, 1);
        assert.equal(ledger.ofTask()[0].status, ledgerModule.CALL_STATUS.UNKNOWN);
        assert.equal(policy.snapshot().used.submit, 0);
    });
    assert.equal(provider.counts.submit, 1);
});

test('可信 Worker → 调用 gate → 试跑处理器保留派发 hook，并在适配器派发前计数', async () => {
    const { bootstrapWorker } = require('../lib/server/worker');
    const { createTrialTaskProcessor } = require('../lib/server/worker/taskExecutor');
    const ledger = createLedgerFake();
    const policy = createTrialRunPolicy({ permitId: 'offline-host-hook', approvedSubmissions: 1 });
    const binding = {
        providerInstanceId: 'offline-provider', credentialRef: 'offline-credential', credentialVersion: 1,
        adapterType: 'myvigna-image', baseUrl: 'https://provider.example.test/v1', upstreamModel: 'gpt-image-2',
    };
    let adapterDispatches = 0;

    await withStubs({ ledger, onComplete: () => assert.fail('unknown submit must not complete') }, async () => {
        await bootstrapWorker({
            descriptor: binding,
            approvedBindings: [binding],
            secretResolver: async () => 'offline-only-secret',
        }, {
            adapterFactory: () => ({
                name: 'myvigna-image',
                requestDispatchHooks: true,
                async submit(_request, { beforeRequest } = {}) {
                    await beforeRequest();
                    adapterDispatches += 1;
                    return { kind: 'unknown' };
                },
                async query(_request, { beforeRequest } = {}) { await beforeRequest(); return { state: 'running' }; },
                async cancel() { return { state: 'cancelled' }; },
            }),
            createTaskProcessor: (configuration) => createTrialTaskProcessor({ ...configuration, trialPolicy: policy }),
            run: async ({ createProcessor }) => {
                const processTask = createProcessor({ pool: createPool() });
                await assert.rejects(processTask(baseTask()), { code: 'PROVIDER_SUBMISSION_UNKNOWN' });
                return null;
            },
        });
    });

    assert.equal(adapterDispatches, 1);
    assert.deepEqual(policy.snapshot().used, { submit: 1, query: 0, download: 0 });
    assert.equal(policy.snapshot().stopped.code, 'PROVIDER_SUBMISSION_UNKNOWN');
    assert.equal(ledger.ofTask()[0].status, ledgerModule.CALL_STATUS.UNKNOWN);
});

test('试用期查询许可为 0：不轮询，保留 accepted 与供应商任务号', async () => {
    const ledger = createLedgerFake();
    const provider = countingProvider(createMockProvider());
    const policy = createTrialRunPolicy({ permitId: 'offline-5', approvedSubmissions: 1, approvedQueries: 0 });
    await withStubs({ ledger, onComplete: () => assert.fail('不应结算成功') }, async () => {
        await assert.rejects(
            executeTask(createPool(), baseTask({ payload: { mock: { mode: 'async' } } }), {
                provider, workerId: 'worker-trial', trialPolicy: policy,
            }),
            (error) => error.code === 'TRIAL_QUOTA_EXHAUSTED' && error.taskFailure.terminal === true,
        );
    });
    const [call] = ledger.ofTask();
    assert.equal(call.status, ledgerModule.CALL_STATUS.ACCEPTED);
    assert.ok(call.provider_job_id);
    assert.equal(call.worker_id, null);
    assert.equal(call.last_error_code, 'TRIAL_QUOTA_EXHAUSTED');
    assert.equal(provider.counts.submit, 1);
    assert.equal(provider.counts.query, 0);
});

test('派发派发日志写不进去：完整链路在派发前停止，适配器零调用且任务不回队列', async () => {
    const { bootstrapWorker } = require('../lib/server/worker');
    const { createTrialTaskProcessor } = require('../lib/server/worker/taskExecutor');
    const ledger = createLedgerFake();
    const policy = createTrialRunPolicy({
        permitId: 'offline-host-ledger-fail',
        approvedSubmissions: 1,
        dispatchLog: {
            async record() {
                const error = new Error('TRIAL_DISPATCH_LOG_UNAVAILABLE');
                error.code = 'TRIAL_DISPATCH_LOG_UNAVAILABLE';
                throw error;
            },
        },
    });
    const binding = {
        providerInstanceId: 'offline-provider', credentialRef: 'offline-credential', credentialVersion: 1,
        adapterType: 'myvigna-image', baseUrl: 'https://provider.example.test/v1', upstreamModel: 'gpt-image-2',
    };
    let adapterDispatches = 0;

    await withStubs({ ledger, onComplete: () => assert.fail('a stopped trial must not complete') }, async () => {
        await bootstrapWorker({
            descriptor: binding,
            approvedBindings: [binding],
            secretResolver: async () => 'offline-only-secret',
        }, {
            adapterFactory: () => ({
                name: 'myvigna-image',
                requestDispatchHooks: true,
                async submit(_request, { beforeRequest } = {}) {
                    await beforeRequest();
                    adapterDispatches += 1;
                    return { kind: 'completed', providerJobId: 'job-1', result: { mediaType: 'image' } };
                },
                async query(_request, { beforeRequest } = {}) { await beforeRequest(); return { state: 'running' }; },
                async cancel() { return { state: 'cancelled' }; },
            }),
            createTaskProcessor: (configuration) => createTrialTaskProcessor({ ...configuration, trialPolicy: policy }),
            run: async ({ createProcessor }) => {
                const processTask = createProcessor({ pool: createPool() });
                await assert.rejects(processTask(baseTask()), { code: 'TRIAL_DISPATCH_LOG_UNAVAILABLE' });
                return null;
            },
        });
    });

    assert.equal(adapterDispatches, 0);
    assert.equal(policy.snapshot().stopped.code, 'TRIAL_DISPATCH_LOG_UNAVAILABLE');
    assert.equal(policy.snapshot().used.submit, 1);
});

test('试用期抓取失败：任务终态停，但调用记录留下具体抓取原因', async () => {
    const { createServer } = require('node:http');
    const { createTrialTaskProcessor } = require('../lib/server/worker/taskExecutor');
    const ownerId = '33333333-3333-4333-8333-333333333333';
    // 403 是"重试一定还会 403"的典型：只记 RESULT_FETCH_FAILED 就分不清它和网络抖动。
    const server = createServer((request, response) => {
        response.writeHead(403, { 'Content-Type': 'text/plain' });
        response.end('denied');
    });
    await new Promise((resolve, reject) => {
        server.once('error', reject);
        server.listen(0, '127.0.0.1', resolve);
    });
    const { port } = server.address();
    const objects = new Map();
    const pool = createPool({ maxConnections: 1 });
    const objectStore = {
        async putObject({ key, body }) { objects.set(key, Buffer.from(body)); },
        async deleteObject({ key }) { objects.delete(key); },
    };
    const provider = {
        name: 'url-provider',
        // 试用门禁只放行显式声明逐请求钩子的适配器。
        requestDispatchHooks: true,
        async submit(_request, { beforeRequest } = {}) {
            await beforeRequest();
            return {
                kind: 'completed',
                providerJobId: 'url-job-3',
                providerState: 'succeeded',
                pollAfterMs: 0,
                result: { mediaType: 'image', resultUrl: `http://127.0.0.1:${port}/denied.png` },
                usage: null,
            };
        },
        async query(_request, { beforeRequest } = {}) { await beforeRequest(); return { state: 'running' }; },
        async cancel() { return { state: 'cancelled' }; },
    };
    const ledger = createLedgerFake();
    const policy = createTrialRunPolicy({
        permitId: 'offline-fetch-cause', approvedSubmissions: 1, approvedDownloads: 1,
    });
    try {
        await withStubs({ ledger, onComplete: () => assert.fail('不应结算成功') }, async () => {
            const processTask = createTrialTaskProcessor({
                pool,
                provider,
                workerId: 'worker-trial-fetch',
                objectStore,
                allowInsecureResultFetch: true,
                trialPolicy: policy,
                poll: { minDelayMs: 1, maxDelayMs: 2 },
            });
            await assert.rejects(
                processTask({ ...baseTask(), owner_id: ownerId }),
                (error) => error instanceof TaskExecutionError
                    && error.code === 'RESULT_FETCH_FAILED'
                    // 试用期任何失败都不得回到队列等待自动重试。
                    && error.taskFailure.terminal === true,
            );
            assert.equal(objects.size, 0);
        });
    } finally {
        await new Promise((resolve) => server.close(resolve));
    }
    const row = ledger.ofTask()[0];
    // 调用记录不改写成 failed：任务侧已停，但调用仍可凭供应商任务号重取结果。
    assert.notEqual(row.status, ledgerModule.CALL_STATUS.FAILED);
    // 这条是本用例的重点：只写笼统的 RESULT_FETCH_FAILED 无法区分"网络抖动"与"403 必然复现"。
    assert.equal(row.last_error_code, 'RESULT_FETCH_HTTP_STATUS');
    assert.equal(policy.snapshot().used.download, 1);
});

test('试用期点名恢复：已受理调用被续接轮询，而不是被历史调用护栏挡住', async () => {
    const ledger = createLedgerFake();
    // 预置一条真实的"已受理"形态：有供应商任务号、无租约、已过退避窗口。
    ledger.rows.set('call-seed', {
        id: 'call-seed',
        task_id: taskId,
        attempt_no: 1,
        provider_name: 'mock',
        idempotency_key: 'seed-key',
        provider_job_id: 'imgtask_resume_candidate',
        status: ledgerModule.CALL_STATUS.ACCEPTED,
        worker_id: null,
        lease_token: null,
        lease_expires_at: null,
        available_at: new Date(Date.now() - 60_000),
        last_error_code: 'RESULT_FETCH_FAILED',
    });
    let queries = 0;
    const provider = {
        name: 'mock',
        requestDispatchHooks: true,
        async submit() { assert.fail('恢复路径绝不允许再次提交'); },
        async query(_request, { beforeRequest } = {}) {
            await beforeRequest();
            queries += 1;
            return { state: 'running' };
        },
        async cancel() { return { state: 'cancelled' }; },
    };
    const policy = createTrialRunPolicy({
        permitId: 'offline-resume', approvedSubmissions: 1, approvedQueries: 1, resumeTaskId: taskId,
    });
    await withStubs({ ledger, onComplete: () => assert.fail('未完成不应结算成功') }, async () => {
        await assert.rejects(
            executeTask(createPool(), baseTask(), {
                provider,
                workerId: 'worker-trial',
                trialPolicy: policy,
                // 只给一次轮询：查完就是超时，足以证明调用确实被续接了。
                poll: { maxAttempts: 1, minDelayMs: 1, maxDelayMs: 2 },
            }),
            // 关键否定断言：不是被"历史调用不得续接"挡住。
            (error) => error.code !== 'TRIAL_HISTORICAL_CALL_FORBIDDEN',
        );
    });
    assert.equal(queries, 1);
    // 声明的提交额度一次都没用：恢复只重取结果，不重新提交。
    assert.equal(policy.snapshot().used.submit, 0);
    assert.equal(policy.snapshot().used.query, 1);
});

test('查询途中被本地门禁中止：调用保留 accepted，不谎报成上游失败', async () => {
    const ledger = createLedgerFake();
    ledger.rows.set('call-gate', {
        id: 'call-gate',
        task_id: taskId,
        attempt_no: 1,
        provider_name: 'mock',
        idempotency_key: 'gate-key',
        provider_job_id: 'imgtask_paid_job',
        status: ledgerModule.CALL_STATUS.ACCEPTED,
        worker_id: null,
        lease_token: null,
        lease_expires_at: null,
        available_at: new Date(Date.now() - 60_000),
        last_error_code: 'RESULT_FETCH_FAILED',
    });
    const provider = {
        name: 'mock',
        requestDispatchHooks: true,
        async submit() { assert.fail('恢复路径绝不允许再次提交'); },
        async query() {
            // 宿主要停 → 门禁撤销，此刻请求已经发出、结果还没拿到。
            // 这个错误是本地动作，不是供应商的结论。
            const { ProviderError } = require('../lib/server/providers/mockProvider');
            throw new ProviderError('PROVIDER_GATE_REVOKED', 'Provider gate revoked');
        },
        async cancel() { return { state: 'cancelled' }; },
    };
    const policy = createTrialRunPolicy({
        permitId: 'offline-gate-abort', approvedSubmissions: 1, approvedQueries: 2, resumeTaskId: taskId,
    });
    await withStubs({ ledger, onComplete: () => assert.fail('未完成不应结算成功') }, async () => {
        await assert.rejects(
            executeTask(createPool(), baseTask(), {
                provider, workerId: 'worker-trial', trialPolicy: policy,
                poll: { maxAttempts: 2, minDelayMs: 1, maxDelayMs: 2 },
            }),
            (error) => error.code === 'PROVIDER_GATE_REVOKED' && error.taskFailure.terminal === true,
        );
    });
    const row = ledger.rows.get('call-gate');
    // 核心断言：调用仍是 accepted 且任务号还在——这张图还能按同一任务号取回。
    assert.equal(row.status, ledgerModule.CALL_STATUS.ACCEPTED);
    assert.equal(row.provider_job_id, 'imgtask_paid_job');
    assert.equal(row.last_error_code, 'PROVIDER_GATE_REVOKED');
    assert.equal(row.lease_token, null);
});

test('下载额度在第一跳就被用尽：调用记录写明的不是抓取失败，而是额度中断', async () => {
    const { createServer } = require('node:http');
    const { createTrialTaskProcessor } = require('../lib/server/worker/taskExecutor');
    let hits = 0;
    const server = createServer((request, response) => {
        hits += 1;
        response.writeHead(200, { 'Content-Type': 'image/png' });
        response.end('never');
    });
    await new Promise((resolve, reject) => {
        server.once('error', reject);
        server.listen(0, '127.0.0.1', resolve);
    });
    const { port } = server.address();
    const provider = {
        name: 'budget-provider',
        requestDispatchHooks: true,
        // 走真实形态：先受理，再轮询到成功，最后取结果。
        async submit(_request, { beforeRequest } = {}) {
            await beforeRequest?.();
            return { kind: 'accepted', providerJobId: 'budget-job', providerState: 'running', pollAfterMs: 0, usage: null };
        },
        async query(_request, { beforeRequest } = {}) {
            await beforeRequest?.();
            return {
                state: 'succeeded',
                result: { mediaType: 'image', resultUrl: `http://127.0.0.1:${port}/a.png` },
                usage: null,
            };
        },
        async cancel() { return { state: 'cancelled' }; },
    };
    const objectStore = { async putObject() { assert.fail('额度中断不应写入资产'); }, async deleteObject() {} };
    const ledger = createLedgerFake();
    // 0 次下载额度：第一跳就被门禁挡下——这正是"重定向需要两份额度"的可观测形态。
    const policy = createTrialRunPolicy({
        permitId: 'offline-download-budget', approvedSubmissions: 1, approvedQueries: 2, approvedDownloads: 0,
    });
    try {
        await withStubs({ ledger, onComplete: () => assert.fail('不应结算成功') }, async () => {
            const processTask = createTrialTaskProcessor({
                pool: createPool({ maxConnections: 1 }),
                provider, workerId: 'worker-budget', objectStore, allowInsecureResultFetch: true,
                trialPolicy: policy, poll: { minDelayMs: 1, maxDelayMs: 2 },
            });
            await assert.rejects(processTask({ ...baseTask() }), (error) => error.code === 'RESULT_FETCH_FAILED');
        });
    } finally {
        await new Promise((resolve) => server.close(resolve));
    }
    // 一次都没打出去：门禁在派发前拒绝。
    assert.equal(hits, 0);
    const row = ledger.ofTask()[0];
    // 关键：不写成 failed，仍保留已受理与任务号——这张图还能按同一任务号取回。
    assert.equal(row.status, ledgerModule.CALL_STATUS.ACCEPTED);
    assert.equal(row.provider_job_id, 'budget-job');
    assert.equal(row.last_error_code, 'TRIAL_DOWNLOAD_BUDGET_BLOCKED');
    assert.deepEqual(policy.snapshot().used, { submit: 1, query: 1, download: 0 });
});

// 2026-11-24 真实轮次：h3-f 提交被受理后 59 次轮询全程未到终态，窗口耗尽时
// 终端只有一句"did not finish within the polling window"，没有上游任务号——
// 想按指南"查原任务、别重新 POST"都无从下手。这条守住两件事：
// 1) 受理时与耗尽时都把 provider_job_id 打进诊断；2) 措辞不得暗示"上游失败"。
test('轮询窗口耗尽：保留上游任务号、如实标注可能仍在跑，并按节奏抬底到 15 秒', async () => {
    const ledger = createLedgerFake();
    const marks = [];
    const phaseTimer = { enabled: true, mark: (phase, detail) => marks.push({ phase, detail }) };
    const recorder = sleepRecorder();
    const provider = {
        name: 'slow-provider',
        requestDispatchHooks: true,
        async submit(_request, { beforeRequest } = {}) {
            await beforeRequest?.();
            return { kind: 'accepted', providerJobId: 'still-running-job', providerState: 'running', pollAfterMs: 0, usage: null };
        },
        // 上游始终说"还在跑"，且 pollAfterMs=0（等价于"现在就来查"）：抬底必须挡住它。
        async query(_request, { beforeRequest } = {}) {
            await beforeRequest?.();
            return { state: 'running', pollAfterMs: 0, usage: null };
        },
        async cancel() { return { state: 'cancelled' }; },
    };
    await withStubs({ ledger, onComplete: () => assert.fail('窗口耗尽不应结算成功') }, async () => {
        const processTask = createTrialTaskProcessor({
            pool: createPool(),
            provider,
            workerId: 'worker-slow',
            trialPolicy: createTrialRunPolicy({
                permitId: 'offline-poll-window', approvedSubmissions: 1, approvedQueries: 5, approvedDownloads: 0,
            }),
            poll: { maxAttempts: 3, minDelayMs: 5000, maxDelayMs: 15000, ramp: { fastAttempts: 1, slowDelayMs: 15000 } },
            sleep: recorder.sleep,
            phaseTimer,
        });
        await assert.rejects(processTask({ ...baseTask() }), (error) => {
            assert.equal(error.code, 'PROVIDER_POLL_TIMEOUT');
            assert.equal(error.taskFailure?.terminal, true);
            assert.match(error.message, /may still be running upstream/);
            return true;
        });
    });
    assert.deepEqual(recorder.delays, [5000, 15000, 15000]);
    const row = ledger.ofTask()[0];
    // 不写成 failed、不丢任务号：这张视频还能按同一任务号续查。
    assert.equal(row.status, ledgerModule.CALL_STATUS.ACCEPTED);
    assert.equal(row.provider_job_id, 'still-running-job');
    assert.equal(row.last_error_code, 'PROVIDER_POLL_TIMEOUT');
    assert.deepEqual(marks.map((mark) => mark.phase), ['submit_accepted', 'poll_window_exhausted']);
    assert.equal(marks[0].detail.provider_job_id, 'still-running-job');
    assert.equal(marks[1].detail.provider_job_id, 'still-running-job');
});

test('轮询节奏未配置时不抬底：保持既有图片档行为', async () => {
    const recorder = sleepRecorder();
    const provider = {
        name: 'fast-provider',
        requestDispatchHooks: true,
        async submit(_request, { beforeRequest } = {}) {
            await beforeRequest?.();
            return { kind: 'accepted', providerJobId: 'fast-job', providerState: 'running', pollAfterMs: 0, usage: null };
        },
        async query(_request, { beforeRequest } = {}) {
            await beforeRequest?.();
            return { state: 'running', pollAfterMs: 0, usage: null };
        },
        async cancel() { return { state: 'cancelled' }; },
    };
    await withStubs({ ledger: createLedgerFake(), onComplete: () => {} }, async () => {
        const processTask = createTrialTaskProcessor({
            pool: createPool(),
            provider,
            workerId: 'worker-fast',
            trialPolicy: createTrialRunPolicy({
                permitId: 'offline-poll-default', approvedSubmissions: 1, approvedQueries: 5, approvedDownloads: 0,
            }),
            poll: { maxAttempts: 2, minDelayMs: 10, maxDelayMs: 1000 },
            sleep: recorder.sleep,
        });
        await assert.rejects(processTask({ ...baseTask() }), { code: 'PROVIDER_POLL_TIMEOUT' });
    });
    assert.deepEqual(recorder.delays, [10, 10]);
});

// 上一轮事故：下载完成后到落库之间空了约 170 秒，却没有任何时间点可读。
// 这条守住"落库路径确实留下了秒表"，避免秒表写了但没接上线（假绿）。
test('落库路径留下阶段秒表：取连接/行锁/提交各有时间点', async () => {
    const ledger = createLedgerFake();
    const provider = createMockProvider();
    const marks = [];
    const phaseTimer = { enabled: true, mark: (phase) => marks.push(phase) };
    await withStubs({ ledger, onComplete: () => {} }, async () => {
        const outcome = await executeTask(createPool(), baseTask(), {
            provider,
            workerId: 'worker-a',
            phaseTimer,
        });
        assert.equal(outcome.status, TASK_STATUS.SUCCEEDED);
    });
    // 没有结果 URL 就没有抓取段，也没有归档器；但事务边界必须都可读。
    assert.deepEqual(marks, [
        'db_checkout_start', 'db_checkout_done', 'tx_begin',
        'row_lock_start', 'row_lock_done', 'commit_start', 'commit_done',
    ]);
});

test('没有注入秒表时执行路径不受影响', async () => {
    const ledger = createLedgerFake();
    const provider = createMockProvider();
    await withStubs({ ledger, onComplete: () => {} }, async () => {
        const outcome = await executeTask(createPool(), baseTask(), { provider, workerId: 'worker-a' });
        assert.equal(outcome.status, TASK_STATUS.SUCCEEDED);
    });
});
