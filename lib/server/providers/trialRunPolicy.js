'use strict';

// #170 本机真实 Provider 试跑的运行门禁。
//
// 这层只服务"逐次授权、异常即停"的试跑，不改变日常 Worker 行为：
// - 没有显式的当次提交许可，策略对象根本无法创建；
// - 每次 submit/query/download 先核销当次批准的次数，再决定是否真的派发；
// - 任一次调用失败或返回"结果不明"都会把整轮锁死，剩余次数作废，不再派发任何请求；
// - 结果不明只锁门禁，不把历史调用记录改写成明确失败，交由人工对账。
//
// 这里不读取凭据、不访问网络，也不判断任务状态；任务侧如何收尾由执行器决定。

const { ProviderError } = require('./mockProvider');

const TRIAL_RUN_CODES = Object.freeze({
    PERMIT_REQUIRED: 'TRIAL_PERMIT_REQUIRED',
    STOPPED: 'TRIAL_RUN_STOPPED',
    QUOTA_EXHAUSTED: 'TRIAL_QUOTA_EXHAUSTED',
    HISTORICAL_CALL_FORBIDDEN: 'TRIAL_HISTORICAL_CALL_FORBIDDEN',
    LEDGER_UNAVAILABLE: 'TRIAL_DISPATCH_LOG_UNAVAILABLE',
});

const TRIAL_OPERATIONS = Object.freeze(['submit', 'query', 'download']);

class TrialRunPolicyError extends ProviderError {
    constructor(code, message, details = {}) {
        super(code, message, {
            retryable: false,
            submissionUnknown: false,
            publicMessage: message,
            ...details,
        });
        this.name = 'TrialRunPolicyError';
        this.operation = details.operation ?? null;
    }
}

function isTrialRunPolicyError(error) {
    return error instanceof TrialRunPolicyError;
}

function assertNonNegativeInteger(value, name) {
    if (!Number.isInteger(value) || value < 0) {
        throw new TypeError(`${name} must be a non-negative integer`);
    }
}

function errorCodeOf(error) {
    if (error && typeof error === 'object' && typeof error.code === 'string' && error.code.trim() !== '') {
        return error.code.trim().slice(0, 64);
    }
    return 'PROVIDER_UNKNOWN';
}

// approvedSubmissions 必须由调用方按"这一次"的许可显式给出；缺省或 0 直接拒绝，
// 避免试用宿主在没拿到许可时悄悄按默认值发请求。计数发生于每个 HTTP 请求真正派发前。
//
// dispatchLog 为可选持久层：给了就必须写成功才派发（写不进去 = 不请求），
// 不给则退回纯内存计数，仅用于离线测试。

function createTrialRunPolicy({
    permitId,
    approvedSubmissions,
    approvedQueries = 0,
    approvedDownloads = 0,
    dispatchLog = null,
    resumeTaskId = null,
} = {}) {
    if (typeof permitId !== 'string' || permitId.trim() === '' || permitId.length > 128) {
        throw new TrialRunPolicyError(TRIAL_RUN_CODES.PERMIT_REQUIRED, 'A per-run trial permit id is required');
    }
    // 续接许可只对"点名的那一个任务"生效：不给具体任务号就等于没开这个口子。
    if (resumeTaskId !== null && (typeof resumeTaskId !== 'string' || resumeTaskId.trim() === '')) {
        throw new TypeError('resumeTaskId must be a non-empty task id when provided');
    }
    const normalizedResumeTaskId = resumeTaskId === null ? null : resumeTaskId.trim();

    // 提交额度：普通试跑必须显式给正数（缺省或 0 一律拒绝，避免没拿到许可就按默认值发请求）。
    // 点名恢复是唯一例外——它按设计不会产生新提交，0 才是如实的许可形状；
    // 这类许可仍要求给出任务号，等于把"当次意图"落在具体目标上，没有变得更容易误触发。
    if (normalizedResumeTaskId === null) {
        if (!Number.isInteger(approvedSubmissions) || approvedSubmissions <= 0) {
            throw new TrialRunPolicyError(
                TRIAL_RUN_CODES.PERMIT_REQUIRED,
                'An explicit positive submission approval is required for each trial run',
            );
        }
    } else {
        assertNonNegativeInteger(approvedSubmissions, 'approvedSubmissions');
    }
    assertNonNegativeInteger(approvedQueries, 'approvedQueries');
    assertNonNegativeInteger(approvedDownloads, 'approvedDownloads');
    if (dispatchLog !== null && typeof dispatchLog?.record !== 'function') {
        throw new TypeError('dispatchLog must expose record()');
    }

    const normalizedPermitId = permitId.trim();
    const limits = Object.freeze({
        submit: approvedSubmissions,
        query: approvedQueries,
        download: approvedDownloads,
    });
    const used = { submit: 0, query: 0, download: 0 };
    let stop = null;

    function snapshot() {
        return Object.freeze({
            permitId: normalizedPermitId,
            limits,
            used: Object.freeze({ ...used }),
            stopped: stop ? Object.freeze({ ...stop }) : null,
        });
    }

    function stoppedError() {
        return new TrialRunPolicyError(
            TRIAL_RUN_CODES.STOPPED,
            `Trial run stopped after ${stop.code}`,
            { operation: stop.operation },
        );
    }

    function assertActive() {
        if (stop) throw stoppedError();
    }

    // 首次异常即锁死整轮：后续调用即使还有剩余配额也不会派发。
    function recordStop(code, { operation = null, outcomeUnknown = false } = {}) {
        if (!stop) stop = { code, operation, outcomeUnknown };
        return snapshot();
    }

    function authorize(operation) {
        if (!TRIAL_OPERATIONS.includes(operation)) {
            throw new TypeError(`Unsupported trial operation: ${operation}`);
        }
        assertActive();
        if (used[operation] >= limits[operation]) {
            recordStop(TRIAL_RUN_CODES.QUOTA_EXHAUSTED, { operation });
            throw new TrialRunPolicyError(
                TRIAL_RUN_CODES.QUOTA_EXHAUSTED,
                `Trial run has no approved ${operation} calls left`,
                { operation },
            );
        }
        used[operation] += 1;
        return used[operation];
    }

    // 派发前记账：内存核销先挡住"超限"，随后落库；落库失败等于审计链断了，
    // 整轮立即锁死并抛错，请求不会发出。顺序不能反——先派发再记账会留下无法对账的请求。
    // taskId 由适配器按能力契约回传（beforeRequest(taskId)），拿不到就留空：
    // 它只决定这行能否归属到具体任务，不参与配额判断，所以缺失不该阻断派发。
    async function runDispatch(operation, taskId = null) {
        const sequence = authorize(operation);
        if (!dispatchLog) return sequence;
        try {
            await dispatchLog.record({ permitId: normalizedPermitId, taskId, operation, sequence });
        } catch (error) {
            const code = error && typeof error.code === 'string' && /^[A-Z][A-Z0-9_]{0,63}$/.test(error.code)
                ? error.code
                : TRIAL_RUN_CODES.LEDGER_UNAVAILABLE;
            recordStop(code, { operation });
            throw new TrialRunPolicyError(
                code,
                `Trial dispatch log rejected ${operation} #${sequence}`,
                { operation },
            );
        }
        return sequence;
    }

    function wrapProvider(provider) {
        if (!provider || typeof provider !== 'object'
            || typeof provider.submit !== 'function' || typeof provider.query !== 'function') {
            throw new TypeError('provider with submit and query is required');
        }
        if (provider.requestDispatchHooks !== true) {
            throw new TypeError('trial provider must support per-request dispatch hooks');
        }
        return Object.freeze({
            name: provider.name,
            version: provider.version,
            capabilities: provider.capabilities,
            async submit(request, options = {}) {
                assertActive();
                try {
                    const result = await provider.submit(request, {
                        ...options,
                        beforeRequest: (taskId) => runDispatch('submit', taskId),
                    });
                    if (result && typeof result === 'object' && result.kind === 'unknown') {
                        recordStop('PROVIDER_SUBMISSION_UNKNOWN', { operation: 'submit', outcomeUnknown: true });
                    }
                    return result;
                } catch (error) {
                    if (!isTrialRunPolicyError(error)) recordStop(errorCodeOf(error), {
                        operation: 'submit',
                        outcomeUnknown: Boolean(error && error.submissionUnknown),
                    });
                    throw error;
                }
            },
            async query(request, options = {}) {
                assertActive();
                try {
                    return await provider.query(request, {
                        ...options,
                        beforeRequest: (taskId) => runDispatch('query', taskId),
                    });
                } catch (error) {
                    if (!isTrialRunPolicyError(error)) recordStop(errorCodeOf(error), { operation: 'query' });
                    throw error;
                }
            },
        });
    }

    // 结果下载是独立的外部请求，必须单独核销次数；失败同样锁死整轮。
    function wrapResultFetcher(fetcher) {
        if (!fetcher || typeof fetcher.fetchResult !== 'function' || fetcher.requestDispatchHooks !== true) {
            throw new TypeError('trial result fetcher must support per-request dispatch hooks');
        }
        return Object.freeze({
            async fetchResult(args = {}) {
                assertActive();
                try {
                    return await fetcher.fetchResult({
                        ...args,
                        beforeRequest: (taskId) => runDispatch('download', taskId),
                    });
                } catch (error) {
                    if (!isTrialRunPolicyError(error)) recordStop(errorCodeOf(error), { operation: 'download' });
                    throw error;
                }
            },
        });
    }

    // 允许续接的唯一情形：调用方在构造策略时点名了一个任务，且该任务下这次调用
    // 已是"已受理 + 有供应商任务号"。满足它才算"重取结果"，不会产生第二次提交；
    // submitting / unknown 永远走不通这里——结果是否已在上游成立都不确定，续接等于赌。
    function allowsAcceptedResume({ taskId, call } = {}) {
        if (normalizedResumeTaskId === null) return false;
        if (typeof taskId !== 'string' || taskId.trim() !== normalizedResumeTaskId) return false;
        if (!call || call.status !== 'accepted') return false;
        return typeof call.provider_job_id === 'string' && call.provider_job_id.trim() !== '';
    }

    return Object.freeze({
        permitId: permitId.trim(),
        resumeTaskId: normalizedResumeTaskId,
        assertActive,
        authorize,
        recordStop,
        snapshot,
        wrapProvider,
        wrapResultFetcher,
        allowsAcceptedResume,
    });
}

// 试跑计数只活在进程内存里：进程一退出，"这次到底用了几次查询"就只剩估算。
// 这里把快照压成一行固定前缀的文本，供 Worker 在启动与退出时打到本地终端。
// 只包含许可编号、批准上限、已用次数和停止原因——凭据、端点与请求内容一律不进这行。
const TRIAL_POLICY_SNAPSHOT_PREFIX = 'TRIAL_POLICY_SNAPSHOT';

function trialPolicySnapshotLine(phase, policy) {
    if (typeof phase !== 'string' || phase.trim() === '') {
        throw new TypeError('snapshot phase is required');
    }
    if (!policy || typeof policy.snapshot !== 'function') {
        throw new TypeError('trial policy with snapshot() is required');
    }
    const snapshot = policy.snapshot();
    return `${TRIAL_POLICY_SNAPSHOT_PREFIX} ${JSON.stringify({
        phase: phase.trim(),
        permitId: snapshot.permitId,
        limits: snapshot.limits,
        used: snapshot.used,
        stopped: snapshot.stopped,
    })}`;
}

// 每次处理完一个任务就落一行计数：进程被强杀、终端被直接关掉、或宿主来不及跑收尾时，
// 至少还有"任务结算那一刻用了几次"的样本可查，不至于只能靠事后估算。
// 与 start/stop 两行共用同一前缀和同一份字段，读取方不必区分来源。
const TRIAL_POLICY_SETTLED_PHASE = 'task-settled';

function withPolicySnapshot(processor, writeSnapshot, { phase = TRIAL_POLICY_SETTLED_PHASE } = {}) {
    if (typeof processor !== 'function') throw new TypeError('processor is required');
    if (typeof writeSnapshot !== 'function') throw new TypeError('snapshot writer is required');
    if (typeof phase !== 'string' || phase.trim() === '') throw new TypeError('snapshot phase is required');
    return async (...args) => {
        try {
            return await processor(...args);
        } finally {
            // 计数行是诊断，不是任务的一部分：终端已关闭之类的写入失败不得改写任务结果。
            try { writeSnapshot(phase); } catch { /* 诊断写入失败不影响任务 */ }
        }
    };
}

module.exports = {
    TRIAL_OPERATIONS,
    TRIAL_POLICY_SETTLED_PHASE,
    TRIAL_POLICY_SNAPSHOT_PREFIX,
    TRIAL_RUN_CODES,
    TrialRunPolicyError,
    createTrialRunPolicy,
    isTrialRunPolicyError,
    trialPolicySnapshotLine,
    withPolicySnapshot,
};
