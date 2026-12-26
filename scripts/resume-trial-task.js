'use strict';

// #170 已付费作业恢复 CLI：把"失败但调用仍已受理"的任务放回队列，让 Worker 用同一供应商任务号重取结果。
//
// 用法：
//   node scripts/resume-trial-task.js --task <uuid> --database-url <url>          # 预演（默认）
//   node scripts/resume-trial-task.js --task <uuid> --database-url <url> --apply  # 真正改状态
//
// 可选 `--reopen-provider-unknown`：允许把"调用失败了、但原因是我们无法归类"（PROVIDER_UNKNOWN）
// 的调用也开回 accepted。默认关闭——不接受这个参数时，该错误码仍按不可恢复处理。
// 仅在根因已定位到本地缺口（例如 2026-11-25 视频适配器状态白名单缺 `in_progress`）时使用；
// 它不是"重试一切上游异常"的开关，提交额度仍为 0。
//
// 默认只预演：与真跑走同一条校验/UPDATE 路径，最后整体回滚，因此"预演通过"不会和"真跑通过"分叉。
// 只允许连 loopback:5433 的隔离库（与对账/清理脚本同一白名单），避免误改非本机库。
//
// 可选 `--reclaim-content`：作业已经产出、只是本地没把文件取回来（例如 `/content` 下载超时）时，
// 允许把任务再排一次队取回内容，**不占用恢复预算**（它不是"再执行一次"，不会产生新提交）。
// 该路径只接受调用仍为 `accepted` 的情形；调用一旦被上游判失败，重开就是替上游翻案，仍会被拒。
// 数据库约束 `attempts <= max_attempts + resume_count` 保证它最多只能再被领取一次，不会变成无限重试。
//
// 本脚本不派发任何上游请求；真正取回结果要另外起 `npm run dev:real-trial` 并带上
// PAINTTRACK_TRIAL_RESUME_TASK_ID=<task>，由当次许可核销查询与下载次数。
//
// 退出码：0 = 预演通过或已完成；1 = 前置条件不满足（拒绝执行）；2 = 参数或连接问题。

const { Pool } = require('pg');
const { parseDatabaseTarget } = require('../lib/server/db/testIsolation');
const { requeueTaskForResume, TaskResumeError } = require('../lib/server/worker/taskResume');

const UUID_PATTERN = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;

function parseArgs(argv) {
    const args = { taskId: null, databaseUrl: null, apply: false, json: false, reopenUnclassified: false, reclaimContent: false };
    for (let i = 0; i < argv.length; i += 1) {
        const flag = argv[i];
        const next = () => {
            const value = argv[i + 1];
            if (value === undefined || value.startsWith('--')) throw new Error(`${flag} 缺少取值`);
            i += 1;
            return value;
        };
        if (flag === '--apply') args.apply = true;
        else if (flag === '--json') args.json = true;
        // 显式开启"未归类失败也可重开"。默认关闭：不加这个参数时，PROVIDER_UNKNOWN 仍被拒绝，
        // 这样"上游说不清"不会被悄悄当成"可以重试"。只在根因已定位到本地映射缺口时使用。
        else if (flag === '--reopen-provider-unknown') args.reopenUnclassified = true;
        // 只取回内容：不占恢复预算，且只接受仍为 accepted 的调用。
        else if (flag === '--reclaim-content') args.reclaimContent = true;
        else if (flag === '--task') args.taskId = next().trim();
        else if (flag === '--database-url') args.databaseUrl = next();
        else throw new Error(`未知参数：${flag}`);
    }
    if (!args.databaseUrl) args.databaseUrl = process.env.PAINTTRACK_TRIAL_RESUME_DATABASE_URL || '';
    if (!args.databaseUrl) throw new Error('需要 --database-url 或环境变量 PAINTTRACK_TRIAL_RESUME_DATABASE_URL');
    if (!args.taskId) throw new Error('需要 --task');
    if (!UUID_PATTERN.test(args.taskId)) throw new Error('--task 必须是 UUID');
    return args;
}

function localOnlyUrl(value) {
    const target = parseDatabaseTarget(value);
    if (!target.loopback || target.port !== 5433) {
        throw new Error('恢复只允许连接本机 loopback:5433 隔离库');
    }
    const url = new URL(value);
    url.search = '';
    url.hash = '';
    return url.href;
}

async function main() {
    const args = parseArgs(process.argv.slice(2));
    const connectionString = localOnlyUrl(args.databaseUrl);
    const pool = new Pool({ connectionString, max: 1 });
    let outcome;
    try {
        outcome = await requeueTaskForResume(pool, {
            taskId: args.taskId,
            commit: args.apply === true,
            allowUnclassified: args.reopenUnclassified === true,
            reclaimContent: args.reclaimContent === true,
        });
    } finally {
        await pool.end().catch(() => {});
    }

    if (args.json) {
        process.stdout.write(`${JSON.stringify(outcome)}\n`);
    } else {
        process.stdout.write(`task=${outcome.taskId}\n`);
        process.stdout.write(`status=${outcome.status}\n`);
        process.stdout.write(`attempts=${outcome.attempts}\n`);
        // 人工恢复次数（本次之后）。自动预算 = attempts - resume_count，两者要一起看才不会误读。
        process.stdout.write(`resume_count=${outcome.resumeCount}\n`);
        // 额满的内容取回会额外补一个领取名额（max_attempts +1）：不打印就会让人以为
        // "resume_count 没涨、预算也没动，为什么这次能领出来"。
        process.stdout.write(`max_attempts=${outcome.maxAttempts}\n`);
        process.stdout.write(`call=${outcome.callId}\n`);
        process.stdout.write(`provider_job_id=${outcome.providerJobId}\n`);
        process.stdout.write(`previous_task_error=${outcome.previousError ?? '-'}\n`);
        // 调用被本地误判成 failed 时，这里会显示"从哪个错误码开回 accepted"，
        // 避免读者以为这次恢复只是单纯重新排队。
        process.stdout.write(outcome.reopened
            ? `reopened_call=${outcome.reopened.from}->accepted (${outcome.reopened.errorCode})\n`
            : 'reopened_call=-\n');
        // 只有显式加了开关才会走到这里：把"未知状态被本地误判"这件事写清楚，
        // 避免事后看记录时以为 PROVIDER_UNKNOWN 已默认允许重开。
        if (outcome.reopened && outcome.reopened.errorCode === 'PROVIDER_UNKNOWN') {
            process.stdout.write('reopened_unclassified=explicit(--reopen-provider-unknown)\n');
        }
        // 上一任持有者的租约到期后，worker_id/lease_token 会留在 accepted 行上；
        // 这里如实打印"清掉了谁的过期租约"，而不是让人误以为调用一直无人持有。
        process.stdout.write(outcome.released
            ? `released_lease=${outcome.released.previousWorkerId ?? '-'}@${outcome.released.leaseExpiredAt}\n`
            : 'released_lease=-\n');
        // 内容取回：不递增恢复次数，因此要写明这是哪条路径，避免把 resume_count 没涨当成没恢复。
        if (outcome.contentReclaim) {
            process.stdout.write('reclaim=content-only（不占用恢复预算，随后仍只允许被领取一次）\n');
        }
        // 额满时为这次取回补的领取名额。不显式打印的话，事后只能看到 max_attempts 变了，
        // 却不知道是谁、为什么改的。
        if (outcome.claimSlotGranted) {
            process.stdout.write(`claim_slot=granted(max_attempts ${outcome.maxAttempts - 1} -> ${outcome.maxAttempts})\n`);
        }
        process.stdout.write(`committed=${outcome.committed}\n`);
        if (outcome.committed) {
            process.stdout.write('next=运行 scripts/resume-trial-worker.js（复用同一隔离库）\n');
        } else {
            process.stdout.write('next=确认无误后加 --apply 真正改状态\n');
        }
    }
}

main().catch((error) => {
    if (error instanceof TaskResumeError) {
        process.stderr.write(`RESUME_REJECTED ${error.code} ${error.message}\n`);
        process.exitCode = 1;
        return;
    }
    // 参数与连接问题只报错误类别，不回显连接串。
    process.stderr.write(`RESUME_FAILED ${error && error.message ? error.message : 'unknown'}\n`);
    process.exitCode = 2;
});
