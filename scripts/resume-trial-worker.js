'use strict';

// 恢复已付费作业的运行器：复用**既有**隔离库，fork 同一个真实试跑 Worker，
// 把点名的那个任务从 queued 跑完（查询 → 下载 → 归档）。
//
// 为什么不用 `dev:real-trial`：受控启动器带 `--real-trial` 时强制新建随机库
// （`CONTROLLED_IMAGE_FRESH_TARGET_REQUIRED`），而恢复必须接上原库里的
// `provider_job_id`。那条「受控模式只进全新库」的护栏是防止误连他人库的，
// 这里不改它，改为把 Worker 单独拉起来——装配代码仍然只有一份。
//
// 本脚本自身不派发上游请求：真正的计数与放行全在 `createTrialRunPolicy` 里，
// 由 Worker 在每次 HTTP 前核销并写 `trial_dispatch_log`。

const path = require('node:path');
const fs = require('node:fs');
const crypto = require('node:crypto');
const { fork } = require('node:child_process');
const { parseDatabaseTarget } = require('../lib/server/db/testIsolation');

const UUID_PATTERN = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;
const LOCAL_DATABASE_PATTERN = /^pt_local_auth_ci_[0-9a-f]{12}$/;

function fail(message) {
    process.stderr.write(`${message}\n`);
    process.exit(2);
}

function parseArgs(argv) {
    const options = {
        taskId: null, databaseUrl: null, adminUrl: null, credentialFile: null, permitId: null,
        queries: null, downloads: 0, submissions: 0, model: null, timeoutMs: 600000,
        resolution: null, aspectRatio: null,
    };
    for (let index = 0; index < argv.length; index += 1) {
        const token = argv[index];
        const next = () => {
            const value = argv[index + 1];
            if (value === undefined || value.startsWith('--')) fail(`缺少 ${token} 的值`);
            index += 1;
            return value;
        };
        if (token === '--task') options.taskId = next().trim();
        else if (token === '--database-url') options.databaseUrl = next().trim();
        else if (token === '--admin-url') options.adminUrl = next().trim();
        else if (token === '--credential-file') options.credentialFile = path.resolve(next().trim());
        else if (token === '--permit') options.permitId = next().trim();
        else if (token === '--queries') options.queries = Number(next());
        else if (token === '--downloads') options.downloads = Number(next());
        else if (token === '--submissions') options.submissions = Number(next());
        else if (token === '--model') options.model = next().trim();
        else if (token === '--resolution') options.resolution = next().trim();
        else if (token === '--aspect-ratio') options.aspectRatio = next().trim();
        else if (token === '--timeout-ms') options.timeoutMs = Number(next());
        else fail(`未知参数 ${token}`);
    }
    if (!UUID_PATTERN.test(options.taskId || '')) fail('--task 必须是 UUID');
    if (!Number.isInteger(options.queries) || options.queries <= 0) fail('--queries 必须是正整数');
    if (!Number.isInteger(options.downloads) || options.downloads < 0) fail('--downloads 必须是非负整数');
    if (!Number.isInteger(options.timeoutMs) || options.timeoutMs <= 0) fail('--timeout-ms 必须是正整数');
    if (options.submissions !== 0) fail('恢复已受理任务只允许 --submissions 0，拒绝再次提交');
    if (typeof options.permitId !== 'string' || options.permitId === '') fail('--permit 必须给出当次许可编号');
    if (typeof options.credentialFile !== 'string' || !fs.existsSync(options.credentialFile)) fail('--credential-file 不存在');
    if (!options.adminUrl) options.adminUrl = process.env.LOCAL_DATABASE_ADMIN_URL || '';
    if (!options.adminUrl) fail('需要 LOCAL_DATABASE_ADMIN_URL 以安全派生恢复 Worker 身份');
    return options;
}

// 恢复只允许本机隔离库：与 resume-trial-task.js 同一把尺子，避免把 Worker 指向生产库。
function parseLocalDatabaseUrl(raw) {
    if (typeof raw !== 'string' || raw.trim() === '') fail('--database-url 必须给出');
    let url;
    try {
        url = new URL(raw);
    } catch {
        fail('--database-url 不是合法 URL');
    }
    const database = decodeURIComponent(url.pathname.replace(/^\//, ''));
    const host = url.hostname;
    const port = Number(url.port);
    if (!['127.0.0.1', 'localhost', '::1'].includes(host) || port !== 5433) {
        fail('恢复只允许连接本机 loopback:5433 隔离库');
    }
    if (!LOCAL_DATABASE_PATTERN.test(database)) fail('--database-url 必须指向 pt_local_auth_ci_<12hex> 隔离库');
    // 受控库里 slug 带 `ci_` 前缀：角色叫 pt_local_worker_ci_<hex>，
    // 而资产目录用的是去掉前缀的 hex（启动器按 distSuffix 命名）。
    const suffix = database.slice('pt_local_auth_'.length);
    const hex = suffix.slice('ci_'.length);
    if (decodeURIComponent(url.username) !== `pt_local_worker_${suffix}`) {
        fail('--database-url 必须使用该库的最小权限 Worker 角色');
    }
    return { database, hex, databaseUrl: raw };
}

// 视频恢复参数的唯一解析入口：时长/帧率以任务 payload 为准（那是权威记录），
// 清晰度/比例在历史视频任务里可能没写进 payload，由操作者按原任务显式声明；
// 若 payload 恰好有同名字段，则必须与声明一致，禁止两处互相矛盾。
// 返回 { ok:false, error } 或 { ok:true, parameters }，不抛异常也不退出进程，便于离线测试。
const RESOLUTION_PATTERN = /^(?:\d{3,4}p|2k|\d{3,4}x\d{3,4})$/i;
const ASPECT_RATIO_PATTERN = /^\d{1,2}:\d{1,2}$/;

function resolveVideoResumeParameters({ payload, snapshotModel, model, resolution, aspectRatio }) {
    if (typeof model !== 'string' || model === '') return { ok: false, error: '视频恢复必须显式提供原任务模型名' };
    if (snapshotModel && snapshotModel !== model) return { ok: false, error: '恢复模型与原任务路由快照不一致' };
    if (!payload || typeof payload !== 'object' || payload.durationMs !== 4000 || payload.fps !== 24) {
        return { ok: false, error: '任务 payload 不是已核对的 4 秒 / 24 FPS，拒绝恢复' };
    }
    if (typeof resolution !== 'string' || resolution === '') {
        return { ok: false, error: '视频恢复必须显式提供 --resolution（原任务所用清晰度）' };
    }
    if (typeof aspectRatio !== 'string' || aspectRatio === '') {
        return { ok: false, error: '视频恢复必须显式提供 --aspect-ratio（原任务所用比例）' };
    }
    if (!RESOLUTION_PATTERN.test(resolution)) return { ok: false, error: '--resolution 形态不合法' };
    if (!ASPECT_RATIO_PATTERN.test(aspectRatio)) return { ok: false, error: '--aspect-ratio 必须是 16:9 这类形态' };
    if (payload.resolution !== undefined && payload.resolution !== resolution) {
        return { ok: false, error: '--resolution 与任务 payload 记录不一致' };
    }
    if (payload.aspectRatio !== undefined && payload.aspectRatio !== aspectRatio) {
        return { ok: false, error: '--aspect-ratio 与任务 payload 记录不一致' };
    }
    return {
        ok: true,
        parameters: Object.freeze({ model, durationMs: payload.durationMs, fps: payload.fps, resolution, aspectRatio }),
    };
}

// 许可编号是审计命名空间，不是可以顺手沿用的标签。
// `trial_dispatch_log` 的唯一约束是 (permit_id, operation, sequence)，新进程又从 1 开始计数，
// 所以拿上一轮的编号再跑一次，必然在第一次派发时撞 23505 → TRIAL_DISPATCH_LOG_SEQUENCE_CONFLICT。
// 那次失败会先起 Worker、让任务被领取、再落成 failed，看起来像代码坏了，实际只是编号用错。
// 因此把这件事前移到启动前：没有这张表就核不了，一样拒绝启动（fail-closed），
// 不靠"应该没记录"这种假设放行。
function evaluatePermitReuse({ permitId, hasTable, usedCount }) {
    if (typeof permitId !== 'string' || permitId === '') return { ok: false, error: '--permit 必须给出当次许可编号' };
    if (hasTable !== true) {
        return { ok: false, error: '该库缺少 trial_dispatch_log，无法核对许可编号是否已被使用，拒绝启动' };
    }
    if (!Number.isInteger(usedCount) || usedCount < 0) {
        return { ok: false, error: '派发记录计数不可用，拒绝启动' };
    }
    if (usedCount > 0) {
        return {
            ok: false,
            error: `许可编号 ${permitId} 已有 ${usedCount} 条派发记录，拒绝跨轮复用；请改用本轮新编号（许可不顺延）`,
        };
    }
    return { ok: true };
}

function buildResumeWorkerEnvironment(source, { ownerId, databaseUrl, assetRoot, credentialFile, permitId, taskId, queries, downloads, model, isVideo, videoParameters = null }) {
    const environment = {
        ...source,
        NODE_ENV: 'development',
        PAINTTRACK_LOCAL_CONTROLLED_IMAGE: '1',
        PAINTTRACK_LOCAL_INTERNAL_GUARD: '1',
        PAINTTRACK_LOCAL_REAL_TRIAL: '1',
        PAINTTRACK_CONTROLLED_IMAGE_OWNER: ownerId,
        PAINTTRACK_WORKER_DATABASE_URL: databaseUrl,
        PAINTTRACK_ASSET_STORAGE_ROOT: assetRoot,
        PAINTTRACK_TRIAL_CREDENTIAL_FILE: credentialFile,
        PAINTTRACK_TRIAL_PERMIT_ID: permitId,
        PAINTTRACK_TRIAL_SUBMISSIONS: '0',
        PAINTTRACK_TRIAL_QUERIES: String(queries),
        PAINTTRACK_TRIAL_DOWNLOADS: String(downloads),
        PAINTTRACK_TRIAL_RESUME_TASK_ID: taskId,
        PAINTTRACK_LOCAL_DIAGNOSTICS: '1',
        ...(isVideo ? { PAINTTRACK_LOCAL_REAL_VIDEO: '1' } : {}),
        ...(isVideo && model ? { PAINTTRACK_VIDEO_MODEL: model } : {}),
        ...(!isVideo && model ? { PAINTTRACK_TRIAL_MODEL: model } : {}),
    };
    for (const key of [
        'LOCAL_DATABASE_ADMIN_URL', 'DATABASE_URL', 'MIGRATION_DATABASE_URL',
        'PAINTTRACK_TRIAL_SUBMISSIONS', 'PAINTTRACK_TRIAL_QUERIES', 'PAINTTRACK_TRIAL_DOWNLOADS',
        'PAINTTRACK_TRIAL_PERMIT_ID', 'PAINTTRACK_TRIAL_RESUME_TASK_ID',
    ]) {
        if (key in environment) delete environment[key];
    }
    environment.PAINTTRACK_TRIAL_PERMIT_ID = permitId;
    environment.PAINTTRACK_TRIAL_SUBMISSIONS = '0';
    environment.PAINTTRACK_TRIAL_QUERIES = String(queries);
    environment.PAINTTRACK_TRIAL_DOWNLOADS = String(downloads);
    environment.PAINTTRACK_TRIAL_RESUME_TASK_ID = taskId;
    if (isVideo) {
        if (!videoParameters || typeof videoParameters !== 'object') {
            throw new TypeError('videoParameters are required for a video resume');
        }
        environment.PAINTTRACK_VIDEO_MODEL = videoParameters.model || model;
        environment.PAINTTRACK_VIDEO_DURATION_MS = String(videoParameters.durationMs);
        environment.PAINTTRACK_VIDEO_RESOLUTION = videoParameters.resolution;
        environment.PAINTTRACK_VIDEO_ASPECT_RATIO = videoParameters.aspectRatio;
        environment.PAINTTRACK_VIDEO_FPS = String(videoParameters.fps);
        if (typeof source.PAINTTRACK_VIDEO_POLL_BUDGET_MS === 'string') {
            environment.PAINTTRACK_VIDEO_POLL_BUDGET_MS = source.PAINTTRACK_VIDEO_POLL_BUDGET_MS;
        }
        // 下载预算是传输层设置，不是许可计数：只有操作者显式给出才透传，
        // 缺省仍由适配器用 60 秒，避免"恢复顺手放宽超时"这种隐形行为。
        if (typeof source.PAINTTRACK_VIDEO_CONTENT_TIMEOUT_MS === 'string'
            && source.PAINTTRACK_VIDEO_CONTENT_TIMEOUT_MS.trim() !== '') {
            environment.PAINTTRACK_VIDEO_CONTENT_TIMEOUT_MS = source.PAINTTRACK_VIDEO_CONTENT_TIMEOUT_MS.trim();
        }
    }
    return environment;
}

function makeWorkerConnection(adminRaw, database, role, password) {
    let target;
    try {
        target = parseDatabaseTarget(adminRaw);
    } catch {
        fail('LOCAL_DATABASE_ADMIN_URL_INVALID');
    }
    if (!target.loopback || target.port !== 5433 || target.database !== 'postgres' || target.username !== 'postgres') {
        fail('管理员连接必须是本机 loopback:5433/postgres 的 postgres 身份');
    }
    const url = new URL(adminRaw);
    url.username = role;
    url.password = password;
    url.pathname = `/${database}`;
    url.search = '';
    url.hash = '';
    return url.href;
}

module.exports = {
    buildResumeWorkerEnvironment, makeWorkerConnection, parseLocalDatabaseUrl,
    resolveVideoResumeParameters, evaluatePermitReuse,
};

async function main() {
    const options = parseArgs(process.argv.slice(2));
    const adminRaw = options.adminUrl;
    const adminTarget = parseDatabaseTarget(adminRaw);
    if (!adminTarget.loopback || adminTarget.port !== 5433 || adminTarget.database !== 'postgres'
        || adminTarget.username !== 'postgres') fail('LOCAL_DATABASE_ADMIN_URL_INVALID');
    const database = options.databaseUrl ? parseLocalDatabaseUrl(options.databaseUrl).database : null;
    const root = path.resolve(__dirname, '..');
    // 凭据不允许落在仓库目录树内：这条规则在凭据源里也有一份，这里只是提前给出可读的错误。
    if (options.credentialFile.startsWith(root + path.sep)) fail('凭据文件不得位于仓库目录内');

    const { Client } = require('pg');
    const adminClient = new Client({ connectionString: adminRaw, connectionTimeoutMillis: 5000 });
    await adminClient.connect();
    let targetDatabase = database;
    if (!targetDatabase) {
        const rows = await adminClient.query(
            `SELECT datname FROM pg_database WHERE datname ~ '^pt_local_auth_ci_[0-9a-f]{12}$' ORDER BY datname`,
        );
        const found = [];
        for (const row of rows.rows) {
            const candidate = new Client({
                connectionString: (() => { const url = new URL(adminRaw); url.pathname = `/${row.datname}`; url.search = ''; url.hash = ''; return url.href; })(),
                connectionTimeoutMillis: 5000,
            });
            try {
                await candidate.connect();
                const task = (await candidate.query('SELECT 1 FROM generation_tasks WHERE id = $1', [options.taskId])).rowCount;
                if (task) found.push(row.datname);
            } catch { /* 库可能是旧结构或不可连；继续扫描，不输出错误内容 */ }
            finally { await candidate.end().catch(() => {}); }
        }
        if (found.length !== 1) {
            await adminClient.end().catch(() => {});
            fail(found.length === 0 ? '目标任务未在受控隔离库中找到' : '目标任务匹配多个隔离库，拒绝自动选择');
        }
        targetDatabase = found[0];
    }
    if (!LOCAL_DATABASE_PATTERN.test(targetDatabase)) fail('目标隔离库名称不符合受控库格式');
    const target = { database: targetDatabase, hex: targetDatabase.slice(-12) };
    const targetAdminUrl = (() => { const url = new URL(adminRaw); url.pathname = `/${target.database}`; url.search = ''; url.hash = ''; return url.href; })();
    let ownerId;
    let taskType;
    let taskVideoParameters = null;
    let preflightState;
    const targetClient = new Client({ connectionString: targetAdminUrl, connectionTimeoutMillis: 5000 });
    try {
        await targetClient.connect();
        // 启动前先证明这个许可编号是"本轮新的"。放在任务读取之前：这是最便宜、
        // 也最该先否定的一条，且必须在 ALTER ROLE / fork Worker 之前发生。
        const permitPresence = (await targetClient.query(
            "SELECT to_regclass('public.trial_dispatch_log') AS present",
        )).rows[0];
        const hasPermitTable = Boolean(permitPresence && permitPresence.present);
        const permitUsage = hasPermitTable
            ? (await targetClient.query(
                'SELECT count(*)::int AS used FROM trial_dispatch_log WHERE permit_id = $1',
                [options.permitId],
            )).rows[0]
            : null;
        const permitCheck = evaluatePermitReuse({
            permitId: options.permitId,
            hasTable: hasPermitTable,
            usedCount: permitUsage ? permitUsage.used : 0,
        });
        if (!permitCheck.ok) fail(permitCheck.error);
        process.stderr.write(`RESUME_PERMIT_FRESH permit=${options.permitId} existing_dispatches=0\n`);
        const task = (await targetClient.query(
            'SELECT id, status, owner_id, task_type, payload, route_snapshot, lease_token FROM generation_tasks WHERE id = $1',
            [options.taskId],
        )).rows[0];
        if (!task) fail('任务不存在');
        if (task.status !== 'queued') fail(`任务状态是 ${task.status}，恢复要求 queued（先用 resume-trial-task.js --apply）`);
        if (task.lease_token) fail('任务仍被其它 Worker 持有租约，拒绝抢跑');
        if (!['image.generate', 'video.generate'].includes(task.task_type)) fail('只支持恢复 image.generate 或 video.generate');
        ownerId = task.owner_id;
        taskType = task.task_type;
        if (taskType === 'video.generate') {
            const payload = task.payload && typeof task.payload === 'object' ? task.payload : {};
            const snapshot = task.route_snapshot && typeof task.route_snapshot === 'object' ? task.route_snapshot : {};
            const resolved = resolveVideoResumeParameters({
                payload,
                snapshotModel: snapshot.upstreamModelName,
                model: options.model,
                resolution: options.resolution,
                aspectRatio: options.aspectRatio,
            });
            if (!resolved.ok) fail(resolved.error);
            const videoParameters = resolved.parameters;
            process.stderr.write(`RESUME_TASK_PARAMETERS model=${videoParameters.model} durationMs=${videoParameters.durationMs}`
                + ` fps=${videoParameters.fps} resolution=${videoParameters.resolution}`
                + ` aspectRatio=${videoParameters.aspectRatio}`
                + ` payload_resolution=${payload.resolution === undefined ? 'absent' : 'matched'}`
                + ` payload_aspect=${payload.aspectRatio === undefined ? 'absent' : 'matched'}\n`);
            taskVideoParameters = videoParameters;
        }
        const call = (await targetClient.query(
            `SELECT id, status, provider_job_id, lease_token FROM provider_calls
              WHERE task_id = $1 ORDER BY attempt_no DESC LIMIT 1`,
            [options.taskId],
        )).rows[0];
        if (!call) fail('任务下没有调用记录');
        if (call.status !== 'accepted') fail(`最近一次调用状态是 ${call.status}，恢复只接受 accepted`);
        if (!call.provider_job_id) fail('调用没有供应商任务号，拒绝续接');
        if (call.lease_token) fail('调用仍被其它 Worker 持有租约，拒绝抢跑');
        preflightState = { callId: call.id, jobId: call.provider_job_id };
    } finally {
        await targetClient.end().catch(() => {});
        await adminClient.end().catch(() => {});
    }

    const assetRoot = path.join(root, '.local-assets', `controlled-${target.hex}`);
    if (!fs.existsSync(assetRoot)) fail('该库对应的资产根目录不存在，拒绝写入未知位置');
    process.stderr.write(
        `RESUME_PLAN task=${options.taskId} db=${target.database} call=${preflightState.callId}`
        + ` job=${preflightState.jobId} limits=${options.submissions}/${options.queries}/${options.downloads}\n`,
    );

    const isVideo = taskType === 'video.generate';
    if (isVideo && options.downloads !== 0) fail('视频恢复的内容读取计入 query，--downloads 必须为 0');
    if (!isVideo && options.downloads <= 0) fail('图片恢复需要正数 --downloads');
    const workerRole = `pt_local_worker_ci_${target.hex}`;
    const workerPassword = crypto.randomBytes(32).toString('hex');
    const roleClient = new Client({ connectionString: adminRaw, connectionTimeoutMillis: 5000 });
    try {
        await roleClient.connect();
        const role = (await roleClient.query('SELECT rolname FROM pg_roles WHERE rolname = $1', [workerRole])).rows[0];
        if (!role) fail('目标隔离库的 Worker 角色不存在');
        if (!/^[0-9a-f]{64}$/.test(workerPassword)) fail('恢复 Worker 密码格式校验失败');
        await roleClient.query(`ALTER ROLE "${workerRole}" WITH PASSWORD '${workerPassword}'`);
    } catch {
        fail('无法验证或更新本机隔离库 Worker 身份');
    } finally {
        await roleClient.end().catch(() => {});
    }
    const workerDatabaseUrl = makeWorkerConnection(adminRaw, target.database, workerRole, workerPassword);
    target.databaseUrl = workerDatabaseUrl;
    const workerScript = isVideo ? 'local-real-video-worker.js' : 'local-real-image-worker.js';
    const workerEnvironment = buildResumeWorkerEnvironment(process.env, {
        ownerId,
        databaseUrl: workerDatabaseUrl,
        assetRoot,
        credentialFile: options.credentialFile,
        permitId: options.permitId,
        taskId: options.taskId,
        queries: options.queries,
        downloads: options.downloads,
        model: options.model,
        isVideo,
        videoParameters: taskVideoParameters,
    });
    const child = fork(path.join(__dirname, workerScript), [], {
        cwd: root,
        env: workerEnvironment,
        stdio: ['ignore', 'inherit', 'inherit', 'ipc'],
    });

    const waitForReady = new Promise((resolve, reject) => {
        const readyMessage = taskType === 'video.generate' ? 'real-video-ready' : 'real-image-ready';
        const onMessage = (message) => {
            if (message === readyMessage) resolve();
        };
        child.on('message', onMessage);
        child.once('exit', (code) => reject(new Error(`WORKER_EXITED_BEFORE_READY code=${code}`)));
    });

    const stopMessage = taskType === 'video.generate' ? 'real-video-stop' : 'real-image-stop';
    const stop = () => { if (child.connected) child.send(stopMessage); };
    try {
        await waitForReady;
        process.stderr.write('RESUME_WORKER_READY\n');
        // 轮询等待任务落定；Worker 自己受许可次数约束，这里只观察不干预。
        const deadline = Date.now() + options.timeoutMs;
        const watcher = new Client({ connectionString: target.databaseUrl, connectionTimeoutMillis: 5000 });
        await watcher.connect();
        let finalState = null;
        try {
            while (Date.now() < deadline) {
                // 只读 generation_tasks：Worker 角色对 trial_dispatch_log 没有 SELECT 权限，
                // 在这里 join 它会直接 42501，把正在跑的 Worker 一起拖死（本轮踩过）。
                // 派发次数由运维用管理员连接事后核对，不塞进这条监控路径。
                const row = (await watcher.query(
                    'SELECT status, result, last_error FROM generation_tasks WHERE id = $1',
                    [options.taskId],
                )).rows[0];
                process.stderr.write(`RESUME_STATE status=${row.status}\n`);
                if (row.status === 'succeeded' || row.status === 'failed' || row.status === 'cancelled') {
                    finalState = row;
                    break;
                }
                if (child.exitCode !== null) throw new Error(`WORKER_EXITED code=${child.exitCode}`);
                await new Promise((resolve) => setTimeout(resolve, 2000));
            }
        } finally {
            await watcher.end().catch(() => {});
        }
        stop();
        await new Promise((resolve) => {
            if (child.exitCode !== null) return resolve();
            child.once('exit', resolve);
            setTimeout(() => { child.kill('SIGTERM'); resolve(); }, 15000);
        });
        if (!finalState) fail('等待超时，任务未落定');
        const assetId = finalState.result && typeof finalState.result === 'object' ? finalState.result.assetId : null;
        process.stdout.write(
            `RESUME_RESULT status=${finalState.status}`
            + ` asset=${assetId || '-'} error=${finalState.last_error || '-'}\n`,
        );
        process.exitCode = finalState.status === 'succeeded' && assetId ? 0 : 1;
    } catch (error) {
        stop();
        process.stderr.write(`RESUME_FAILED ${error && error.message ? error.message : 'unknown'}\n`);
        process.exitCode = 1;
    }
}

if (require.main === module) {
    main().catch((error) => {
        process.stderr.write(`RESUME_FAILED ${error && error.message ? error.message : 'unknown'}\n`);
        process.exitCode = 1;
    });
}
