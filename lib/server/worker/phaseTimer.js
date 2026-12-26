'use strict';

// 阶段秒表：只回答"什么时候到了哪一段"，不回答"是否超时"。
//
// 为什么不做阈值判断：真实事故里那段空转是 170 秒，但下一次可能是 3 秒、也可能是 900 秒，
// 任何写死的数字都会在下一次误判。排障要的是"卡在哪一段"，不是"有没有超过某个数"。
// 所以这里只有 phase + at + deltaMs + totalMs，没有比较、没有告警、没有默认阈值。
//
// 输出与既有诊断共用开关（PAINTTRACK_LOCAL_DIAGNOSTICS=1），生产环境与默认配置下完全不输出。

const PHASE_PATTERN = /^[a-z][a-z0-9_]{0,31}$/;
const MAX_DETAIL_LENGTH = 120;

function diagnosticsEnabled(environment = process.env) {
    return environment.PAINTTRACK_LOCAL_DIAGNOSTICS === '1' && environment.NODE_ENV !== 'production';
}

// 默认时钟同时给出墙钟（人能读）与单调时间（算间隔不会被系统时间调整污染）。
function systemClock() {
    return {
        iso: new Date().toISOString(),
        mono: Number(process.hrtime.bigint() / 1000000n),
    };
}

function sanitizeDetail(value) {
    return String(value)
        .replace(/[\r\n]+/g, ' ')
        // 与其它诊断保持一致：连接串/URL 一律脱敏，避免把凭据打进终端。
        .replace(/(?:postgres(?:ql)?|https?):\/\/\S+/gi, '[redacted-url]')
        .slice(0, MAX_DETAIL_LENGTH);
}

function createPhaseTimer({
    taskId = '-',
    enabled = diagnosticsEnabled(),
    now = systemClock,
    write = (line) => process.stderr.write(line),
} = {}) {
    if (typeof taskId !== 'string' || taskId.trim() === '') {
        throw new TypeError('taskId must be a non-empty string');
    }
    if (typeof now !== 'function') throw new TypeError('now must be a function');
    if (typeof write !== 'function') throw new TypeError('write must be a function');
    const startedAt = now();
    let lastMono = startedAt.mono;
    const marks = [];

    return Object.freeze({
        get enabled() {
            return enabled;
        },
        // marks 给测试与将来可能的落库用；对外输出只有 stderr 一行。
        get marks() {
            return marks.slice();
        },
        mark(phase, detail) {
            if (!enabled) return null;
            if (typeof phase !== 'string' || !PHASE_PATTERN.test(phase)) {
                // 阶段名是写死的常量，非法值只可能是代码写错，因此按编程错误抛出，
                // 而不是静默改成 unknown 让日志失去分辨力。
                throw new TypeError(`phase must match ${PHASE_PATTERN}`);
            }
            const stamp = now();
            const deltaMs = stamp.mono - lastMono;
            lastMono = stamp.mono;
            const totalMs = stamp.mono - startedAt.mono;
            const mark = Object.freeze({ phase, deltaMs, totalMs });
            marks.push(mark);
            const extra = detail && typeof detail === 'object'
                ? Object.keys(detail).filter((key) => PHASE_PATTERN.test(key))
                    .map((key) => ` ${key}=${sanitizeDetail(detail[key])}`)
                    .join('')
                : '';
            write(`LOCAL_TASK_PHASE taskId=${taskId} phase=${phase} at=${stamp.iso} deltaMs=${deltaMs} totalMs=${totalMs}${extra}\n`);
            return mark;
        },
    });
}

// 未开启诊断时用这个：调用方不必到处写 if，行为与 null 检查等价。
function createNoopPhaseTimer() {
    return createPhaseTimer({ enabled: false });
}

module.exports = { createPhaseTimer, createNoopPhaseTimer, diagnosticsEnabled };
