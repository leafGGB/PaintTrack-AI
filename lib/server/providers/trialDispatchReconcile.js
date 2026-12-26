'use strict';

// #170 派发日志与调用记录的交叉对账（纯函数，不碰数据库、不发请求）。
//
// 解决的问题：日志回答"这一轮到底发了几次 HTTP"，provider_calls 回答"每个任务的上游调用是什么结局"。
// 两者分开看都自洽，但对不上时才是真问题——所以需要一个确定的判定，而不是人工扫表。
//
// 判定分级刻意保守：
// - error   只有一种：序号断号。因为派发逻辑保证"先核销、再记账、失败即停机"，
//           同一 permit+operation 的 sequence 必然连续 1..N；断号只可能来自行被删除或外部改写。
// - warning 是"对不上但可能事出有因"：例如日志上线前的历史任务只有调用记录。
// - info    是对账精度提示，不是错误。
//
// 不做的判断（避免假精确）：
// - 不判断"是否超发"：许可次数不落库，只有进程内存快照；
// - 不把 submit 一次即终态当成异常：执行器对 kind='completed' 直接收尾，零查询是合法路径；
// - 不按时间窗把 NULL task_id 的行硬塞给某个任务。

const SEVERITIES = Object.freeze({ ERROR: 'error', WARNING: 'warning', INFO: 'info' });

const FINDING_CODES = Object.freeze({
    SEQUENCE_GAP: 'SEQUENCE_GAP',
    ORPHAN_DISPATCH: 'ORPHAN_DISPATCH',
    MISSING_DISPATCH: 'MISSING_DISPATCH',
    ACCEPTED_ZERO_QUERY: 'ACCEPTED_ZERO_QUERY',
    UNATTRIBUTED_DISPATCH: 'UNATTRIBUTED',
});

const OPERATIONS = Object.freeze(['submit', 'query', 'download']);

function countByOperation(rows) {
    const counts = { submit: 0, query: 0, download: 0 };
    for (const row of rows) {
        if (OPERATIONS.includes(row.operation)) counts[row.operation] += 1;
    }
    return counts;
}

// 同一 permit+operation 的序号必须是 1..N 的连续集合；缺任何一个都说明这行不在原处了。
function findSequenceGaps(rows) {
    const groups = new Map();
    for (const row of rows) {
        if (!Number.isInteger(row.sequence)) continue;
        const key = `${row.permitId}\u0000${row.operation}`;
        if (!groups.has(key)) groups.set(key, []);
        groups.get(key).push(row.sequence);
    }
    const gaps = [];
    for (const [key, sequences] of groups) {
        const [permitId, operation] = key.split('\u0000');
        const sorted = [...sequences].sort((a, b) => a - b);
        const max = sorted[sorted.length - 1];
        const seen = new Set(sorted);
        const missing = [];
        for (let n = 1; n <= max; n += 1) if (!seen.has(n)) missing.push(n);
        if (missing.length > 0) gaps.push({ permitId, operation, missing, expectedMax: max });
    }
    return gaps;
}

function reconcileDispatchLog({ dispatchRows = [], providerCalls = [], sequenceScope = 'permit' } = {}) {
    if (!Array.isArray(dispatchRows) || !Array.isArray(providerCalls)) {
        throw new TypeError('dispatchRows and providerCalls must be arrays');
    }
    if (!['permit', 'task'].includes(sequenceScope)) throw new TypeError('sequenceScope must be permit or task');

    const findings = [];
    const attributed = [];
    const unattributed = [];
    for (const row of dispatchRows) {
        (row.taskId ? attributed : unattributed).push(row);
    }

    // 1) 序号完整性：只有完整 permit 视图才能断言从 1 起无缺号。
    // task 视图是全局 permit 序列的子集，起始序号可能大于 1 或夹有其他任务，不能据此报错。
    const sequenceGaps = sequenceScope === 'permit' ? findSequenceGaps(dispatchRows) : [];
    for (const gap of sequenceGaps) {
        findings.push({
            code: FINDING_CODES.SEQUENCE_GAP,
            severity: SEVERITIES.ERROR,
            permitId: gap.permitId,
            operation: gap.operation,
            // missing/expectedMax 同时给机读字段：只写在 detail 文本里，消费方还得再解析一遍。
            missing: gap.missing,
            expectedMax: gap.expectedMax,
            detail: `${gap.operation} 序号缺 ${gap.missing.join(',')}（最大 ${gap.expectedMax}）`,
        });
    }

    // 2) 不可归属行：不是错误，但会让逐任务对账失真，必须显式报出。
    if (unattributed.length > 0) {
        findings.push({
            code: FINDING_CODES.UNATTRIBUTED_DISPATCH,
            severity: SEVERITIES.INFO,
            detail: `${unattributed.length} 行派发缺少 task_id，只能做 permit 级计数`,
        });
    }

    // 3) 逐任务对照。
    const taskIds = new Set([
        ...attributed.map((row) => row.taskId),
        ...providerCalls.map((call) => call.taskId),
    ]);
    const tasks = [];
    for (const taskId of [...taskIds].sort()) {
        const rows = attributed.filter((row) => row.taskId === taskId);
        const calls = providerCalls.filter((call) => call.taskId === taskId);
        const dispatches = countByOperation(rows);
        const taskFindings = [];

        if (rows.length === 0) {
            findings.push({
                code: FINDING_CODES.MISSING_DISPATCH,
                severity: SEVERITIES.WARNING,
                taskId,
                detail: `有 ${calls.length} 条调用记录但零派发记录，无法用日志核对实际请求次数`,
            });
            taskFindings.push(FINDING_CODES.MISSING_DISPATCH);
        }
        if (calls.length === 0) {
            findings.push({
                code: FINDING_CODES.ORPHAN_DISPATCH,
                severity: SEVERITIES.WARNING,
                taskId,
                detail: `有 ${rows.length} 行派发但无对应调用记录，派发去向不明`,
            });
            taskFindings.push(FINDING_CODES.ORPHAN_DISPATCH);
        }
        // accepted 表示上游已受理但未取到终态；此时零查询只可能是查询前就停机，
        // 属于可解释情况，因此只提示不判错。
        if (calls.some((call) => call.status === 'accepted') && dispatches.query === 0) {
            findings.push({
                code: FINDING_CODES.ACCEPTED_ZERO_QUERY,
                severity: SEVERITIES.INFO,
                taskId,
                detail: '调用停在 accepted 且零查询：可能查询前就停机，需结合任务时间线人工判断',
            });
            taskFindings.push(FINDING_CODES.ACCEPTED_ZERO_QUERY);
        }

        tasks.push({
            taskId,
            dispatches,
            dispatchTotal: rows.length,
            calls: calls.map((call) => ({
                attemptNo: call.attemptNo,
                status: call.status,
                providerJobId: call.providerJobId ?? null,
                recoveryAttempts: call.recoveryAttempts ?? 0,
            })),
            findings: taskFindings,
        });
    }

    const totals = countByOperation(dispatchRows);
    const hasError = findings.some((f) => f.severity === SEVERITIES.ERROR);
    const hasWarning = findings.some((f) => f.severity === SEVERITIES.WARNING);

    return Object.freeze({
        totals: Object.freeze({ ...totals, dispatches: dispatchRows.length, unattributed: unattributed.length }),
        tasks,
        findings,
        verdict: dispatchRows.length === 0 && providerCalls.length === 0 ? 'no_data'
            : hasError ? 'contradictory' : hasWarning ? 'incomplete' : 'consistent',
    });
}

module.exports = {
    FINDING_CODES,
    SEVERITIES,
    reconcileDispatchLog,
};
