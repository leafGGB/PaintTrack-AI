const test = require('node:test');
const assert = require('node:assert/strict');

const { createPhaseTimer, createNoopPhaseTimer, diagnosticsEnabled } = require('../lib/server/worker/phaseTimer');

// 可控时钟：每次调用前进固定毫秒，避免为了断言间隔去 sleep。
function clockAt(startMono = 1000, stepMs = 250, startIso = '2026-11-24T04:05:06.000Z') {
    let mono = startMono - stepMs;
    const start = Date.parse(startIso);
    return () => {
        mono += stepMs;
        return { iso: new Date(start + (mono - startMono)).toISOString(), mono };
    };
}

function capture() {
    const lines = [];
    return { lines, write: (line) => lines.push(line) };
}

test('未开启诊断时一行都不写', () => {
    const sink = capture();
    const timer = createPhaseTimer({ taskId: 't1', enabled: false, now: clockAt(), write: sink.write });
    assert.equal(timer.mark('fetch_start'), null);
    assert.deepEqual(sink.lines, []);
    assert.deepEqual(timer.marks, []);
});

test('每段都记录 at/deltaMs/totalMs，且不判断快慢', () => {
    const sink = capture();
    const timer = createPhaseTimer({ taskId: 't1', enabled: true, now: clockAt(), write: sink.write });
    timer.mark('fetch_start');
    timer.mark('fetch_done', { bytes: 3084796 });
    timer.mark('db_checkout_start');

    assert.equal(sink.lines.length, 3);
    // 构造时读一次时钟（总时长的起点），所以第一段的 totalMs 已经是 250。
    assert.match(sink.lines[0], /^LOCAL_TASK_PHASE taskId=t1 phase=fetch_start at=\S+ deltaMs=250 totalMs=250\n$/);
    assert.match(sink.lines[1], /phase=fetch_done .*deltaMs=250 totalMs=500 bytes=3084796\n$/);
    assert.match(sink.lines[2], /phase=db_checkout_start .*totalMs=750/);
    // 秒表不产生任何"超时/异常"结论：输出里没有这类词。
    assert.equal(sink.lines.some((line) => /timeout|slow|exceed|warn/i.test(line)), false);
});

test('无论间隔多长都只记录数值，不做阈值判断', () => {
    for (const stepMs of [1, 170_000, 3_600_000]) {
        const sink = capture();
        const timer = createPhaseTimer({ taskId: 't1', enabled: true, now: clockAt(1000, stepMs), write: sink.write });
        timer.mark('fetch_done');
        assert.match(sink.lines[0], new RegExp(`deltaMs=${stepMs} `));
        // 1 毫秒和 1 小时走完全相同的代码路径，没有"超过 N 就标红"的分支。
        assert.equal(sink.lines[0].includes('WARN'), false);
    }
});

test('阶段名必须是写死的常量形状，拼错就抛而不是静默降级', () => {
    const timer = createPhaseTimer({ taskId: 't1', enabled: true, now: clockAt(), write: () => {} });
    assert.throws(() => timer.mark('Fetch Start'), TypeError);
    assert.throws(() => timer.mark(''), TypeError);
    assert.throws(() => timer.mark(null), TypeError);
});

test('明细值脱敏且截断，连接串不会进日志', () => {
    const sink = capture();
    const timer = createPhaseTimer({ taskId: 't1', enabled: true, now: clockAt(), write: sink.write });
    timer.mark('archive_start', { url: 'postgres://user:secret@127.0.0.1:5433/db', note: `a\nb${'x'.repeat(300)}` });
    assert.equal(sink.lines[0].includes('secret'), false);
    assert.equal(sink.lines[0].includes('[redacted-url]'), true);
    assert.equal(sink.lines[0].includes('\n\n'), false);
    assert.ok(sink.lines[0].length < 400);
});

test('noop 秒表与关闭状态等价', () => {
    const timer = createNoopPhaseTimer();
    assert.equal(timer.enabled, false);
    assert.equal(timer.mark('fetch_start'), null);
});

test('开关同时要求诊断开启且非生产环境', () => {
    assert.equal(diagnosticsEnabled({ PAINTTRACK_LOCAL_DIAGNOSTICS: '1', NODE_ENV: 'development' }), true);
    assert.equal(diagnosticsEnabled({ PAINTTRACK_LOCAL_DIAGNOSTICS: '1', NODE_ENV: 'production' }), false);
    assert.equal(diagnosticsEnabled({ NODE_ENV: 'development' }), false);
    assert.equal(diagnosticsEnabled({ PAINTTRACK_LOCAL_DIAGNOSTICS: '0' }), false);
});
