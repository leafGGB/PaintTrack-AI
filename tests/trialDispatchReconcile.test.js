'use strict';

// #170 交叉对账的离线验证：纯函数 + CLI 参数解析，不连数据库、不发请求。
// 关键点不是"能跑"，而是每条判定的边界都明确：什么算矛盾、什么只算缺口、什么只是提示。

const test = require('node:test');
const assert = require('node:assert/strict');

const { FINDING_CODES, reconcileDispatchLog } = require('../lib/server/providers/trialDispatchReconcile');
const { parseArgs, localOnlyUrl, formatReport } = require('../scripts/reconcile-trial-dispatch');

const TASK_A = '2b5c1f30-9d47-4a61-8c0e-1f7a6d5b3e92';
const TASK_B = '7c1d9a44-3e58-4b27-9f61-0d8e2a4c5b13';

const dispatch = (taskId, operation, sequence) => ({ permitId: 'trial-1', taskId, operation, sequence });
const call = (taskId, status, attemptNo = 1) => ({ taskId, attemptNo, status, providerJobId: 'job-1', recoveryAttempts: 0 });

test('序号连续且每任务都有调用记录时判定 consistent', () => {
    const report = reconcileDispatchLog({
        dispatchRows: [
            dispatch(TASK_A, 'submit', 1),
            dispatch(TASK_A, 'query', 1),
            dispatch(TASK_A, 'query', 2),
            dispatch(TASK_A, 'download', 1),
        ],
        providerCalls: [call(TASK_A, 'succeeded')],
    });

    assert.equal(report.verdict, 'consistent');
    assert.deepEqual(report.totals, { submit: 1, query: 2, download: 1, dispatches: 4, unattributed: 0 });
    assert.deepEqual(report.findings, []);
    assert.deepEqual(report.tasks[0].dispatches, { submit: 1, query: 2, download: 1 });
});

test('序号断号是唯一的 error 级判定——因为派发逻辑保证 1..N 连续', () => {
    const report = reconcileDispatchLog({
        dispatchRows: [
            dispatch(TASK_A, 'submit', 1),
            dispatch(TASK_A, 'query', 1),
            dispatch(TASK_A, 'query', 3),
        ],
        providerCalls: [call(TASK_A, 'succeeded')],
    });

    assert.equal(report.verdict, 'contradictory');
    const gap = report.findings.find((f) => f.code === FINDING_CODES.SEQUENCE_GAP);
    assert.ok(gap);
    assert.equal(gap.severity, 'error');
    assert.deepEqual(gap.missing, [2]);
    assert.equal(gap.operation, 'query');
});

test('有调用记录却零派发只算缺口（warning），不判为矛盾', () => {
    const report = reconcileDispatchLog({
        dispatchRows: [],
        providerCalls: [call(TASK_A, 'succeeded')],
    });

    assert.equal(report.verdict, 'incomplete');
    const finding = report.findings.find((f) => f.code === FINDING_CODES.MISSING_DISPATCH);
    assert.equal(finding.severity, 'warning');
    assert.equal(finding.taskId, TASK_A);
    // 不能因为"没有日志"就推断"没有请求"，detail 必须说清是"无法核对"。
    assert.match(finding.detail, /无法用日志核对/);
});

test('有派发却无调用记录时报 ORPHAN_DISPATCH，指出派发去向不明', () => {
    const report = reconcileDispatchLog({
        dispatchRows: [dispatch(TASK_B, 'submit', 1)],
        providerCalls: [],
    });

    assert.equal(report.verdict, 'incomplete');
    assert.ok(report.findings.some((f) => f.code === FINDING_CODES.ORPHAN_DISPATCH && f.taskId === TASK_B));
});

test('accepted 且零查询只作提示：可能是查询前就停机，不能判错', () => {
    const report = reconcileDispatchLog({
        dispatchRows: [dispatch(TASK_A, 'submit', 1)],
        providerCalls: [call(TASK_A, 'accepted')],
    });

    assert.equal(report.verdict, 'consistent');
    const finding = report.findings.find((f) => f.code === FINDING_CODES.ACCEPTED_ZERO_QUERY);
    assert.equal(finding.severity, 'info');
});

test('submit 一次即终态（kind=completed）不产生误报', () => {
    const report = reconcileDispatchLog({
        dispatchRows: [dispatch(TASK_A, 'submit', 1), dispatch(TASK_A, 'download', 1)],
        providerCalls: [call(TASK_A, 'succeeded')],
    });

    assert.equal(report.verdict, 'consistent');
    assert.deepEqual(report.findings, []);
});

test('task_id 为空的派发行单独计为不可归属，不并入任何任务', () => {
    const report = reconcileDispatchLog({
        dispatchRows: [
            { permitId: 'trial-1', taskId: null, operation: 'submit', sequence: 1 },
            dispatch(TASK_A, 'submit', 2),
        ],
        providerCalls: [call(TASK_A, 'succeeded')],
    });

    assert.equal(report.totals.unattributed, 1);
    assert.equal(report.totals.dispatches, 2);
    assert.equal(report.tasks.length, 1, '不可归属行不应凭空造出一个任务');
    assert.ok(report.findings.some((f) => f.code === FINDING_CODES.UNATTRIBUTED_DISPATCH && f.severity === 'info'));
});

test('输入不是数组时直接拒绝，不做容错猜测', () => {
    assert.throws(() => reconcileDispatchLog({ dispatchRows: null }), TypeError);
    assert.throws(() => reconcileDispatchLog({ dispatchRows: [], providerCalls: {} }), TypeError);
});

test('CLI 参数：必须有 permit 或 task，task 必须是 UUID', () => {
    assert.throws(() => parseArgs(['--database-url', 'postgresql://u@127.0.0.1:5433/x']), /至少需要/);
    assert.throws(() => parseArgs(['--database-url', 'postgresql://u@127.0.0.1:5433/x', '--task', 'job-1']), /UUID/);
    assert.throws(() => parseArgs(['--permit', 'p']), /database-url/);
    assert.throws(() => parseArgs(['--permit', 'p', '--bogus']), /未知参数/);

    const parsed = parseArgs(['--database-url', 'postgresql://u@127.0.0.1:5433/x', '--permit', ' p ', '--json']);
    assert.equal(parsed.permitId, 'p');
    assert.equal(parsed.json, true);
});

test('零行结果不输出 consistent，避免被读成"核对通过"', () => {
    const report = reconcileDispatchLog({ dispatchRows: [], providerCalls: [] });
    const text = formatReport(report, { empty: true });

    assert.match(text, /没有任何可对账记录/);
    assert.match(text, /不是 consistent/);
    // 有数据时才允许出现判定行，零数据情况下不该给"合格"字样。
    assert.doesNotMatch(text, /判定：consistent/);
});

test('对账只允许本机 loopback:5433，避免误连生产', () => {
    assert.match(localOnlyUrl('postgresql://u@127.0.0.1:5433/db'), /^postgresql:\/\/u@127\.0\.0\.1:5433\/db$/);
    assert.throws(() => localOnlyUrl('postgresql://u@db.example.com:5432/db'), /loopback/);
    assert.throws(() => localOnlyUrl('postgresql://u@127.0.0.1:5432/db'), /loopback/);
});
