'use strict';

// 阶段 5.3：把"领取到任务"推进成"供应商调用 + 任务终态"。
// 这一层只负责单次领取的执行语义，不负责轮询调度、进程管理或额度计算：
// - 提交前先按 taskId 找回未终结的调用记录，避免崩溃恢复时重复提交；
// - 提交被受理后保留调用租约并轮询，调用租约与任务租约分别由 heartbeat 续期；
// - 成功由"调用记录 → succeeded"与"任务 → succeeded + result"在同一事务内提交，
//   不允许出现"调用成功但任务仍在运行"的中间态，否则恢复时会再提交一次；
// - 失败按 providerExecution 的决策分成重试、终态失败和未知提交三种，未知提交复用同一把幂等键。

const queue = require('./taskQueue');
const { createPhaseTimer, createNoopPhaseTimer } = require('./phaseTimer');
const ledger = require('../providers/providerCallLedger');
const { mapProviderError } = require('../providers/providerExecution');
const { validateProviderResult } = require('../providers/resultBoundary');
const { isProviderInvocationNotStarted } = require('../providers/providerInvocationGate');
const { createResultFetcher } = require('../providers/resultFetcher');
const {
    TRIAL_RUN_CODES,
    TrialRunPolicyError,
    isTrialRunPolicyError,
} = require('../providers/trialRunPolicy');
const { createAssetArchive } = require('../assetArchive');
const { assertSourceImageBytes, loadTaskInputAsset } = require('../tasks/taskInputAssets');

const { TaskQueueError } = queue;

const UUID_PATTERN = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;
const ERROR_CODE_PATTERN = /^[A-Z][A-Z0-9_]{0,63}$/;

// 真实文件归档要等对象存储接入；这里显式标注，避免把"只有描述符"误读成"结果已落盘"。
const ARCHIVE_STATE = 'not_configured';

const DEFAULT_POLL = Object.freeze({
    maxAttempts: 40,
    minDelayMs: 10,
    maxDelayMs: 1000,
});

const DEFAULT_RETRY_DELAY_SECONDS = 30;
const DEFAULT_UNKNOWN_RETRY_DELAY_SECONDS = 5;
const DEFAULT_RESULT_ARCHIVE_MAX_BYTES = 50 * 1024 * 1024;
// 出图结果的保留期：7 天。到期由清理流程软删 + 删对象（见 PHASE9_ASSET_RETENTION_DESIGN.md）。
// 之所以不是"永久保留"：磁盘是单机共享资源，只增不减会把整站（连数据库）一起拖垮。
// 之所以不是"存浏览器"：出图发生在服务端进程，用户此刻未必在线，字节没地方可等。
const DEFAULT_ASSET_RETENTION_MS = 7 * 24 * 60 * 60 * 1000;
const MAX_ASSET_RETENTION_MS = 365 * 24 * 60 * 60 * 1000;

class TaskExecutionError extends Error {
    constructor(code, message, { retryable = false, retryDelaySeconds = 0, preservePreviousError = false, cause = null } = {}) {
        super(message);
        this.name = 'TaskExecutionError';
        this.code = code;
        // 诊断用：底层 ProviderError 挂到 cause 上。没有它，normalizeProviderError 兜底出的
        // PROVIDER_UNKNOWN 会把三种完全不同的成因（状态响应读不出、HTTP 状态未映射、上游状态词不认识）
        // 压成同一个码 + 同一句 "Provider query failed"，事后无从区分，只能靠再花一次上游调用去猜。
        // 打印侧 worker/index.js 的 describe(error.cause) 已做 URL 脱敏与 300 字截断，
        // 且只在 PAINTTRACK_LOCAL_DIAGNOSTICS=1 的本机开发态输出。
        if (cause !== null) this.cause = cause;
        this.taskFailure = Object.freeze({
            errorMessage: code,
            retryDelaySeconds: Number.isInteger(retryDelaySeconds) && retryDelaySeconds > 0 ? retryDelaySeconds : 0,
            terminal: retryable !== true,
            // 有些码是"下游护栏"而不是本次失败的原因（例如历史调用护栏只在任务已被放弃后才会命中）。
            // 带上这个标记，让队列层保留任务上已有的 last_error，别把根因覆盖成护栏码。
            preservePreviousError: preservePreviousError === true,
        });
    }
}

function assertPool(pool) {
    if (!pool || typeof pool.query !== 'function' || typeof pool.connect !== 'function') {
        throw new TypeError('pool is required');
    }
}

function assertTask(task) {
    if (!task || typeof task !== 'object') throw new TypeError('task is required');
    if (typeof task.id !== 'string' || !UUID_PATTERN.test(task.id)) throw new TypeError('task.id must be a UUID');
    if (typeof task.lease_token !== 'string' || task.lease_token.trim() === '') {
        throw new TypeError('task.lease_token is required');
    }
    if (!Number.isInteger(task.attempts) || task.attempts <= 0) {
        throw new TypeError('task.attempts must be a positive integer');
    }
    if (typeof task.task_type !== 'string' || task.task_type.trim() === '') {
        throw new TypeError('task.task_type is required');
    }
    if (!task.payload || typeof task.payload !== 'object' || Array.isArray(task.payload)) {
        throw new TypeError('task.payload must be an object');
    }
}

function normalizeOptions(options) {
    const provider = options.provider;
    if (!provider || typeof provider !== 'object'
        || typeof provider.submit !== 'function' || typeof provider.query !== 'function') {
        throw new TypeError('provider with submit and query is required');
    }
    if (typeof provider.name !== 'string' || provider.name.trim() === '') {
        throw new TypeError('provider.name is required');
    }
    if (typeof options.workerId !== 'string' || options.workerId.trim() === '') {
        throw new TypeError('workerId is required');
    }
    const leaseSeconds = options.leaseSeconds ?? 60;
    if (!Number.isInteger(leaseSeconds) || leaseSeconds <= 0) {
        throw new TypeError('leaseSeconds must be a positive integer');
    }
    const poll = { ...DEFAULT_POLL, ...(options.poll || {}) };
    for (const name of ['maxAttempts', 'minDelayMs', 'maxDelayMs']) {
        if (!Number.isInteger(poll[name]) || poll[name] <= 0) {
            throw new TypeError(`poll.${name} must be a positive integer`);
        }
    }
    if (poll.minDelayMs > poll.maxDelayMs) {
        throw new TypeError('poll.minDelayMs cannot exceed poll.maxDelayMs');
    }
    // 可选的放慢节奏：缺省不启用，图片档与既有调用保持原样。
    if (poll.ramp !== undefined) {
        const ramp = poll.ramp;
        if (!ramp || typeof ramp !== 'object'
            || !Number.isInteger(ramp.fastAttempts) || ramp.fastAttempts < 0
            || !Number.isInteger(ramp.slowDelayMs) || ramp.slowDelayMs <= 0) {
            throw new TypeError('poll.ramp requires fastAttempts (non-negative integer) and slowDelayMs (positive integer)');
        }
    }
    const retryDelaySeconds = options.retryDelaySeconds ?? DEFAULT_RETRY_DELAY_SECONDS;
    const unknownRetryDelaySeconds = options.unknownRetryDelaySeconds ?? DEFAULT_UNKNOWN_RETRY_DELAY_SECONDS;
    for (const [name, value] of [['retryDelaySeconds', retryDelaySeconds], ['unknownRetryDelaySeconds', unknownRetryDelaySeconds]]) {
        if (!Number.isInteger(value) || value < 0) {
            throw new TypeError(`${name} must be a non-negative integer`);
        }
    }
    const assetArchive = options.assetArchive || (options.objectStore
        ? createAssetArchive({ pool: options.assetPool || options.archivePool || options.pool, objectStore: options.objectStore, maxBytes: options.archiveMaxBytes ?? DEFAULT_RESULT_ARCHIVE_MAX_BYTES })
        : null);
    // null 表示「不登记保留期」（只在测试/受控脚本里用）；缺省 7 天。
    // 0 不允许：那会让结果一落库就过期，等于用配置制造「成功但看不到」。
    const assetRetentionMs = options.assetRetentionMs === undefined
        ? DEFAULT_ASSET_RETENTION_MS
        : options.assetRetentionMs;
    if (assetRetentionMs !== null
        && (!Number.isSafeInteger(assetRetentionMs) || assetRetentionMs <= 0 || assetRetentionMs > MAX_ASSET_RETENTION_MS)) {
        throw new TypeError('assetRetentionMs must be null or a positive integer no greater than one year');
    }
    const trialPolicy = options.trialPolicy ?? null;
    if (trialPolicy !== null && (typeof trialPolicy.assertActive !== 'function'
        || typeof trialPolicy.wrapProvider !== 'function' || typeof trialPolicy.wrapResultFetcher !== 'function')) {
        throw new TypeError('trialPolicy must be created by createTrialRunPolicy');
    }
    const resultFetcher = assetArchive
        ? (options.resultFetcher || createResultFetcher({
            maxBytes: options.archiveMaxBytes ?? DEFAULT_RESULT_ARCHIVE_MAX_BYTES,
            timeoutMs: options.resultFetchTimeoutMs ?? 30_000,
            allowInsecureLoopback: options.allowInsecureResultFetch === true,
        }))
        : null;
    return {
        // 试用模式下，Provider 与结果抓取器都必须先经过次数核销与"异常即停"门禁。
        provider: trialPolicy ? trialPolicy.wrapProvider(provider) : provider,
        providerName: provider.name.trim(),
        workerId: options.workerId.trim(),
        leaseSeconds,
        poll,
        retryDelaySeconds,
        unknownRetryDelaySeconds,
        signal: options.signal,
        assetArchive,
        // 出图结果的保留期；归档时写成 assets.expires_at，到期由清理流程回收。
        assetRetentionMs,
        trialPolicy,
        // 结果 URL 策略（回环/明文）只在本地与测试环境放宽，
        // 与 resultBoundary 和抓取器共用同一个开关，避免两处策略不一致。
        allowInsecureResultFetch: options.allowInsecureResultFetch === true,
        // 结果只有 URL 时，必须先由服务端抓成二进制才能归档。
        // 没有归档器就不抓：描述符保留 URL，行为与之前一致。
        resultFetcher: resultFetcher && trialPolicy
            ? trialPolicy.wrapResultFetcher(resultFetcher)
            : resultFetcher,
        // 图生图要读参考图字节；只在确实配置了对象存储时才读，缺失即诚实失败。
        objectStore: options.objectStore ?? null,
        sleep: typeof options.sleep === 'function'
            ? options.sleep
            : (milliseconds) => new Promise((resolve) => setTimeout(resolve, milliseconds)),
    };
}

// 供应商幂等键在 provider_calls 里必须唯一，因此按"任务 + 第几次提交"派生。
// 崩溃恢复不会新建提交轮次，所以同一轮次始终复用同一把键。
function providerIdempotencyKey(taskId, attemptNo) {
    return `pt_${taskId.replaceAll('-', '')}_${attemptNo}`;
}

function resultDescriptor(providerResult, providerName, { allowInsecureLoopback = false } = {}) {
    if (!providerResult || typeof providerResult !== 'object' || Array.isArray(providerResult)) {
        throw new TaskExecutionError('RESULT_INVALID', 'Provider result is missing');
    }
    if (providerResult.asset && typeof providerResult.asset === 'object') {
        // mock/内联产物：只保留可审计摘要，绝不把 content 之类的内容写进数据库。
        const asset = providerResult.asset;
        return {
            kind: typeof asset.kind === 'string' && asset.kind.trim() ? asset.kind.trim().slice(0, 64) : 'asset',
            mediaType: typeof asset.mediaType === 'string' ? asset.mediaType : null,
            sizeBytes: Number.isSafeInteger(asset.sizeBytes) ? asset.sizeBytes : null,
            resultUrl: null,
            archive: ARCHIVE_STATE,
            provider: providerName,
        };
    }
    let normalized;
    try {
        normalized = validateProviderResult(providerResult, { allowInsecureLoopback });
    } catch (error) {
        throw new TaskExecutionError('RESULT_INVALID', error.message || 'Provider result is invalid');
    }
    return {
        kind: 'asset',
        mediaType: normalized.mediaType,
        sizeBytes: normalized.sizeBytes,
        // 描述符先记下 URL；若配置了归档器，finalizeSuccess 会在事务外抓取它，
        // 抓取成功后用本地资产地址替换，抓取失败不会把外部 URL 暴露给客户端。
        resultUrl: normalized.resultUrl,
        archive: ARCHIVE_STATE,
        provider: providerName,
    };
}

function clampDelay(pollAfterMs, poll) {
    const requested = Number.isFinite(pollAfterMs) ? Math.floor(pollAfterMs) : poll.minDelayMs;
    return Math.min(poll.maxDelayMs, Math.max(poll.minDelayMs, requested));
}

// 轮询间隔 = 上游建议值（夹在 min/max 之间），再按本地节奏抬底。
//
// 为什么需要抬底：上游多数时候不回 poll_after_ms，此时夹取会一直用 minDelayMs，
// 于是"许可给了 60 次查询"实际只能覆盖几分钟——窗口长度变成由上游是否给提示决定，
// 排查时无法预算，也无法对账。`ramp` 让窗口长度只取决于次数：
// 前 fastAttempts 次按快档，其后每次至少等 slowDelayMs（指南口径：前 2 分钟 5 秒、之后 15 秒）。
function pollDelay(pollAfterMs, poll, attempt) {
    const base = clampDelay(pollAfterMs, poll);
    const floor = poll.ramp && attempt >= poll.ramp.fastAttempts ? poll.ramp.slowDelayMs : 0;
    return Math.max(base, floor);
}

function translateLeaseLoss(error) {
    if (error instanceof ledger.ProviderCallLedgerError && error.code === 'LEASE_LOST') {
        return new TaskQueueError('LEASE_LOST', error.message || 'Provider call lease is no longer valid');
    }
    return error;
}

function isAborted(signal) {
    return Boolean(signal && signal.aborted);
}

// 取消沿用 TaskExecutionError 的通道，但必须与"失败"区分：
// Worker 看到 cancelled=true 会写 cancelled 终态，而不是 failTask（后者可能把任务退回队列）。
function cancellationError() {
    const error = new TaskExecutionError('TASK_CANCELLED', 'Task cancellation was requested');
    error.cancelled = true;
    return error;
}

function workerAbortedError() {
    return new TaskExecutionError('WORKER_ABORTED', 'Worker stopped before the provider result was saved');
}

// 取消 API 与首次派发意图使用同一把任务行锁；不持锁执行外部请求。
// 取消先提交则不写调用，意图先提交则后续取消不能证明没有派发。
async function recordDispatchIntent(pool, task, ctx) {
    const client = await pool.connect();
    try {
        await client.query('BEGIN');
        const locked = await queue.lockClaimedTask(client, { taskId: task.id, leaseToken: task.lease_token });
        if (locked.cancel_requested) {
            const prior = await client.query('SELECT 1 FROM provider_calls WHERE task_id = $1::uuid LIMIT 1', [task.id]);
            if (prior.rowCount === 0) throw cancellationError();
            throw new TaskExecutionError('TASK_CANCELLED_NO_NEW_ATTEMPT', 'Cancellation prevents a new provider attempt');
        }
        if (isAborted(ctx.signal)) throw workerAbortedError();
        const call = await ledger.beginProviderCallInTransaction(client, {
            taskId: task.id,
            attemptNo: task.attempts,
            providerName: ctx.providerName,
            idempotencyKey: providerIdempotencyKey(task.id, task.attempts),
            workerId: ctx.workerId,
            leaseSeconds: ctx.leaseSeconds,
        });
        await client.query('COMMIT');
        return call;
    } catch (error) {
        await client.query('ROLLBACK').catch(() => {});
        throw error;
    } finally {
        client.release();
    }
}

async function settleCallFailure(pool, call, ctx, errorCode, status = 'failed') {
    if (!ERROR_CODE_PATTERN.test(errorCode)) {
        throw new TypeError('errorCode must be a fixed uppercase code');
    }
    await ledger.markProviderCallTerminal(pool, {
        callId: call.id,
        workerId: ctx.workerId,
        leaseToken: call.lease_token,
        status,
        errorCode,
    });
}

// 未知提交：状态停在 unknown，等待退避后用同一把幂等键重新提交。
async function parkUnknownCall(pool, call, ctx, errorCode) {
    if (call.status === ledger.CALL_STATUS.SUBMITTING) {
        await ledger.markProviderCallUnknown(pool, {
            callId: call.id,
            workerId: ctx.workerId,
            leaseToken: call.lease_token,
            errorCode,
        });
        return;
    }
    await ledger.deferProviderCall(pool, {
        callId: call.id,
        workerId: ctx.workerId,
        leaseToken: call.lease_token,
        errorCode,
        retryDelaySeconds: ctx.unknownRetryDelaySeconds,
    });
}

// phases 只是秒表：记录"什么时候到了哪一段"，任何一步都没有它自己的阈值。
// 上一轮真实事故里，下载完成到落库之间空了约 170 秒却查不出原因，
// 就是因为这段路径此前没有任何时间点可读。
// 时钟挂在 ctx 上：轮询与提交两条路径都会走到这里，多传一个参数容易漏。
async function finalizeSuccess(pool, task, call, ctx, providerResult, providerJobId) {
    const phases = ctx.phaseTimer || createNoopPhaseTimer();
    const workflow = queue.isWorkflowTask(task);
    let result;
    let normalizedResult = null;
    // 同步完成也先持久化任务号。后续验证或归档失败时仍能查询原作业，不能按生成失败退款。
    if (call.status !== ledger.CALL_STATUS.ACCEPTED) {
        if (typeof providerJobId !== 'string' || providerJobId.trim() === '') {
            await parkUnknownCall(pool, call, ctx, 'RESULT_INVALID');
            throw new TaskExecutionError('RESULT_INVALID', 'A completed submission must include a provider job id');
        }
        call = await ledger.acceptProviderCallHolding(pool, {
            callId: call.id,
            workerId: ctx.workerId,
            leaseToken: call.lease_token,
            providerJobId,
            leaseSeconds: ctx.leaseSeconds,
        });
    }
    try {
        result = resultDescriptor(providerResult, ctx.providerName, {
            allowInsecureLoopback: ctx.allowInsecureResultFetch,
        });
        if (!(providerResult?.asset && typeof providerResult.asset === 'object')) {
            normalizedResult = validateProviderResult(providerResult, {
                allowInsecureLoopback: ctx.allowInsecureResultFetch,
            });
        }
    } catch (error) {
        await deferCall(pool, call, ctx, 'RESULT_INVALID');
        throw error;
    }
    if (workflow && (!ctx.assetArchive || normalizedResult?.mediaType !== 'image')) {
        throw new TaskExecutionError('WORKFLOW_OUTPUT_IMAGE_REQUIRED', 'Provider did not return archivable image data');
    }
    // URL 形式的结果必须先在事务外抓成二进制：供应商 CDN 可能很慢，
    // 不能在持有任务行锁时等待网络。抓取失败按可重试处理，
    // 调用记录停在 accepted，重试会用同一任务号重新取结果，不会重复计费。
    let archivedBytes = normalizedResult?.bytes ?? null;
    let archivedMimeType = normalizedResult?.mimeType ?? null;
    if (!archivedBytes && normalizedResult?.resultUrl && ctx.assetArchive) {
        if (!ctx.resultFetcher) {
            throw new TaskExecutionError('RESULT_FETCH_UNAVAILABLE', 'Provider result URL cannot be downloaded');
        }
        try {
            phases.mark('fetch_start');
            const fetched = await ctx.resultFetcher.fetchResult({
                url: normalizedResult.resultUrl,
                mediaType: normalizedResult.mediaType,
                signal: ctx.signal,
                // 供试跑派发日志把这一跳归到具体任务，从而与 provider_calls.task_id 对账。
                taskId: task.id,
            });
            phases.mark('fetch_done', { bytes: fetched.bytes ? fetched.bytes.length : 0 });
            archivedBytes = fetched.bytes;
            archivedMimeType = fetched.mimeType || archivedMimeType;
        } catch (error) {
            phases.mark('fetch_failed');
            if (isAborted(ctx.signal)) throw workerAbortedError();
            const failure = new TaskExecutionError(
                'RESULT_FETCH_FAILED',
                'Provider result could not be downloaded',
                { retryable: true, retryDelaySeconds: ctx.retryDelaySeconds },
            );
            failure.cause = error;
            // 试用模式下载失败要立即停：释放调用租约但保留 accepted 与供应商任务号，
            // 既不改写成失败，也不留一条无人持有的租约。
            // 记下具体原因：只有笼统的 RESULT_FETCH_FAILED 时，事后无法区分
            // "网络抖动可以重试" 与 "内容类型不匹配、重试必然再失败"，白烧一次许可。
            // 门禁中途拒绝（下载是逐跳计数的，一次重定向就要两次额度）：这不是抓取层失败，
            // 记成笼统的 RESULT_FETCH_FAILED 会让人误以为"网络抖动、重试无用"。
            if (ctx.trialPolicy) {
                const code = isTrialRunPolicyError(error) ? 'TRIAL_DOWNLOAD_BUDGET_BLOCKED' : downloadFailureCode(error);
                await deferCall(pool, call, ctx, code).catch(() => {});
            }
            throw failure;
        }
    }
    const claim = { taskId: task.id, leaseToken: task.lease_token };
    if (isAborted(ctx.signal)) throw workerAbortedError();
    const shouldArchive = ctx.assetArchive && archivedBytes;
    if (workflow && !shouldArchive) {
        throw new TaskExecutionError('WORKFLOW_OUTPUT_IMAGE_REQUIRED', 'Provider did not return archivable image data');
    }

    phases.mark('db_checkout_start');
    const client = await pool.connect();
    phases.mark('db_checkout_done');
    let archivedStorageKey = null;
    let assetCommitStarted = false;
    try {
        await client.query('BEGIN');
        phases.mark('tx_begin');
        if (shouldArchive) {
            // 先写入本次独有的资产和对象。资产行在最终提交前不可见，这里不持有任务行锁。
            try {
                phases.mark('archive_start', { bytes: archivedBytes.length });
                const archived = await ctx.assetArchive.archive({
                    client,
                    ownerId: task.owner_id,
                    mediaType: normalizedResult.mediaType,
                    mimeType: archivedMimeType,
                    bytes: archivedBytes,
                    metadata: { source: 'provider', provider: ctx.providerName, taskId: task.id },
                    // 保留期在归档这一刻定下：assets.expires_at。不给就永久保留（测试用 null）。
                    expiresAt: ctx.assetRetentionMs === null
                        ? null
                        : new Date(Date.now() + ctx.assetRetentionMs),
                });
                archivedStorageKey = archived.storageKey;
                phases.mark('archive_done');
                result = {
                    kind: 'asset',
                    mediaType: archived.mediaType,
                    sizeBytes: archived.sizeBytes,
                    assetId: archived.assetId,
                    resultUrl: archived.resultUrl,
                    archive: archived.archive,
                    provider: ctx.providerName,
                };
            } catch (error) {
                const failure = new TaskExecutionError('ASSET_ARCHIVE_FAILED', 'Provider result could not be archived');
                failure.cause = error;
                throw failure;
            }
        }
        if (isAborted(ctx.signal)) throw workerAbortedError();
        phases.mark('row_lock_start');
        await queue.lockClaimedTask(client, claim);
        phases.mark('row_lock_done');
        if (isAborted(ctx.signal)) throw workerAbortedError();
        // 两边租约都按锁后的真实时钟复核，不能沿用事务 BEGIN 时的 now()。
        const ownedCall = await client.query(
            `WITH held AS MATERIALIZED (
                 SELECT lease_expires_at FROM provider_calls
                 WHERE id = $1::uuid AND worker_id = $2 AND lease_token = $3::uuid
                 FOR UPDATE
             )
             SELECT 1 FROM held WHERE lease_expires_at > clock_timestamp()`,
            [call.id, ctx.workerId, call.lease_token],
        );
        if (ownedCall.rowCount !== 1) throw new TaskQueueError('LEASE_LOST', 'Provider call lease is no longer valid');
        if (isAborted(ctx.signal)) throw workerAbortedError();
        // 调用成功与用户可读取的结果同事务写入，本地取消不能丢弃任一项。
        await ledger.markProviderCallSucceeded(client, {
            callId: call.id,
            workerId: ctx.workerId,
            leaseToken: call.lease_token,
        });
        const completion = { ...claim, result };
        let updated;
        if (workflow) {
            try {
                updated = await queue.completeWorkflowTask(client, completion);
            } catch (error) {
                if (error instanceof TaskQueueError && error.code === 'LEASE_LOST') throw error;
                // Keep the accepted job recoverable; any retry queries that job rather than resubmitting it.
                throw new TaskExecutionError('WORKFLOW_OUTPUT_ATTACH_FAILED', 'Workflow output could not be committed', {
                    retryable: true, retryDelaySeconds: ctx.retryDelaySeconds, cause: error,
                });
            }
            if (isAborted(ctx.signal)) throw workerAbortedError();
        } else {
            updated = await queue.completeTask(client, completion);
        }
        phases.mark('commit_start');
        assetCommitStarted = Boolean(archivedStorageKey);
        await client.query('COMMIT');
        phases.mark('commit_done');
        return {
            finalized: true,
            status: queue.TASK_STATUS.SUCCEEDED,
            taskId: task.id,
            providerCallId: call.id,
            result: updated.result,
        };
    } catch (error) {
        await client.query('ROLLBACK').catch(() => {});
        throw error;
    } finally {
        client.release();
        // COMMIT 送出后若连接中断，提交结果可能未知，保留对象以免删掉已提交的资产。
        if (archivedStorageKey && !assetCommitStarted) {
            await ctx.assetArchive.discard?.({ storageKey: archivedStorageKey });
        }
    }
}

async function pollProviderCall(pool, task, initialCall, ctx) {
    let call = initialCall;
    for (let attempt = 0; attempt < ctx.poll.maxAttempts; attempt += 1) {
        if (isAborted(ctx.signal)) {
            throw new TaskExecutionError('WORKER_ABORTED', 'Worker aborted while polling the provider');
        }
        call = await ledger.heartbeatProviderCall(pool, {
            callId: call.id,
            workerId: ctx.workerId,
            leaseToken: call.lease_token,
            leaseSeconds: ctx.leaseSeconds,
        });
        // 已受理调用必须继续查询原任务；本地取消请求不能替上游宣告失败。
        let status;
        try {
            status = await ctx.provider.query(
                { providerJobId: call.provider_job_id, taskId: task.id },
                { signal: ctx.signal },
            );
        } catch (error) {
            return handleQueryFailure(pool, task, call, ctx, error);
        }

        const state = status && typeof status === 'object' ? status.state : null;
        if (state === 'succeeded') {
            return finalizeSuccess(pool, task, call, ctx, status.result);
        }
        if (state === 'cancelled') {
            await settleCallFailure(pool, call, ctx, 'PROVIDER_CANCELLED', 'cancelled');
            throw new TaskExecutionError('PROVIDER_CANCELLED', 'Provider job was cancelled');
        }
        if (state === 'failed' || state === 'expired') {
            const code = state === 'failed' ? 'PROVIDER_JOB_FAILED' : 'PROVIDER_JOB_EXPIRED';
            await settleCallFailure(pool, call, ctx, code);
            throw new TaskExecutionError(code, `Provider job ended in state ${state}`);
        }
        if (state !== 'queued' && state !== 'running') {
            await deferCall(pool, call, ctx, 'PROVIDER_PROTOCOL_VIOLATION');
            throw new TaskExecutionError('PROVIDER_PROTOCOL_VIOLATION', 'Provider returned an unsupported job state');
        }
        await ctx.sleep(pollDelay(status.pollAfterMs, ctx.poll, attempt));
    }

    const phases = ctx.phaseTimer || createNoopPhaseTimer();
    // 窗口耗尽 ≠ 上游失败：作业仍在供应商侧，任务号是唯一能取回已付费结果的线索，
    // 必须出现在本机日志里。没有它，"再查一次原作业"就只能靠猜或重新提交（二次计费）。
    phases.mark('poll_window_exhausted', {
        provider_job_id: call.provider_job_id || '-',
        attempts: ctx.poll.maxAttempts,
    });
    await deferCall(pool, call, ctx, 'PROVIDER_POLL_TIMEOUT');
    throw new TaskExecutionError(
        'PROVIDER_POLL_TIMEOUT',
        'Provider job was accepted but did not finish within the local polling window; it may still be running upstream',
        { retryable: true, retryDelaySeconds: ctx.retryDelaySeconds },
    );
}

async function deferCall(pool, call, ctx, errorCode) {
    await ledger.deferProviderCall(pool, {
        callId: call.id,
        workerId: ctx.workerId,
        leaseToken: call.lease_token,
        errorCode,
        retryDelaySeconds: ctx.retryDelaySeconds,
    });
}

// 下载失败的具体原因来自结果抓取层自己的错误码（RESULT_FETCH_*）。
// 只接受这个前缀：Node 传输层错误码（ENOTFOUND/ECONNRESET 之类）不进数据库，
// 一律折算成通用的 RESULT_FETCH_FAILED，避免把底层细节写成对外契约。
function downloadFailureCode(error) {
    const code = error && typeof error.code === 'string' ? error.code : '';
    return /^RESULT_FETCH_[A-Z0-9_]{1,48}$/.test(code) ? code : 'RESULT_FETCH_FAILED';
}

// 本地门禁的"没发出去/中途撤销"错误码：它们只说明本地没把请求走完，
// 不构成"上游调用失败"的判断依据。
const LOCAL_GATE_PATTERN = /^PROVIDER_GATE_(?:REVOKED|CLOSED|DRAINING|ABORTED)$/;

async function handleQueryFailure(pool, task, call, ctx, error) {
    // 门禁在派发前就拒绝了查询：调用已受理，不能把记录改写成失败，
    // 只释放调用租约并保留 provider_job_id，供人工对账。
    if (ctx.trialPolicy && isTrialRunPolicyError(error)) {
        await deferCall(pool, call, ctx, error.code).catch(() => {});
        throw new TaskExecutionError(error.code, error.message || 'Trial run stopped before query dispatch', { cause: error });
    }
    // 查询是幂等 GET，且手上已有供应商任务号：此时被本地门禁中止（例如宿主要停），
    // 上游作业仍然存在，唯一诚实的记录是"已受理但本次没取到"。
    // 写成 failed 会让已付费的结果失去唯一的取回线索——那是把本地动作谎报成上游结论。
    if (call.provider_job_id && LOCAL_GATE_PATTERN.test(error && error.code)) {
        await deferCall(pool, call, ctx, error.code).catch(() => {});
        throw new TaskExecutionError(error.code, 'Provider gate aborted the query before results were fetched', {
            retryable: true,
            retryDelaySeconds: ctx.retryDelaySeconds,
            cause: error,
        });
    }
    const decision = mapProviderError(error, { phase: 'query', retryDelaySeconds: ctx.retryDelaySeconds });
    // 查询异常只说明本次本地观察失败。即使被分类为不可重试，也没有收到上游终态事实。
    // 保留 accepted 与原任务号；任务可按本地预算进入 failed，但账务仍冻结并可走恢复/对账。
    await deferCall(pool, call, ctx, decision.errorCode);
    throw new TaskExecutionError(decision.errorCode, 'Provider query did not establish a terminal upstream state', {
        retryable: decision.retryable,
        retryDelaySeconds: decision.retryable ? ctx.retryDelaySeconds : 0,
        cause: error,
    });
}

const DEFINITIVE_SUBMISSION_REJECTIONS = new Set([
    'INVALID_REQUEST', 'AUTH_CONFIGURATION', 'FORBIDDEN', 'RATE_LIMITED',
]);

async function handleSubmissionFailure(pool, call, ctx, error, newCall) {
    if (isProviderInvocationNotStarted(error)) {
        const code = /^PROVIDER_GATE_(?:REVOKED|CLOSED|DRAINING|ABORTED)$/.test(error.code) ? error.code : 'PROVIDER_GATE_CLOSED';
        // 新建 intent 本轮明确未进入适配器，可记为未派发；历史 intent 本轮未发送不能证明历史未发送。
        if (!newCall) {
            await parkUnknownCall(pool, call, ctx, code);
            throw new TaskExecutionError(code, 'Historical provider submission remains unknown', {
                retryable: true,
                retryDelaySeconds: ctx.unknownRetryDelaySeconds,
            });
        }
        await settleCallFailure(pool, call, ctx, 'PROVIDER_SUBMIT_NOT_DISPATCHED');
        throw new TaskExecutionError(code, 'Provider submission was rejected before dispatch');
    }
    const decision = mapProviderError(error, { phase: 'submit', retryDelaySeconds: ctx.retryDelaySeconds });
    if (decision.action === 'unknown_submission'
        || !newCall
        || isAborted(ctx.signal)
        || !DEFINITIVE_SUBMISSION_REJECTIONS.has(decision.errorCode)) {
        await parkUnknownCall(pool, call, ctx, decision.errorCode);
        throw new TaskExecutionError(decision.errorCode, 'Provider submission result is unknown', {
            retryable: true,
            retryDelaySeconds: ctx.unknownRetryDelaySeconds,
            cause: error,
        });
    }
    await settleCallFailure(pool, call, ctx, `PROVIDER_SUBMIT_REJECTED_${decision.errorCode}`);
    throw new TaskExecutionError(decision.errorCode, 'Provider definitively rejected the submission', {
        retryable: decision.retryable,
        retryDelaySeconds: decision.retryable ? ctx.retryDelaySeconds : 0,
        cause: error,
    });
}

async function handleSubmissionResult(pool, task, call, ctx, submitted) {
    if (!submitted || typeof submitted !== 'object' || typeof submitted.kind !== 'string') {
        await parkUnknownCall(pool, call, ctx, 'PROVIDER_PROTOCOL_VIOLATION');
        throw new TaskExecutionError('PROVIDER_PROTOCOL_VIOLATION', 'Provider submission result is unknown');
    }
    switch (submitted.kind) {
        case 'completed':
            return finalizeSuccess(pool, task, call, ctx, submitted.result, submitted.providerJobId);
        case 'accepted': {
            if (typeof submitted.providerJobId !== 'string' || submitted.providerJobId.trim() === '') {
                await parkUnknownCall(pool, call, ctx, 'PROVIDER_PROTOCOL_VIOLATION');
                throw new TaskExecutionError('PROVIDER_PROTOCOL_VIOLATION', 'Provider acceptance omitted its job id');
            }
            const accepted = await ledger.acceptProviderCallHolding(pool, {
                callId: call.id,
                workerId: ctx.workerId,
                leaseToken: call.lease_token,
                providerJobId: submitted.providerJobId,
                leaseSeconds: ctx.leaseSeconds,
            });
            // 记下上游任务号：这是"已受理"的唯一凭证。窗口耗尽、宿主被杀、进程崩溃之后，
            // 只有它能让人用同一作业续查，而不是重新提交（指南：重提交会二次计费）。
            const acceptPhases = ctx.phaseTimer || createNoopPhaseTimer();
            acceptPhases.mark('submit_accepted', { provider_job_id: accepted.provider_job_id || submitted.providerJobId || '-' });
            return pollProviderCall(pool, task, accepted, ctx);
        }
        case 'unknown':
            await parkUnknownCall(pool, call, ctx, 'PROVIDER_SUBMISSION_UNKNOWN');
            throw new TaskExecutionError('PROVIDER_SUBMISSION_UNKNOWN', 'Provider submission result is unknown', {
                retryable: true,
                retryDelaySeconds: ctx.unknownRetryDelaySeconds,
            });
        default:
            await parkUnknownCall(pool, call, ctx, 'PROVIDER_PROTOCOL_VIOLATION');
            throw new TaskExecutionError('PROVIDER_PROTOCOL_VIOLATION', 'Provider submission result is unknown');
    }
}

/**
 * 读取图生图任务的参考图字节。
 *
 * 归属不来自 payload：`loadTaskInputAsset` 用「任务 → 引用行 → 同 owner 素材」三跳反查，
 * payload 里的 `imageAssetId` 只用于提交期建引用，执行期一个字段都不信。
 *
 * 三种失败语义必须区分，否则会把不同的病压成同一个码：
 *   - 没有对象存储 / 引用行不在 / 对象不存在 → 终态失败（重试一万次也不会变出来）；
 *   - 存储读抛出（磁盘抖动、权限）→ 可重试，别把临时故障记成任务失败；
 *   - 字节超限 → 终态失败，且此时请求还没发出去，不消耗上游额度。
 */
async function loadSourceImage(pool, task, ctx) {
    if (!ctx.objectStore || typeof ctx.objectStore.getObject !== 'function') {
        throw new TaskExecutionError('INPUT_ASSET_UNAVAILABLE', 'No object store is configured to read the reference image');
    }
    if (typeof task.owner_id !== 'string' || task.owner_id === '') {
        throw new TaskExecutionError('INPUT_ASSET_UNAVAILABLE', 'Task owner is missing; reference image cannot be resolved');
    }
    const row = await loadTaskInputAsset(pool, { taskId: task.id, ownerId: task.owner_id, inputRole: 'source_image' });
    if (!row || typeof row.storage_key !== 'string' || row.storage_key === '') {
        throw new TaskExecutionError('INPUT_ASSET_UNAVAILABLE', 'Reference image is missing, released, or no longer readable');
    }
    let object;
    try {
        object = await ctx.objectStore.getObject({ key: row.storage_key });
    } catch (error) {
        throw new TaskExecutionError('INPUT_ASSET_READ_FAILED', 'Reference image could not be read from storage', {
            retryable: true,
            retryDelaySeconds: ctx.retryDelaySeconds,
            cause: error,
        });
    }
    if (!object || !Buffer.isBuffer(object.body)) {
        throw new TaskExecutionError('INPUT_ASSET_UNAVAILABLE', 'Reference image object is missing');
    }
    try {
        // 权威校验落在真实字节上：提交侧读的是 assets.size_bytes，那一列可能缺失或过期。
        assertSourceImageBytes(object.body);
    } catch (error) {
        throw new TaskExecutionError(
            error?.code === 'INPUT_ASSET_TOO_LARGE' ? 'INPUT_ASSET_TOO_LARGE' : 'INPUT_ASSET_UNREADABLE',
            'Reference image is unusable for submission',
            { cause: error },
        );
    }
    return { bytes: object.body, mimeType: row.mime_type };
}

async function runSubmission(pool, task, call, ctx, newCall = false) {
    if (isAborted(ctx.signal)) {
        throw new TaskExecutionError('WORKER_ABORTED', 'Worker aborted before submitting to the provider');
    }
    // 已有派发意图的历史调用无法证明没有发出。若用户已取消且没有上游任务号，不重发 POST。
    // 新意图已在任务行锁内通过取消检查；锁释放后不把后来的取消当成未派发证据。
    if (!newCall && await queue.isCancellationRequested(pool, { taskId: task.id, leaseToken: task.lease_token })) {
        await parkUnknownCall(pool, call, ctx, 'CANCELLED_SUBMISSION_UNCONFIRMED');
        throw new TaskExecutionError('PROVIDER_SUBMISSION_UNKNOWN', 'Cancelled task has an unresolved provider submission');
    }
    let input = task.payload;
    if (queue.isWorkflowTask(task)) {
        // The marker never crosses the adapter boundary; it remains on the persisted task.
        input = { ...input };
        delete input._workflow;
    }
    let submitted;
    try {
        submitted = await ctx.provider.submit({
            taskId: task.id,
            // 恢复时复用记录里的键，而不是按当前 attempts 重新派生：两者可能不同（恢复不新增轮次）。
            idempotencyKey: call.idempotency_key,
            taskType: task.task_type,
            input,
            // 只有图生图带参考图；其余任务连字段都不出现，避免适配器把"有没有素材"
            // 当成可推断的语义。
            ...(ctx.sourceImage ? { sourceImage: ctx.sourceImage } : {}),
        }, { signal: ctx.signal });
    } catch (error) {
        return handleSubmissionFailure(pool, call, ctx, error, newCall);
    }
    return handleSubmissionResult(pool, task, call, ctx, submitted);
}

async function continueProviderCall(pool, task, call, ctx) {
    switch (call.status) {
        case ledger.CALL_STATUS.ACCEPTED:
            return pollProviderCall(pool, task, call, ctx);
        case ledger.CALL_STATUS.SUBMITTING:
        case ledger.CALL_STATUS.UNKNOWN:
            return runSubmission(pool, task, call, ctx);
        default:
            throw new TaskExecutionError(
                'PROVIDER_CALL_STATE_INVALID',
                `Provider call cannot be resumed from status ${call.status}`,
            );
    }
}

async function execute(pool, task, options) {
    assertPool(pool);
    assertTask(task);
    const hasRoute = ['logical_model_pk', 'route_snapshot', 'route_snapshot_version', 'route_snapshot_hash']
        .some(key => task[key] != null);
    let selectedProvider = options.provider;
    if (!hasRoute && options.requireTrustedRoute === true) {
        throw new TaskExecutionError('TASK_ROUTE_REQUIRED', 'An approved route snapshot is required');
    }
    if (hasRoute) {
        if (!options.providerSelector || typeof options.providerSelector.select !== 'function') {
            throw new TaskExecutionError('TASK_ROUTE_SELECTOR_REQUIRED', 'Trusted route selector is required', { retryable: true, retryDelaySeconds: 30 });
        }
        try {
            selectedProvider = await options.providerSelector.select(task);
        } catch {
            throw new TaskExecutionError('TASK_ROUTE_REJECTED', 'Task route is not approved', { retryable: true, retryDelaySeconds: 30 });
        }
    }
    const ctx = normalizeOptions({ ...options, provider: selectedProvider });
    if (queue.isWorkflowTask(task) && !ctx.assetArchive) {
        throw new TaskExecutionError('WORKFLOW_OUTPUT_ARCHIVE_REQUIRED', 'Workflow execution requires a result archive', {
            retryable: true, retryDelaySeconds: ctx.retryDelaySeconds,
        });
    }
    // 秒表默认按整轮执行建一个；测试可注入自己的时钟，避免为了断言时序去 sleep。
    const phases = options.phaseTimer && typeof options.phaseTimer.mark === 'function'
        ? options.phaseTimer
        : createPhaseTimer({ taskId: task.id });
    // 挂在 ctx 上供 finalizeSuccess 使用（提交路径与轮询路径都会经过它）。
    ctx.phaseTimer = phases;
    // 试用门禁在任何账本写入或外部派发前先确认本轮许可仍然有效。
    if (ctx.trialPolicy) ctx.trialPolicy.assertActive();
    // 已中止（停机或租约丢失）时不登记调用：否则会留下一条无人负责的 submitting 记录。
    if (isAborted(ctx.signal)) {
        throw new TaskExecutionError('WORKER_ABORTED', 'Worker aborted before starting the provider call');
    }
    const resumable = await ledger.claimProviderCallForRecovery(pool, {
        workerId: ctx.workerId,
        leaseSeconds: ctx.leaseSeconds,
        taskId: task.id,
    });
    if (resumable) {
        // 试跑默认只允许"全新提交"：历史未知调用必须人工对账，绝不因恢复而自动重提。
        // 唯一例外是调用方在本次许可里点名了这个任务，且这次调用已受理并带着供应商任务号
        // （见 trialRunPolicy.allowsAcceptedResume）——那种情形只是重取已付费的结果，
        // 不会产生第二次提交。submitting / unknown 永远走不通这条窄路。
        if (ctx.trialPolicy) {
            const resumableByPermit = typeof ctx.trialPolicy.allowsAcceptedResume === 'function'
                && ctx.trialPolicy.allowsAcceptedResume({ taskId: task.id, call: resumable });
            if (!resumableByPermit) {
                // 这个码说明的是"历史上有一条未终结的调用"，不是本次失败的根因：
                // 任务多半是上一轮执行被放弃、租约过期后被重新领取。保留任务已有的 last_error，
                // 否则真正的原因（放弃/心跳丢失/执行超时）会被这一行永久覆盖。
                throw new TaskExecutionError(
                    TRIAL_RUN_CODES.HISTORICAL_CALL_FORBIDDEN,
                    'A trial run never resumes or resubmits a historical provider call',
                    { preservePreviousError: true },
                );
            }
        }
        if (resumable.provider_name !== ctx.providerName) {
            // 不终结或重提历史未知调用；等待正确的可信 Provider 恢复处理。
            throw new TaskExecutionError('PROVIDER_ROUTE_MISMATCH', 'Historical provider does not match selected route', {
                retryable: true, retryDelaySeconds: ctx.retryDelaySeconds,
            });
        }
        if (resumable.status === ledger.CALL_STATUS.ACCEPTED) {
            return continueProviderCall(pool, task, resumable, ctx);
        }
        if (await queue.isCancellationRequested(pool, { taskId: task.id, leaseToken: task.lease_token })) {
            await parkUnknownCall(pool, resumable, ctx, 'CANCELLED_SUBMISSION_UNCONFIRMED');
            throw new TaskExecutionError('PROVIDER_SUBMISSION_UNKNOWN', 'Cancelled task has an unresolved provider submission', {
                retryable: true, retryDelaySeconds: ctx.unknownRetryDelaySeconds,
            });
        }
        if (task.task_type === 'image.edit') ctx.sourceImage = await loadSourceImage(pool, task, ctx);
        return continueProviderCall(pool, task, resumable, ctx);
    }

    // 没有可领取的调用，但仍存在未终结的调用（例如调用租约被上一个 Worker 持有）：
    // 此时新建提交会造成重复调用，只能退避后重试，等待该租约过期。
    const active = await ledger.findActiveProviderCall(pool, { taskId: task.id });
    if (active) {
        throw new TaskExecutionError('PROVIDER_CALL_IN_FLIGHT', 'Another worker still holds an unfinished provider call', {
            retryable: true,
            retryDelaySeconds: ctx.retryDelaySeconds,
        });
    }

    // 参考图只用于 POST，恢复已受理作业时无需读取已经释放的输入引用。
    if (task.task_type === 'image.edit') ctx.sourceImage = await loadSourceImage(pool, task, ctx);
    let call;
    try {
        call = await recordDispatchIntent(pool, task, ctx);
    } catch (error) {
        if (error instanceof ledger.ProviderCallLedgerError && error.code === 'ATTEMPT_EXISTS') {
            // 本轮次已有记录但不是可恢复状态：交给下一轮领取，避免在同一轮里覆盖历史。
            throw new TaskExecutionError('PROVIDER_ATTEMPT_CONFLICT', error.message, {
                retryable: true,
                retryDelaySeconds: ctx.retryDelaySeconds,
            });
        }
        throw error;
    }
    return runSubmission(pool, task, call, ctx, true);
}

// 试用模式的失败语义：异常即停，任何失败都不得回到队列等待自动重试。
// 调用记录本身已由各失败分支处理（未知保持 unknown、已受理保持 accepted），这里只改任务侧的收尾方式。
function applyTrialStop(error, options) {
    const policy = options && options.trialPolicy;
    if (!policy) return error;
    if (error instanceof TaskQueueError && error.code === 'LEASE_LOST') return error;
    if (error && error.cancelled === true) return error;
    if (error instanceof TaskExecutionError && error.taskFailure.terminal === true) return error;

    const code = error instanceof TaskExecutionError
        ? error.taskFailure.errorMessage
        : (typeof error?.code === 'string' && ERROR_CODE_PATTERN.test(error.code) ? error.code : TRIAL_RUN_CODES.STOPPED);
    const stopped = new TaskExecutionError(code, error?.message || 'Trial run stopped', { retryable: false });
    stopped.cause = error?.cause || error;
    if (code === 'PROVIDER_SUBMISSION_UNKNOWN' || error?.outcomeUnknown === true) stopped.outcomeUnknown = true;
    return stopped;
}

async function executeTask(pool, task, options = {}) {
    try {
        return await execute(pool, task, options);
    } catch (error) {
        throw applyTrialStop(translateLeaseLoss(error), options);
    }
}

// 供 Worker 直接使用的处理器工厂：绑定连接池与 Provider，运行期不再接受外部注入。
function createTaskProcessor({ pool, provider, workerId, ...options } = {}) {
    if (!pool) throw new TypeError('pool is required');
    if (!options.assetArchive && !options.objectStore && process.env.PAINTTRACK_ASSET_STORAGE_ROOT) {
        const { createFileObjectStore } = require('../storage/fileObjectStore');
        options.objectStore = createFileObjectStore({ rootDirectory: process.env.PAINTTRACK_ASSET_STORAGE_ROOT });
    }
    // 归档器在 normalizeOptions 里用 options.pool 构造；pool 已在参数里解构出来，
    // 若不显式回填，配置了对象存储后每次执行都会在归档阶段抛 "pool is required"。
    const executionOptions = { ...options, pool };
    return async function processTask(task, context = {}) {
        return executeTask(pool, task, {
            ...executionOptions,
            provider,
            workerId,
            signal: context.signal,
        });
    };
}

// 试用专用入口：没有当次许可时连处理器都不构造，天然不会发起任何外部请求。
function createTrialTaskProcessor({ trialPolicy, ...options } = {}) {
    if (!trialPolicy) {
        throw new TrialRunPolicyError(
            TRIAL_RUN_CODES.PERMIT_REQUIRED,
            'An explicit per-run trial approval is required before creating a trial processor',
        );
    }
    if (typeof trialPolicy.assertActive !== 'function' || typeof trialPolicy.wrapProvider !== 'function') {
        throw new TypeError('trialPolicy must be created by createTrialRunPolicy');
    }
    trialPolicy.assertActive();
    return createTaskProcessor({ ...options, trialPolicy });
}

module.exports = {
    ARCHIVE_STATE,
    DEFAULT_POLL,
    TaskExecutionError,
    createTaskProcessor,
    createTrialTaskProcessor,
    executeTask,
    loadSourceImage,
    providerIdempotencyKey,
    resultDescriptor,
};
