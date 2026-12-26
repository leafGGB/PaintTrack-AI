const test = require('node:test');
const assert = require('node:assert/strict');

const { collectTaskIds, main } = require('../scripts/reconcile-trial-dispatch');

const TASK_ID = 'a3f7200b-1428-4b88-bedb-5492aa59c2a2';

// 首次用真实样本对账时暴露的缺陷：pg 返回的是 snake_case `task_id`，
// CLI 原先读 `row.taskId` 得到 undefined，于是按 permit 查询时永远取不到调用记录，
// 报告里把一条本来对得上的付费作业写成"有派发但无对应调用"。
test('按 permit 对账时能从派发行里取到任务号', () => {
    const rows = [
        { permit_id: 'trial-1', task_id: TASK_ID, operation: 'submit', sequence: 1 },
        { permit_id: 'trial-1', task_id: TASK_ID, operation: 'query', sequence: 1 },
    ];
    assert.deepEqual(collectTaskIds(rows, null), [TASK_ID]);
});

test('同一任务的多次派发只取一次，空任务号被丢掉', () => {
    const rows = [
        { task_id: TASK_ID },
        { task_id: TASK_ID },
        { task_id: null },
    ];
    assert.deepEqual(collectTaskIds(rows, null), [TASK_ID]);
});

test('显式 --task 在没有派发行时仍然要取调用记录', () => {
    // 这条路径用于核对"有调用记录却零派发"的任务，不能因为日志为空就跳过调用查询。
    assert.deepEqual(collectTaskIds([], TASK_ID), [TASK_ID]);
});

test('列名写成 camelCase 时不会静默产出任务号', () => {
    // 守住回归：如果有人又按 JS 习惯写 taskId，这里必须拿到空数组而不是假数据。
    assert.deepEqual(collectTaskIds([{ taskId: TASK_ID }], null), []);
});

async function runCli(flags, { dispatch = [], calls = [], missingLog = false } = {}) {
    let output = '';
    const statements = [];
    class FakeClient {
        async connect() {}
        async end() {}
        async query(sql, values) {
            statements.push(sql);
            if (sql.includes('to_regclass')) return { rows: [{ log: missingLog ? null : 'trial_dispatch_log', calls: 'provider_calls' }] };
            if (sql.includes('FROM trial_dispatch_log')) {
                const [permit, task] = values;
                return { rows: dispatch.filter((row) => (!permit || row.permit_id === permit) && (!task || row.task_id === task)) };
            }
            if (sql.includes('FROM provider_calls')) return { rows: calls.filter((row) => values[0].includes(row.task_id)) };
            assert.ok(['BEGIN READ ONLY', 'ROLLBACK'].includes(sql), sql);
        }
    }
    const code = await main(['--database-url', 'postgres://test:test@localhost:5433/isolated', ...flags], {
        ClientType: FakeClient, write: (text) => { output += text; },
    });
    assert.equal(statements[0], 'BEGIN READ ONLY');
    assert.equal(statements.at(-1), 'ROLLBACK');
    return { code, output };
}

test('任务过滤不把另一个任务的序号当作断号，完整 permit 仍能发现真缺号', async () => {
    const dispatch = [
        { permit_id: 'shared', task_id: '4edc1e69-ef17-4af8-8379-d8f5223cbe7d', operation: 'submit', sequence: 1 },
        { permit_id: 'shared', task_id: TASK_ID, operation: 'submit', sequence: 2 },
        { permit_id: 'shared', task_id: null, operation: 'submit', sequence: 4 },
    ];
    const calls = [{ task_id: TASK_ID, attempt_no: 1, status: 'succeeded' }];
    const task = await runCli(['--permit', 'shared', '--task', TASK_ID, '--json'], { dispatch, calls });
    assert.equal(task.code, 0);
    assert.equal(JSON.parse(task.output).verdict, 'consistent');
    assert.equal(JSON.parse(task.output).scope.sequenceScope, 'task');
    const permit = await runCli(['--permit', 'shared', '--json'], { dispatch, calls });
    assert.equal(permit.code, 1);
    const report = JSON.parse(permit.output);
    assert.equal(report.verdict, 'contradictory');
    assert.deepEqual(report.findings.find(({ code }) => code === 'SEQUENCE_GAP').missing, [3]);
});

test('空结果在文本和 JSON 中都以退出码 3 报告', async () => {
    const text = await runCli(['--permit', 'absent']);
    assert.equal(text.code, 3);
    assert.match(text.output, /判定：无数据/);
    const json = await runCli(['--task', TASK_ID, '--json']);
    assert.equal(json.code, 3);
    assert.equal(JSON.parse(json.output).verdict, 'no_data');
    assert.equal(JSON.parse(json.output).scope.empty, true);
});

test('缺表时 --json 仍返回可解析的结论和缺表清单', async () => {
    const result = await runCli(['--permit', 'legacy', '--json'], { missingLog: true });
    assert.equal(result.code, 1);
    assert.deepEqual(JSON.parse(result.output), { verdict: 'unavailable', missingTables: ['trial_dispatch_log'] });
});
