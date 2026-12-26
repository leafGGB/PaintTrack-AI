'use strict';

// #170 本机真实**视频**试跑的 Worker。
//
// 与 `local-real-image-worker.js` 共用可信宿主装配，差别有四处，都是视频特有的：
// 1) descriptor / catalog 换成真实 MyVigna 视频档（`localVideoTrialProfile`）；
// 2) 领取与路由自检的 taskType 是 `video.generate`，探测载荷带 `durationMs`；
// 3) 结果取回走需要鉴权的 `/v1/videos/{id}/content`，在门禁里计 `query` 而不是 `download`，
//    所以本档允许 `PAINTTRACK_TRIAL_DOWNLOADS=0`——0 才是如实的许可形状；
// 4) 视频生成明显慢于生图，轮询按指南"前 2 分钟 5 秒、之后 15 秒"，且窗口长度是输入：
//    次数由 `videoPollPlan` 从窗口反推，提交前先与许可核对（覆盖不了就拒绝启动）。
//
// 不设默认模型/时长/清晰度：视频各档位写法不同，猜默认值最容易在真实轮次里
// 撞 `invalid_resolution` 白烧额度。缺配置直接拒绝启动。

const path = require('node:path');

const root = path.resolve(__dirname, '..');
const { resolveVideoProfile } = require('../lib/server/tasks/localVideoTrialProfile');
const { assertPermitCoversPlan, planVideoPolling, pollingOptions, resolvePollBudget } = require('../lib/server/tasks/videoPollPlan');
const { controlledImageOwner } = require('../lib/server/tasks/controlledImageDevelopment');
const { createFileObjectStore } = require('../lib/server/storage/fileObjectStore');
const { createLocalTrialCredentialSource } = require('../lib/server/providers/trialCredentialSource');
const { createTrialDispatchLog } = require('../lib/server/providers/trialDispatchLog');
const { createTrialRunPolicy, trialPolicySnapshotLine, withPolicySnapshot } = require('../lib/server/providers/trialRunPolicy');
const { registerStopSignals } = require('../lib/server/worker/stopSignals');
const { bootstrapWorker } = require('../lib/server/worker');
const { createTrialTaskProcessor } = require('../lib/server/worker/taskExecutor');

function positiveInteger(value, name) {
    const parsed = Number(value);
    if (!Number.isInteger(parsed) || parsed <= 0) throw new Error(`REAL_VIDEO_${name}_INVALID`);
    return parsed;
}

function nonNegativeInteger(value, name) {
    const parsed = Number(value);
    if (!Number.isInteger(parsed) || parsed < 0) throw new Error(`REAL_VIDEO_${name}_INVALID`);
    return parsed;
}

// `/content` 下载的独立预算。缺省不设：适配器沿用 timeoutMs（60 秒），保持既有行为。
// 显式给出时必须落在 [1s, 180s]——上限与适配器一致，避免"放宽到无限"变成新的卡死点。
const MAX_CONTENT_TIMEOUT_MS = 180000;
function contentTimeout(value) {
    const raw = typeof value === 'string' ? value.trim() : '';
    if (raw === '') return undefined;
    if (!/^[0-9]+$/.test(raw)) throw new Error('REAL_VIDEO_CONTENT_TIMEOUT_INVALID');
    const parsed = Number(raw);
    if (!Number.isSafeInteger(parsed) || parsed < 1000 || parsed > MAX_CONTENT_TIMEOUT_MS) {
        throw new Error('REAL_VIDEO_CONTENT_TIMEOUT_INVALID');
    }
    return parsed;
}

// 轮询节奏与次数换算集中在 lib（可单测）：前 2 分钟每 5 秒、之后 15 秒，
// 次数由"想要多长的窗口"反推，并在提交前与许可核对（见 videoPollPlan）。

async function run() {
    if (typeof process.send !== 'function' || !process.connected) throw new Error('REAL_VIDEO_IPC_REQUIRED');
    const environment = process.env;
    if (environment.PAINTTRACK_LOCAL_REAL_VIDEO !== '1') throw new Error('REAL_VIDEO_MODE_REQUIRED');
    const profile = resolveVideoProfile(environment);
    if (!profile || profile.mode !== 'video') throw new Error('REAL_VIDEO_PROFILE_REQUIRED');
    const databaseUrl = environment.PAINTTRACK_WORKER_DATABASE_URL;
    const ownerId = controlledImageOwner(environment, databaseUrl, 'worker');
    const resumeTaskId = environment.PAINTTRACK_TRIAL_RESUME_TASK_ID;
    if (resumeTaskId !== undefined && !/^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(resumeTaskId)) {
        throw new Error('REAL_VIDEO_RESUME_TASK_INVALID');
    }
    // 恢复档按设计不会产生新提交，提交额度允许为 0；普通档仍必须给正数。
    const approvedSubmissions = resumeTaskId
        ? nonNegativeInteger(environment.PAINTTRACK_TRIAL_SUBMISSIONS, 'SUBMISSIONS')
        : positiveInteger(environment.PAINTTRACK_TRIAL_SUBMISSIONS, 'SUBMISSIONS');
    const approvedQueries = positiveInteger(environment.PAINTTRACK_TRIAL_QUERIES, 'QUERIES');
    // 视频没有重定向链：轮询与 content GET 都计 query，下载额度如实为 0。
    const approvedDownloads = nonNegativeInteger(environment.PAINTTRACK_TRIAL_DOWNLOADS, 'DOWNLOADS');
    if (!environment.PAINTTRACK_TRIAL_CREDENTIAL_FILE) throw new Error('REAL_VIDEO_CREDENTIAL_FILE_REQUIRED');

    // 先用窗口长度算出需要多少次查询，再和许可核对：许可不够就当场拒绝启动。
    // 否则会出现"跑到第 59 次被门禁拦住"——那时已提交、已计费，却拿不回结果。
    const plan = assertPermitCoversPlan(planVideoPolling(resolvePollBudget(environment)), approvedQueries);
    process.stderr.write(
        `REAL_VIDEO_POLL_PLAN budgetMs=${plan.budgetMs} attempts=${plan.attempts}`
        + ` requiredQueries=${plan.requiredQueries} approvedQueries=${approvedQueries}\n`,
    );

    const permitId = environment.PAINTTRACK_TRIAL_PERMIT_ID;
    if (typeof permitId !== 'string' || permitId.trim() === '' || permitId.length > 128) {
        throw new Error('REAL_VIDEO_PERMIT_REQUIRED');
    }

    let trialPolicy = null;
    const writePolicySnapshot = (phase) => {
        if (!trialPolicy) return;
        try {
            process.stderr.write(`${trialPolicySnapshotLine(phase, trialPolicy)}\n`);
        } catch { /* 计数日志不是任务的一部分 */ }
    };
    const credentialSource = createLocalTrialCredentialSource({
        environment,
        rootDirectory: root,
        expectedReference: profile.descriptor,
    });
    const objectStore = createFileObjectStore({ rootDirectory: environment.PAINTTRACK_ASSET_STORAGE_ROOT });
    const downloadBudgetMs = contentTimeout(environment.PAINTTRACK_VIDEO_CONTENT_TIMEOUT_MS);
    if (downloadBudgetMs !== undefined) {
        process.stderr.write(`REAL_VIDEO_CONTENT_TIMEOUT contentTimeoutMs=${downloadBudgetMs}\n`);
    }

    let lifecycle;
    let stopping = false;
    const stop = () => { stopping = true; lifecycle?.revoke(); };
    const onMessage = (message) => { if (message === 'real-video-stop') stop(); };
    process.on('message', onMessage);
    process.once('disconnect', stop);
    // Ctrl+C 会同时送到父进程和这个子进程；不接管就会当场退出，收尾与 stop 快照全丢。
    const disposeStopSignals = registerStopSignals(process, stop);
    try {
        await bootstrapWorker({
            databaseUrl,
            descriptor: profile.descriptor,
            approvedBindings: [profile.descriptor],
            secretResolver: credentialSource.secretResolver,
            objectStore,
            trustedCatalog: profile.catalog,
            logicalModelId: profile.logicalModelId,
            approvedOwnerId: ownerId,
            checkStartupDatabase: true,
            taskType: 'video.generate',
            probeParameters: { durationMs: profile.durationMs },
            ...(downloadBudgetMs === undefined ? {} : { videoAdapterOptions: { contentTimeoutMs: downloadBudgetMs } }),
            ...(resumeTaskId ? { onlyTaskId: resumeTaskId } : {}),
            onHostLifecycle(control) {
                lifecycle = control;
                if (stopping || !process.connected) stop();
                else process.send('real-video-ready', error => { if (error) stop(); });
            },
        }, {
            createTaskProcessor: (options) => {
                if (!trialPolicy) {
                    trialPolicy = createTrialRunPolicy({
                        permitId,
                        approvedSubmissions,
                        approvedQueries,
                        approvedDownloads,
                        dispatchLog: createTrialDispatchLog({ pool: options.pool }),
                        resumeTaskId: resumeTaskId ?? null,
                    });
                    writePolicySnapshot('start');
                    if (resumeTaskId) process.stderr.write(`REAL_TRIAL_RESUME task=${resumeTaskId}\n`);
                }
                return withPolicySnapshot(createTrialTaskProcessor({
                    ...options,
                    trialPolicy,
                    // 次数由窗口长度反推（见 videoPollPlan）；调用前已和许可核对过。
                    poll: pollingOptions(plan),
                }), writePolicySnapshot);
            },
        });
    } finally {
        disposeStopSignals();
        writePolicySnapshot('stop');
        process.removeListener('message', onMessage);
        process.removeListener('disconnect', stop);
        if (process.connected) process.disconnect();
    }
}

run().catch((error) => {
    // 只报失败标记与错误码，不打印任何环境值或凭据。
    // 带上 code：否则"许可不够覆盖窗口"这类前置失败和一个未知崩溃在终端里长得一模一样。
    const code = error && typeof error.code === 'string' && error.code !== '' ? ` code=${error.code}` : '';
    process.stderr.write(`REAL_VIDEO_WORKER_FAILED${code}\n`);
    process.exitCode = 1;
    if (process.connected) process.disconnect();
});
