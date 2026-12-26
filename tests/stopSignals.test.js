'use strict';

// Ctrl+C 会同时送到受控宿主的父进程与 Worker 子进程。子进程沿用 Node 默认行为会当场
// 退出，`finally` 里的收尾（试跑计数快照、连接池关闭）全部跳过。这里验证接管逻辑：
// 第一次信号转成"请求停止"，第二次仍回落默认行为，且收尾后不再残留监听。

const test = require('node:test');
const assert = require('node:assert/strict');
const { EventEmitter } = require('node:events');

const { STOP_SIGNALS, registerStopSignals } = require('../lib/server/worker/stopSignals');

function fakeProcess() {
    const proc = new EventEmitter();
    return proc;
}

test('第一次信号只请求停止，不直接退出子进程', () => {
    const proc = fakeProcess();
    let stops = 0;
    registerStopSignals(proc, () => { stops += 1; });

    proc.emit('SIGINT');
    assert.equal(stops, 1);
    // 收尾路径需要时间；监听器此时已注销，第二次按 Ctrl+C 才会真的强制退出。
    assert.equal(proc.listenerCount('SIGINT'), 0);
    assert.equal(proc.listenerCount('SIGTERM'), 0);
});

test('SIGTERM 与 SIGINT 走同一条停止路径，且只触发一次', () => {
    const proc = fakeProcess();
    let stops = 0;
    const dispose = registerStopSignals(proc, () => { stops += 1; });

    proc.emit('SIGTERM');
    proc.emit('SIGINT');
    dispose();
    assert.equal(stops, 1);
    assert.deepEqual([...STOP_SIGNALS], ['SIGINT', 'SIGTERM']);
});

test('正常收尾时注销监听，不在进程上留残留', () => {
    const proc = fakeProcess();
    const dispose = registerStopSignals(proc, () => {});
    assert.equal(proc.listenerCount('SIGINT'), 1);

    dispose();
    dispose();
    assert.equal(proc.listenerCount('SIGINT'), 0);
    assert.equal(proc.listenerCount('SIGTERM'), 0);
});

test('可以只接管指定信号，便于测试与局部复用', () => {
    const proc = fakeProcess();
    let stops = 0;
    registerStopSignals(proc, () => { stops += 1; }, { signals: ['SIGINT'] });

    assert.equal(proc.listenerCount('SIGTERM'), 0);
    proc.emit('SIGTERM');
    assert.equal(stops, 0);
    proc.emit('SIGINT');
    assert.equal(stops, 1);
});

test('入参不合法时直接拒绝，不静默退化', () => {
    assert.throws(() => registerStopSignals(null, () => {}), TypeError);
    assert.throws(() => registerStopSignals({}, () => {}), TypeError);
    assert.throws(() => registerStopSignals(fakeProcess(), null), TypeError);
    assert.throws(() => registerStopSignals(fakeProcess(), () => {}, { signals: [] }), TypeError);
});
