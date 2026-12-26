'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');

const {
    DEFAULT_POLL_BUDGET_MS,
    VideoPollPlanError,
    assertPermitCoversPlan,
    planVideoPolling,
    pollingOptions,
    resolvePollBudget,
} = require('../lib/server/tasks/videoPollPlan');

test('默认窗口 20 分钟：节奏 5 秒/15 秒，需要 96 次轮询 + 1 次取内容', () => {
    const plan = planVideoPolling();
    assert.equal(plan.budgetMs, DEFAULT_POLL_BUDGET_MS);
    assert.equal(plan.fastAttempts, 24); // 前 2 分钟每 5 秒
    assert.equal(plan.attempts, 96);     // 24 + (1200-120)/15 = 24 + 72
    assert.equal(plan.requiredQueries, 97);
    assert.equal(plan.fastIntervalMs, 5000);
    assert.equal(plan.slowIntervalMs, 15000);
});

test('窗口越短需要的次数越少，且不会低于快档本身', () => {
    assert.equal(planVideoPolling(15 * 60 * 1000).requiredQueries, 77); // 24 + 52 + 1
    assert.equal(planVideoPolling(5 * 60 * 1000).requiredQueries, 37);  // 24 + 12 + 1
    assert.equal(planVideoPolling(2 * 60 * 1000).requiredQueries, 25);  // 只有快档 24 + 1
});

test('窗口值非法时给固定错误码，不静默夹取', () => {
    for (const raw of [1_000, 119_999, 60 * 60 * 1000 + 1, 'abc', 12.5, -1]) {
        assert.throws(() => planVideoPolling(raw), (error) => {
            assert.equal(error instanceof VideoPollPlanError, true);
            assert.equal(error.code, 'VIDEO_POLL_BUDGET_INVALID');
            return true;
        });
    }
});

test('环境变量缺省用默认窗口，给了就按给的算', () => {
    assert.equal(resolvePollBudget({}), DEFAULT_POLL_BUDGET_MS);
    assert.equal(resolvePollBudget({ PAINTTRACK_VIDEO_POLL_BUDGET_MS: '' }), DEFAULT_POLL_BUDGET_MS);
    assert.equal(resolvePollBudget({ PAINTTRACK_VIDEO_POLL_BUDGET_MS: '600000' }), 600000);
    assert.throws(() => resolvePollBudget({ PAINTTRACK_VIDEO_POLL_BUDGET_MS: '0' }),
        { code: 'VIDEO_POLL_BUDGET_INVALID' });
});

test('许可次数覆盖不了窗口时拒绝启动，并报出需要多少', () => {
    const plan = planVideoPolling();
    assert.throws(() => assertPermitCoversPlan(plan, 96), (error) => {
        assert.equal(error.code, 'VIDEO_POLL_BUDGET_EXCEEDS_PERMIT');
        // 差一次也不行：最后一次查询要顺带取 /content。
        assert.match(error.message, /needs 97/);
        return true;
    });
    assert.equal(assertPermitCoversPlan(plan, 97), plan);
    assert.equal(assertPermitCoversPlan(plan, 100), plan);
    assert.throws(() => assertPermitCoversPlan(plan, 0), { code: 'VIDEO_POLL_QUERIES_INVALID' });
    assert.throws(() => assertPermitCoversPlan(plan, Number.NaN), { code: 'VIDEO_POLL_QUERIES_INVALID' });
});

test('执行器拿到的轮询参数与计划一致（含抬底节奏）', () => {
    const options = pollingOptions(planVideoPolling());
    assert.deepEqual({ ...options }, {
        maxAttempts: 96,
        minDelayMs: 5000,
        maxDelayMs: 15000,
        ramp: { fastAttempts: 24, slowDelayMs: 15000 },
    });
});
