const { Pool } = require('pg');
const taskQueue = require('./taskQueue');

// 执行墙钟：只用来兜底"处理器永远不返回"，不是用来判断"慢不慢"。
// 取值依据是最长的**合法**作业（视频单条按 5 分钟估），而不是任何一次故障的观测值——
// 上一轮那段空转恰好是 170 秒，但这个数字不进代码：以它作阈值只会在下一次误判。
// 需要更紧或更松时用环境变量改，不要改这里。
const DEFAULT_EXECUTE_TIMEOUT_MS = 600_000;

// 数据库侧超时：让"卡住的语句"自己失败并给出 SQLSTATE，而不是无限等。
// 依据是单条业务语句的正常耗时（毫秒级），与作业总时长无关：
// - statement_timeout（57014）：任何语句超过它即取消，覆盖慢查询；
// - lock_timeout（55P03）：等锁超过它即取消，能一眼看出"是锁等待"而不是"查询慢"。
const DEFAULT_STATEMENT_TIMEOUT_MS = 15_000;
const DEFAULT_LOCK_TIMEOUT_MS = 5_000;

// 图片受控试跑的探测参数：启动时用它解析一次路由，之后逐键比对任务 payload。
// 放在模块级是因为 `createControlledImageHost` 的自检与 `bootstrapWorker` 的探针
// 必须是**同一份**值——两处各写一遍，改一处忘另一处就会出现「宿主自检通过、Worker
// 启动失败」这种看起来毫无关联的故障。`qualityTier` 取 1K 下限，理由见 probeParameters 处。
const DEFAULT_IMAGE_PROBE_PARAMETERS = Object.freeze({ outputCount: 1, qualityTier: '1k' });

function positiveIntegerFromEnv(environment, name, fallback) {
    const raw = environment[name];
    if (raw === undefined || raw === '') return fallback;
    const value = Number(raw);
    if (!Number.isSafeInteger(value) || value <= 0) {
        // 配置写错就拒绝启动：静默回退会让"我明明设了超时"变成排查陷阱。
        throw new TypeError(`${name} must be a positive integer`);
    }
    return value;
}

// 显式参数 > 环境变量 > 有依据的默认值。抽出来是为了能直接测"默认值/覆盖/非法值"三条，
// 不必为了观察一个数字去起一个真 Worker。
function executeTimeoutFromEnv(environment = process.env, explicit) {
    if (explicit !== undefined) return explicit;
    return positiveIntegerFromEnv(environment, 'PAINTTRACK_WORKER_EXECUTE_TIMEOUT_MS', DEFAULT_EXECUTE_TIMEOUT_MS);
}

// 处理器没有声明结果时，落一个显式的"无归档产物"描述符：
// succeeded 状态必须带 result，否则用户会看到一个成功但什么都没有的任务。
const UNSPECIFIED_RESULT = Object.freeze({
    kind: 'unspecified',
    archive: 'not_configured',
    source: 'processor',
});

// 处理器可用 error.taskFailure 声明这次失败应该如何记录：
// - errorMessage：写进 last_error 的固定错误码（不放供应商原文）
// - retryDelaySeconds：回队列前的退避时间
// - terminal：即使还有重试次数也立即终态失败（例如供应商拒绝请求）
// 没有该标记时退回原始错误信息，保持既有行为。
function failureInput(error) {
    const failure = error && typeof error === 'object' ? error.taskFailure : null;
    if (failure && typeof failure === 'object') {
        const errorMessage = typeof failure.errorMessage === 'string' && failure.errorMessage.trim()
            ? failure.errorMessage
            : 'Task failed';
        const retryDelaySeconds = Number.isInteger(failure.retryDelaySeconds) && failure.retryDelaySeconds > 0
            ? failure.retryDelaySeconds
            : 0;
        return {
            errorMessage,
            retryDelaySeconds,
            terminal: failure.terminal === true,
            preservePreviousError: failure.preservePreviousError === true,
        };
    }
    return { errorMessage: error instanceof Error ? error.message : String(error) };
}

// 本地开发诊断：任务失败原因对外只暴露固定码，自由文本会被前端折叠成 TASK_FAILED。
// 为了让本地排障不靠猜，仅在显式开启诊断时把脱敏后的名称/码/原文打到启动器终端；
// 生产环境与未开启时完全不输出，避免内部信息离开本机。
function localFailureDiagnostic(task, error, phase) {
    if (process.env.PAINTTRACK_LOCAL_DIAGNOSTICS !== '1' || process.env.NODE_ENV === 'production') return;
    const name = error instanceof Error ? error.name : typeof error;
    const code = error && typeof error === 'object' && typeof error.code === 'string' ? error.code : '-';
    const describe = (value) => {
        if (!value) return '';
        const valueName = value instanceof Error ? value.name : typeof value;
        const valueCode = value && typeof value === 'object' && typeof value.code === 'string' ? value.code : '-';
        const valueMessage = (value instanceof Error ? value.message : String(value))
            .replace(/[\r\n]+/g, ' ')
            .replace(/(?:postgres(?:ql)?|https?):\/\/\S+/gi, '[redacted-url]')
            .slice(0, 300);
        return ` cause=${valueName} causeCode=${valueCode} causeMessage=${valueMessage}`;
    };
    const message = (error instanceof Error ? error.message : String(error))
        .replace(/[\r\n]+/g, ' ')
        .replace(/(?:postgres(?:ql)?|https?):\/\/\S+/gi, '[redacted-url]')
        .slice(0, 300);
    process.stderr.write(`LOCAL_TASK_FAILURE taskId=${task.id} phase=${phase} name=${name} code=${code} message=${message}${describe(error && error.cause)}\n`);
}

// 取消/放弃的原因也必须能在本机终端看到：没有这行，"任务停在 running"只能靠猜。
// 与 localFailureDiagnostic 共用开关（PAINTTRACK_LOCAL_DIAGNOSTICS=1）和脱敏规则，
// 生产环境与默认配置下完全不输出。
function localCancelDiagnostic({ status, phase, taskId, error }) {
    if (process.env.PAINTTRACK_LOCAL_DIAGNOSTICS !== '1' || process.env.NODE_ENV === 'production') return;
    const name = error instanceof Error ? error.name : typeof error;
    const code = error && typeof error === 'object' && typeof error.code === 'string' ? error.code : '-';
    const message = (error instanceof Error ? error.message : error === undefined ? '' : String(error))
        .replace(/[\r\n]+/g, ' ')
        .replace(/(?:postgres(?:ql)?|https?):\/\/\S+/gi, '[redacted-url]')
        .slice(0, 200);
    process.stderr.write(`LOCAL_WORKER_CANCEL status=${status} phase=${phase} taskId=${taskId || '-'} name=${name} code=${code} message=${message}\n`);
}

// 取消原因 → 任务终态错误码。lease-lost 不在这里：租约已经被别人接管，写入权已经不属于本 Worker。
const ABANDON_ERROR_CODES = Object.freeze({
    'heartbeat-error': 'WORKER_HEARTBEAT_LOST',
    'execute-timeout': 'WORKER_EXECUTE_TIMEOUT',
    stopped: 'WORKER_STOPPED',
});

function createWorker({
    pool,
    workerId,
    leaseSeconds = 60,
    pollIntervalMs = 1000,
    heartbeatIntervalMs = Math.max(1, Math.floor((leaseSeconds * 1000) / 3)),
    shutdownGraceMs = 5000,
    cancellationTimeoutMs = 1000,
    // 处理器自身的墙钟上限。0 表示不设（保持旧行为）。
    // 有了它，"落库/归档阶段卡死"不再只能等心跳失败来兜底。
    executeTimeoutMs = DEFAULT_EXECUTE_TIMEOUT_MS,
    // 放弃任务时用的写入通道。由 startWorker 注入一条独立连接：
    // 走到放弃往往正因为主池已经不健康（心跳都发不出去），用它写只会再卡一次。
    abandonClaimedTask = null,
    taskType,
    allowedTaskTypes,
    approvedRoutes,
    mockOnly,
    localMockWorkflow,
    workflowOnly,
    onlyTaskId,
    processTask,
} = {}) {
    if (!pool) {
        throw new TypeError('pool is required');
    }
    if (typeof workerId !== 'string' || workerId.trim() === '') {
        throw new TypeError('workerId is required');
    }
    // 可选的任务类型收窄：默认仍是"领取任意就绪任务"，只有显式传入时才限制队列范围。
    // 隔离验收用它把并发领取锁定在本段自建任务上，避免被其它夹具遗留的排队/过期任务串扰。
    if (taskType !== undefined && (typeof taskType !== 'string' || taskType.trim() === '')) {
        throw new TypeError('taskType must be a non-empty string when provided');
    }
    const claimTaskType = typeof taskType === 'string' ? taskType.trim() : undefined;
    // 只领取点名的那个任务：恢复已付费作业时用它把宿主锁在这一个任务上，
    // 避免手里的当次许可被队列里其它排队任务悄悄吃掉。
    if (onlyTaskId !== undefined && (typeof onlyTaskId !== 'string' || onlyTaskId.trim() === '')) {
        throw new TypeError('onlyTaskId must be a non-empty task id when provided');
    }
    const claimOnlyTaskId = typeof onlyTaskId === 'string' ? onlyTaskId.trim() : undefined;
    if (typeof processTask !== 'function') {
        throw new TypeError('processTask is required and must be a function');
    }
    if (typeof abandonClaimedTask !== 'undefined' && abandonClaimedTask !== null && typeof abandonClaimedTask !== 'function') {
        throw new TypeError('abandonClaimedTask must be a function when provided');
    }
    for (const [name, value] of [['leaseSeconds', leaseSeconds], ['pollIntervalMs', pollIntervalMs], ['heartbeatIntervalMs', heartbeatIntervalMs], ['executeTimeoutMs', executeTimeoutMs]]) {
        if (!Number.isInteger(value) || value < (name === 'executeTimeoutMs' ? 0 : 1)) {
            throw new TypeError(`${name} must be ${name === 'executeTimeoutMs' ? 'a non-negative' : 'a positive'} integer`);
        }
    }

    if (heartbeatIntervalMs >= leaseSeconds * 1000) {
        throw new TypeError('heartbeatIntervalMs must be shorter than the lease');
    }
    for (const [name, value] of [['shutdownGraceMs', shutdownGraceMs], ['cancellationTimeoutMs', cancellationTimeoutMs]]) {
        if (!Number.isInteger(value) || value < (name === 'shutdownGraceMs' ? 0 : 1)) {
            throw new TypeError(`${name} must be ${name === 'shutdownGraceMs' ? 'a non-negative' : 'a positive'} integer`);
        }
    }

    let stopped = false;
    let running = false;
    let wakePoll = null;
    let active = null;
    let terminalResult = null;
    const isLeaseLost = (error) => error instanceof taskQueue.TaskQueueError && error.code === 'LEASE_LOST';

    async function runOnce(readinessClaim) {
        if (active) throw new Error('Worker already has an active task');
        if (stopped) return terminalResult || { status: 'stopped' };

        const controller = new AbortController();
        let resolveDeadline;
        const deadline = new Promise((resolve) => { resolveDeadline = resolve; });
        let deadlineExpired = false;
        let abandonment;
        const context = {
            closed: false,
            phase: 'claiming',
            task: null,
            cancellation: null,
            graceTimer: null,
            cancelTimer: null,
            heartbeatTimer: null,
            cancel(status, error) {
                if (context.closed || context.cancellation) return;
                context.cancellation = status;
                clearInterval(context.heartbeatTimer);
                localCancelDiagnostic({
                    status,
                    phase: context.phase,
                    taskId: context.task ? context.task.id : null,
                    error,
                });
                context.cancelTimer = setTimeout(() => {
                    // 无法强制终止同进程处理器；隔离此 Worker，交由进程宿主终止。
                    deadlineExpired = true;
                    stopped = true;
                    terminalResult = {
                        status: 'cancellation-timeout',
                        ...(context.task ? { taskId: context.task.id } : {}),
                        phase: context.phase,
                    };
                    // 先落终态再放行：runWorkerProcess 收到 deadline 后会在 finally 里关闭连接池，
                    // 反过来的话这次放弃写库会撞上已经关掉的池。
                    abandonOnce(status).then(() => resolveDeadline(terminalResult));
                }, cancellationTimeoutMs);
                controller.abort(error);
            },
        };
        active = context;

        // 把"本 Worker 已放弃但任务还停在 running"落成明确终态。
        // 不使用主池：走到这一步通常说明主池已经发不出心跳；租约令牌决定写入权，
        // 被别人接管时返回 false，绝不覆盖别人的状态。
        async function abandonOwnedTask(status) {
            const code = ABANDON_ERROR_CODES[status];
            const task = context.task;
            if (!code || !task || typeof abandonClaimedTask !== 'function') return;
            try {
                const abandoned = await abandonClaimedTask({
                    taskId: task.id,
                    leaseToken: task.lease_token,
                    errorCode: code,
                });
                localCancelDiagnostic({
                    status: abandoned === false || abandoned === null ? `abandon-skipped:${code}` : `abandoned:${code}`,
                    phase: context.phase,
                    taskId: task.id,
                });
                return abandoned;
            } catch (error) {
                localCancelDiagnostic({ status: `abandon-failed:${code}`, phase: context.phase, taskId: task.id, error });
            }
        }

        function abandonOnce(status) {
            return abandonment ??= abandonOwnedTask(status);
        }

        async function settleCancellation(task) {
            clearTimeout(context.cancelTimer);
            const status = context.cancellation;
            // 协作停机保留租约，已知租约丢失也不尝试写入。
            if (status === 'execute-timeout' || status === 'heartbeat-error') {
                const abandoned = await abandonOnce(status);
                if (abandoned?.status === taskQueue.TASK_STATUS.CANCELLED) return { status: 'cancelled', taskId: task.id };
            }
            return { status, ...(task ? { taskId: task.id } : {}) };
        }

        async function execute() {
            const task = await taskQueue.claimNextTask(pool, {
                workerId, leaseSeconds, ...(claimTaskType ? { taskType: claimTaskType } : {}),
                ...(readinessClaim === undefined ? {} : {
                    readinessId: readinessClaim.id, readinessRouteHash: readinessClaim.routeHash,
                }),
                ...(claimOnlyTaskId ? { taskId: claimOnlyTaskId } : {}),
                ...(allowedTaskTypes !== undefined ? { allowedTaskTypes } : {}),
                ...(approvedRoutes !== undefined ? { approvedRoutes } : {}), ...(mockOnly ? { mockOnly: true } : {}),
                ...(localMockWorkflow === undefined ? {} : { localMockWorkflow }),
                ...(workflowOnly === undefined ? {} : { workflowOnly }),
            });
            if (context.closed || deadlineExpired) return deadline;
            context.task = task;
            // 领取无法撤销时不启动处理器，也不提前释放租约导致重叠执行。
            if (context.cancellation === 'heartbeat-error') return settleCancellation(task);
            if (stopped) return { status: 'stopped' };
            if (context.cancellation) return settleCancellation(task);
            if (!task) return { status: 'idle' };

            let heartbeatInProgress = null;
            context.heartbeatTimer = setInterval(() => {
                if (heartbeatInProgress || context.cancellation || context.closed) return;
                heartbeatInProgress = Promise.resolve().then(() => taskQueue.heartbeatTask(pool, {
                    taskId: task.id,
                    leaseToken: task.lease_token,
                    leaseSeconds,
                })).catch((error) => {
                    context.cancel(isLeaseLost(error) ? 'lease-lost' : 'heartbeat-error', error);
                }).finally(() => {
                    heartbeatInProgress = null;
                });
            }, heartbeatIntervalMs);

            context.phase = 'processing';
            let processingFailed = false;
            let processingError;
            let processingResult;
            const workflow = taskQueue.isWorkflowTask(task);
            try {
                processingResult = await processTask(task, { signal: controller.signal });
                if (workflow && processingResult?.finalized !== true) {
                    const error = new Error('Workflow task requires the archive-and-attach transaction');
                    error.taskFailure = { errorMessage: 'WORKFLOW_OUTPUT_FINALIZER_REQUIRED', terminal: true };
                    throw error;
                }
            } catch (error) {
                processingFailed = true;
                processingError = error;
            } finally {
                clearInterval(context.heartbeatTimer);
            }
            if (context.closed || deadlineExpired) return deadline;
            context.phase = 'heartbeat';
            if (heartbeatInProgress) await heartbeatInProgress;
            if (context.closed || deadlineExpired) return deadline;
            if (processingFailed && isLeaseLost(processingError)) {
                return { status: 'lease-lost', taskId: task.id };
            }
            if (context.cancellation && (processingResult?.finalized !== true
                || context.cancellation === 'stopped' || context.cancellation === 'lease-lost')) {
                return settleCancellation(task);
            }
            context.phase = 'finalizing';
            try {
                if (processingFailed) {
                    // 取消不是失败：写 cancelled 终态，不能走 failTask 退回队列，
                    // 否则被取消的任务会在退避后重新执行。
                    if (processingError && processingError.cancelled === true) {
                        await taskQueue.cancelClaimedTask(pool, {
                            taskId: task.id,
                            leaseToken: task.lease_token,
                        });
                        return { status: 'cancelled', taskId: task.id };
                    }
                    localFailureDiagnostic(task, processingError, context.phase);
                    const updated = await taskQueue.failTask(pool, {
                        taskId: task.id,
                        leaseToken: task.lease_token,
                        ...failureInput(processingError),
                    });
                    return { status: updated?.status === taskQueue.TASK_STATUS.CANCELLED ? 'cancelled' : 'failed', taskId: task.id };
                }
                if (processingResult && processingResult.finalized === true) {
                    // 处理器已在同一事务里写完"调用记录 + 任务终态"，再写一次会重复覆盖或触发 LEASE_LOST。
                    return {
                        status: typeof processingResult.status === 'string' ? processingResult.status : 'succeeded',
                        taskId: task.id,
                    };
                }
                await taskQueue.completeTask(pool, {
                    taskId: task.id,
                    leaseToken: task.lease_token,
                    result: processingResult && processingResult.result ? processingResult.result : UNSPECIFIED_RESULT,
                });
                return { status: 'succeeded', taskId: task.id };
            } catch (error) {
                if (isLeaseLost(error)) return { status: 'lease-lost', taskId: task.id };
                if (context.cancellation === 'execute-timeout' || context.cancellation === 'heartbeat-error') {
                    if (deadlineExpired) return deadline;
                    return settleCancellation(task);
                }
                throw error;
            }
        }

        // 处理器墙钟上限：卡在落库/归档这类不响应取消的阶段时，不必再靠"心跳失败"来兜底。
        // 到点先走正常取消通道（abort 处理器），再由 cancellationTimeoutMs 收尾并落终态。
        const executeTimer = executeTimeoutMs > 0
            ? setTimeout(() => {
                context.cancel('execute-timeout', new Error('Task execution exceeded the configured timeout'));
            }, executeTimeoutMs)
            : null;
        try {
            return await Promise.race([execute(), deadline]);
        } finally {
            if (executeTimer) clearTimeout(executeTimer);
            context.closed = true;
            clearTimeout(context.graceTimer);
            clearTimeout(context.cancelTimer);
            clearInterval(context.heartbeatTimer);
            active = null;
        }
    }

    async function waitForPoll() {
        if (stopped) return;
        await new Promise((resolve) => {
            const timer = setTimeout(() => {
                wakePoll = null;
                resolve();
            }, pollIntervalMs);
            wakePoll = () => {
                clearTimeout(timer);
                wakePoll = null;
                resolve();
            };
        });
    }

    return {
        runOnce,
        async run(readinessClaim) {
            if (running) throw new Error('Worker is already running');
            running = true;
            try {
                while (!stopped) {
                    const result = await runOnce(readinessClaim);
                    if (result.status === 'cancellation-timeout') return result;
                    if (result.status === 'idle') await waitForPoll();
                }
                return terminalResult || { status: 'stopped' };
            } finally {
                running = false;
            }
        },
        abortOnReadinessLoss(error) {
            stopped = true;
            wakePoll?.();
            // Same fenced abandonment path as a task-heartbeat failure, without a grace window.
            active?.cancel('heartbeat-error', error);
        },
        stop() {
            if (stopped) return;
            stopped = true;
            wakePoll?.();
            if (active) {
                const context = active;
                context.graceTimer = setTimeout(() => {
                    context.cancel('stopped', new Error('Worker shutdown requested'));
                }, shutdownGraceMs);
            }
        },
    };
}

async function startWorker({
    databaseUrl, workerId = `worker-${process.pid}`, processTask, createProcessor, PoolClass = Pool, ...workerOptions
} = {}) {
    // Worker must receive its own credential explicitly; never fall back to the Web DATABASE_URL.
    const configuredDatabaseUrl = databaseUrl || process.env.PAINTTRACK_WORKER_DATABASE_URL;
    if (!configuredDatabaseUrl) {
        throw new Error('PAINTTRACK_WORKER_DATABASE_URL is required to start the worker');
    }
    // 两个池共用同一组数据库侧超时：卡在锁等待上时，主池与旁路池都该自己失败而不是无限等。
    const statementTimeoutMs = positiveIntegerFromEnv(process.env, 'PAINTTRACK_WORKER_STATEMENT_TIMEOUT_MS', DEFAULT_STATEMENT_TIMEOUT_MS);
    const lockTimeoutMs = positiveIntegerFromEnv(process.env, 'PAINTTRACK_WORKER_LOCK_TIMEOUT_MS', DEFAULT_LOCK_TIMEOUT_MS);
    const pool = new PoolClass({
        connectionString: configuredDatabaseUrl,
        max: 2,
        connectionTimeoutMillis: 3000,
        idleTimeoutMillis: 10000,
        allowExitOnIdle: true,
        statement_timeout: statementTimeoutMs,
        lock_timeout: lockTimeoutMs,
    });
    // 放弃任务专用的旁路连接：主池可能已经被卡住的处理器占满（心跳正是这样丢的），
    // 用主池写"任务已失败"只会再卡一次。
    // 懒创建：正常运行从不放弃任务，没必要为它常驻第二条连接（也让"只建一个池"的边界保持成立）。
    let abandonPool = null;
    const abandonPoolFor = () => {
        if (!abandonPool) {
            abandonPool = new PoolClass({
                connectionString: configuredDatabaseUrl,
                max: 1,
                connectionTimeoutMillis: 3000,
                idleTimeoutMillis: 10000,
                allowExitOnIdle: true,
                statement_timeout: statementTimeoutMs,
                lock_timeout: lockTimeoutMs,
            });
        }
        return abandonPool;
    };
    const closeAbandonPool = async () => {
        const created = abandonPool;
        abandonPool = null;
        if (created) await created.end().catch(() => {});
    };
    try {
        // 处理器需要连接池，而连接池又要在配置校验失败时关闭，因此允许用工厂延后绑定。
        const processor = typeof createProcessor === 'function'
            ? createProcessor({ pool, workerId })
            : processTask;
        const worker = createWorker({
            pool,
            workerId,
            processTask: processor,
            abandonClaimedTask: ({ taskId, leaseToken, errorCode }) => (
                taskQueue.abandonTask(abandonPoolFor(), { taskId, leaseToken, errorCode })),
            ...workerOptions,
            // 放在展开之后：显式传入优先；否则按环境变量，最后落回有依据的默认值。
            // 若放在展开之前，`{ executeTimeoutMs: undefined }` 这种形状会把默认值覆盖掉。
            executeTimeoutMs: executeTimeoutFromEnv(process.env, workerOptions.executeTimeoutMs),
        });
        return { pool, worker, closeAbandonPool };
    } catch (error) {
        await closeAbandonPool();
        await pool.end();
        throw error;
    }
}

// 控制能力仅交给可信宿主；Pool/秘密生命周期仍由运行入口与 bootstrap 的 finally 持有。
function createWorkerHostLifecycle(worker, providerGate) {
    let mode = 'running';
    return Object.freeze({
        getState: () => mode,
        rotate(deadline) {
            if (mode !== 'running') return false;
            const at = deadline instanceof Date ? deadline.getTime() : deadline;
            if (!Number.isFinite(at)) throw new TypeError('A finite drain deadline is required');
            providerGate.drain(at);
            mode = 'draining';
            worker.stop();
            return true;
        },
        revoke() {
            if (mode === 'revoked' || mode === 'closed') return false;
            providerGate.revoke();
            mode = 'revoked';
            worker.stop();
            return true;
        },
        finish() { mode = 'closed'; },
    });
}

const READINESS_HEARTBEAT_MS = 10_000;
const READINESS_TTL_SECONDS = 30;
const READINESS_PROBE = JSON.stringify({ status: 'ready', probeVersion: 1, checkedAtSource: 'postgresql.clock_timestamp' });

async function runWorkerProcess(options) {
    const readiness = options?.readinessRegistration;
    if (readiness && (!options.providerGateControl || options.checkStartupDatabase !== true
        || readiness.workerId !== options.workerId)) throw new WorkerBootstrapError('WORKER_READINESS_CONFIG_INVALID');
    if (options?.workflowOnly === true && (!readiness || options.approvedRoutes?.length !== 1
        || options.approvedRoutes[0]?.model_pk !== readiness.logicalModelPk
        || options.approvedRoutes[0]?.snapshot_hash !== readiness.routeSnapshotHash
        || options.approvedRoutes[0]?.snapshot_version !== readiness.routeSnapshotVersion)) {
        throw new WorkerBootstrapError('WORKER_READINESS_CONFIG_INVALID');
    }
    const { pool, worker, closeAbandonPool } = await startWorker(options);
    const lifecycle = options?.providerGateControl
        ? createWorkerHostLifecycle(worker, options.providerGateControl) : null;
    let shuttingDown = false;
    let closing = false;
    let ready = false;
    let readinessId;
    let heartbeatTimer;
    let heartbeat;
    let drain;
    let failure;
    let result;
    const queryReadiness = (text, values) => pool.query({ text, values, query_timeout: 3000 });
    const loseReadiness = (code) => {
        if (failure) return;
        failure = new WorkerBootstrapError(code);
        worker.abortOnReadinessLoss(failure);
        lifecycle.revoke(); // Local Provider gate only; owner-only SQL revoke is never called here.
    };
    const onPoolError = () => {
        if (!closing) loseReadiness('WORKER_READINESS_DATABASE_LOST');
    };
    const beginDrain = (deadline) => {
        if (!ready || drain) return;
        // Ordinary stop uses a DB-clock deadline. Rotation uses the host's explicit deadline,
        // subject to PostgreSQL's own validity check. Neither can renew beyond that deadline.
        const date = deadline === undefined ? null : new Date(deadline);
        drain = Promise.resolve().then(() => queryReadiness(`SELECT public.workflow_worker_readiness_begin_draining(
            $1::uuid, COALESCE($2::timestamptz, pg_catalog.clock_timestamp() + $3::integer * interval '1 second')
        )`, [readinessId, date, READINESS_TTL_SECONDS])).catch(() => {
            loseReadiness('WORKER_READINESS_DRAIN_FAILED');
        });
    };
    const requestShutdown = () => {
        if (closing || shuttingDown || failure) return false;
        shuttingDown = true;
        if (lifecycle) lifecycle.revoke();
        else worker.stop();
        if (readiness) beginDrain();
        return true;
    };
    const rotate = (deadline) => {
        if (closing || shuttingDown || failure) return false;
        if (!lifecycle.rotate(deadline)) return false;
        shuttingDown = true;
        if (readiness) beginDrain(deadline);
        return true;
    };
    process.once('SIGINT', requestShutdown);
    process.once('SIGTERM', requestShutdown);
    if (readiness) pool.on('error', onPoolError);
    try {
        if (options?.checkStartupDatabase) await pool.query({ text: 'SELECT 1', query_timeout: 3000 });
        if (readiness && !shuttingDown && !failure) {
            const values = [readiness.workerId, readiness.workerInstanceVersion, readiness.taskType,
                readiness.logicalModelPk, readiness.logicalModelId, readiness.routeSnapshotVersion,
                readiness.routeSnapshotHash, JSON.stringify(readiness.routeSnapshot), readiness.providerInstanceId,
                readiness.providerConfigVersion, readiness.credentialRefVersion, readiness.providerModelId,
                readiness.bindingId, readiness.bindingVersion, readiness.adapterType, readiness.adapterVersion,
                readiness.upstreamModelName, readiness.operationProfile, JSON.stringify(readiness.capabilitySnapshot),
                READINESS_PROBE, READINESS_PROBE, READINESS_HEARTBEAT_MS, READINESS_TTL_SECONDS];
            const registered = await queryReadiness(`SELECT public.workflow_worker_readiness_register(
                $1,$2,$3,$4,$5,$6,$7,$8::jsonb,$9,$10,$11,$12,$13,$14,$15,$16,$17,$18,$19::jsonb,$20::jsonb,$21::jsonb,$22,$23
            ) AS readiness_id`, values);
            readinessId = registered.rows[0]?.readiness_id;
            if (typeof readinessId !== 'string' || readinessId === '') throw new WorkerBootstrapError('WORKER_READINESS_REGISTER_FAILED');
            if (!shuttingDown && !failure) {
                await queryReadiness('SELECT public.workflow_worker_readiness_mark_ready($1::uuid)', [readinessId]);
                ready = true;
            }
            if (ready && !shuttingDown && !failure) {
                heartbeatTimer = setInterval(() => {
                    if (closing || failure || heartbeat) return;
                    heartbeat = Promise.resolve().then(() => queryReadiness(
                        'SELECT * FROM public.workflow_worker_readiness_heartbeat($1::uuid)', [readinessId],
                    )).then(({ rows }) => {
                        if (rows.length !== 1 || !['ready', 'draining'].includes(rows[0]?.state)) {
                            throw new Error('Unexpected readiness state');
                        }
                    }).catch(() => loseReadiness('WORKER_READINESS_HEARTBEAT_FAILED')).finally(() => { heartbeat = undefined; });
                }, READINESS_HEARTBEAT_MS);
                heartbeatTimer.unref?.();
            }
        }
        if (!shuttingDown && !failure && options?.onHostLifecycle !== undefined) {
            if (!lifecycle || typeof options.onHostLifecycle !== 'function') throw new TypeError('Invalid host lifecycle configuration');
            options.onHostLifecycle(readiness
                ? Object.freeze({ getState: lifecycle.getState, rotate, stop: requestShutdown })
                : Object.freeze({ getState: lifecycle.getState, rotate: lifecycle.rotate, stop: requestShutdown, revoke: lifecycle.revoke }));
        }
        const readinessClaim = readiness && ready && !shuttingDown && !failure
            ? Object.freeze({ id: readinessId, routeHash: readiness.routeSnapshotHash }) : undefined;
        result = await worker.run(readinessClaim);
        if (result.status === 'cancellation-timeout' && readiness) failure ??= new WorkerBootstrapError('WORKER_CANCELLATION_TIMEOUT');
        if (result.status === 'cancellation-timeout' && !readiness) {
            await new Promise(() => {
                process.stdout.write(`${JSON.stringify(result)}\n`, () => process.exit(1));
            });
        }
    } catch (error) {
        failure ??= readiness ? new WorkerBootstrapError(ready ? 'WORKER_READINESS_RUNTIME_FAILED' : 'WORKER_READINESS_STARTUP_FAILED') : error;
    } finally {
        closing = true;
        clearInterval(heartbeatTimer);
        await drain;
        await heartbeat;
        if (readinessId) {
            try {
                if (failure) await queryReadiness('SELECT public.workflow_worker_readiness_fail($1::uuid, $2)', [readinessId, failure.code]);
                else await queryReadiness('SELECT public.workflow_worker_readiness_stop($1::uuid, $2)', [readinessId, 'WORKER_SHUTDOWN']);
            } catch {
                // No retry or revival (including externally revoked/expired rows). TTL remains the backstop.
                failure ??= new WorkerBootstrapError('WORKER_READINESS_FINALIZE_FAILED');
            }
        }
        lifecycle?.revoke();
        lifecycle?.finish();
        // 卡住的查询也可能阻塞 pool.end，进程退出不能无限等待连接池。
        const timer = setTimeout(() => {
            process.stderr.write('Worker pool shutdown timed out\n', () => process.exit(1));
        }, options?.cancellationTimeoutMs ?? 1000);
        try {
            await pool.end();
            await closeAbandonPool();
        } finally {
            clearTimeout(timer);
            if (readiness) pool.removeListener('error', onPoolError);
            process.removeListener('SIGINT', requestShutdown);
            process.removeListener('SIGTERM', requestShutdown);
        }
    }
    if (result?.status === 'cancellation-timeout') {
        // 不配合取消的处理器可能仍持有句柄：完成 readiness 收尾后再强退。
        await new Promise(() => {
            process.stdout.write(`${JSON.stringify(result)}\n`, () => process.exit(1));
        });
    }
    if (failure) throw failure;
    process.stdout.write(`${JSON.stringify(result)}\n`);
    process.exitCode = result.status === 'failed' ? 1 : 0;
    return result;
}

class WorkerBootstrapError extends Error {
    constructor(code) {
        super(code);
        this.name = 'WorkerBootstrapError';
        this.code = code;
    }
}

const PROVIDER_BOOTSTRAP_CODES = new Set([
    'PROVIDER_CONFIG_INVALID', 'PROVIDER_BINDING_DENIED', 'PROVIDER_SECRET_RESOLVER_REQUIRED',
    'PROVIDER_SECRET_UNAVAILABLE', 'PROVIDER_SECRET_INVALID',
]);

// 仅接受可信宿主显式注入的能力；不从环境或任务数据建立秘密解析器和批准清单。
async function bootstrapWorker({ descriptor, approvedBindings, secretResolver, secretBoundaryLifecycle,
    onProviderGate, trustedCatalog, logicalModelId, historicalCatalogs, approvedOwnerId, objectStore, videoAdapterOptions,
    ...workerOptions } = {}, { run = runWorkerProcess,
    createTaskProcessor = require('./taskExecutor').createTaskProcessor, adapterFactory } = {}) {
    let failure;
    let failureCode = 'WORKER_START_FAILED';
    let result;
    let close;
    let gateControl;
    try {
        close = secretBoundaryLifecycle?.close;
        if (secretBoundaryLifecycle !== undefined && typeof close !== 'function') {
            failureCode = 'WORKER_BOOTSTRAP_CONFIG_INVALID';
            throw new WorkerBootstrapError(failureCode);
        }
        const registry = require('../providers/providerRegistry');
        const requireTrustedRoute = trustedCatalog !== undefined || logicalModelId !== undefined
            || historicalCatalogs !== undefined || approvedOwnerId !== undefined;
        // 受控宿主可能只跑视频：探测载荷必须按 taskType 组，不能一律塞 outputCount。
        // 视频的时长/帧率由宿主显式给出（probeParameters），不从默认值猜。
        //
        // 图片必须带 `qualityTier`：路由现在要求档位落在绑定声明的集合内（缺声明即拒绝），
        // 探测载荷不带档位会连启动都过不去。默认取 1k 这个下限——大多数模型（含
        // `-flare` 档）都支持它；要试 4K 的宿主必须显式用 probeParameters 覆盖，
        // 因为 `matchesProbePayload` 会把任务参数与探针逐键比对，默认值等于把试跑
        // 钉死在 1K 上，而不是让任意档位悄悄通过。
        const approvedTaskType = workerOptions.taskType === undefined ? 'image.generate' : workerOptions.taskType;
        const probeParameters = approvedTaskType === 'video.generate'
            ? { ...(workerOptions.probeParameters ?? {}) }
            : { ...DEFAULT_IMAGE_PROBE_PARAMETERS, ...(workerOptions.probeParameters ?? {}) };
        const probePayloadFor = (id) => ({ logicalModelId: id, ...probeParameters });
        const matchesProbePayload = (payload) => Boolean(payload) && typeof payload === 'object'
            && payload.logicalModelId === logicalModelId
            && Object.entries(probeParameters).every(([key, value]) => payload[key] === value);
        let approvedRoutes;
        let providerSelector;
        let gatedProvider;
        const binding = requireTrustedRoute && descriptor && Object.getPrototypeOf(descriptor) === Object.prototype
            ? Object.freeze({ ...descriptor }) : descriptor;
        if (requireTrustedRoute) {
            const { createModelRouteResolver, stableStringify } = require('../tasks/modelRouteResolver');
            failureCode = 'WORKER_BOOTSTRAP_CONFIG_INVALID';
            const history = historicalCatalogs === undefined ? [] : historicalCatalogs;
            if (typeof logicalModelId !== 'string' || !binding || !Array.isArray(history) || history.length > 15
                || (!trustedCatalog && !history.length) || workerOptions.mockOnly === true
                // `image.edit` 在此处是可批准类型：Worker 能否领到图生图任务，由宿主显式传
                // `taskType` 决定；它与提交侧白名单分开校验，普通 Mock 图生图另由队列 allowlist 收窄。
                || !['image.generate', 'image.edit', 'video.generate'].includes(approvedTaskType)
                || (approvedTaskType === 'video.generate'
                    && !(Number.isSafeInteger(probeParameters.durationMs) && probeParameters.durationMs > 0))) {
                throw new WorkerBootstrapError(failureCode);
            }
            // 每个历史目录都是宿主明确批准的执行版本；不从任务行重建授权。
            const routes = new Map();
            for (const catalog of [...(trustedCatalog === undefined ? [] : [trustedCatalog]), ...history]) {
                const expected = await createModelRouteResolver({ catalog }).resolve({
                    taskType: approvedTaskType, payload: probePayloadFor(logicalModelId),
                });
                const route = expected.routeSnapshot;
                if (route.providerInstanceId !== binding.providerInstanceId || route.credentialRefVersion !== binding.credentialVersion
                    || route.adapterType !== binding.adapterType || route.upstreamModelName !== binding.upstreamModel) {
                    throw new WorkerBootstrapError(failureCode);
                }
                routes.set(expected.routeSnapshotHash, Object.freeze({ model_pk: expected.logicalModelPk,
                    snapshot_version: expected.routeSnapshotVersion, snapshot_hash: expected.routeSnapshotHash, snapshot: route,
                    ...(approvedOwnerId === undefined ? {} : { owner_id: approvedOwnerId }) }));
            }
            approvedRoutes = Object.freeze([...routes.values()]);
            providerSelector = Object.freeze({ async select(task) {
                const expected = routes.get(task.route_snapshot_hash);
                if (task.task_type !== approvedTaskType || !matchesProbePayload(task.payload)
                    || !expected || task.logical_model_pk !== expected.model_pk
                    || (expected.owner_id !== undefined && task.owner_id !== expected.owner_id)
                    || task.route_snapshot_version !== expected.snapshot_version
                    || stableStringify(task.route_snapshot) !== stableStringify(expected.snapshot)) {
                    throw new Error('WORKER_ROUTE_REJECTED');
                }
                return gatedProvider;
            } });
            failureCode = 'WORKER_START_FAILED';
        }
        let provider;
        try {
            provider = await registry.resolveWorkerProviderWithSecrets({
                descriptor: binding, approvedBindings, secretResolver, adapterFactory,
                ...(videoAdapterOptions === undefined ? {} : { videoAdapterOptions }),
            });
        } catch (error) {
            failureCode = error instanceof registry.ProviderUnavailableError && PROVIDER_BOOTSTRAP_CODES.has(error.code)
                ? error.code : 'PROVIDER_CONFIG_INVALID';
            throw new WorkerBootstrapError(failureCode);
        }
        const { createProviderInvocationGate } = require('../providers/providerInvocationGate');
        const gate = createProviderInvocationGate(provider);
        gateControl = gate.control;
        gatedProvider = gate.provider;
        if (onProviderGate !== undefined) {
            if (typeof onProviderGate !== 'function') throw new WorkerBootstrapError('WORKER_BOOTSTRAP_CONFIG_INVALID');
            onProviderGate(gateControl);
        }
        const workerId = workerOptions.workerId ?? `worker-${process.pid}`;
        result = await run({
            ...workerOptions,
            ...(requireTrustedRoute ? { taskType: approvedTaskType, approvedRoutes } : {}),
            workerId,
            providerGateControl: gateControl,
            createProcessor: ({ pool }) => createTaskProcessor({ pool, provider: requireTrustedRoute ? undefined : gate.provider,
                workerId, ...(objectStore ? { objectStore } : {}),
                ...(requireTrustedRoute ? { providerSelector, requireTrustedRoute: true } : {}) }),
        });
    } catch {
        failure = new WorkerBootstrapError(failureCode);
    } finally {
        if (gateControl) await gateControl.close().catch(() => { failure ??= new WorkerBootstrapError('WORKER_PROVIDER_GATE_CLOSE_FAILED'); });
        // 传入此句柄即显式委派关闭；仅传 resolver 时资源仍由调用方持有。
        if (typeof close === 'function') {
            try { await close.call(secretBoundaryLifecycle); }
            catch { failure ??= new WorkerBootstrapError('WORKER_SECRET_CLOSE_FAILED'); }
        }
    }
    if (failure) throw failure;
    return result;
}

async function runWorkerCli() {
    const registry = require('../providers/providerRegistry');
    const mode = (process.env[registry.ENV_MODE] || '').trim().toLowerCase();
    if (!mode || mode === 'none') throw new WorkerBootstrapError('PROVIDER_NOT_CONFIGURED');
    // CLI 尚无可信部署引导能力，非 mock 一律拒绝，禁止进入旧 env 凭据分支。
    if (mode !== 'mock') throw new WorkerBootstrapError('WORKER_TRUSTED_BOOTSTRAP_REQUIRED');
    if (process.env.NODE_ENV === 'production') throw new WorkerBootstrapError('PROVIDER_MODE_FORBIDDEN');
    try {
        const provider = registry.resolveWorkerProvider();
        // 选择器改成「看快照 `adapterType`」（设计 D6）：提交侧已经写快照，
        // 再按「有没有开 mock 路由环境变量」决定注入，会让数据库目录建出的任务
        // 直接撞 `TASK_ROUTE_SELECTOR_REQUIRED`——表象与「入口没生效」一模一样。
        // 历史 `route_snapshot IS NULL` 的任务不经过选择器，仍按 `options.provider` 执行。
        const { createSnapshotProviderSelector } = require('./snapshotProviderSelector');
        const providerSelector = createSnapshotProviderSelector({ provider });
        const workerId = process.env.PAINTTRACK_WORKER_ID || `worker-${process.pid}`;
        const { localMockImageEditEnabled, localMockRoutingEnabled } = require('../tasks/localMockCatalog');
        const allowedTaskTypes = localMockImageEditEnabled(process.env)
            ? ['image.generate', 'image.edit', 'video.generate']
            : ['image.generate', 'video.generate'];
        await runWorkerProcess({
            workerId,
            mockOnly: true,
            ...(localMockRoutingEnabled(process.env) ? { localMockWorkflow: true } : {}),
            allowedTaskTypes,
            createProcessor: ({ pool }) => require('./taskExecutor').createTaskProcessor({ pool, provider, providerSelector, workerId }),
        });
    } catch {
        throw new WorkerBootstrapError('WORKER_START_FAILED');
    }
}

if (require.main === module) {
    runWorkerCli().catch((error) => {
        process.stderr.write(`${error instanceof WorkerBootstrapError ? error.code : 'WORKER_START_FAILED'}\n`);
        process.exitCode = 1;
    });
}

// 受控试跑组合点：仅由宿主显式调用，不在 Next/CLI 启动时自动注册。
async function createControlledImageHost({ catalog, logicalModelId, ownerId, database, databaseUrl,
    environment, descriptor, approvedBindings, secretResolver, secretBoundaryLifecycle, objectStore, sink,
    taskType = 'image.generate', probeParameters } = {}, dependencies) {
    if (!catalog || typeof catalog.getLogicalModel !== 'function' || typeof logicalModelId !== 'string'
        || typeof ownerId !== 'string' || !/^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(ownerId)
        || !database?.$client || typeof databaseUrl !== 'string' || !databaseUrl.trim()
        || typeof objectStore?.putObject !== 'function' || typeof objectStore?.deleteObject !== 'function'
        || environment?.NODE_ENV !== 'development' || environment.PAINTTRACK_LOCAL_INTERNAL_GUARD !== '1'
        || environment.PAINTTRACK_CHARGED_SUBMISSION === '1' || environment.PAINTTRACK_LOCAL_MOCK_ROUTING === '1') {
        throw new WorkerBootstrapError('CONTROLLED_IMAGE_HOST_CONFIG_INVALID');
    }
    const { createRoutedTaskHandler } = require('../tasks/taskHttp');
    const { TaskApiError } = require('../tasks/taskSubmission');
    const { createModelRouteResolver } = require('../tasks/modelRouteResolver');
    const entry = structuredClone(await catalog.getLogicalModel(logicalModelId));
    const fixedCatalog = Object.freeze({ async getLogicalModel(id) {
        return id === logicalModelId ? structuredClone(entry) : null;
    } });
    const expectedMediaType = taskType === 'video.generate' ? 'video' : 'image';
    const probePayload = taskType === 'video.generate'
        ? { logicalModelId, ...(probeParameters ?? {}) }
        : { logicalModelId, ...DEFAULT_IMAGE_PROBE_PARAMETERS, ...(probeParameters ?? {}) };
    if (entry?.mediaType !== expectedMediaType) throw new WorkerBootstrapError('CONTROLLED_IMAGE_HOST_CONFIG_INVALID');
    await createModelRouteResolver({ catalog: fixedCatalog }).resolve({ taskType, payload: probePayload });
    let state = 'idle';
    let lifecycle;
    const handler = createRoutedTaskHandler({ catalog: fixedCatalog, database, environment: { ...environment }, sink,
        ...(taskType === 'image.edit' ? { extraTaskTypes: ['image.edit'] } : {}),
        authorizeSubmission({ user, input }) {
            if (state !== 'ready' || lifecycle.getState() !== 'running') {
                throw new TaskApiError('CONTROLLED_IMAGE_HOST_UNAVAILABLE', 503);
            }
            if (user.id !== ownerId) throw new TaskApiError('FORBIDDEN', 403);
            if (input.taskType !== taskType || input.payload.logicalModelId !== logicalModelId) {
                throw new TaskApiError('MODEL_UNAVAILABLE', 409);
            }
        },
    });
    return Object.freeze({
        submit: handler,
        getState: () => state,
        async run() {
            if (state !== 'idle') throw new WorkerBootstrapError('CONTROLLED_IMAGE_HOST_ALREADY_STARTED');
            state = 'starting';
            try {
                return await bootstrapWorker({ descriptor, approvedBindings, secretResolver, secretBoundaryLifecycle,
                    trustedCatalog: fixedCatalog, logicalModelId, databaseUrl, approvedOwnerId: ownerId, objectStore,
                    taskType,
                    ...(probeParameters === undefined ? {} : { probeParameters }),
                    onHostLifecycle(control) { lifecycle = control; state = 'ready'; },
                }, dependencies);
            } finally { state = 'closed'; lifecycle = undefined; }
        },
        stop() {
            if (state !== 'ready') return false;
            state = 'stopping';
            lifecycle.revoke();
            return true;
        },
    });
}

module.exports = {
    createWorker,
    startWorker,
    runWorkerProcess,
    bootstrapWorker,
    createControlledImageHost,
    // 给测试用：断言默认值与覆盖规则时，不必真的去起一个 Worker。
    executeTimeoutFromEnv,
    DEFAULT_EXECUTE_TIMEOUT_MS,
    DEFAULT_STATEMENT_TIMEOUT_MS,
    DEFAULT_LOCK_TIMEOUT_MS,
    createTrustedWorkflowWorker: require('./trustedWorkflowWorker').createTrustedWorkflowWorker,
};
