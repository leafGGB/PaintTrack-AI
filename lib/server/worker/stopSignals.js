'use strict';

// Ctrl+C 会把中断同时送给同一控制台里的父进程与子进程。子进程若沿用 Node 默认的
// SIGINT 行为，会在收到信号的瞬间退出：`bootstrapWorker()` 的 `finally` 收尾——包括
// 试跑计数快照和连接池关闭——一行都不会执行。表现为"终端里只有 start 快照，没有 stop
// 快照"，于是当次许可到底用了几次查询、几次下载，事后无从核对。
//
// 这里把 SIGINT/SIGTERM 转成一次普通的"请求停止"，让宿主照常走收尾路径；同时立刻注销
// 自己，第二次 Ctrl+C 仍然按默认行为强制退出，避免收尾卡死时无法打断。

const STOP_SIGNALS = Object.freeze(['SIGINT', 'SIGTERM']);

function registerStopSignals(target, stop, { signals = STOP_SIGNALS } = {}) {
    if (!target || typeof target.on !== 'function' || typeof target.removeListener !== 'function') {
        throw new TypeError('process-like target is required');
    }
    if (typeof stop !== 'function') throw new TypeError('stop handler is required');
    if (!Array.isArray(signals) || signals.length === 0) throw new TypeError('signals must be a non-empty array');
    let registered = true;
    const handler = () => {
        dispose();
        stop();
    };
    const dispose = () => {
        if (!registered) return;
        registered = false;
        for (const signal of signals) target.removeListener(signal, handler);
    };
    for (const signal of signals) target.on(signal, handler);
    return dispose;
}

module.exports = { STOP_SIGNALS, registerStopSignals };
