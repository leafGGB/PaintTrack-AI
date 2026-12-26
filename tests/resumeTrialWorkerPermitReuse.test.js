'use strict';

// #170 恢复启动器的「许可编号必须是本轮新的」门禁（离线测试，无数据库、无上游请求）。
//
// 背景：同一 permit 在新进程里从 sequence=1 重新计数，必然撞
// `trial_dispatch_log` 的 (permit_id, operation, sequence) 唯一约束。
// 这个失败真实发生过一次：Worker 起来了、任务被领取、第一次 query 落成
// TRIAL_DISPATCH_LOG_SEQUENCE_CONFLICT，任务因此 failed。
// 因此这里覆盖两件事：判定本身，以及它在源码顺序上必须先于改密与 fork。

const test = require('node:test');
const assert = require('node:assert');
const fs = require('node:fs');
const path = require('node:path');

const { evaluatePermitReuse } = require('../scripts/resume-trial-worker');

test('全新许可编号放行', () => {
    assert.deepEqual(
        evaluatePermitReuse({ permitId: 'trial-2026-11-25-1', hasTable: true, usedCount: 0 }),
        { ok: true },
    );
});

test('已有派发记录的许可编号被拒绝，并给出条数与编号', () => {
    const result = evaluatePermitReuse({ permitId: 'trial-2026-11-24-10', hasTable: true, usedCount: 60 });
    assert.equal(result.ok, false);
    assert.match(result.error, /60 条/);
    assert.match(result.error, /trial-2026-11-24-10/);
});

test('缺 trial_dispatch_log 时拒绝启动，而不是当作零记录', () => {
    const result = evaluatePermitReuse({ permitId: 'trial-2026-11-25-1', hasTable: false, usedCount: 0 });
    assert.equal(result.ok, false);
    assert.match(result.error, /trial_dispatch_log/);
});

test('计数不可用或编号为空一律拒绝', () => {
    assert.equal(evaluatePermitReuse({ permitId: 'x', hasTable: true, usedCount: null }).ok, false);
    assert.equal(evaluatePermitReuse({ permitId: 'x', hasTable: true, usedCount: -1 }).ok, false);
    assert.equal(evaluatePermitReuse({ permitId: '', hasTable: true, usedCount: 0 }).ok, false);
});

test('源码顺序：许可核验必须先于角色改密和 fork Worker', () => {
    const source = fs.readFileSync(
        path.join(__dirname, '..', 'scripts', 'resume-trial-worker.js'),
        'utf8',
    );
    const permitCheck = source.indexOf('RESUME_PERMIT_FRESH');
    const alterRole = source.indexOf('ALTER ROLE "${workerRole}"');
    const forkWorker = source.indexOf('fork(path.join(__dirname, workerScript)');
    assert.ok(permitCheck > 0, '必须存在许可核验标记');
    assert.ok(alterRole > 0, '必须存在角色改密语句');
    assert.ok(forkWorker > 0, '必须存在 Worker fork');
    assert.ok(permitCheck < alterRole, '许可核验必须先于改密，避免拒绝启动前产生副作用');
    assert.ok(permitCheck < forkWorker, '许可核验必须先于启动 Worker');
});
