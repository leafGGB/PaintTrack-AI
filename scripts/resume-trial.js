'use strict';

// 受门禁的恢复编排入口：定位任务 -> 预演回收 ->（显式 --apply）启动既有恢复 Worker。
// 默认只读预演，绝不提交 Provider 请求；真实查询仍由 resume-trial-worker.js
// 按当次 permit 在每个 HTTP 请求前核销。

const { spawnSync } = require('node:child_process');
const { Client } = require('pg');
const { parseDatabaseTarget } = require('../lib/server/db/testIsolation');

const UUID_PATTERN = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;
const DATABASE_PATTERN = /^pt_local_auth_ci_[0-9a-f]{12}$/;

function fail(message, code = 2) {
    process.stderr.write(`RESUME_ORCHESTRATION_FAILED ${message}\n`);
    return code;
}

function parseArgs(argv) {
    const options = {
        taskId: null, databaseUrl: null, adminUrl: process.env.LOCAL_DATABASE_ADMIN_URL || '',
        credentialFile: null, permitId: null, queries: null, downloads: 0,
        model: null, resolution: null, aspectRatio: null, apply: false,
        reclaimContent: false, reopenProviderUnknown: false, timeoutMs: 600000,
    };
    for (let index = 0; index < argv.length; index += 1) {
        const token = argv[index];
        const next = () => {
            const value = argv[index + 1];
            if (value === undefined || value.startsWith('--')) throw new Error(`${token} 缺少取值`);
            index += 1;
            return value;
        };
        if (token === '--apply') options.apply = true;
        else if (token === '--reclaim-content') options.reclaimContent = true;
        else if (token === '--reopen-provider-unknown') options.reopenProviderUnknown = true;
        else if (token === '--task') options.taskId = next().trim();
        else if (token === '--database-url') options.databaseUrl = next().trim();
        else if (token === '--admin-url') options.adminUrl = next().trim();
        else if (token === '--credential-file') options.credentialFile = next().trim();
        else if (token === '--permit') options.permitId = next().trim();
        else if (token === '--queries') options.queries = Number(next());
        else if (token === '--downloads') options.downloads = Number(next());
        else if (token === '--model') options.model = next().trim();
        else if (token === '--resolution') options.resolution = next().trim();
        else if (token === '--aspect-ratio') options.aspectRatio = next().trim();
        else if (token === '--timeout-ms') options.timeoutMs = Number(next());
        else throw new Error(`未知参数 ${token}`);
    }
    if (!UUID_PATTERN.test(options.taskId || '')) throw new Error('--task 必须是 UUID');
    if (!options.adminUrl) throw new Error('需要 --admin-url 或 LOCAL_DATABASE_ADMIN_URL');
    if (!Number.isInteger(options.queries) || options.queries <= 0) throw new Error('--queries 必须是正整数');
    if (options.downloads !== 0) throw new Error('恢复入口固定 --downloads 0，视频内容读取计入 query');
    if (typeof options.permitId !== 'string' || options.permitId === '') throw new Error('--permit 必须给出当次许可编号');
    if (options.apply && (typeof options.credentialFile !== 'string' || options.credentialFile === '')) {
        throw new Error('--apply 必须给出 --credential-file');
    }
    if (!options.apply && options.credentialFile !== null && options.credentialFile === '') {
        throw new Error('--credential-file 不能为空');
    }
    if (!options.apply && options.reopenProviderUnknown) throw new Error('--reopen-provider-unknown 需要配合 --apply');
    if (!options.apply && options.reclaimContent === false) throw new Error('预演必须显式说明 --reclaim-content 或其它恢复模式');
    return options;
}

function adminTarget(raw) {
    const target = parseDatabaseTarget(raw);
    if (!target.loopback || target.port !== 5433 || target.database !== 'postgres' || target.username !== 'postgres') {
        throw new Error('管理员连接必须是本机 loopback:5433/postgres 的 postgres 身份');
    }
    return target;
}

function targetDatabaseUrl(adminUrl, database) {
    const url = new URL(adminUrl);
    url.pathname = `/${database}`;
    url.search = '';
    url.hash = '';
    return url.href;
}

async function locateTaskDatabase(adminUrl, taskId) {
    const admin = new Client({ connectionString: adminUrl, connectionTimeoutMillis: 5000 });
    await admin.connect();
    try {
        const databases = (await admin.query(
            "SELECT datname FROM pg_database WHERE datname ~ '^pt_local_auth_ci_[0-9a-f]{12}$' ORDER BY datname",
        )).rows.map((row) => row.datname).filter((name) => DATABASE_PATTERN.test(name));
        const matches = [];
        for (const database of databases) {
            const client = new Client({ connectionString: targetDatabaseUrl(adminUrl, database), connectionTimeoutMillis: 5000 });
            try {
                await client.connect();
                const result = await client.query('SELECT id, status, task_type FROM generation_tasks WHERE id = $1', [taskId]);
                if (result.rowCount) matches.push({ database, task: result.rows[0] });
            } catch {
                // 旧 schema/不可连库不应阻塞其它受控隔离库的定位。
            } finally {
                await client.end().catch(() => {});
            }
        }
        if (matches.length === 0) throw new Error('目标任务未在受控隔离库中找到');
        if (matches.length > 1) throw new Error('目标任务匹配多个隔离库，拒绝自动选择');
        return matches[0];
    } finally {
        await admin.end().catch(() => {});
    }
}

function runNodeScript(script, args, { env = process.env } = {}) {
    const result = spawnSync(process.execPath, [script, ...args], {
        cwd: require('node:path').resolve(__dirname, '..'),
        env,
        encoding: 'utf8',
        stdio: ['ignore', 'pipe', 'pipe'],
    });
    if (result.stdout) process.stdout.write(result.stdout);
    if (result.stderr) process.stderr.write(result.stderr);
    return result;
}

function requiredArg(value, flag) {
    if (value === null || value === undefined || value === '') throw new Error(`缺少 ${flag}`);
    return String(value);
}

async function run(argv, { runScript = runNodeScript, locate = locateTaskDatabase } = {}) {
    let options;
    try {
        options = parseArgs(argv);
        adminTarget(options.adminUrl);
    } catch (error) {
        return fail(error.message);
    }

    let located;
    try {
        if (options.databaseUrl) {
            const target = parseDatabaseTarget(options.databaseUrl);
            if (!target.loopback || target.port !== 5433 || !DATABASE_PATTERN.test(target.database)) {
                throw new Error('显式 --database-url 必须是本机 loopback:5433 的 pt_local_auth_ci_<12hex> 隔离库');
            }
            located = { database: target.database };
        } else {
            located = await locateTaskDatabase(options.adminUrl, options.taskId);
        }
    } catch (error) {
        return fail(error.message);
    }
    if (!DATABASE_PATTERN.test(located.database)) return fail('目标数据库必须是 pt_local_auth_ci_<12hex> 隔离库');

    const databaseUrl = options.databaseUrl || targetDatabaseUrl(options.adminUrl, located.database);
    const resumeArgs = [
        '--task', options.taskId,
        '--database-url', databaseUrl,
    ];
    if (options.reclaimContent) resumeArgs.push('--reclaim-content');
    if (options.reopenProviderUnknown) resumeArgs.push('--reopen-provider-unknown');
    if (options.apply) resumeArgs.push('--apply');

    process.stdout.write(`RESUME_ORCHESTRATION mode=${options.apply ? 'apply' : 'preview'} task=${options.taskId} database=${located.database}\n`);
    process.stdout.write('RESUME_ORCHESTRATION submissions=0 downloads=0\n');
    const requeue = runScript(require('node:path').join(__dirname, 'resume-trial-task.js'), resumeArgs);
    if (requeue.status !== 0) return requeue.status || 1;
    if (!options.apply) {
        process.stdout.write('RESUME_ORCHESTRATION next=确认预演输出后，使用同一参数追加 --apply\n');
        return 0;
    }

    const workerArgs = [
        '--task', options.taskId,
        '--admin-url', options.adminUrl,
        '--credential-file', requiredArg(options.credentialFile, '--credential-file'),
        '--permit', options.permitId,
        '--queries', String(options.queries),
        '--downloads', '0',
        '--submissions', '0',
        '--timeout-ms', String(options.timeoutMs),
    ];
    for (const [flag, value] of [['--model', options.model], ['--resolution', options.resolution], ['--aspect-ratio', options.aspectRatio]]) {
        if (value !== null && value !== '') workerArgs.push(flag, value);
    }
    const worker = runScript(require('node:path').join(__dirname, 'resume-trial-worker.js'), workerArgs, {
        env: { ...process.env, LOCAL_DATABASE_ADMIN_URL: options.adminUrl },
    });
    return worker.status === null || worker.status === undefined ? 1 : worker.status;
}

if (require.main === module) {
    run().then((code) => { process.exitCode = code; }).catch((error) => {
        process.exitCode = fail(error.message);
    });
}

module.exports = { DATABASE_PATTERN, parseArgs, adminTarget, targetDatabaseUrl, locateTaskDatabase, run };
