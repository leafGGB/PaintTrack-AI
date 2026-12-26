'use strict';

// #170 派发日志对账 CLI：只读，不写库、不发任何上游请求。
//
// 用法：
//   node scripts/reconcile-trial-dispatch.js --database-url <url> --permit <permitId>
//   node scripts/reconcile-trial-dispatch.js --database-url <url> --task <uuid> [--json]
//
// 只允许连 loopback:5433 的隔离库（与清理脚本同一白名单），避免误连生产；
// 连接后立刻开启只读事务，任何写操作都会在数据库侧被拒绝，而不是靠"我只写了 SELECT"这句承诺。
//
// 退出码：0 = 有结果且无 error；1 = 矛盾或缺表；2 = 参数/执行错误；3 = 无数据。

const { Client } = require('pg');
const { parseDatabaseTarget } = require('../lib/server/db/testIsolation');
const { reconcileDispatchLog } = require('../lib/server/providers/trialDispatchReconcile');

const UUID_PATTERN = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;

function parseArgs(argv) {
    const args = { json: false, permitId: null, taskId: null, databaseUrl: null };
    for (let i = 0; i < argv.length; i += 1) {
        const flag = argv[i];
        const next = () => {
            const value = argv[i + 1];
            if (value === undefined || value.startsWith('--')) throw new Error(`${flag} 缺少取值`);
            i += 1;
            return value;
        };
        if (flag === '--json') args.json = true;
        else if (flag === '--permit') args.permitId = next().trim();
        else if (flag === '--task') args.taskId = next().trim();
        else if (flag === '--database-url') args.databaseUrl = next();
        else throw new Error(`未知参数：${flag}`);
    }
    if (!args.databaseUrl) {
        args.databaseUrl = process.env.TRIAL_RECONCILE_DATABASE_URL || '';
    }
    if (!args.databaseUrl) throw new Error('需要 --database-url 或环境变量 TRIAL_RECONCILE_DATABASE_URL');
    if (!args.permitId && !args.taskId) throw new Error('至少需要 --permit 或 --task 之一');
    if (args.permitId && args.permitId.length > 128) throw new Error('permitId 超过 128 字符');
    if (args.taskId && !UUID_PATTERN.test(args.taskId)) throw new Error('--task 必须是 UUID');
    return args;
}

// 从派发日志行里收集任务号。列名必须用 pg 返回的 snake_case `task_id`：
// 写成 `taskId` 会静默拿到 undefined，于是按 permit 查询时永远取不到调用记录，
// 报告里就变成"有派发但无对应调用"的假告警——首次用真实样本对账时暴露。
// `--task` 模式之所以一直正常，是因为显式任务号会把空数组补上。
function collectTaskIds(rows, taskId) {
    const ids = new Set((Array.isArray(rows) ? rows : []).map((row) => row.task_id).filter(Boolean));
    if (taskId) ids.add(taskId);
    return [...ids];
}

function localOnlyUrl(value) {
    const target = parseDatabaseTarget(value);
    if (!target.loopback || target.port !== 5433) {
        throw new Error('对账只允许连接本机 loopback:5433 隔离库');
    }
    const url = new URL(value);
    url.search = '';
    url.hash = '';
    return url.href;
}

const DISPATCH_SQL = `SELECT permit_id, task_id, operation, sequence, dispatched_at
    FROM trial_dispatch_log
    WHERE ($1::text IS NULL OR permit_id = $1)
      AND ($2::uuid IS NULL OR task_id = $2)
    ORDER BY permit_id, operation, sequence`;

const CALLS_SQL = `SELECT task_id, attempt_no, status, provider_job_id, recovery_attempts
    FROM provider_calls
    WHERE task_id = ANY($1::uuid[])
    ORDER BY task_id, attempt_no`;

function formatReport(report, { permitOnly = false, empty = report.verdict === 'no_data', sequenceScope = 'permit' } = {}) {
    const lines = [];
    if (empty) {
        // 零行时 consistent 只说"没有矛盾"，绝不等于"核对通过"——两者混淆会让报告产生假绿。
        lines.push('没有任何可对账记录：既没有派发日志行，也没有对应调用记录。');
        lines.push('判定：无数据（不是 consistent，也不构成任何核对结论）');
        return lines.join('\n');
    }
    lines.push(`总计：submit ${report.totals.submit} / query ${report.totals.query} / download ${report.totals.download}`
        + `（共 ${report.totals.dispatches} 行，其中 ${report.totals.unattributed} 行不可归属）`);
    lines.push(`判定：${report.verdict}`);
    for (const task of report.tasks) {
        const callText = task.calls.length === 0
            ? '无调用记录'
            : task.calls.map((c) => `#${c.attemptNo}=${c.status}`).join(', ');
        lines.push(`- 任务 ${task.taskId}`);
        lines.push(`    派发 submit ${task.dispatches.submit} / query ${task.dispatches.query} / download ${task.dispatches.download}`);
        lines.push(`    调用 ${callText}`);
    }
    if (report.findings.length === 0) lines.push('发现：无');
    else {
        lines.push('发现：');
        for (const finding of report.findings) {
            const where = [finding.permitId && `permit=${finding.permitId}`, finding.taskId && `task=${finding.taskId}`]
                .filter(Boolean).join(' ');
            lines.push(`  [${finding.severity}] ${finding.code}${where ? ` (${where})` : ''}: ${finding.detail}`);
        }
    }
    if (sequenceScope === 'task') lines.push('任务视图只含部分派发，序号完整性请按 --permit 核对。');
    if (permitOnly) {
        // provider_calls 没有 permit 字段，因此按 permit 查时，"有调用但零派发"的任务根本不会出现在结果里。
        // 这段话是给读报告的人看的：consistent 在这里只代表"能看到的都对得上"，不代表"没有缺口"。
        lines.push('注意：本次按 permit 查询，只能覆盖该 permit 下已产生派发的任务；'
            + '"有调用记录却零派发"的任务不在视野内，需要按 --task 逐个核对。');
    }
    return lines.join('\n');
}

async function main(argv = process.argv.slice(2), { ClientType = Client, write = (text) => process.stdout.write(text) } = {}) {
    const args = parseArgs(argv);
    const client = new ClientType({ connectionString: localOnlyUrl(args.databaseUrl), connectionTimeoutMillis: 5000 });
    const sequenceScope = args.taskId ? 'task' : 'permit';
    await client.connect();
    try {
        // 只读事务是硬保证：即便后续有人往这里加写语句，也会被数据库拒绝。
        await client.query('BEGIN READ ONLY');
        // 先确认表在不在：日志上线前的隔离库（例如 #170 唯一成功出图那一轮）根本没有这张表，
        // 直接查会抛 relation does not exist，读起来像脚本坏了，而事实是"那一轮无从对账"。
        const presence = await client.query("SELECT to_regclass('public.trial_dispatch_log') AS log, to_regclass('public.provider_calls') AS calls");
        const missing = Object.entries(presence.rows[0]).filter(([, value]) => value === null).map(([key]) => key);
        if (missing.length > 0) {
            await client.query('ROLLBACK');
            const missingTables = missing.map((key) => (key === 'log' ? 'trial_dispatch_log' : 'provider_calls'));
            write(args.json
                ? `${JSON.stringify({ verdict: 'unavailable', missingTables }, null, 2)}\n`
                : `无法对账：该库缺少 ${missingTables.join(', ')}。请核对隔离库的迁移状态。\n`);
            return 1;
        }
        const dispatch = await client.query(DISPATCH_SQL, [args.permitId, args.taskId]);
        const taskIds = collectTaskIds(dispatch.rows, args.taskId);
        const calls = taskIds.length === 0
            ? { rows: [] }
            : await client.query(CALLS_SQL, [taskIds]);
        await client.query('ROLLBACK');

        const report = reconcileDispatchLog({
            sequenceScope,
            dispatchRows: dispatch.rows.map((row) => ({
                permitId: row.permit_id,
                taskId: row.task_id,
                operation: row.operation,
                sequence: row.sequence,
            })),
            providerCalls: calls.rows.map((row) => ({
                taskId: row.task_id,
                attemptNo: row.attempt_no,
                status: row.status,
                providerJobId: row.provider_job_id,
                recoveryAttempts: row.recovery_attempts,
            })),
        });

        const permitOnly = Boolean(args.permitId) && !args.taskId;
        const empty = report.verdict === 'no_data';
        write(args.json
            ? `${JSON.stringify({
                scope: {
                    permitId: args.permitId,
                    taskId: args.taskId,
                    // JSON 消费方同样需要知道这些盲区，不能只写在人类可读文本里。
                    empty,
                    sequenceScope,
                    caveat: permitOnly
                        ? 'permit 视图看不到"有调用记录却零派发"的任务，需按 --task 核对'
                        : null,
                },
                ...report,
            }, null, 2)}\n`
            : `${formatReport(report, { permitOnly, empty, sequenceScope })}\n`);
        if (empty) return 3;
        return report.verdict === 'contradictory' ? 1 : 0;
    } finally {
        await client.end().catch(() => {});
    }
}

if (require.main === module) {
    main().then((code) => { process.exitCode = code; }).catch((error) => {
        process.stderr.write(`${error.message}\n`);
        process.exitCode = 2;
    });
}

module.exports = { parseArgs, localOnlyUrl, formatReport, collectTaskIds, main };
