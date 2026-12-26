'use strict';

// 视频试跑的轮询计划：把"想要多长的等待窗口"换算成"需要多少次查询"。
//
// 为什么不是"许可给了多少次就轮询多少次"：上游多数时候不回 poll_after_ms，
// 执行器会退回最小心跳（5 秒），于是同样的 60 次查询在一种上游行为下只够 5 分钟，
// 在另一种行为下才够 15 分钟——窗口长度变成不可预算的东西，而窗口不够的代价是
// "已提交、已计费、没取回"。这里把窗口长度设为输入，次数设为输出，并由调用方
// 在发起任何上游请求之前与许可核对。
//
// 节奏按上游指南：前 2 分钟每 5 秒一次，之后放宽到 15 秒。

const POLL_FAST_WINDOW_MS = 120_000;
const POLL_FAST_INTERVAL_MS = 5_000;
const POLL_SLOW_INTERVAL_MS = 15_000;
const DEFAULT_POLL_BUDGET_MS = 20 * 60 * 1000;
const MIN_POLL_BUDGET_MS = 2 * 60 * 1000;
const MAX_POLL_BUDGET_MS = 60 * 60 * 1000;

const ENV_BUDGET = 'PAINTTRACK_VIDEO_POLL_BUDGET_MS';

class VideoPollPlanError extends Error {
    constructor(code, message) {
        super(message);
        this.name = 'VideoPollPlanError';
        this.code = code;
    }
}

function parseBudget(raw) {
    if (raw === undefined || raw === null || raw === '') return DEFAULT_POLL_BUDGET_MS;
    const parsed = Number(raw);
    if (!Number.isInteger(parsed) || parsed < MIN_POLL_BUDGET_MS || parsed > MAX_POLL_BUDGET_MS) {
        throw new VideoPollPlanError(
            'VIDEO_POLL_BUDGET_INVALID',
            `${ENV_BUDGET} must be an integer between ${MIN_POLL_BUDGET_MS} and ${MAX_POLL_BUDGET_MS}`,
        );
    }
    return parsed;
}

function resolvePollBudget(environment = process.env) {
    return parseBudget(environment[ENV_BUDGET]);
}

// attempts 次查询 + 快档/慢档节奏所覆盖的墙钟时间不低于 budgetMs。
function planVideoPolling(budgetMs = DEFAULT_POLL_BUDGET_MS) {
    const budget = parseBudget(budgetMs);
    const fastAttempts = Math.ceil(POLL_FAST_WINDOW_MS / POLL_FAST_INTERVAL_MS);
    const remaining = Math.max(0, budget - POLL_FAST_WINDOW_MS);
    const slowAttempts = Math.ceil(remaining / POLL_SLOW_INTERVAL_MS);
    return Object.freeze({
        budgetMs: budget,
        fastAttempts,
        attempts: fastAttempts + slowAttempts,
        // 最后一次查询会顺带取 /content，多占一次计数，所以许可要比轮询次数多 1。
        requiredQueries: fastAttempts + slowAttempts + 1,
        fastIntervalMs: POLL_FAST_INTERVAL_MS,
        slowIntervalMs: POLL_SLOW_INTERVAL_MS,
    });
}

// 许可不够覆盖窗口时拒绝启动：一次性库的提交已经计费，此时才发现次数不够
// 等于把"拿不回结果"写进流程，而不是提前拒绝。
function assertPermitCoversPlan(plan, approvedQueries) {
    if (!Number.isInteger(approvedQueries) || approvedQueries <= 0) {
        throw new VideoPollPlanError('VIDEO_POLL_QUERIES_INVALID', 'approvedQueries must be a positive integer');
    }
    if (approvedQueries < plan.requiredQueries) {
        throw new VideoPollPlanError(
            'VIDEO_POLL_BUDGET_EXCEEDS_PERMIT',
            `permit allows ${approvedQueries} queries but a ${plan.budgetMs}ms window needs ${plan.requiredQueries}`,
        );
    }
    return plan;
}

function pollingOptions(plan) {
    return Object.freeze({
        maxAttempts: plan.attempts,
        minDelayMs: plan.fastIntervalMs,
        maxDelayMs: plan.slowIntervalMs,
        ramp: Object.freeze({ fastAttempts: plan.fastAttempts, slowDelayMs: plan.slowIntervalMs }),
    });
}

module.exports = {
    DEFAULT_POLL_BUDGET_MS,
    MAX_POLL_BUDGET_MS,
    MIN_POLL_BUDGET_MS,
    VideoPollPlanError,
    assertPermitCoversPlan,
    planVideoPolling,
    pollingOptions,
    resolvePollBudget,
};
