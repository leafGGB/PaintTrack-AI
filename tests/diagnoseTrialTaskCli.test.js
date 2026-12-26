'use strict';

// 诊断脚本的点名入口：历史上它把旧任务 ID 写死在源码里，导致换一条任务就得改文件。
// 这里只测参数解析（纯函数），不连数据库：缺陷恰恰是"改 ID 要动源码"，不是 SQL。
const test = require('node:test');
const assert = require('node:assert/strict');

const { parseTaskId, TASK_ID, TASK_ID_PATTERN } = require('../scripts/diagnose-trial-task');

test('缺省沿用历史上那条已受理任务的 ID，既有用法不变', () => {
    assert.equal(parseTaskId([]), TASK_ID);
    assert.equal(parseTaskId(['--verbose']), TASK_ID);
});

test('显式点名任务时返回该 UUID', () => {
    const target = '67c5cd88-daab-4f91-b631-a8520dc83fa5';
    assert.equal(parseTaskId(['--task', target]), target);
    assert.equal(parseTaskId(['--task', `  ${target}  `]), target);
});

test('非法任务 ID 直接拒绝，不退化成扫全部库', () => {
    for (const value of ['', 'not-a-uuid', '67c5cd88-daab-4f91-b631', '--task']) {
        assert.throws(() => parseTaskId(['--task', value]), { message: 'TASK_ID_INVALID' });
    }
    assert.throws(() => parseTaskId(['--task']), { message: 'TASK_ID_INVALID' });
});

test('ID 形态与数据库 uuid 列一致（小写十六进制、5 段）', () => {
    assert.equal(TASK_ID_PATTERN.test('67c5cd88-daab-4f91-b631-a8520dc83fa5'), true);
    assert.equal(TASK_ID_PATTERN.test('67C5CD88-DAAB-4F91-B631-A8520DC83FA5'), false);
});
