'use strict';

// #170 试跑门禁的离线验证：不联网、不读凭据、不接触数据库。
// 覆盖四条验收：无许可不派发、不超次数、异常即停、结果不明不改写记录。

const test = require('node:test');
const assert = require('node:assert/strict');

const {
    TRIAL_POLICY_SETTLED_PHASE,
    TRIAL_POLICY_SNAPSHOT_PREFIX,
    TRIAL_RUN_CODES,
    TrialRunPolicyError,
    createTrialRunPolicy,
    trialPolicySnapshotLine,
    withPolicySnapshot,
} = require('../lib/server/providers/trialRunPolicy');
const { createTrialTaskProcessor } = require('../lib/server/worker/taskExecutor');
const { ProviderError } = require('../lib/server/providers/mockProvider');

function syntheticProvider({ onSubmit, onQuery } = {}) {
    const calls = [];
    return {
        calls,
        name: 'synthetic-trial-provider',
        version: '1.0.0',
        requestDispatchHooks: true,
        capabilities: { modes: ['sync'] },
        async submit(request, { beforeRequest } = {}) {
            await beforeRequest?.();
            calls.push('submit');
            return onSubmit ? onSubmit(request) : { kind: 'completed', providerJobId: 'job-1', result: { mediaType: 'image' } };
        },
        async query(request, { beforeRequest } = {}) {
            await beforeRequest?.();
            calls.push('query');
            return onQuery ? onQuery(request) : { state: 'succeeded', result: { mediaType: 'image' } };
        },
    };
}

test('没有当次许可时既不能创建策略，也不能构造试跑处理器', () => {
    assert.throws(() => createTrialRunPolicy({ permitId: 'batch-missing' }), {
        code: TRIAL_RUN_CODES.PERMIT_REQUIRED,
    });
    assert.throws(() => createTrialRunPolicy({ permitId: 'batch-zero', approvedSubmissions: 0 }), {
        code: TRIAL_RUN_CODES.PERMIT_REQUIRED,
    });
    assert.throws(() => createTrialRunPolicy({ approvedSubmissions: 1 }), {
        code: TRIAL_RUN_CODES.PERMIT_REQUIRED,
    });

    const provider = syntheticProvider();
    assert.throws(() => createTrialTaskProcessor({ pool: {}, provider, workerId: 'w' }), {
        code: TRIAL_RUN_CODES.PERMIT_REQUIRED,
    });
    assert.deepEqual(provider.calls, []);

    const policy = createTrialRunPolicy({ permitId: 'missing-hook', approvedSubmissions: 1 });
    const unsupportedProvider = { ...provider, requestDispatchHooks: false };
    assert.throws(() => policy.wrapProvider(unsupportedProvider), /per-request dispatch hooks/);
    assert.deepEqual(unsupportedProvider.calls, []);
});

test('请求不超过当次批准次数，超限后不再派发并锁死整轮', async () => {
    const policy = createTrialRunPolicy({ permitId: 'batch-1', approvedSubmissions: 1, approvedQueries: 2 });
    const provider = syntheticProvider();
    const guarded = policy.wrapProvider(provider);

    await guarded.submit({ taskId: 't', idempotencyKey: 'k', input: {} });
    await assert.rejects(guarded.submit({ taskId: 't', idempotencyKey: 'k2', input: {} }), {
        code: TRIAL_RUN_CODES.QUOTA_EXHAUSTED,
    });
    assert.deepEqual(provider.calls, ['submit']);

    const snapshot = policy.snapshot();
    assert.equal(snapshot.used.submit, 1);
    assert.equal(snapshot.stopped.code, TRIAL_RUN_CODES.QUOTA_EXHAUSTED);

    // 配额耗尽即视为异常：原本还剩 2 次查询，也不允许继续派发。
    await assert.rejects(guarded.query({ providerJobId: 'job-1' }), {
        code: TRIAL_RUN_CODES.STOPPED,
    });
    assert.deepEqual(provider.calls, ['submit']);
});

test('首次调用失败即锁死，剩余次数作废且不再派发', async () => {
    const policy = createTrialRunPolicy({ permitId: 'batch-2', approvedSubmissions: 3, approvedQueries: 3 });
    const provider = syntheticProvider({
        onSubmit() {
            throw new ProviderError('RATE_LIMITED', 'rate limited', { retryable: true });
        },
    });
    const guarded = policy.wrapProvider(provider);

    await assert.rejects(guarded.submit({ taskId: 't', idempotencyKey: 'k', input: {} }), {
        code: 'RATE_LIMITED',
    });
    const snapshot = policy.snapshot();
    assert.equal(snapshot.stopped.code, 'RATE_LIMITED');
    assert.equal(snapshot.stopped.outcomeUnknown, false);

    await assert.rejects(guarded.submit({ taskId: 't', idempotencyKey: 'k2', input: {} }), {
        code: TRIAL_RUN_CODES.STOPPED,
    });
    await assert.rejects(guarded.query({ providerJobId: 'job-1' }), {
        code: TRIAL_RUN_CODES.STOPPED,
    });
    assert.deepEqual(provider.calls, ['submit']);
    assert.equal(policy.snapshot().used.submit, 1);
    assert.equal(policy.snapshot().used.query, 0);
});

test('结果不明只锁门禁并标记 outcomeUnknown，不追加提交', async () => {
    const policy = createTrialRunPolicy({ permitId: 'batch-3', approvedSubmissions: 2 });
    const provider = syntheticProvider({ onSubmit: () => ({ kind: 'unknown' }) });
    const guarded = policy.wrapProvider(provider);

    await guarded.submit({ taskId: 't', idempotencyKey: 'k', input: {} });
    const snapshot = policy.snapshot();
    assert.equal(snapshot.stopped.code, 'PROVIDER_SUBMISSION_UNKNOWN');
    assert.equal(snapshot.stopped.outcomeUnknown, true);

    await assert.rejects(guarded.submit({ taskId: 't', idempotencyKey: 'k2', input: {} }), {
        code: TRIAL_RUN_CODES.STOPPED,
    });
    assert.deepEqual(provider.calls, ['submit']);
});

test('结果下载单独核销次数，失败后停止后续下载', async () => {
    const policy = createTrialRunPolicy({ permitId: 'batch-4', approvedSubmissions: 1, approvedDownloads: 2 });
    const fetched = [];
    const fetcher = policy.wrapResultFetcher({
        requestDispatchHooks: true,
        beforeRequest: undefined,
        async fetchResult({ url, beforeRequest }) {
            await beforeRequest();
            fetched.push(url);
            if (fetched.length === 1) throw new Error('download failed');
            return { bytes: Buffer.from('ok'), mimeType: 'image/png' };
        },
    });

    await assert.rejects(fetcher.fetchResult({ url: 'https://result.example/1' }), /download failed/);
    await assert.rejects(fetcher.fetchResult({ url: 'https://result.example/2' }), {
        code: TRIAL_RUN_CODES.STOPPED,
    });
    assert.deepEqual(fetched, ['https://result.example/1']);
    assert.equal(policy.snapshot().stopped.operation, 'download');
});

test('策略对象不可被外部改写配额或计数', () => {
    const policy = createTrialRunPolicy({ permitId: 'batch-5', approvedSubmissions: 1 });
    assert.equal(Object.isFrozen(policy), true);
    assert.equal(Object.isFrozen(policy.snapshot().limits), true);
    assert.throws(() => { policy.snapshot().used.submit = 99; }, TypeError);
});

test('单次 query 的 /result 请求必须再次核销，耗尽时禁止第二次 HTTP 派发', async () => {
    const { createMyVignaImageProvider } = require('../lib/server/providers/myvignaImageProvider');
    const dispatches = [];
    const policy = createTrialRunPolicy({ permitId: 'request-count-query', approvedSubmissions: 1, approvedQueries: 1 });
    const provider = createMyVignaImageProvider({
        credential: 'offline-fixture-token',
        upstreamModel: 'gpt-image-2.5-sunburst',
        fetchImpl: async (url, options) => {
            dispatches.push({ path: new URL(url).pathname, method: options.method });
            if (dispatches.length === 1) return Response.json({ status: 'succeeded' });
            return Response.json({ status: 'running' }, { status: 202 });
        },
    });
    const guarded = policy.wrapProvider(provider);

    await assert.rejects(guarded.query({ providerJobId: 'offline_job' }), {
        code: TRIAL_RUN_CODES.QUOTA_EXHAUSTED,
    });
    assert.deepEqual(dispatches, [{ path: '/v1/images/tasks/offline_job', method: 'GET' }]);
    assert.equal(policy.snapshot().used.query, 1);
    assert.equal(policy.snapshot().stopped.operation, 'query');
});

test('内联结果不消耗下载配额，第二个 /result 请求在发出前被拒绝', async () => {
    const { createMyVignaImageProvider } = require('../lib/server/providers/myvignaImageProvider');
    const dispatches = [];
    const policy = createTrialRunPolicy({ permitId: 'request-count-inline', approvedSubmissions: 1, approvedQueries: 3 });
    const provider = createMyVignaImageProvider({
        credential: 'offline-fixture-token',
        upstreamModel: 'gpt-image-2.5-sunburst',
        fetchImpl: async (url, options) => {
            dispatches.push(new URL(url).pathname);
            if (dispatches.length === 1) return Response.json({ status: 'success' });
            if (dispatches.length === 2) return Response.json({ data: [{ url: 'https://result.invalid/image.png' }] });
            return Response.json({ status: 'success' });
        },
    });
    const guarded = policy.wrapProvider(provider);

    await guarded.query({ providerJobId: 'inline_1' });
    await assert.rejects(guarded.query({ providerJobId: 'inline_2' }), {
        code: TRIAL_RUN_CODES.QUOTA_EXHAUSTED,
    });
    assert.deepEqual(dispatches, [
        '/v1/images/tasks/inline_1', '/v1/images/tasks/inline_1/result',
        '/v1/images/tasks/inline_2',
    ]);
    assert.equal(policy.snapshot().used.query, 3);
    assert.equal(policy.snapshot().used.download, 0);
});

test('结果下载重定向逐跳核销下载配额', async () => {
    const { createServer } = require('node:http');
    const { createResultFetcher } = require('../lib/server/providers/resultFetcher');
    const policy = createTrialRunPolicy({ permitId: 'request-count-redirect', approvedSubmissions: 1, approvedDownloads: 1 });
    const server = createServer((request, response) => {
        response.writeHead(302, { Location: '/second.png' });
        response.end();
    });
    await new Promise((resolve, reject) => {
        server.once('error', reject);
        server.listen(0, '127.0.0.1', resolve);
    });
    const { port } = server.address();
    try {
        const fetcher = policy.wrapResultFetcher(createResultFetcher({
            allowInsecureLoopback: true,
            nodeEnv: 'test',
            resolveHost: async () => ({ address: '127.0.0.1', family: 4 }),
        }));
        await assert.rejects(fetcher.fetchResult({
            url: `http://127.0.0.1:${port}/first.png`,
            mediaType: 'image',
        }), { code: TRIAL_RUN_CODES.QUOTA_EXHAUSTED });
        assert.equal(policy.snapshot().used.download, 1);
        assert.equal(policy.snapshot().stopped.operation, 'download');
    } finally {
        await new Promise((resolve) => server.close(resolve));
    }
});

test('计数快照只输出许可编号、上限、已用与停止原因四要素', async () => {
    const policy = createTrialRunPolicy({ permitId: 'batch-6', approvedSubmissions: 1, approvedQueries: 3, approvedDownloads: 1 });
    const guarded = policy.wrapProvider(syntheticProvider());
    await guarded.submit({ taskId: 't', idempotencyKey: 'k', input: {} });
    await guarded.query({ providerJobId: 'job-1' });

    const line = trialPolicySnapshotLine('start', policy);
    assert.equal(line.split('\n').length, 1, '快照必须是单行，避免打断终端日志');
    assert.equal(line.startsWith(`${TRIAL_POLICY_SNAPSHOT_PREFIX} {`), true);

    const payload = JSON.parse(line.slice(TRIAL_POLICY_SNAPSHOT_PREFIX.length + 1));
    // 键集合固定，才能保证凭据、端点、请求内容不会被顺手加进这行日志。
    assert.deepEqual(Object.keys(payload).sort(), ['limits', 'permitId', 'phase', 'stopped', 'used']);
    assert.equal(payload.phase, 'start');
    assert.equal(payload.permitId, 'batch-6');
    assert.deepEqual(payload.limits, { submit: 1, query: 3, download: 1 });
    assert.deepEqual(payload.used, { submit: 1, query: 1, download: 0 });
    assert.equal(payload.stopped, null);
});

test('停止后的快照带停止原因与操作，仍不含多余字段', async () => {
    const policy = createTrialRunPolicy({ permitId: 'batch-7', approvedSubmissions: 1 });
    const guarded = policy.wrapProvider(syntheticProvider({
        onSubmit() {
            throw new ProviderError('UPSTREAM_TIMEOUT', 'timeout', { retryable: false });
        },
    }));
    await assert.rejects(guarded.submit({ taskId: 't', idempotencyKey: 'k', input: {} }), {
        code: 'UPSTREAM_TIMEOUT',
    });

    const payload = JSON.parse(trialPolicySnapshotLine('stop', policy).split(' ').slice(1).join(' '));
    assert.equal(payload.phase, 'stop');
    assert.equal(payload.stopped.code, 'UPSTREAM_TIMEOUT');
    assert.equal(payload.stopped.operation, 'submit');
    assert.equal(payload.used.submit, 1);
    assert.deepEqual(Object.keys(payload).sort(), ['limits', 'permitId', 'phase', 'stopped', 'used']);
});

test('快照缺少阶段名时直接拒绝，不产出半条日志', () => {
    const policy = createTrialRunPolicy({ permitId: 'batch-8', approvedSubmissions: 1 });
    assert.throws(() => trialPolicySnapshotLine('', policy), TypeError);
    assert.throws(() => trialPolicySnapshotLine(undefined, policy), TypeError);
    assert.throws(() => trialPolicySnapshotLine('start', { snapshot: null }), TypeError);
});

// --- 任务结算即落计数：进程被强杀或终端被关掉时，start 之后仍可查 ----------------------

test('任务一结算就落一行计数，不必等到进程退出', async () => {
    const phases = [];
    const processor = withPolicySnapshot(async (task) => ({ handled: task.id }), (phase) => phases.push(phase));

    assert.deepEqual(await processor({ id: 't-1' }), { handled: 't-1' });
    assert.deepEqual(phases, [TRIAL_POLICY_SETTLED_PHASE]);
    assert.equal(TRIAL_POLICY_SETTLED_PHASE, 'task-settled');
});

test('处理器抛错也照样落计数，且不吞掉原始错误', async () => {
    const phases = [];
    const processor = withPolicySnapshot(async () => {
        throw Object.assign(new Error('boom'), { code: 'UPSTREAM_TIMEOUT' });
    }, (phase) => phases.push(phase));

    await assert.rejects(processor(), { code: 'UPSTREAM_TIMEOUT' });
    assert.deepEqual(phases, [TRIAL_POLICY_SETTLED_PHASE]);
});

test('计数行写失败不影响任务结果', async () => {
    const processor = withPolicySnapshot(async () => 'ok', () => { throw new Error('stderr closed'); });
    assert.equal(await processor(), 'ok');
});

test('计数包装拒绝不合法的入参', () => {
    assert.throws(() => withPolicySnapshot(null, () => {}), TypeError);
    assert.throws(() => withPolicySnapshot(async () => {}, null), TypeError);
    assert.throws(() => withPolicySnapshot(async () => {}, () => {}, { phase: '  ' }), TypeError);
});

// --- 派发派发日志：可选注入，写不进去就不发请求 -------------------------------------

function recordingDispatchLog({ failWith = null, delayMs = 0 } = {}) {
    const entries = [];
    return {
        entries,
        async record({ permitId, operation, sequence }) {
            if (delayMs) await new Promise((resolve) => setTimeout(resolve, delayMs));
            if (failWith) {
                const error = new Error(failWith);
                error.code = failWith;
                throw error;
            }
            entries.push({ permitId, operation, sequence });
        },
    };
}

test('注入派发日志后，每次 HTTP 派发各记一行且序号逐次递增', async () => {
    const dispatchLog = recordingDispatchLog();
    const policy = createTrialRunPolicy({
        permitId: '  batch-log  ',
        approvedSubmissions: 1,
        approvedQueries: 3,
        approvedDownloads: 1,
        dispatchLog,
    });
    const provider = policy.wrapProvider(syntheticProvider());

    await provider.submit({});
    await provider.query({});
    await provider.query({});

    assert.deepEqual(dispatchLog.entries, [
        { permitId: 'batch-log', operation: 'submit', sequence: 1 },
        { permitId: 'batch-log', operation: 'query', sequence: 1 },
        { permitId: 'batch-log', operation: 'query', sequence: 2 },
    ]);
});

test('派发日志写不进去：请求一次都没发出，整轮立即锁死且次数不退', async () => {
    const dispatchLog = recordingDispatchLog({ failWith: 'TRIAL_DISPATCH_LOG_UNAVAILABLE' });
    const policy = createTrialRunPolicy({
        permitId: 'batch-log-fail',
        approvedSubmissions: 1,
        dispatchLog,
    });
    const inner = syntheticProvider();
    const provider = policy.wrapProvider(inner);

    await assert.rejects(provider.submit({}), { code: 'TRIAL_DISPATCH_LOG_UNAVAILABLE' });

    // 关键断言：没有"先发出去再补记"。
    assert.deepEqual(inner.calls, []);
    assert.equal(policy.snapshot().stopped.code, 'TRIAL_DISPATCH_LOG_UNAVAILABLE');
    assert.throws(() => policy.assertActive(), { code: TRIAL_RUN_CODES.STOPPED });
    // 许可按已消耗处理，失败不退还。
    assert.equal(policy.snapshot().used.submit, 1);
});

test('派发日志报序号冲突：停止派发，不换号重试', async () => {
    const dispatchLog = recordingDispatchLog({ failWith: 'TRIAL_DISPATCH_LOG_SEQUENCE_CONFLICT' });
    const policy = createTrialRunPolicy({
        permitId: 'batch-log-conflict',
        approvedSubmissions: 1,
        dispatchLog,
    });
    const inner = syntheticProvider();
    const provider = policy.wrapProvider(inner);

    await assert.rejects(provider.submit({}), { code: 'TRIAL_DISPATCH_LOG_SEQUENCE_CONFLICT' });
    assert.deepEqual(inner.calls, []);
    assert.equal(policy.snapshot().stopped.code, 'TRIAL_DISPATCH_LOG_SEQUENCE_CONFLICT');
});

test('派发必须等派发日志写完：适配器不得抢先请求', async () => {
    let recorded = false;
    const policy = createTrialRunPolicy({
        permitId: 'batch-log-order',
        approvedSubmissions: 1,
        dispatchLog: {
            async record() {
                await new Promise((resolve) => setTimeout(resolve, 10));
                recorded = true;
            },
        },
    });

    const provider = policy.wrapProvider({
        name: 'ordered-provider',
        version: '1.0.0',
        requestDispatchHooks: true,
        async submit(_request, { beforeRequest } = {}) {
            await beforeRequest?.();
            assert.equal(recorded, true, 'dispatch waited for the dispatch log write');
            return { kind: 'completed', providerJobId: 'job-1', result: { mediaType: 'image' } };
        },
        async query() { return { state: 'succeeded', result: {} }; },
    });

    await provider.submit({});
    assert.equal(recorded, true);
});

test('结果抓取的每一跳各自记账，与抓取器内部重定向次数一致', async () => {
    const dispatchLog = recordingDispatchLog();
    const policy = createTrialRunPolicy({
        permitId: 'batch-log-download',
        approvedSubmissions: 1,
        approvedDownloads: 2,
        dispatchLog,
    });

    const fetcher = policy.wrapResultFetcher({
        requestDispatchHooks: true,
        async fetchResult({ beforeRequest } = {}) {
            // 模拟一次重定向：两个 HTTP 请求，各核销一次。
            await beforeRequest();
            await beforeRequest();
            return { bytes: Buffer.from('x'), mimeType: 'image/png' };
        },
    });

    await fetcher.fetchResult({ url: 'https://example.test/a' });
    assert.deepEqual(dispatchLog.entries.map((entry) => entry.sequence), [1, 2]);
    assert.deepEqual(policy.snapshot().used, { submit: 0, query: 0, download: 2 });
});


// 续接许可只对"点名的那个任务 + 已受理且有任务号"成立。
// 这条窄路存在的唯一理由是：已付费的结果要能取回来；它不能变成"自动重试"的后门。
test('续接许可默认关闭：没点名任务时一律拒绝', () => {
    const policy = createTrialRunPolicy({ permitId: 'resume-off', approvedSubmissions: 1 });
    assert.equal(policy.resumeTaskId, null);
    assert.equal(policy.allowsAcceptedResume({
        taskId: '4cbf02f1-e818-4a61-9115-83e2526708cb',
        call: { status: 'accepted', provider_job_id: 'imgtask_x' },
    }), false);
});

test('续接许可只认点名的任务与已受理调用', () => {
    const taskId = '4cbf02f1-e818-4a61-9115-83e2526708cb';
    const policy = createTrialRunPolicy({ permitId: 'resume-on', approvedSubmissions: 1, resumeTaskId: taskId });
    assert.equal(policy.resumeTaskId, taskId);

    assert.equal(policy.allowsAcceptedResume({ taskId, call: { status: 'accepted', provider_job_id: 'imgtask_x' } }), true);

    // 换成别的任务不行：一个许可只放一个任务，避免顺手把队列里其它任务也带起来。
    assert.equal(policy.allowsAcceptedResume({
        taskId: '0bad9483-07c0-4989-91a5-84e5407083f6',
        call: { status: 'accepted', provider_job_id: 'imgtask_x' },
    }), false);

    // unknown / submitting 永远不放行：那两种状态下"上游到底成没成立"没有答案。
    for (const status of ['unknown', 'submitting', 'succeeded', 'failed']) {
        assert.equal(policy.allowsAcceptedResume({ taskId, call: { status, provider_job_id: 'imgtask_x' } }), false, status);
    }
    // 没有任务号就没有"重取"这件事。
    assert.equal(policy.allowsAcceptedResume({ taskId, call: { status: 'accepted', provider_job_id: null } }), false);
    assert.equal(policy.allowsAcceptedResume({ taskId, call: { status: 'accepted', provider_job_id: '  ' } }), false);
});

test('续接许可不接受空任务号', () => {
    assert.throws(
        () => createTrialRunPolicy({ permitId: 'resume-bad', approvedSubmissions: 1, resumeTaskId: '   ' }),
        TypeError,
    );
});

test('恢复档允许 0 次提交，普通档仍然拒绝 0 次', () => {
    const taskId = '4cbf02f1-e818-4a61-9115-83e2526708cb';
    // 恢复按设计不产生新提交：0 是如实的许可形状。
    const resume = createTrialRunPolicy({
        permitId: 'resume-zero-submit', approvedSubmissions: 0, approvedQueries: 5, approvedDownloads: 1, resumeTaskId: taskId,
    });
    assert.deepEqual(resume.snapshot().limits, { submit: 0, query: 5, download: 1 });

    // 没点名任务的 0 次提交仍按"没有许可"处理。
    assert.throws(
        () => createTrialRunPolicy({ permitId: 'no-permit', approvedSubmissions: 0, approvedQueries: 5 }),
        (error) => error instanceof TrialRunPolicyError && error.code === TRIAL_RUN_CODES.PERMIT_REQUIRED,
    );
});
