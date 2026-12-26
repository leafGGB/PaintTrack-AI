'use strict';

// 恢复已付费作业的受支持恢复入口。
//
// 背景：结果抓取失败时，执行器把调用记录保持在 accepted 并保留供应商任务号
// （设计意图是"用同一任务号重取结果、不重复计费"），但试用态会把任务直接写成终态 failed。
// 任务一终态，队列就再也不会领取它，供应商侧已计费的结果在本地失去所有正规取回路径。
//
// 这里只做一件事：把这种任务从 failed 放回 queued，让既有 Worker 按原路径续接那次调用。
// 严格限定在"确定没有二次提交风险"的情形：
//   - 只有 failed 任务可以恢复（queued/running/succeeded/cancelled 一律拒绝）；
//   - 最近一次调用必须是 accepted 且已有 provider_job_id（拿得到任务号才谈得上重取）；
//     唯一例外见下方 LOCAL_ONLY_FAILURE：失败原因是本地动作（门禁中断、抓取失败）时，
//     把调用重新开回 accepted——那不是上游的结论，不该被记成上游失败；
//   - 调用当前没有人持有租约、且已过退避窗口（不抢别人正在跑的调用）；
//   - 人工恢复次数未达上限。有取消意图时，只能查询仍为 accepted 的原作业。
//
// 关于"恢复要不要占任务尝试次数"（0035 起）：不占。
// attempts 只在 Worker 领取任务时加一，恢复本身不改它；但恢复后必然要重新被领取，
// 于是必然又加一。若把两者混算，一次与上游无关的本地故障就能吃掉整个重试预算。
// 因此 resume_count 单独计数：自动预算看 `attempts - resume_count`，
// 每次恢复把执行额度上限抬高 1，上界 `resume_count <= max_attempts` 由数据库兜住。
// 本模块在恢复时不派发任何外部请求；调用认领与 recovery_attempts 递增
// 仍由 providerCallLedger.claimProviderCallForRecovery 负责。

const { TASK_STATUS } = require('./taskStateMachine');

const UUID_PATTERN = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;

// 只认"本地没把结果取回来"这一类原因。上游明确判死的失败（例如供应商返回错误终态）
// 不在名单里：那种调用重开等于拿许可去撞同一堵墙，而且会把"上游失败"这个事实涂掉。
const LOCAL_ONLY_FAILURE_CODES = Object.freeze([
    'PROVIDER_GATE_REVOKED',
    'PROVIDER_GATE_CLOSED',
    'PROVIDER_GATE_DRAINING',
    'PROVIDER_GATE_ABORTED',
]);
const RESULT_FETCH_PREFIX = /^RESULT_FETCH_[A-Z0-9_]{1,48}$/;

// "无法归类"的失败既不是上游判死，也不是纯本地中断，因此默认仍拒绝重开：
// 把 PROVIDER_UNKNOWN 无条件放进白名单，等于宣布"所有上游说不清的错误都能重试"。
// 但确有可归因的情形（例如 2026-11-25 视频轮次：适配器状态白名单缺 `in_progress`，
// 把"生成中"判成了未知状态）。这类只能由操作者**显式点名**开启，且命令层面
// 仍要求任务有点名的 provider_job_id、调用无租约、额度只允许查询不允许提交。
const UNCLASSIFIED_FAILURE_CODES = Object.freeze(['PROVIDER_UNKNOWN']);

function isLocalOnlyFailure(code, { allowUnclassified = false } = {}) {
    if (typeof code !== 'string' || code === '') return false;
    if (LOCAL_ONLY_FAILURE_CODES.includes(code) || RESULT_FETCH_PREFIX.test(code)) return true;
    return allowUnclassified === true && UNCLASSIFIED_FAILURE_CODES.includes(code);
}


const RESUME_CODES = Object.freeze({
    TASK_NOT_FOUND: 'RESUME_TASK_NOT_FOUND',
    TASK_NOT_FAILED: 'RESUME_TASK_NOT_FAILED',
    CANCEL_REQUESTED: 'RESUME_CANCEL_REQUESTED',
    // 恢复预算：人工介入次数上限，不是任务执行次数上限。
    // 旧值 RESUME_ATTEMPTS_EXHAUSTED 在 0035 之后不再产生 —— 那时判断依据是 attempts，
    // 而 attempts 已经用尽恰恰是最需要恢复的情形。
    RESUME_BUDGET_EXHAUSTED: 'RESUME_BUDGET_EXHAUSTED',
    CALL_NOT_RESUMABLE: 'RESUME_CALL_NOT_RESUMABLE',
    CALL_IN_FLIGHT: 'RESUME_CALL_IN_FLIGHT',
    CALL_NOT_DUE: 'RESUME_CALL_NOT_DUE',
    UPDATE_REJECTED: 'RESUME_UPDATE_REJECTED',
});

class TaskResumeError extends Error {
    constructor(code, message) {
        super(message);
        this.name = 'TaskResumeError';
        this.code = code;
    }
}

// 预演用的内部信号：校验与 UPDATE 都走同一条代码路径，最后整体回滚。
// 这样"预演通过"与"真跑通过"不会因为两套判定而分叉。
class ResumeRollback extends Error {
    constructor(conclusion) {
        super('RESUME_DRY_RUN');
        this.name = 'ResumeRollback';
        this.conclusion = conclusion;
    }
}

function assertPool(pool) {
    if (!pool || typeof pool.connect !== 'function') throw new TypeError('pool is required');
}

async function withTransaction(pool, callback) {
    const client = await pool.connect();
    try {
        await client.query('BEGIN');
        const result = await callback(client);
        await client.query('COMMIT');
        return result;
    } catch (error) {
        await client.query('ROLLBACK').catch(() => {});
        throw error;
    } finally {
        client.release();
    }
}

async function resumeWithin(client, taskId, commit, { allowUnclassified = false, reclaimContent = false } = {}) {
    const reclaim = reclaimContent === true;
    const taskResult = await client.query(
        `SELECT id, status, attempts, max_attempts, resume_count, cancel_requested_at, last_error
         FROM generation_tasks
         WHERE id = $1::uuid
         FOR UPDATE`,
        [taskId],
    );
    const task = taskResult.rows[0];
    if (!task) throw new TaskResumeError(RESUME_CODES.TASK_NOT_FOUND, 'Task does not exist');
    // 额满与否要先算出来：它同时决定"这条记录还能不能被领取"，以及下面允许哪些状态进来。
    const claimSlotExhausted = task.attempts - task.resume_count >= task.max_attempts;
    // 僵尸行：额满 + 已经在队列里。它永远过不了领取预过滤（`attempts - resume_count < max_attempts`），
    // 也过不了 CHECK，只能靠人工 SQL 改库——那恰恰是这套门禁最想避免的路径。
    // 既然内容取回能补一个领取名额，就把这种"回收过一次、却一步没走"的行也接进来。
    const reclaimZombie = reclaim && task.status === TASK_STATUS.QUEUED && claimSlotExhausted;
    if (reclaim && task.status === TASK_STATUS.QUEUED && !claimSlotExhausted) {
        throw new TaskResumeError(
            RESUME_CODES.TASK_NOT_FAILED,
            '任务已在队列中且仍有领取名额，直接启动 Worker 即可，不需要内容取回',
        );
    }
    if (task.status !== TASK_STATUS.FAILED && !reclaimZombie) {
        throw new TaskResumeError(
            RESUME_CODES.TASK_NOT_FAILED,
            `Only a failed task can be resumed (current status: ${task.status})`,
        );
    }
    // 判断依据是"人工恢复次数"，不是"执行次数"。
    // attempts 已用尽（attempts - resume_count >= max_attempts）恰恰是恢复的适用场景：
    // 那次失败可能跟上游毫无关系（Worker 卡死、宿主停机），不该因此失去取回付费结果的机会。
    // 上界复用 max_attempts：人工介入最多把执行额度翻一倍，恢复不能比自动重试更宽松。
    //
    // 例外是**内容取回**（reclaimContent，操作者显式点名）：作业已经产出、只是本地没下下来，
    // 这不属于"再执行一次"，因此不吃恢复预算。
    //
    // 但"不吃恢复预算"不等于"不用领取名额"：队列是唯一的入口，被领取时 attempts 必然 +1，
    // 而 `attempts <= max_attempts + resume_count` 的 CHECK 会把额满的行挡在门外
    // ——预过滤 `attempts - resume_count < max_attempts` 更是**直接查不到它**
    // （真实事故：attempts=6 / resume_count=3 / max_attempts=3，Worker 空转十分钟，
    // 一次上游请求都没发出，看起来像"轮询代码坏了"）。
    // 所以额满时由这里显式把上限抬高 1，只为这一次取回留一个领取名额：
    // 不递增 resume_count（恢复次数如实不变），事后再领第二次仍会撞 CHECK。
    // 能走到这一步的前置是操作者点名 + 当次许可，不是自动重试。
    const grantClaimSlot = reclaim && claimSlotExhausted;
    if (!reclaim && task.resume_count >= task.max_attempts) {
        throw new TaskResumeError(
            RESUME_CODES.RESUME_BUDGET_EXHAUSTED,
            'Task has no resume left; each resume adds exactly one more execution allowance',
        );
    }

    const callResult = await client.query(
        `SELECT id, status, provider_job_id, last_error_code, worker_id, available_at, lease_expires_at
         FROM provider_calls
         WHERE task_id = $1::uuid
         ORDER BY attempt_no DESC, created_at DESC
         LIMIT 1
         FOR UPDATE`,
        [taskId],
    );
    const call = callResult.rows[0];
    if (!call) throw new TaskResumeError(RESUME_CODES.CALL_NOT_RESUMABLE, 'Task has no provider call to resume');
    if (typeof call.provider_job_id !== 'string' || call.provider_job_id === '') {
        // submitting/unknown 没有任务号：供应商侧成没成立都无从判断，续接就是赌二次提交。
        throw new TaskResumeError(
            RESUME_CODES.CALL_NOT_RESUMABLE,
            `Only a call with a provider job id can be resumed (current status: ${call.status})`,
        );
    }
    // 内容取回只认"调用仍处于 accepted"这一种状态：它不重开任何被判失败的调用，
    // 只把"结果没取回来"这件事再做一次。调用一旦被上游判失败，重开就是替上游翻案。
    // 这条判定放在通用可恢复判定之前，是为了让拒绝原因直接说明"内容取回"的边界，
    // 而不是被笼统的 "Call status failed is not resumable" 盖住。
    if (reclaim && call.status !== 'accepted') {
        throw new TaskResumeError(
            RESUME_CODES.CALL_NOT_RESUMABLE,
            `内容取回只接受仍处于 accepted 的调用（当前 ${call.status}）`,
        );
    }
    if (task.cancel_requested_at !== null && task.cancel_requested_at !== undefined
        && !(reclaim && call.status === 'accepted' && typeof call.provider_job_id === 'string' && call.provider_job_id !== '')) {
        throw new TaskResumeError(RESUME_CODES.CANCEL_REQUESTED, 'A cancelled task may only resume querying its accepted provider job');
    }
    if (call.status !== 'accepted'
        && !(call.status === 'failed' && isLocalOnlyFailure(call.last_error_code, { allowUnclassified }))) {
        throw new TaskResumeError(
            RESUME_CODES.CALL_NOT_RESUMABLE,
            `Call status ${call.status} is not resumable (${call.last_error_code || 'no error code'})`,
        );
    }
    // 租约过期的"持有者"不是持有者。真实事故：任务被护栏判失败时调用记录停在第 6 次尝试的
    // accepted 上，worker_id/lease_token 都还在，但租约早已过期——只看"有没有 worker_id"
    // 会把这种可以正常续接的作业永久判成 CALL_IN_FLIGHT。
    // lease_expires_at 为空时仍按"有人持有"处理：状态不明时宁可拒绝，也不抢跑。
    const leaseExpiresAt = call.lease_expires_at instanceof Date ? call.lease_expires_at : null;
    const leaseExpired = leaseExpiresAt !== null && leaseExpiresAt.getTime() <= Date.now();
    if (call.worker_id !== null && call.worker_id !== undefined && !leaseExpired) {
        throw new TaskResumeError(RESUME_CODES.CALL_IN_FLIGHT, 'Another worker holds this provider call');
    }
    const availableAt = call.available_at instanceof Date ? call.available_at.getTime() : null;
    if (availableAt !== null && availableAt > Date.now()) {
        throw new TaskResumeError(RESUME_CODES.CALL_NOT_DUE, 'Provider call is still inside its backoff window');
    }

    // 本地原因造成的 failed 要开回 accepted：上游作业还在，这条记录的唯一诚实状态是
    // "已受理、结果未取回"。条件写成乐观并发（status + 原错误码同时匹配），
    // 期间若有人改过这一行就拒绝，而不是覆盖别人的结论。
    let reopened = null;
    if (call.status === 'failed') {
        const reopen = await client.query(
            `UPDATE provider_calls
             SET status = 'accepted',
                 available_at = now(),
                 worker_id = NULL,
                 lease_token = NULL,
                 lease_expires_at = NULL,
                 updated_at = now()
             WHERE id = $1::uuid
               AND status = 'failed'
               AND last_error_code IS NOT DISTINCT FROM $2
             RETURNING id, status`,
            [call.id, call.last_error_code],
        );
        if (reopen.rowCount !== 1) {
            throw new TaskResumeError(RESUME_CODES.UPDATE_REJECTED, 'Provider call changed while reopening');
        }
        reopened = { from: call.status, errorCode: call.last_error_code };
    }

    // 已受理、租约已过期：把上一任持有者留下的 worker_id/lease_token 清掉，
    // 否则 Worker 认领时会撞见"这条记录还挂在别人名下"。条件里再压一次租约到期，
    // 即使有人在这两条语句之间续了租约，也只会更新 0 行而不会误抢。
    let released = null;
    if (call.status === 'accepted' && leaseExpired) {
        const release = await client.query(
            `UPDATE provider_calls
             SET worker_id = NULL,
                 lease_token = NULL,
                 lease_expires_at = NULL,
                 available_at = now(),
                 updated_at = now()
             WHERE id = $1::uuid
               AND status = 'accepted'
               AND lease_expires_at IS NOT NULL
               AND lease_expires_at <= now()
             RETURNING id`,
            [call.id],
        );
        if (release.rowCount !== 1) {
            throw new TaskResumeError(RESUME_CODES.UPDATE_REJECTED, 'Provider call lease changed while resuming');
        }
        released = { previousWorkerId: call.worker_id ?? null, leaseExpiredAt: leaseExpiresAt.toISOString() };
    }

    const updated = await client.query(
        `UPDATE generation_tasks
         SET status = $2,
             available_at = now(),
             resume_count = CASE WHEN $4::boolean THEN resume_count ELSE resume_count + 1 END,
             max_attempts = CASE WHEN $5::boolean THEN max_attempts + 1 ELSE max_attempts END,
             lease_token = NULL,
             lease_expires_at = NULL,
             worker_id = NULL,
             completed_at = NULL,
             last_error = NULL,
             updated_at = now()
         WHERE id = $1::uuid AND status = $3
         RETURNING id, status, attempts, resume_count, max_attempts`,
        // $3 用读到的原状态而不是写死 'failed'：僵尸行本来就是 queued，
        // 而乐观并发守卫要的正是"期间没人改过这一行"。
        [taskId, TASK_STATUS.QUEUED, task.status, reclaim, grantClaimSlot],
    );
    if (updated.rowCount !== 1) {
        throw new TaskResumeError(RESUME_CODES.UPDATE_REJECTED, 'Task status changed while resuming');
    }

    const conclusion = Object.freeze({
        taskId,
        status: updated.rows[0].status,
        attempts: updated.rows[0].attempts,
        // 本次恢复之后的人工恢复次数；自动预算仍看 attempts - resumeCount。
        resumeCount: updated.rows[0].resume_count,
        callId: call.id,
        providerJobId: call.provider_job_id,
        // 任务行上的原因会被清空（避免"排队中却带着旧错误"），
        // 真正的审计记录留在 provider_calls.last_error_code。
        previousError: task.last_error ?? null,
        // 非 null 表示这次恢复同时把一条被本地误判为 failed 的调用开回了 accepted。
        reopened,
        // 非 null 表示清掉了一任已过期持有者（任务被判失败时留下的 worker_id/lease_token）。
        released,
        // 本次是否是"只取回内容、不占恢复预算"的那条窄路。
        contentReclaim: reclaim,
        // 额满时是否为这次取回补了一个领取名额（max_attempts +1）。为 true 说明
        // 这条记录的自动预算早已用尽，多出来的那一次只属于内容取回，不再有第二次。
        claimSlotGranted: grantClaimSlot,
        // 更新后的执行额度上限：能看到 3→4 这种变化，避免把 resume_count 没涨误读成"预算没动"。
        maxAttempts: updated.rows[0].max_attempts,
    });
    if (commit !== true) throw new ResumeRollback(conclusion);
    return conclusion;
}

// 返回可直接打印的恢复结论；commit=false 时在同一事务里做完全部校验与 UPDATE 后整体回滚。
async function requeueTaskForResume(pool, { taskId, commit = true, allowUnclassified = false, reclaimContent = false } = {}) {
    assertPool(pool);
    if (typeof taskId !== 'string' || !UUID_PATTERN.test(taskId)) {
        throw new TypeError('taskId must be a UUID');
    }
    if (typeof commit !== 'boolean') throw new TypeError('commit must be a boolean');
    if (typeof allowUnclassified !== 'boolean') throw new TypeError('allowUnclassified must be a boolean');
    if (typeof reclaimContent !== 'boolean') throw new TypeError('reclaimContent must be a boolean');

    try {
        const conclusion = await withTransaction(pool, (client) => resumeWithin(client, taskId, commit, { allowUnclassified, reclaimContent }));
        return Object.freeze({ ...conclusion, committed: true });
    } catch (error) {
        if (error instanceof ResumeRollback) return Object.freeze({ ...error.conclusion, committed: false });
        throw error;
    }
}

module.exports = {
    RESUME_CODES,
    TaskResumeError,
    isLocalOnlyFailure,
    requeueTaskForResume,
};
