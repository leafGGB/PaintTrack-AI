'use strict';

// #170 试跑派发日志（dispatch log）。
//
// 解决的问题：trialRunPolicy 的计数只活在 Worker 进程内存里，进程一退出就只剩终端一行快照，
// 事后说不清"这个许可到底发了几次请求"。这里把每次派发落成一行。
//
// 刻意不叫 ledger：这个词在本仓库专指账务账本（credit_ledger_events），
// 而 Worker 的账务隔离门禁正是按 credit_/ledger 拦的。两件事混用会让边界变模糊。
//
// 语义边界（不要越界解读）：
// - 一行 = 一次 HTTP 请求**即将发出**，写在派发前；写不进去就不派发（fail-closed），
//   所以"日志里没有"等价于"没发出去"，宁可少记不可漏记；
// - 不是远端调用结果日志：成功/失败/未知仍由 provider_calls 记录；
// - 不是幂等证据，也不含凭据、URL、请求体或响应内容。
//
// 唯一约束 (permit_id, operation, sequence) 是这套日志的核心：
// - 并发或重放写同一序号只会成功一次，不会静默多记；
// - 同一 permitId 在新进程里从 1 重新计数会撞约束并抛 SEQUENCE_CONFLICT，
//   等于拒绝"把上一轮的许可带到下一轮继续用"。
//
// 依赖数据库可用性：写入没有自造超时，DB 卡住时派发会被一并卡住。
// 这是刻意的——审计链断了就不该继续往上打请求。

const TRIAL_DISPATCH_LOG_CODES = Object.freeze({
    UNAVAILABLE: 'TRIAL_DISPATCH_LOG_UNAVAILABLE',
    SEQUENCE_CONFLICT: 'TRIAL_DISPATCH_LOG_SEQUENCE_CONFLICT',
});

const OPERATIONS = Object.freeze(['submit', 'query', 'download']);
const UUID_PATTERN = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;
// 刻意不用 `ON CONFLICT (...) DO NOTHING`：Worker 角色只有表级 INSERT，
// 而 PostgreSQL 在 `ON CONFLICT` 推断阶段仍要求额外的表权限，实测直接报
// 「对表 trial_dispatch_log 权限不够」（42501），整轮试跑因此被 fail-closed 挡住且一次请求都没发出。
// 给 Worker 补 SELECT 能修好，但那等于把「Worker 不能读回派发日志」的边界拆掉；
// 这里改为依赖唯一索引抛 23505，再折算成同一个稳定码——语义不变，权限不变。
const RECORD_SQL = `INSERT INTO trial_dispatch_log (permit_id, task_id, operation, sequence)
    VALUES ($1, $2, $3, $4)`;
const UNIQUE_VIOLATION = '23505';

// task_id 只用于事后归属，不参与配额判断。
// 因此非法值一律降级为 NULL 而不抛错：这里抛错会被策略层当成"记账失败"从而整轮停机，
// 等于让一个对账字段把真实请求憋回去。降级保留派发记录，丢失的只是"能归到哪个任务"，
// 而且这种行在对账工具里会被单独统计为"不可归属"，不会静默消失。
function normalizeTaskId(taskId) {
    if (typeof taskId !== 'string') return null;
    return UUID_PATTERN.test(taskId) ? taskId : null;
}

function logError(code) {
    const error = new Error(code);
    error.code = code;
    error.retryable = false;
    return error;
}

function createTrialDispatchLog({ pool } = {}) {
    if (!pool || typeof pool.query !== 'function') throw new TypeError('pool with query() is required');

    // 写入失败一律折算成同一个稳定错误码：调用方只需要判断"能不能继续派发"。
    // 刻意不保留驱动层原始错误——里面可能带连接串或主机名，而这条路径会进日志。
    async function record({ permitId, taskId = null, operation, sequence } = {}) {
        if (typeof permitId !== 'string' || permitId.trim() === '' || permitId.trim().length > 128) {
            throw new TypeError('permitId must be a non-empty string up to 128 characters');
        }
        if (!OPERATIONS.includes(operation)) throw new TypeError(`unsupported trial operation: ${operation}`);
        if (!Number.isInteger(sequence) || sequence <= 0) throw new TypeError('sequence must be a positive integer');

        let result;
        try {
            result = await pool.query(RECORD_SQL, [permitId.trim(), normalizeTaskId(taskId), operation, sequence]);
        } catch (error) {
            // 只读驱动错误码做分类，消息与连接串一律不带出去：这条路径会进日志。
            // 23505 是 (permit_id, operation, sequence) 唯一索引的并发/重放冲突；
            // 主键也是唯一的，但 id 由数据库随机生成，撞上它的概率可以忽略。
            if (error && error.code === UNIQUE_VIOLATION) {
                throw logError(TRIAL_DISPATCH_LOG_CODES.SEQUENCE_CONFLICT);
            }
            throw logError(TRIAL_DISPATCH_LOG_CODES.UNAVAILABLE);
        }
        // 只有明确 0 行才算冲突：驱动未返回 rowCount 时不臆测。
        if (result && result.rowCount === 0) {
            throw logError(TRIAL_DISPATCH_LOG_CODES.SEQUENCE_CONFLICT);
        }
        return Object.freeze({ recorded: true });
    }

    return Object.freeze({ record });
}

module.exports = {
    TRIAL_DISPATCH_LOG_CODES,
    createTrialDispatchLog,
};
