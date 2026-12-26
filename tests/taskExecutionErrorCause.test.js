'use strict';

// PROVIDER_UNKNOWN 的成因必须能带出来。
//
// 背景：`normalizeProviderError` 会把"不属于任何已知类别"的失败兜底成 PROVIDER_UNKNOWN，
// 而 worker 的诊断行只打印 TaskExecutionError 自己的 message。之前 query 失败抛的是
// `new TaskExecutionError(code, 'Provider query failed')`，没有 cause，于是三种完全不同的成因
// （状态响应读不出、HTTP 状态未映射、上游状态词不认识）在终端和库里长得一模一样。
// 这里锁两件事：错误对象能携带 cause；query 失败路径的每一处抛出都真的传了 cause。

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const vm = require('node:vm');
const { createRequire } = require('node:module');

const { ProviderError } = require('../lib/server/providers/mockProvider');
const { TrialRunPolicyError, TRIAL_RUN_CODES } = require('../lib/server/providers/trialRunPolicy');
const { TaskExecutionError } = require('../lib/server/worker/taskExecutor');

test('TaskExecutionError 携带 cause 时保留原对象，且不改变码与失败输入', () => {
    const underlying = new Error('Provider returned an unsupported task state');
    underlying.code = 'PROVIDER_UNKNOWN';
    const error = new TaskExecutionError('PROVIDER_UNKNOWN', 'Provider query failed', { cause: underlying });
    assert.equal(error.name, 'TaskExecutionError');
    assert.equal(error.code, 'PROVIDER_UNKNOWN');
    assert.equal(error.cause, underlying);
    assert.equal(error.cause.code, 'PROVIDER_UNKNOWN');
    assert.match(error.cause.message, /unsupported task state/);
    // 任务失败输入仍是 errorMessage=码、terminal=true，不带底层细节（不污染对外契约）。
    assert.deepEqual(error.taskFailure, {
        errorMessage: 'PROVIDER_UNKNOWN',
        retryDelaySeconds: 0,
        terminal: true,
        preservePreviousError: false,
    });
});

test('不给 cause 时不凭空造一个字段', () => {
    const error = new TaskExecutionError('PROVIDER_POLL_TIMEOUT', 'window exhausted');
    assert.equal('cause' in error, false);
});

function loadQueryFailureHandler(deferProviderCall) {
    const filename = require.resolve('../lib/server/worker/taskExecutor');
    const localRequire = createRequire(filename);
    const sandboxModule = { exports: {} };
    // 仅在测试上下文暴露私有处理器，不给运行时新增导出。
    vm.runInNewContext(`${fs.readFileSync(filename, 'utf8')}\nmodule.exports.handleQueryFailure = handleQueryFailure;`, {
        module: sandboxModule,
        require(name) {
            if (name === '../providers/providerCallLedger') return { deferProviderCall };
            return localRequire(name);
        },
    }, { filename });
    return sandboxModule.exports;
}

const queryFailures = [
    ['试用额度中断', new TrialRunPolicyError(TRIAL_RUN_CODES.QUOTA_EXHAUSTED, 'query quota exhausted'), TRIAL_RUN_CODES.QUOTA_EXHAUSTED, false, true],
    ['本地门禁撤销', new ProviderError('PROVIDER_GATE_REVOKED', 'query gate revoked'), 'PROVIDER_GATE_REVOKED', true, false],
    ['可重试网络错误', new ProviderError('NETWORK_TIMEOUT', 'query timed out'), 'NETWORK_TIMEOUT', true, false],
    ['无法分类的查询错误', new Error('unsupported upstream state'), 'PROVIDER_UNKNOWN', false, false],
];

for (const [label, original, code, retryable, trial] of queryFailures) {
    test(`query 失败保留原始 cause，且不裁决已受理的调用：${label}`, async () => {
        const pool = {};
        const deferred = [];
        const { handleQueryFailure, TaskExecutionError: IsolatedTaskExecutionError } = loadQueryFailureHandler(async (actualPool, input) => {
            assert.equal(actualPool, pool);
            deferred.push({ ...input });
        });
        const call = { id: 'existing-call', status: 'accepted', provider_job_id: 'existing-job', lease_token: 'current-lease' };
        const ctx = { workerId: 'offline-worker', retryDelaySeconds: 30, trialPolicy: trial ? {} : null };

        await assert.rejects(handleQueryFailure(pool, {}, call, ctx, original), (error) => {
            assert.ok(error instanceof IsolatedTaskExecutionError);
            assert.equal(error.cause, original);
            assert.equal(error.code, code);
            assert.equal(error.taskFailure.errorMessage, code);
            assert.equal(error.taskFailure.terminal, !retryable);
            assert.equal(error.taskFailure.retryDelaySeconds, retryable ? 30 : 0);
            return true;
        });
        assert.deepEqual(deferred, [{
            callId: 'existing-call', workerId: 'offline-worker', leaseToken: 'current-lease', errorCode: code, retryDelaySeconds: 30,
        }]);
        assert.equal(call.status, 'accepted');
        assert.equal(call.provider_job_id, 'existing-job');
    });
}
