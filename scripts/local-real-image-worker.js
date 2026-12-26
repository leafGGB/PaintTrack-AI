'use strict';

// #170 本机真实单图试跑的 Worker。
//
// 与 `local-controlled-image-worker.js` 共用可信宿主装配，差别只有三点：
// 1) descriptor / catalog 换成真实 MyVigna 单图档（`localImageTrialProfile`）；
// 2) 凭据从仓库外的本机文件读一次，经 secretResolver 注入，不落日志；
// 3) 处理器换成 `createTrialTaskProcessor`，按当次许可的次数核销，异常即停。
//
// 轮询次数与许可的 query 次数一致（不会先耗尽门禁再报超时）；
// 间隔刻意拉长到 5s→15s，让有限的查询次数覆盖足够长的生成时间。

const path = require('node:path');

const root = path.resolve(__dirname, '..');
const { resolveProfile } = require('../lib/server/tasks/localImageTrialProfile');
const { controlledTaskTypeFor } = require('../lib/server/tasks/controlledTrialProfile');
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
    if (!Number.isInteger(parsed) || parsed <= 0) throw new Error(`REAL_IMAGE_${name}_INVALID`);
    return parsed;
}

function nonNegativeInteger(value, name) {
    const parsed = Number(value);
    if (!Number.isInteger(parsed) || parsed < 0) throw new Error(`REAL_IMAGE_${name}_INVALID`);
    return parsed;
}

async function run() {
    if (typeof process.send !== 'function' || !process.connected) throw new Error('REAL_IMAGE_IPC_REQUIRED');
    const environment = process.env;
    if (environment.PAINTTRACK_LOCAL_REAL_TRIAL !== '1') throw new Error('REAL_IMAGE_MODE_REQUIRED');
    // 模型名来自环境（缺省 gpt-image-2.6-flare），与 Next 侧目录同源。
    const profile = resolveProfile(environment);
    if (profile.mode !== 'real') throw new Error('REAL_IMAGE_PROFILE_REQUIRED');
    const databaseUrl = environment.PAINTTRACK_WORKER_DATABASE_URL;
    const ownerId = controlledImageOwner(environment, databaseUrl, 'worker');
    // 恢复已付费作业：只在本次许可里点名一个任务，Worker 也只领取这一个任务。
    // 不给这个变量就是普通的"全新提交"档，门禁语义完全不变。
    const resumeTaskId = environment.PAINTTRACK_TRIAL_RESUME_TASK_ID;
    if (resumeTaskId !== undefined && !/^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(resumeTaskId)) {
        throw new Error('REAL_IMAGE_RESUME_TASK_INVALID');
    }
    // 恢复档按设计不会产生新提交，所以提交额度允许为 0（0 才是如实的许可形状）；
    // 普通档仍必须给正数。这个区别只在这里解析，真正的判定仍由策略层负责。
    const approvedSubmissions = resumeTaskId
        ? nonNegativeInteger(environment.PAINTTRACK_TRIAL_SUBMISSIONS, 'SUBMISSIONS')
        : positiveInteger(environment.PAINTTRACK_TRIAL_SUBMISSIONS, 'SUBMISSIONS');
    const approvedQueries = positiveInteger(environment.PAINTTRACK_TRIAL_QUERIES, 'QUERIES');
    const approvedDownloads = positiveInteger(environment.PAINTTRACK_TRIAL_DOWNLOADS, 'DOWNLOADS');
    if (!environment.PAINTTRACK_TRIAL_CREDENTIAL_FILE) throw new Error('REAL_IMAGE_CREDENTIAL_FILE_REQUIRED');

    const permitId = environment.PAINTTRACK_TRIAL_PERMIT_ID;
    if (typeof permitId !== 'string' || permitId.trim() === '' || permitId.length > 128) {
        throw new Error('REAL_IMAGE_PERMIT_REQUIRED');
    }

    // 策略要在拿到执行器连接池后才能构造——派发日志要落库，没有池就只能记在内存里，
    // 那正是本次要修掉的缺口。因此这里先声明，等 createTaskProcessor 回调再实例化。
    let trialPolicy = null;
    // 计数快照只是终端诊断行：真正的对账依据是 trial_dispatch_log。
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

    let lifecycle;
    let stopping = false;
    const stop = () => { stopping = true; lifecycle?.revoke(); };
    const onMessage = (message) => { if (message === 'real-image-stop') stop(); };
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
            // 图生图档必须在这里显式声明 `image.edit`：提交侧白名单、目录声明、Worker 领取
            // 三道闸各管一段，少开任何一道的后果都不是报错，而是任务永远排队。
            taskType: controlledTaskTypeFor(profile, environment),
            approvedOwnerId: ownerId,
            checkStartupDatabase: true,
            // 恢复档把领取范围锁死在点名的任务上，避免当次许可被队列里其它任务吃掉。
            ...(resumeTaskId ? { onlyTaskId: resumeTaskId } : {}),
            onHostLifecycle(control) {
                lifecycle = control;
                if (stopping || !process.connected) stop();
                else process.send('real-image-ready', error => { if (error) stop(); });
            },
        }, {
            // 轮询上限略小于 query 许可：最后一次查询会同时取 /result，多消耗一次计数，
            // 按许可次数等量设上限会在收尾那步撞门禁。真实上限仍由门禁在派发前兜住。
            createTaskProcessor: (options) => {
                if (!trialPolicy) {
                    trialPolicy = createTrialRunPolicy({
                        permitId,
                        approvedSubmissions,
                        approvedQueries,
                        approvedDownloads,
                        // 一次派发一行日志：写不进去就不发请求。
                        dispatchLog: createTrialDispatchLog({ pool: options.pool }),
                        // 只有点名恢复时才放开"续接已受理调用"这一个窄口子。
                        resumeTaskId: resumeTaskId ?? null,
                    });
                    writePolicySnapshot('start');
                    if (resumeTaskId) process.stderr.write(`REAL_TRIAL_RESUME task=${resumeTaskId}\n`);
                }
                return withPolicySnapshot(createTrialTaskProcessor({
                    ...options,
                    trialPolicy,
                    poll: { maxAttempts: Math.max(1, approvedQueries - 1), minDelayMs: 5_000, maxDelayMs: 15_000 },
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

run().catch(() => {
    // 只报失败标记，不打印任何环境值或凭据。
    process.stderr.write('REAL_IMAGE_WORKER_FAILED\n');
    process.exitCode = 1;
    if (process.connected) process.disconnect();
});
