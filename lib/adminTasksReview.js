'use strict';

// 阶段 6 设计稿 §4.3.10（单人运营 unknown 核对）的**只读**呈现规则：
// 把「派发后未取得上游确认」的冻结态在任务列表层就标出来，而不是只有展开明细才看得见。
//
// 为什么按错误码判定、不猜自由文本：`generation_tasks.last_error` 由 Worker 写入的是
// **固定错误码**（`worker/index.js` 的 `errorMessage`，供应商原文不入库），所以可以精确匹配。
// 为什么不在渲染期算「已冻结多久」：同 `LeaseCell` 的既有约定——SSR 与客户端水合的时间差
// 会让文本不一致。阈值判断留给运营看时间列，这里只陈述「它是冻结态」这个事实。
//
// 本模块无网络/数据库依赖，纯函数，便于单测与在客户端组件中复用。

const FROZEN_OUTCOME_CODES = ['PROVIDER_SUBMISSION_UNKNOWN'];
const REVIEW_REASON_UNKNOWN_OUTCOME = 'PROVIDER_SUBMISSION_UNKNOWN';
// Keep this expression in sync with the server-side PostgreSQL regex: leading whitespace and
// colon/whitespace separators are tolerated, but a similar code such as CODE_X is not.
const FROZEN_OUTCOME_PATTERN = /^\s*PROVIDER_SUBMISSION_UNKNOWN(?=$|[:\s])/;

function isFrozenOutcomeCode(text) {
    return typeof text === 'string' && FROZEN_OUTCOME_PATTERN.test(text);
}

function classifyTaskReview(task) {
    // 只有 failed 才是终态；succeeded 的任务里即使残留同名字样也不能算需核对。
    const frozen = task?.status === 'failed' && isFrozenOutcomeCode(task?.lastError?.text);
    return { needsReview: frozen, reason: frozen ? REVIEW_REASON_UNKNOWN_OUTCOME : null };
}

function countNeedsReview(items) {
    if (!Array.isArray(items)) return 0;
    return items.reduce((total, item) => total + (classifyTaskReview(item).needsReview ? 1 : 0), 0);
}

module.exports = {
    FROZEN_OUTCOME_CODES,
    FROZEN_OUTCOME_PATTERN,
    REVIEW_REASON_UNKNOWN_OUTCOME,
    isFrozenOutcomeCode,
    classifyTaskReview,
    countNeedsReview,
};
