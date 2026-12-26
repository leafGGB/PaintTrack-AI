'use strict';

// #170 真实单图试跑的 preflight：只验证"能不能安全发起"，本身不发起任何请求。
//
// 这一步刻意不建数据库、不提交任务、不访问网络，只是把三件事凑齐：
//   1) 本次许可（submit/query/download 各自次数）；没有许可直接失败；
//   2) 本机凭据通道（文件存在、格式合法、引用匹配）；
//   3) 可信宿主所需的 descriptor 能被现有 registry 接受，构造出真实适配器。
// 适配器构造完立即丢弃，不调用 submit/query，因此不会产生任何外部调用。

const path = require('node:path');
const { resolveWorkerProviderWithSecrets } = require('./providerRegistry');
const { createLocalTrialCredentialSource, TrialCredentialError } = require('./trialCredentialSource');
const { createTrialRunPolicy, TrialRunPolicyError } = require('./trialRunPolicy');
const { buildRealProfile } = require('../tasks/localImageTrialProfile');
const { buildVideoProfile } = require('../tasks/localVideoTrialProfile');

// 只认一个来源：试跑 profile 算出来的 descriptor。此前这里另抄了一份常量，
// 模型名一改就会出现"preflight 通过、真实宿主用另一个模型"的漂移。
// 档位按视频开关分派，与宿主侧 `resolveControlledProfile()` 保持同一判定。
function buildTrialProfile(environment = process.env) {
    return environment && environment.PAINTTRACK_LOCAL_REAL_VIDEO === '1'
        ? buildVideoProfile(environment)
        : buildRealProfile(environment);
}

function trialDescriptor(environment = process.env) {
    const { descriptor } = buildTrialProfile(environment);
    return Object.freeze({ ...descriptor });
}

// 真实执行还需要这些，但 preflight 只做提示：缺失不影响本步结论，
// 只是说明"现在还不能真跑"，避免把准备状态说成已就绪。
const EXECUTION_REQUIREMENTS = Object.freeze([
    ['PAINTTRACK_WORKER_DATABASE_URL', '隔离 Worker 数据库连接'],
    ['PAINTTRACK_ASSET_STORAGE_ROOT', '隔离资产存储根目录'],
    ['PAINTTRACK_CONTROLLED_IMAGE_OWNER', '本机测试账号 owner'],
]);

function environmentWarnings(environment) {
    const warnings = [];
    if (environment.NODE_ENV !== 'development') {
        warnings.push('NODE_ENV 不是 development：真实试跑要求本机开发环境');
    }
    if (environment.PAINTTRACK_LOCAL_INTERNAL_GUARD !== '1') {
        warnings.push('PAINTTRACK_LOCAL_INTERNAL_GUARD 未设为 1：受控宿主会拒绝启动');
    }
    for (const key of ['PAINTTRACK_CHARGED_SUBMISSION', 'PAINTTRACK_LOCAL_MOCK_ROUTING']) {
        const value = environment[key];
        if (value !== undefined && value !== '' && value !== '0') {
            warnings.push(`${key} 已开启：与真实试跑的隔离前提冲突`);
        }
    }
    for (const [key, label] of EXECUTION_REQUIREMENTS) {
        const value = environment[key];
        if (value === undefined || value === '') warnings.push(`${key} 未设置（${label}）`);
    }
    return warnings;
}

function policyErrorCode(error) {
    if (error instanceof TrialRunPolicyError) return error.code;
    if (error instanceof TrialCredentialError) return error.code;
    return error && typeof error.code === 'string' && error.code ? error.code : 'TRIAL_PREFLIGHT_FAILED';
}

async function runTrialPreflight({
    environment = process.env,
    rootDirectory,
    homeDirectory,
    permitId,
    approvedSubmissions,
    approvedQueries = 0,
    approvedDownloads = 0,
    // 恢复档要带上被点名的任务，否则 0 次提交的许可会被判定为"没有许可"。
    resumeTaskId = null,
    providerFactory = resolveWorkerProviderWithSecrets,
} = {}) {
    const root = rootDirectory || path.resolve(__dirname, '..', '..', '..');
    const report = {
        ok: false,
        checkedAt: new Date().toISOString(),
        permit: null,
        descriptor: null,
        credential: null,
        adapter: null,
        warnings: [],
        error: null,
    };

    if (environment.NODE_ENV === 'production') {
        report.error = { code: 'TRIAL_ENVIRONMENT_REJECTED', message: '生产环境禁止本机试跑' };
        return report;
    }

    // 0) 本次要打的模型：由环境变量给出（缺省 gpt-image-2.6-flare），非法名字直接拒绝。
    let descriptor;
    try {
        descriptor = trialDescriptor(environment);
    } catch (error) {
        const code = policyErrorCode(error);
        report.error = { code: code === 'TRIAL_PREFLIGHT_FAILED' ? 'TRIAL_MODEL_INVALID' : code,
            message: environment && environment.PAINTTRACK_LOCAL_REAL_VIDEO === '1'
                ? '视频档配置无效（模型名/时长/清晰度/比例）'
                : 'PAINTTRACK_TRIAL_MODEL 不是合法的模型名' };
        return report;
    }
    report.descriptor = { ...descriptor };

    // 1) 许可：没有显式次数就没有策略对象，后面的检查也不用做。
    let policy;
    try {
        policy = createTrialRunPolicy({ permitId, approvedSubmissions, approvedQueries, approvedDownloads, resumeTaskId });
    } catch (error) {
        report.error = { code: policyErrorCode(error), message: '缺少本次试跑的显式许可或次数' };
        return report;
    }
    report.permit = policy.snapshot();

    // 2) 凭据通道：只读一次、只回报存在性与大小。
    let source;
    try {
        source = createLocalTrialCredentialSource({ environment, rootDirectory: root, homeDirectory,
            expectedReference: descriptor });
    } catch (error) {
        report.error = { code: policyErrorCode(error), message: '凭据通道配置无效（凭据必须位于仓库目录之外）' };
        return report;
    }
    report.credential = source.describe();
    if (!report.credential.present) {
        report.error = {
            code: 'SECRET_NOT_FOUND',
            message: `未找到本机凭据文件：${report.credential.path}`,
        };
        return report;
    }

    // 3) 用现有 registry 真正构造一次适配器，验证 baseUrl、模型名、凭据格式与绑定批准。
    //    构造完成即丢弃，绝不调用 submit/query。
    try {
        const adapter = await providerFactory({
            descriptor: { ...descriptor },
            approvedBindings: [{ ...descriptor }],
            secretResolver: source.secretResolver,
        });
        report.adapter = { built: true, name: adapter && adapter.name ? adapter.name : descriptor.adapterType };
    } catch (error) {
        report.error = { code: policyErrorCode(error), message: '可信 Provider 构造失败' };
        return report;
    }

    report.warnings = environmentWarnings(environment);
    report.ok = true;
    return report;
}

module.exports = {
    EXECUTION_REQUIREMENTS,
    buildTrialProfile,
    environmentWarnings,
    runTrialPreflight,
    trialDescriptor,
};
