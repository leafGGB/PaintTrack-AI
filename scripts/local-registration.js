// Loopback-only local development with an isolated database and in-memory mail.
// Never use this entry in production or expose it through a tunnel/reverse proxy.
const path = require('node:path');
const fs = require('node:fs');
const crypto = require('node:crypto');
const http = require('node:http');
const net = require('node:net');
const { spawn } = require('node:child_process');
const { defaultLocalStateDir, mfaKeyPath, resolveMfaEncryptionKey } = require('./local-secrets');
const root = path.resolve(__dirname, '..');

function createLocalSecrets(randomBytes = crypto.randomBytes) {
    return {
        mailboxSecret: randomBytes(32).toString('hex'),
        mfaEncryptionKey: randomBytes(32).toString('hex'),
    };
}

function listen(server, port, host) {
    return new Promise((resolve, reject) => {
        server.once('error', reject);
        server.listen(port, host, () => { server.removeListener('error', reject); resolve(); });
    });
}

function probePort(port, host) {
    return new Promise((resolve, reject) => {
        const probe = net.createServer();
        probe.once('error', reject);
        probe.listen(port, host, () => probe.close(resolve));
    });
}

function validRequest(req, port, remoteAddress = req.socket.remoteAddress) {
    const origin = `http://127.0.0.1:${port}`;
    const fetchSite = req.headers['sec-fetch-site'];
    return remoteAddress === '127.0.0.1'
        && req.headers.host === `127.0.0.1:${port}`
        && (!req.headers.origin || req.headers.origin === origin)
        && (!fetchSite || ['same-origin', 'none'].includes(fetchSite))
        && (!req.headers['x-painttrack-local-capability'] || req.headers['x-painttrack-local-capability'] === '');
}

const SYSTEM_ENV_KEYS = ['PATH', 'Path', 'SystemRoot', 'SYSTEMROOT', 'WINDIR', 'TEMP', 'TMP', 'USERPROFILE', 'APPDATA', 'LOCALAPPDATA', 'COMSPEC', 'PATHEXT'];
const NEXT_ENV_FILES = ['.env.development.local', '.env.local', '.env.development', '.env'];

function copySystemEnvironment(source) {
    const result = {};
    for (const key of SYSTEM_ENV_KEYS) if (source[key]) result[key] = source[key];
    return result;
}

function environmentPathExists(file) {
    try { fs.lstatSync(file); return true; }
    catch (error) {
        if (error.code === 'ENOENT') return false;
        throw new Error('Cannot verify Next environment file boundary');
    }
}

function assertNoNextEnvironmentFiles(projectRoot, existsSync = environmentPathExists) {
    const found = NEXT_ENV_FILES.filter((name) => existsSync(path.join(projectRoot, name)));
    if (found.length) throw new Error(`Next environment files are not allowed by the local launcher: ${found.join(', ')}`);
}

function localAssetStorageRoot(value) {
    if (value === undefined || value === null || value === '') return null;
    if (typeof value !== 'string' || !path.isAbsolute(value)) throw new Error('LOCAL_ASSET_STORAGE_ROOT_INVALID');
    return path.resolve(value);
}

// 默认本地库：名字保持 pt_local_auth_<12位十六进制> 的既有形态，
// 因为既有 UI 验收 fixture 会从启动日志里按这个模式解析库名并派生角色名。
const DEFAULT_LOCAL_DATABASE = 'pt_local_auth_000000000000';
const LOCAL_DATABASE_PATTERN = /^pt_local_auth_[a-z0-9_]{1,24}$/;

function assertIsolatedImageTargetAvailable({ controlledImage = false, trustedImage = false,
    databaseExists = false, existingRoleCount = 0 } = {}) {
    if (controlledImage && trustedImage) throw new Error('LOCAL_IMAGE_MODE_CONFLICT');
    if (controlledImage && (databaseExists || existingRoleCount > 0)) {
        throw new Error('CONTROLLED_IMAGE_FRESH_TARGET_REQUIRED');
    }
    if (trustedImage && (databaseExists || existingRoleCount > 0)) {
        throw new Error('LOCAL_TRUSTED_IMAGE_FRESH_TARGET_REQUIRED');
    }
}

// 复用模式下库名固定，账号与会话因此跨重启保留；--fresh 仍生成一次性随机库。
function localDatabasePlan({ environment = process.env, fresh = false, randomSuffix, controlledImage = false, trustedImage = false } = {}) {
    const suffix = randomSuffix || crypto.randomBytes(6).toString('hex');
    if (controlledImage && trustedImage) throw new Error('LOCAL_IMAGE_MODE_CONFLICT');
    if (fresh || controlledImage || trustedImage) {
        const slug = controlledImage ? `ci_${suffix}` : trustedImage ? `tw_${suffix}` : suffix;
        return {
            database: `pt_local_auth_${slug}`,
            migrationRole: `pt_local_migrate_${trustedImage ? suffix : slug}`,
            runtimeRole: `pt_local_runtime_${trustedImage ? suffix : slug}`,
            workerRole: `pt_local_worker_${trustedImage ? suffix : slug}`,
            cleanupRole: `pt_local_cleanup_${trustedImage ? suffix : slug}`,
            slug,
            distSuffix: suffix,
            reuse: false,
        };
    }
    const configured = typeof environment.PAINTTRACK_LOCAL_DATABASE === 'string'
        ? environment.PAINTTRACK_LOCAL_DATABASE.trim() : '';
    const database = configured || DEFAULT_LOCAL_DATABASE;
    if (!LOCAL_DATABASE_PATTERN.test(database) || database.startsWith('pt_local_auth_ci_')
        || database.startsWith('pt_local_auth_tw_')) throw new Error('LOCAL_DATABASE_NAME_INVALID');
    const slug = database.slice('pt_local_auth_'.length);
    return {
        database,
        migrationRole: `pt_local_migrate_${slug}`,
        runtimeRole: `pt_local_runtime_${slug}`,
        workerRole: `pt_local_worker_${slug}`,
        cleanupRole: `pt_local_cleanup_${slug}`,
        slug,
        distSuffix: suffix,
        reuse: true,
    };
}

// 复用历史随机库时，角色名要从库 owner 派生：pt_local_auth_<x> 的 owner 是 pt_local_migrate_<x>，
// 直接按库名拼会得到 pt_local_migrate_auth_<x>，与实际角色对不上。
function localRolesFromOwner(ownerRole) {
    if (typeof ownerRole !== 'string') return null;
    const match = /^pt_local_migrate_([a-z0-9_]{1,24})$/.exec(ownerRole);
    if (!match) return null;
    return {
        migrationRole: ownerRole,
        runtimeRole: `pt_local_runtime_${match[1]}`,
        workerRole: `pt_local_worker_${match[1]}`,
        cleanupRole: `pt_local_cleanup_${match[1]}`,
    };
}

// 视频档的"这次测什么"必须与 Worker 侧同源，否则目录读到的模型/时长和实际请求会分叉。
const VIDEO_TRIAL_ENV_KEYS = Object.freeze(['PAINTTRACK_VIDEO_MODEL', 'PAINTTRACK_VIDEO_DURATION_MS',
    'PAINTTRACK_VIDEO_RESOLUTION', 'PAINTTRACK_VIDEO_ASPECT_RATIO', 'PAINTTRACK_VIDEO_FPS',
    // 等待窗口长度（毫秒）：必须在白名单里，否则父终端设了也过不到 Worker 子进程。
    'PAINTTRACK_VIDEO_POLL_BUDGET_MS']);

function controlledImageEnvironment(ownerId, { real = false, realVideo = false, taskType = null } = {}) {
    return {
        PAINTTRACK_LOCAL_CONTROLLED_IMAGE: '1',
        PAINTTRACK_CONTROLLED_IMAGE_OWNER: ownerId,
        PAINTTRACK_LOCAL_INTERNAL_GUARD: '1',
        // 受控档的 Worker 原来拿不到这个开关：`copySystemEnvironment` 只放行系统变量白名单，
        // 在父终端里 export 了也传不进来，于是 `createPhaseTimer()` 恒为 noop——真实轮次里
        // 一行 `LOCAL_TASK_PHASE` 都不会出现，阶段秒表等于没接。开关必须由启动器自己置位，
        // 并与 `createWorkerEnvironment()` 的本地 Worker 保持一致。
        PAINTTRACK_LOCAL_DIAGNOSTICS: '1',
        // 图生图开关由启动器显式下发，不依赖父终端的变量白名单：Next 目录、提交白名单与
        // Worker 领取必须读同一份值，漏传任意一处都会变成「任务排队但没人领」。
        ...(taskType === 'image.edit' ? { PAINTTRACK_TRIAL_OPERATION: 'image.edit' } : {}),
        ...(real ? { PAINTTRACK_LOCAL_REAL_TRIAL: '1' } : {}),
        ...(realVideo ? { PAINTTRACK_LOCAL_REAL_VIDEO: '1' } : {}),
    };
}

function createNextEnvironment({ runtimeUrl, internalPort, origin, secret, mfaEncryptionKey, suffix, heapMb, mockRouting = false, mockImageEdit = false, chargedSubmission = false, imagePriceRead = false, authorizationFixtures = false, fixtureEmail = '', assetStorageRoot = null, controlledOwnerId, controlledTaskType = null, realTrial = false, realVideo = false, trustedImage = false }, source = process.env) {
    const preloadPath = path.join(__dirname, 'local-next-env-preload.cjs').replace(/\\/g, '/');
    const storageRoot = localAssetStorageRoot(assetStorageRoot);
    return {
        ...copySystemEnvironment(source),
        ...(storageRoot ? { PAINTTRACK_ASSET_STORAGE_ROOT: storageRoot } : {}),
        NODE_ENV: 'development', DATABASE_URL: runtimeUrl, PORT: String(internalPort),
        ...(controlledOwnerId ? controlledImageEnvironment(controlledOwnerId, { real: realTrial, realVideo, taskType: controlledTaskType }) : {}),
        ...(trustedImage ? { [require('../lib/server/tasks/localTrustedImage').FLAG]: '1' } : {}),
        // 模型名必须与 Worker 侧同源，否则目录读到的模型和实际请求的模型会分叉。
        ...(realTrial && source.PAINTTRACK_TRIAL_MODEL ? { PAINTTRACK_TRIAL_MODEL: source.PAINTTRACK_TRIAL_MODEL } : {}),
        // 视频档的模型/时长/清晰度/比例同理：Next 侧目录与 Worker 侧必须读同一份配置。
        ...(realVideo ? Object.fromEntries(VIDEO_TRIAL_ENV_KEYS
            .filter(key => source[key] !== undefined && source[key] !== '')
            .map(key => [key, source[key]])) : {}),
        ...(mockRouting ? { PAINTTRACK_LOCAL_MOCK_ROUTING: '1' } : {}),
        ...(mockImageEdit ? { PAINTTRACK_LOCAL_MOCK_IMAGE_EDIT: '1' } : {}),
        ...(chargedSubmission ? { PAINTTRACK_CHARGED_SUBMISSION: '1' } : {}),
        ...(imagePriceRead ? { PAINTTRACK_IMAGE_PRICE_READ: '1' } : {}),
        ...(source.PAINTTRACK_DEV_DISABLE_WEBPACK_CACHE === '1' ? { PAINTTRACK_DEV_DISABLE_WEBPACK_CACHE: '1' } : {}),
        APP_BASE_URL: origin, AUTH_ALLOW_LOCAL_HTTP: '1', PAINTTRACK_LOCAL_MAILBOX: '1',
        ...(authorizationFixtures ? { PAINTTRACK_DEV_ADMIN_FIXTURE_EMAIL: fixtureEmail } : {}),
        PAINTTRACK_LOCAL_MAILBOX_SECRET: secret,
        PAINTTRACK_LOCAL_MAILBOX_ORIGIN: origin,
        PAINTTRACK_MFA_ENCRYPTION_KEY: mfaEncryptionKey,
        PAINTTRACK_DIST_DIR: `.next_local_${suffix}`,
        PAINTTRACK_LOCAL_INTERNAL_GUARD: '1',
        // 仅构造可信选项；绝不继承父 NODE_OPTIONS。preload 同时保护 CLI 与 fork 的运行期回载。
        NODE_OPTIONS: `--max-old-space-size=${heapMb} --require ${JSON.stringify(preloadPath)}`,
    };
}

function createTrustedImageWorkerEnvironment(workerUrl, assetStorageRoot, source = process.env) {
    if (typeof workerUrl !== 'string' || !workerUrl || typeof assetStorageRoot !== 'string' || !path.isAbsolute(assetStorageRoot)) {
        throw new TypeError('Trusted image worker environment requires isolated paths');
    }
    const { FLAG } = require('../lib/server/tasks/localTrustedImage');
    return {
        ...copySystemEnvironment(source),
        NODE_ENV: 'development',
        [FLAG]: '1',
        PAINTTRACK_LOCAL_INTERNAL_GUARD: '1',
        PAINTTRACK_WORKER_DATABASE_URL: workerUrl,
        PAINTTRACK_ASSET_STORAGE_ROOT: path.resolve(assetStorageRoot),
    };
}

function createWorkerEnvironment(workerUrl, source = process.env, { mockRouting = false, mockImageEdit = false, assetStorageRoot = null } = {}) {
    if (typeof workerUrl !== 'string' || !workerUrl) throw new TypeError('workerUrl is required');
    const storageRoot = localAssetStorageRoot(assetStorageRoot);
    const env = {
        ...copySystemEnvironment(source),
        ...(storageRoot ? { PAINTTRACK_ASSET_STORAGE_ROOT: storageRoot } : {}),
        NODE_ENV: 'development',
        PAINTTRACK_WORKER_DATABASE_URL: workerUrl,
        PAINTTRACK_WORKER_PROVIDER: 'mock',
        // 仅本地入口：失败时把脱敏诊断打到本终端，便于定位自由文本被折叠成 TASK_FAILED 的原因。
        PAINTTRACK_LOCAL_DIAGNOSTICS: '1',
        ...(mockRouting ? { PAINTTRACK_LOCAL_MOCK_ROUTING: '1', PAINTTRACK_LOCAL_INTERNAL_GUARD: '1' } : {}),
        ...(mockImageEdit ? { PAINTTRACK_LOCAL_MOCK_IMAGE_EDIT: '1' } : {}),
    };
    if (source.PAINTTRACK_WORKER_ID) env.PAINTTRACK_WORKER_ID = source.PAINTTRACK_WORKER_ID;
    return env;
}

// 清理子进程只拿到 cleanup 角色连接：它看不到 Web/Worker 凭据，也没有任务与用户表权限。
function createCleanupEnvironment(cleanupUrl, source = process.env, { assetStorageRoot = null } = {}) {
    if (typeof cleanupUrl !== 'string' || !cleanupUrl) throw new TypeError('cleanupUrl is required');
    const storageRoot = localAssetStorageRoot(assetStorageRoot);
    return {
        ...copySystemEnvironment(source),
        NODE_ENV: 'development',
        PAINTTRACK_CLEANUP_DATABASE_URL: cleanupUrl,
        ...(storageRoot ? { PAINTTRACK_ASSET_STORAGE_ROOT: storageRoot } : {}),
    };
}

// 结算宿主只拿到独立账务连接与目标确认，不把账务连接传给 Next/Worker。
function createSettlementEnvironment(ledgerUrl, targetUrl, source = process.env) {
    if (typeof ledgerUrl !== 'string' || !ledgerUrl) throw new TypeError('ledgerUrl is required');
    if (typeof targetUrl !== 'string' || !targetUrl) throw new TypeError('targetUrl is required');
    return {
        ...copySystemEnvironment(source),
        NODE_ENV: 'development',
        LEDGER_DATABASE_URL: ledgerUrl,
        DATABASE_URL: targetUrl,
        PAINTTRACK_SETTLEMENT_INTERVAL_MS: source.PAINTTRACK_SETTLEMENT_INTERVAL_MS || '30000',
        PAINTTRACK_SETTLEMENT_LIMIT: source.PAINTTRACK_SETTLEMENT_LIMIT || '50',
    };
}

function databaseUrlForTarget(adminUrl, database) {
    const url = new URL(adminUrl);
    url.pathname = `/${database}`;
    return url.href;
}

function localAdminUrl(value) {
    if (typeof value !== 'string' || !value.trim()) throw new Error('LOCAL_DATABASE_ADMIN_URL_REQUIRED');
    try {
        const { parseDatabaseTarget } = require('../lib/server/db/testIsolation');
        const target = parseDatabaseTarget(value);
        if (!target.loopback || target.port !== 5433 || target.database !== 'postgres') throw new Error();
        const url = new URL(value);
        // 固定到数值loopback，避免localhost解析；派生运行连接复用同一端点。
        url.hostname = target.host === '::1' ? '[::1]' : '127.0.0.1';
        return url.href;
    } catch {
        throw new Error('LOCAL_DATABASE_ADMIN_URL_INVALID');
    }
}

function localRoleUrl(adminUrl, role, password, database) {
    if (role.startsWith('pt_ledger_owner_')) throw new Error('LEDGER_OWNER_RUNTIME_IDENTITY_FORBIDDEN');
    const url = new URL(localAdminUrl(adminUrl));
    url.username = role;
    url.password = password;
    url.pathname = `/${database}`;
    return url.href;
}

async function grantLocalSnapshotInsert(owner, runtimeRole) {
    if (!/^pt_local_runtime_[a-z0-9_]{1,24}$/.test(runtimeRole)) throw new Error('INVALID_LOCAL_ROUTE_ROLE');
    // 列集与 Web/收费路径同源：三处各写一份 SQL 迟早漏一处，表象是「本地能提交、线上 42501」。
    const { ROUTE_SNAPSHOT_COLUMNS } = require('../lib/server/db/runtimePermissions');
    await owner.query(`GRANT INSERT(${ROUTE_SNAPSHOT_COLUMNS}) ON generation_tasks TO "${runtimeRole}"`);
}

async function prepareLocalMockRouting(owner, runtimeRole, { allowImageEdit = false } = {}) {
    if (!/^pt_local_runtime_[a-z0-9_]{1,24}$/.test(runtimeRole)) throw new Error('INVALID_LOCAL_MOCK_ROLE');
    const { models } = require('../lib/server/tasks/localMockCatalog');
    for (const model of models) {
        // 复用同一本地库时这条准备会重复执行；固定 ID 必须幂等，且不覆盖身份字段。
        const operations = model.mediaType === 'image' && allowImageEdit
            ? ['image.generate', 'image.edit'] : [model.operation];
        await owner.query(`INSERT INTO logical_models (id, logical_model_id, display_name, media_type, supported_operations, enabled)
            VALUES ($1::uuid, $2, $3, $4, $5::jsonb, false)
            ON CONFLICT (id) DO UPDATE SET supported_operations = EXCLUDED.supported_operations`,
        [model.id, model.logicalModelId, `Synthetic ${model.mediaType} fixture`, model.mediaType, JSON.stringify(operations)]);
    }
    await grantLocalSnapshotInsert(owner, runtimeRole);
}

async function prepareControlledImage(owner, runtimeRole, fixture, profile) {
    const { logicalModelId, modelPk, publicModel } = profile;
    const { hashPassword } = require('../lib/server/registration');
    const hash = await hashPassword(fixture.password);
    delete fixture.password;
    await owner.query('BEGIN');
    try {
        await owner.query("INSERT INTO users (id,email,password_hash,email_verified_at) VALUES ($1,$2,$3,now())", [fixture.ownerId, fixture.fixtureEmail, hash]);
        // 目录行与 profile 声明必须同源：这里写死 `["image.generate"]` 时，
        // profile 加了 `image.edit` 就会出现「后台看到只支持生图、实际路由支持图生图」，
        // 这种不一致不会报错，只会在排查时把人误导到错误的方向。
        await owner.query(`INSERT INTO logical_models (id,logical_model_id,display_name,media_type,supported_operations,enabled)
            VALUES ($1,$2,$3,'image',$4::jsonb,false)`, [modelPk, logicalModelId, publicModel.displayName,
            JSON.stringify(publicModel.operations)]);
        await grantLocalSnapshotInsert(owner, runtimeRole);
        await owner.query('COMMIT');
    } catch (error) {
        await owner.query('ROLLBACK');
        throw error;
    }
}

function localExecutionOptions(args = [], environment = {}) {
    const mockRouting = args.includes('--mock') || environment.PAINTTRACK_LOCAL_MOCK_ROUTING === '1';
    const mockImageEdit = args.includes('--mock-image-edit') || environment.PAINTTRACK_LOCAL_MOCK_IMAGE_EDIT === '1';
    if (mockImageEdit && !mockRouting) throw new Error('LOCAL_MOCK_IMAGE_EDIT_REQUIRES_MOCK');
    if (mockImageEdit && environment.PAINTTRACK_CHARGED_SUBMISSION === '1') {
        throw new Error('LOCAL_MOCK_IMAGE_EDIT_CHARGED_CONFLICT');
    }
    return {
        mockRouting,
        mockImageEdit,
        localWorker: args.includes('--worker') || environment.PAINTTRACK_LOCAL_WORKER === '1',
    };
}

function localWorkflowWorkerLaunch(args = [], environment = {}) {
    if (!args.includes('--workflow-worker')) return false;
    const hasSpecialHostEnvironment = Object.keys(environment).some(key => (
        /^PAINTTRACK_(?:TRIAL_|VIDEO_|LOCAL_REAL_|CONTROLLED_IMAGE_)/.test(key)
        || key === 'PAINTTRACK_WORKER_PROVIDER'
    ) && ![undefined, '', '0'].includes(environment[key]));
    if (args.some(arg => arg !== '--workflow-worker' && arg !== '--fresh')
        || ['PAINTTRACK_LOCAL_WORKER', 'PAINTTRACK_LOCAL_MOCK_ROUTING', 'PAINTTRACK_LOCAL_MOCK_IMAGE_EDIT']
            .some(key => environment[key] === '1')
        || environment.PAINTTRACK_LOCAL_TRUSTED_IMAGE !== undefined
        || environment.PAINTTRACK_LOCAL_CONTROLLED_IMAGE !== undefined
        || hasSpecialHostEnvironment) throw new Error('LOCAL_WORKFLOW_WORKER_MODE_CONFLICT');
    // This preparation-only slice must never migrate or grant permissions on the normal development database.
    if (!args.includes('--fresh') || environment.PAINTTRACK_LOCAL_DATABASE?.trim()) {
        throw new Error('LOCAL_WORKFLOW_WORKER_FRESH_TARGET_REQUIRED');
    }
    return true;
}

async function prepareLocalProjectionPermissions(projectionAdmin, grantBase, { grantReadiness, readinessRoles } = {}) {
    try {
        await projectionAdmin.connect();
        await grantBase(projectionAdmin);
        if (readinessRoles && await grantReadiness(projectionAdmin, readinessRoles) !== true) {
            throw new Error('LOCAL_WORKFLOW_READINESS_GRANT_REQUIRED');
        }
    } finally {
        await projectionAdmin.end();
    }
}

// 收费提交只在两种情况下允许启动：一次性全新库（--fresh），或显式声明「目标库就是收费验收库」。
// 声明必须写成库名而不是布尔开关：布尔开关会让「手一抖指到有历史账务的库」变成合法启动。
const CHARGED_ACCEPTANCE_DATABASE_ENV = 'PAINTTRACK_CHARGED_ACCEPTANCE_DATABASE';

function chargedAcceptanceDatabase(environment = {}) {
    const raw = environment[CHARGED_ACCEPTANCE_DATABASE_ENV];
    const value = typeof raw === 'string' ? raw.trim() : '';
    if (!value) return '';
    // 受控图库（pt_local_auth_ci_*）本来就被 CHARGED 组合拒绝，这里再挡一次，避免绕过 localDatabasePlan 直接声明。
    if (!LOCAL_DATABASE_PATTERN.test(value) || value.startsWith('pt_local_auth_ci_')) {
        throw new Error('CHARGED_ACCEPTANCE_DATABASE_INVALID');
    }
    return value;
}

function assertLedgerLaunchCombination(environment = process.env, controlledImage = null, args = []) {
    const charged = environment.PAINTTRACK_CHARGED_SUBMISSION === '1';
    const settlement = environment.PAINTTRACK_LOCAL_SETTLEMENT === '1';
    if (charged && !settlement) throw new Error('CHARGED_SUBMISSION_REQUIRES_SETTLEMENT_HOST');
    // 原边界是「必须 --fresh 全新库」；收窄后仍是「必须有一次性全新库或显式验收库声明」之一。
    // 收窄掉的是「只能在一次性库里跑」，保留的是「不允许无声明地跑在既有库上」。
    if (charged && !args.includes('--fresh') && !chargedAcceptanceDatabase(environment)) {
        throw new Error('CHARGED_ACCEPTANCE_DATABASE_REQUIRED');
    }
    if (controlledImage && (charged || settlement)) throw new Error('CONTROLLED_IMAGE_LEDGER_MODE_CONFLICT');
    if (args.includes('--image-price-read') && (!charged || !localExecutionOptions(args, environment).mockRouting)) {
        throw new Error('IMAGE_PRICE_READ_REQUIRES_CHARGED_MOCK');
    }
    return Object.freeze({ chargedSubmission: charged, settlementEnabled: settlement });
}

// 声明必须与这次真正连上的库名逐字相同；只声明不比对等于没声明。
function assertChargedAcceptanceTarget(environment = {}, args = [], database) {
    if (environment.PAINTTRACK_CHARGED_SUBMISSION !== '1') return null;
    if (typeof database !== 'string' || !database) throw new Error('CHARGED_ACCEPTANCE_DATABASE_UNKNOWN');
    if (args.includes('--fresh')) return Object.freeze({ database, scope: 'fresh', declared: false });
    const declared = chargedAcceptanceDatabase(environment);
    if (declared !== database) throw new Error('CHARGED_ACCEPTANCE_DATABASE_MISMATCH');
    return Object.freeze({ database, scope: 'declared', declared: true });
}

// 启动副作用之前的只读核对：有未结清账务就拒绝启动，不自动补账、不回滚历史。
// 「未结清」= 有 reservation 但没有对应 settlement（终态裁决只追加一行到 credit_settlements），
// 或账户仍挂着 reserved_tenths（说明冻结没被终态收敛，属于账务漂移）。
async function assertChargedAcceptanceSettled(client, scope) {
    if (!scope) return null;
    const row = (await client.query(`SELECT
        (SELECT count(*) FROM public.credit_reservations r
           LEFT JOIN public.credit_settlements s ON s.task_id = r.task_id
          WHERE s.task_id IS NULL) AS open_reservations,
        (SELECT count(*) FROM public.credit_accounts WHERE reserved_tenths > 0) AS frozen_accounts`)).rows[0] || {};
    const openReservations = Number(row.open_reservations ?? 0);
    const frozenAccounts = Number(row.frozen_accounts ?? 0);
    if (openReservations > 0 || frozenAccounts > 0) {
        const error = new Error('CHARGED_ACCEPTANCE_DATABASE_HAS_OPEN_LEDGER');
        error.chargedLedger = Object.freeze({ openReservations, frozenAccounts });
        throw error;
    }
    return Object.freeze({ openReservations, frozenAccounts });
}

function controlledImageLaunch(args, environment) {
    const real = args.includes('--real-trial');
    const realVideo = args.includes('--real-video');
    const requested = args.includes('--controlled-image') || real || realVideo;
    if (environment.PAINTTRACK_LOCAL_CONTROLLED_IMAGE !== undefined) throw new Error('CONTROLLED_IMAGE_LAUNCHER_REQUIRED');
    if (!requested) return null;
    if (real && realVideo) throw new Error('CONTROLLED_IMAGE_MODE_CONFLICT');
    const rest = args.filter(arg => !['--controlled-image', '--real-trial', '--real-video'].includes(arg));
    const { conflictingEnvironment } = require('../lib/server/tasks/controlledImageDevelopment');
    if (rest.length !== 0 || conflictingEnvironment(environment)
        || ['PAINTTRACK_LOCAL_DATABASE', 'PAINTTRACK_ASSET_STORAGE_ROOT'].some(key => environment[key])) {
        throw new Error('CONTROLLED_IMAGE_MODE_CONFLICT');
    }
    let profile;
    if (realVideo) {
        const { buildVideoProfile } = require('../lib/server/tasks/localVideoTrialProfile');
        profile = buildVideoProfile({ ...environment, PAINTTRACK_LOCAL_REAL_VIDEO: '1' });
    } else {
        const { resolveProfile } = require('../lib/server/tasks/localImageTrialProfile');
        profile = resolveProfile(real ? { ...environment, PAINTTRACK_LOCAL_REAL_TRIAL: '1' } : {});
    }
    // 真实档（含视频）必须在启动前拿到全部试跑参数；缺一个就拒绝启动，避免先起服务再发现没有许可。
    if (real || realVideo) {
        const required = ['PAINTTRACK_TRIAL_CREDENTIAL_FILE', 'PAINTTRACK_TRIAL_PERMIT_ID',
            'PAINTTRACK_TRIAL_SUBMISSIONS', 'PAINTTRACK_TRIAL_QUERIES', 'PAINTTRACK_TRIAL_DOWNLOADS'];
        if (required.some(key => environment[key] === undefined || environment[key] === '')) {
            throw new Error('REAL_TRIAL_CONFIG_REQUIRED');
        }
    }
    // 视频档额外核一次"许可够不够覆盖等待窗口"。真实轮次里提交会先按最坏情况预扣额度，
    // 等到轮询第 N 次才被门禁拦住，结果就是"已计费、拿不回"。所以覆盖不了直接拒绝启动，
    // 并把需要的次数算进错误信息里（窗口默认 20 分钟，PAINTTRACK_VIDEO_POLL_BUDGET_MS 可调）。
    if (realVideo) {
        const { assertPermitCoversPlan, planVideoPolling, resolvePollBudget } = require('../lib/server/tasks/videoPollPlan');
        assertPermitCoversPlan(
            planVideoPolling(resolvePollBudget(environment)),
            Number(environment.PAINTTRACK_TRIAL_QUERIES),
        );
    }
    // 受控档的邮箱是固定夹具，`INVALID_INPUT` 只可能来自口令；不拆开就会让终端
    // 只看到 `INVALID_INPUT INVALID_INPUT`，无法判断是"没设置"还是"设置得不合格"。
    const configuredPassword = environment.PAINTTRACK_CONTROLLED_IMAGE_PASSWORD;
    if (configuredPassword === undefined || configuredPassword === '') {
        throw new Error('CONTROLLED_IMAGE_PASSWORD_REQUIRED');
    }
    const { validateInput } = require('../lib/server/registration');
    let password;
    try {
        ({ password } = validateInput('register', { email: profile.fixtureEmail, password: configuredPassword }));
    } catch {
        // 只报码，永不回显口令本身。
        throw new Error('CONTROLLED_IMAGE_PASSWORD_INVALID');
    }
    // operation 在启动时定死并下发给 Next 与 Worker：写错了要现在拒绝，不能等提交时
    // 才发现「路由说支持、Worker 只领另一种」，那种形态只会表现成任务永远排队。
    const { controlledTaskTypeFor } = require('../lib/server/tasks/controlledTrialProfile');
    const taskType = controlledTaskTypeFor(profile, environment);
    if (taskType === 'image.edit' && !(profile.publicModel.operations ?? []).includes('image.edit')) {
        throw new Error('REAL_TRIAL_OPERATION_UNDECLARED');
    }
    return { ownerId: crypto.randomUUID(), password, fixtureEmail: profile.fixtureEmail, real, realVideo, taskType, profile };
}

async function provision() {
    if (process.env.NODE_ENV === 'production') throw new Error('Development only');
    const workflowWorker = localWorkflowWorkerLaunch(process.argv.slice(2), process.env);
    const controlledImage = controlledImageLaunch(process.argv.slice(2), process.env);
    const { trustedImageLaunch } = require('../lib/server/tasks/localTrustedImage');
    const trustedImage = trustedImageLaunch(process.argv.slice(2), process.env);
    if (controlledImage && trustedImage) throw new Error('LOCAL_IMAGE_MODE_CONFLICT');
    if (!process.argv.includes('--prune')) assertLedgerLaunchCombination(process.env, controlledImage, process.argv.slice(2));
    const { mockRouting, mockImageEdit, localWorker } = localExecutionOptions(process.argv.slice(2), process.env);
    const imagePriceRead = process.argv.includes('--image-price-read');
    // `--prune` 是维护入口：只清理 `.next_local_*` 与历史本地库，不启动任何服务，
    // 因此也不做 Next 环境文件检查。默认 dry-run，加 `--yes` 才真删。
    if (process.argv.includes('--prune')) {
        const { runPrune } = require('./prune-local');
        const configured = typeof process.env.PAINTTRACK_LOCAL_DATABASE === 'string'
            ? process.env.PAINTTRACK_LOCAL_DATABASE.trim() : '';
        let pruneAdminUrl = null;
        try {
            pruneAdminUrl = localAdminUrl(process.env.LOCAL_DATABASE_ADMIN_URL);
        } catch {
            // 没有管理连接时只清构建目录，不猜凭据。
            pruneAdminUrl = null;
        }
        const summary = await runPrune({
            root,
            keepDatabase: configured || DEFAULT_LOCAL_DATABASE,
            deriveRoles: localRolesFromOwner,
            adminUrl: pruneAdminUrl,
            yes: process.argv.includes('--yes'),
            createClient: (connectionString) => new (require('pg').Client)({ connectionString, connectionTimeoutMillis: 3000 }),
        });
        process.exitCode = summary.failed.length ? 1 : 0;
        return;
    }
    const adminUrl = localAdminUrl(process.env.LOCAL_DATABASE_ADMIN_URL);
    assertNoNextEnvironmentFiles(root);
    const { Client } = require('pg');
    const { migrateDatabase, ledgerOwnerRole, workflowReadinessOwnerRole } = require('../lib/server/db/migrate');
    // 默认复用同一个本地库：账号、登录会话、任务与资产跨重启保留。
    // 需要干净环境时加 --fresh，退回一次性随机库的原行为。
    const fresh = Boolean(controlledImage || trustedImage) || process.argv.includes('--fresh');
    let plan;
    try {
        plan = localDatabasePlan({ fresh, controlledImage: Boolean(controlledImage), trustedImage });
    } catch (error) {
        // 只回显固定错误码，不回显用户输入，便于排障又不泄露值。
        if (/^[A-Z_]{4,64}$/.test(error.message)) console.error(error.message);
        throw error;
    }
    const { database } = plan;
    // 收费开启时先把「这次跑在哪个库、凭什么允许」定死，后面的核对与日志都用同一份结论。
    const chargedScope = assertChargedAcceptanceTarget(process.env, process.argv.slice(2), database);
    // 随机后缀只用于一次性资源（Next dist 目录、开发管理员 fixture 邮箱），不参与数据库命名。
    const suffix = plan.distSuffix;
    const authorizationFixtures = process.argv.includes('--authorization-fixtures');
    // 本地默认私有资产目录：与 Web/Worker 共用，避免用户漏配变量导致"任务成功但无图"。
    const ordinaryStorage = path.join(root, '.local-assets');
    const assetStorageRoot = controlledImage
        ? path.join(ordinaryStorage, `controlled-${suffix}`)
        : trustedImage ? path.join(ordinaryStorage, `trusted-${suffix}`)
            : localAssetStorageRoot(process.env.PAINTTRACK_ASSET_STORAGE_ROOT) || ordinaryStorage;
    fs.mkdirSync(controlledImage ? ordinaryStorage : assetStorageRoot, { recursive: true, mode: 0o700 });
    if (controlledImage) fs.mkdirSync(assetStorageRoot, { mode: 0o700 });
    const port = Number(process.env.PORT || 3000);
    const internalPort = Number(process.env.PAINTTRACK_NEXT_PORT || port + 1);
    const heapMb = Number(process.env.PAINTTRACK_DEV_HEAP_MB) || 3072;
    if (!Number.isInteger(port) || port < 1024 || port > 65534
        || !Number.isInteger(internalPort) || internalPort < 1024 || internalPort > 65535
        || internalPort === port || !Number.isInteger(heapMb) || heapMb < 2048 || heapMb > 8192) {
        throw new Error('Invalid local development port or heap configuration');
    }
    await Promise.all([probePort(port, '127.0.0.1'), probePort(internalPort, '127.0.0.1')]);

    const admin = new Client({ connectionString: adminUrl, connectionTimeoutMillis: 3000 });
    let migrationUrl;
    let runtimeUrl;
    let workerUrl;
    let cleanupUrl;
    let migrationRole;
    let runtimeRole;
    let workerRole;
    let cleanupRole;
    try {
        await admin.connect();
        const existing = (await admin.query(
            `SELECT d.datname, pg_get_userbyid(d.datdba) AS owner FROM pg_database d WHERE d.datname = $1`,
            [database],
        )).rows[0];
        if (workflowWorker && existing) throw new Error('LOCAL_WORKFLOW_WORKER_FRESH_TARGET_REQUIRED');
        // 复用既有库时沿用它的 owner 命名，兼容历史随机库 pt_local_auth_<suffix> → pt_local_migrate_<suffix>。
        const derived = existing ? localRolesFromOwner(existing.owner) : null;
        if (existing && !derived && existing.owner !== plan.migrationRole) {
            // 同名库已存在但不属于本地启动器：宁可失败也不改动别人的库。
            console.error(`LOCAL_DATABASE_OWNER_MISMATCH ${database}`);
            throw new Error('LOCAL_DATABASE_OWNER_MISMATCH');
        }
        const roles = derived || {
            migrationRole: plan.migrationRole,
            runtimeRole: plan.runtimeRole,
            workerRole: plan.workerRole,
            cleanupRole: plan.cleanupRole,
        };
        migrationRole = roles.migrationRole;
        runtimeRole = roles.runtimeRole;
        workerRole = roles.workerRole;
        cleanupRole = roles.cleanupRole;
        const passwords = {
            migration: crypto.randomBytes(32).toString('hex'),
            runtime: crypto.randomBytes(32).toString('hex'),
            worker: crypto.randomBytes(32).toString('hex'),
            cleanup: crypto.randomBytes(32).toString('hex'),
        };
        const url = (role, password) => localRoleUrl(adminUrl, role, password, database);
        migrationUrl = url(migrationRole, passwords.migration);
        runtimeUrl = url(runtimeRole, passwords.runtime);
        workerUrl = url(workerRole, passwords.worker);
        cleanupUrl = url(cleanupRole, passwords.cleanup);
        const known = new Set((await admin.query(
            'SELECT rolname FROM pg_roles WHERE rolname = ANY($1::text[])',
            [[migrationRole, runtimeRole, workerRole, cleanupRole]],
        )).rows.map((row) => row.rolname));
        assertIsolatedImageTargetAvailable({ controlledImage: Boolean(controlledImage), trustedImage,
            databaseExists: Boolean(existing), existingRoleCount: known.size });
        if (workflowWorker && known.size > 0) throw new Error('LOCAL_WORKFLOW_WORKER_FRESH_TARGET_REQUIRED');
        for (const [role, password] of [
            [migrationRole, passwords.migration],
            [runtimeRole, passwords.runtime],
            [workerRole, passwords.worker],
            [cleanupRole, passwords.cleanup],
        ]) {
            if (known.has(role)) {
                // 复用库时密码每轮重新随机生成，必须重置；否则新进程握着旧密码连不上。
                await admin.query(`ALTER ROLE ${role} WITH PASSWORD '${password}'`);
                continue;
            }
            await admin.query(`CREATE ROLE ${role} LOGIN NOSUPERUSER NOCREATEDB NOCREATEROLE NOREPLICATION NOBYPASSRLS PASSWORD '${password}'`);
        }
        if (existing) {
            console.log(`LOCAL_DATABASE_REUSED ${database} (accounts, sessions and tasks are preserved)`);
        } else {
            await admin.query(`CREATE DATABASE ${database} OWNER ${migrationRole} TEMPLATE template0`);
            await admin.query(`REVOKE ALL ON DATABASE ${database} FROM PUBLIC`);
            console.log(`LOCAL_DATABASE_CREATED ${database}`);
        }
        // 既有验收 fixture 依赖这一行解析库名，格式必须保持稳定。
        console.log(`Retained development database: ${database}`);
    } finally { await admin.end(); }

    try {
        await migrateDatabase({ databaseUrl: runtimeUrl, migrationDatabaseUrl: migrationUrl, localDatabaseAdminUrl: adminUrl });
    } catch (error) {
        if (controlledImage) console.error('CONTROLLED_IMAGE_DATABASE_MIGRATION_FAILED');
        throw error;
    }
    const owner = new Client({ connectionString: migrationUrl });
    try {
        await owner.connect();
        // 迁移之后、授权与任何服务启动之前核对历史账务：有未结清就停在这里。
        try {
            await assertChargedAcceptanceSettled(owner, chargedScope);
        } catch (error) {
            if (error.chargedLedger) {
                console.error(`${error.message} database=${database} openReservations=${error.chargedLedger.openReservations} frozenAccounts=${error.chargedLedger.frozenAccounts}`);
            }
            throw error;
        }
        await owner.query('REVOKE ALL ON SCHEMA public FROM PUBLIC');
        await owner.query(`GRANT CONNECT ON DATABASE ${database} TO ${runtimeRole}, ${workerRole}, ${cleanupRole}`);
        await owner.query(`GRANT USAGE ON SCHEMA public TO ${runtimeRole}, ${workerRole}, ${cleanupRole}`);
        const permissions = require('../lib/server/db/runtimePermissions');
        if (mockRouting) {
            await prepareLocalMockRouting(owner, runtimeRole, { allowImageEdit: mockImageEdit });
            // 固定FK身份仅供合成路由，公共目录保持禁用，不冒充正式动态目录。
        }
        if (trustedImage) {
            const { seedTrustedImageCatalog } = require('../lib/server/tasks/localTrustedImage');
            await seedTrustedImageCatalog(owner);
            // grantWebRuntimePermissions below already grants exactly ROUTE_SNAPSHOT_COLUMNS.
            // Keep this mode on the shared least-privilege grant path instead of layering a duplicate grant.
        }
        if (controlledImage) await prepareControlledImage(owner, runtimeRole, controlledImage, controlledImage.profile);
        await permissions.grantWebRuntimePermissions(owner, runtimeRole);
        await permissions.grantWorkerRuntimePermissions(owner, workerRole);
        const projectionAdmin = new Client({ connectionString: databaseUrlForTarget(adminUrl, database), connectionTimeoutMillis: 3000 });
        await prepareLocalProjectionPermissions(projectionAdmin, async (adminClient) => {
            // Owner functions are authorized from the separately validated local admin connection.
            // Before migration registration all workflow functions are absent, so the helper is a no-op.
            const { workflowOwnerRole, adminModelsOwnerRole, adminTaskActionsOwnerRole } = require('../lib/server/db/migrate');
            await permissions.grantAdminModelsProjectionPermission(adminClient, runtimeRole);
            await permissions.grantAdminProvidersProjectionPermission(adminClient, runtimeRole);
            await permissions.grantAdminPricingProjectionPermission(adminClient, runtimeRole);
            await permissions.grantAdminAuditProjectionPermission(adminClient, runtimeRole);
            await permissions.grantAdminProviderCallsProjectionPermission(adminClient, runtimeRole);
            await permissions.grantAdminModelTogglePermission(adminClient, runtimeRole, adminModelsOwnerRole(database), migrationRole);
            await permissions.grantAdminTaskActionsPermission(adminClient, runtimeRole, adminTaskActionsOwnerRole(database), migrationRole);
            await permissions.grantWorkflowRuntimePermissions(adminClient, runtimeRole, workflowOwnerRole(database), migrationRole);
            await permissions.grantWorkflowWorkerPermission(adminClient, workerRole, workflowOwnerRole(database), migrationRole);
            await permissions.grantCleanupRuntimePermissions(owner, cleanupRole, {
                adminClient,
                ownerRole: adminModelsOwnerRole(database),
                migrationRole,
            });
        }, workflowWorker ? {
            grantReadiness: permissions.grantWorkflowReadinessPermissions,
            readinessRoles: {
                webRole: runtimeRole,
                workerRole,
                ownerRole: workflowReadinessOwnerRole(database),
                migrationRole,
            },
        } : undefined);
        // The dedicated child is not wired yet. Never fall through to ordinary Next or Worker.
        if (workflowWorker) throw new Error('LOCAL_WORKFLOW_WORKER_CHILD_NOT_WIRED');
        // 收费入口默认关闭；只有显式开启时才追加账务函数的执行权。
        // 函数属主是 NOLOGIN 的账本 owner，执行权必须由能切换为该 owner 的管理员身份追加。
        if (process.env.PAINTTRACK_CHARGED_SUBMISSION === '1') {
            const ledgerAdmin = new Client({ connectionString: databaseUrlForTarget(adminUrl, database) });
            try {
                await ledgerAdmin.connect();
                await permissions.grantChargedSubmissionPermissions(ledgerAdmin, runtimeRole, ledgerOwnerRole(database));
                if (imagePriceRead) await permissions.grantImagePriceHeadReadPermission(ledgerAdmin, runtimeRole);
            } finally { await ledgerAdmin.end(); }
        }
        // 收费开启必须可事后核对：哪个库、什么凭证允许、权限来自哪种身份。不含连接串与口令。
        if (chargedScope) {
            console.log(`CHARGED_SUBMISSION_ENABLED database=${chargedScope.database} scope=${chargedScope.scope} permissions=ledger-owner-functions grants=applied`);
        }
        // 清理角色授权在上方管理员连接中与受控函数属主完成。
    } catch (error) {
        if (controlledImage) console.error('CONTROLLED_IMAGE_DATABASE_SETUP_FAILED');
        throw error;
    } finally { await owner.end(); }

    // 复用库时 fixture 邮箱按库名固定，之前注册过的管理员身份重启后仍能被提升。
    const fixtureEmail = authorizationFixtures ? `admin-${plan.slug}@example.test` : '';
    let fixtureTimer;
    let fixtureBusy = false;
    let fixtureDone = false;
    if (authorizationFixtures) {
        console.log(`DEVELOPMENT_ONLY_ADMIN_FIXTURE ${fixtureEmail}`);
        fixtureTimer = setInterval(async () => {
            if (fixtureBusy || fixtureDone) return;
            fixtureBusy = true;
            const fixtureOwner = new Client({ connectionString: migrationUrl, connectionTimeoutMillis: 3000 });
            try {
                await fixtureOwner.connect();
                const result = await fixtureOwner.query("UPDATE users SET role='admin' WHERE email=$1 AND email_verified_at IS NOT NULL AND role='user' RETURNING id", [fixtureEmail]);
                if (result.rowCount) {
                    fixtureDone = true;
                    clearInterval(fixtureTimer);
                    console.log('DEVELOPMENT_ONLY_ADMIN_FIXTURE_READY');
                }
            } catch { console.error('开发管理员fixture准备暂时失败，未输出凭据'); }
            finally { await fixtureOwner.end(); fixtureBusy = false; }
        }, 500);
    }

    // mailboxSecret 每次重启重生成是**有意的**：邮件只存在内存里，重启后旧
    // 验证链接本来就失效，签名密钥跟着换才一致。
    const { mailboxSecret: secret } = createLocalSecrets();
    // MFA 加密密钥必须与数据库同寿：TOTP 密钥以 AES-256-GCM 密文存在
    // admin_mfa_factors 里，换密钥会让重启后所有已注册 factor 解不开，管理员
    // 被锁在自己的本地 MFA 之外（恢复码是哈希，拿不回原始 TOTP）。所以复用固定
    // 库时把它持久化；--fresh 走一次性库，配一次性密钥。
    const localStateDir = defaultLocalStateDir(root);
    const mfaKey = resolveMfaEncryptionKey(localStateDir, { persist: !fresh });
    const mfaEncryptionKey = mfaKey.key;
    const origin = `http://127.0.0.1:${port}`;
    const nextEnv = createNextEnvironment({
        runtimeUrl, internalPort, origin, secret, mfaEncryptionKey, suffix, heapMb,
        authorizationFixtures, fixtureEmail, assetStorageRoot,
        mockRouting, mockImageEdit, controlledOwnerId: controlledImage?.ownerId,
        controlledTaskType: controlledImage?.taskType ?? null,
        realTrial: controlledImage?.real === true,
        realVideo: controlledImage?.realVideo === true,
        chargedSubmission: Boolean(chargedScope), imagePriceRead, trustedImage,
    });

    assertNoNextEnvironmentFiles(root);
    console.log(`LOCAL_MODEL_SOURCE=${trustedImage ? 'trusted-synthetic-database'
        : controlledImage
            ? (controlledImage.realVideo ? 'controlled-real-video'
                : controlledImage.real ? 'controlled-real-image' : 'controlled-synthetic-image')
            : mockRouting ? 'mock' : 'database'}`);
    console.log(`LOCAL_WORKER=${localWorker || controlledImage || trustedImage ? 'enabled' : 'disabled'}`);
    // 本地开发默认走 Turbopack：首编 /studio 的峰值内存比 webpack 低约 0.8GB、耗时约为其 1/2.5。
    // 需要退回 webpack 对照排查时设 PAINTTRACK_DEV_WEBPACK=1。
    const devBundlerArgs = process.env.PAINTTRACK_DEV_WEBPACK === '1' ? [] : ['--turbopack'];
    const nextProcess = spawn(process.execPath, [path.join(root, 'node_modules/next/dist/bin/next'), 'dev', ...devBundlerArgs, '--hostname', '127.0.0.1', '--port', String(internalPort)], {
        cwd: root, env: nextEnv, stdio: ['ignore', 'inherit', 'inherit'],
    });
    // 真实档只把试跑参数传给 Worker 子进程；凭据本身不进来，只传文件路径。
    // 视频档传的是"这次测什么"（模型/时长/清晰度/比例），不是生图的模型名变量。
    const realTrialWorker = controlledImage?.real === true || controlledImage?.realVideo === true;
    const trialWorkerEnvironment = realTrialWorker ? {
        ...(controlledImage.real ? { PAINTTRACK_TRIAL_MODEL: controlledImage.profile.logicalModelId } : {}),
        ...(controlledImage.realVideo ? Object.fromEntries(VIDEO_TRIAL_ENV_KEYS
            .filter(key => process.env[key] !== undefined && process.env[key] !== '')
            .map(key => [key, process.env[key]])) : {}),
        PAINTTRACK_TRIAL_CREDENTIAL_FILE: process.env.PAINTTRACK_TRIAL_CREDENTIAL_FILE,
        PAINTTRACK_TRIAL_PERMIT_ID: process.env.PAINTTRACK_TRIAL_PERMIT_ID,
        PAINTTRACK_TRIAL_SUBMISSIONS: process.env.PAINTTRACK_TRIAL_SUBMISSIONS,
        PAINTTRACK_TRIAL_QUERIES: process.env.PAINTTRACK_TRIAL_QUERIES,
        PAINTTRACK_TRIAL_DOWNLOADS: process.env.PAINTTRACK_TRIAL_DOWNLOADS,
        // 恢复已付费作业时才给：只在本次许可里点名一个任务，Worker 也只领取这一个任务。
        ...(process.env.PAINTTRACK_TRIAL_RESUME_TASK_ID
            ? { PAINTTRACK_TRIAL_RESUME_TASK_ID: process.env.PAINTTRACK_TRIAL_RESUME_TASK_ID } : {}),
    } : {};
    const controlledWorkerScript = controlledImage?.realVideo
        ? 'scripts/local-real-video-worker.js'
        : controlledImage?.real ? 'scripts/local-real-image-worker.js' : 'scripts/local-controlled-image-worker.js';
    const controlledWorker = controlledImage ? spawn(process.execPath, [path.join(root, controlledWorkerScript)], {
        cwd: root, stdio: ['ignore', 'inherit', 'inherit', 'ipc'],
        env: { ...copySystemEnvironment(process.env), NODE_ENV: 'development',
            ...controlledImageEnvironment(controlledImage.ownerId,
                { real: controlledImage.real, realVideo: controlledImage.realVideo, taskType: controlledImage.taskType }),
            PAINTTRACK_WORKER_DATABASE_URL: workerUrl, PAINTTRACK_ASSET_STORAGE_ROOT: assetStorageRoot,
            ...trialWorkerEnvironment },
    }) : null;
    const trustedImageWorker = trustedImage ? spawn(process.execPath, [path.join(root, 'scripts/local-trusted-image-worker.js')], {
        cwd: root, stdio: ['ignore', 'inherit', 'inherit', 'ipc'],
        env: createTrustedImageWorkerEnvironment(workerUrl, assetStorageRoot),
    }) : null;
    const workerProcess = localWorker
        ? spawn(process.execPath, [path.join(root, 'lib/server/worker/index.js')], {
            cwd: root, env: createWorkerEnvironment(workerUrl, process.env, { mockRouting, mockImageEdit, assetStorageRoot }), stdio: ['ignore', 'inherit', 'inherit'],
        })
        : null;
    // 资产清理默认不常驻：需要验证「删除后对象真的消失」时显式打开。
    // 本地默认保留期 0 小时，删除即可清理；生产接入对象存储前必须先定下保留政策。
    //
    // 孤儿回收（归档中途被强杀的 pending 行）刻意**不跟随**保留期归零：
    // 保留期为 0 只影响用户显式删除的行，而孤儿窗口为 0 会误删正在写入的对象。
    const cleanupProcess = process.env.PAINTTRACK_LOCAL_ASSET_CLEANUP === '1'
        ? spawn(process.execPath, [
            path.join(root, 'scripts/asset-cleanup.js'),
            '--interval', process.env.PAINTTRACK_LOCAL_ASSET_CLEANUP_INTERVAL_SECONDS || '60',
            '--retention-hours', process.env.PAINTTRACK_LOCAL_ASSET_CLEANUP_RETENTION_HOURS || '0',
            '--orphan-hours', process.env.PAINTTRACK_LOCAL_ASSET_CLEANUP_ORPHAN_HOURS || '6',
        ], { cwd: root, env: createCleanupEnvironment(cleanupUrl, process.env, { assetStorageRoot }), stdio: ['ignore', 'inherit', 'inherit'] })
        : null;
    // 结算是独立受限宿主：只有显式开关打开时才把管理员账务连接交给它。
    // 它不继承 Worker 环境，也不改变收费提交开关。
    const settlementProcess = process.env.PAINTTRACK_LOCAL_SETTLEMENT === '1'
        ? spawn(process.execPath, [path.join(root, 'scripts/settlement-host.js')], {
            cwd: root,
            env: createSettlementEnvironment(databaseUrlForTarget(adminUrl, database), runtimeUrl, process.env),
            stdio: ['ignore', 'inherit', 'inherit'],
        })
        : null;
    let stopping = false;
    let nextReady = false;
    let workerReady = false;
    controlledWorker?.on('message', message => {
        if (!stopping && (message === 'controlled-image-ready' || message === 'real-image-ready'
            || message === 'real-video-ready')) workerReady = true;
    });
    trustedImageWorker?.on('message', message => {
        if (!stopping && message === 'local-trusted-image-ready') workerReady = true;
    });
    const setProxyCapability = (req) => {
        delete req.headers['x-painttrack-controlled-image-ready'];
        delete req.headers['x-painttrack-local-trusted-image-ready'];
        req.headers['x-painttrack-local-capability'] = secret;
        if (controlledImage && nextReady && workerReady && controlledWorker.connected && !stopping) {
            req.headers['x-painttrack-controlled-image-ready'] = secret;
        }
        if (trustedImage && nextReady && workerReady && trustedImageWorker.connected && !stopping) {
            req.headers['x-painttrack-local-trusted-image-ready'] = secret;
        }
    };
    const server = http.createServer((req, res) => {
        if (!validRequest(req, port)) {
            res.writeHead(403, { 'Cache-Control': 'no-store', 'X-Content-Type-Options': 'nosniff' });
            res.end('Local development access only');
            return;
        }
        delete req.headers['x-painttrack-local-capability'];
        delete req.headers['x-forwarded-host'];
        delete req.headers['x-forwarded-for'];
        setProxyCapability(req);
        req.headers.host = `127.0.0.1:${port}`;
        req.headers['x-forwarded-host'] = `127.0.0.1:${port}`;
        const upstream = http.request({ hostname: '127.0.0.1', port: internalPort, method: req.method, path: req.url, headers: req.headers }, (response) => {
            res.writeHead(response.statusCode || 502, response.headers);
            response.pipe(res);
        });
        upstream.on('error', () => {
            if (!res.headersSent) res.writeHead(503, { 'Cache-Control': 'no-store' });
            res.end('Local development server is starting or unavailable');
        });
        req.pipe(upstream);
    });
    server.on('upgrade', (req, socket, head) => {
        if (!validRequest(req, port)) { socket.destroy(); return; }
        delete req.headers['x-painttrack-local-capability'];
        delete req.headers['x-forwarded-host'];
        delete req.headers['x-forwarded-for'];
        setProxyCapability(req);
        req.headers.host = `127.0.0.1:${port}`;
        req.headers['x-forwarded-host'] = `127.0.0.1:${port}`;
        const upstream = net.connect(internalPort, '127.0.0.1', () => {
            const lines = [`${req.method} ${req.url} HTTP/${req.httpVersion}`];
            for (const [name, value] of Object.entries(req.headers)) {
                if (Array.isArray(value)) value.forEach((item) => lines.push(`${name}: ${item}`));
                else if (value !== undefined) lines.push(`${name}: ${value}`);
            }
            upstream.write(`${lines.join('\r\n')}\r\n\r\n`);
            if (head?.length) upstream.write(head);
            socket.pipe(upstream).pipe(socket);
        });
        upstream.on('error', () => socket.destroy());
        socket.on('error', () => upstream.destroy());
    });

    let checkingReady = false;
    const readyPoll = setInterval(async () => {
        const gatedWorker = controlledImage ? controlledWorker : trustedImage ? trustedImageWorker : null;
        if (stopping || nextReady || checkingReady || (gatedWorker && !workerReady)) return;
        checkingReady = true;
        try {
            const readyPath = gatedWorker ? '/api/health/database' : '/_next/static/development/_buildManifest.js';
            const response = await fetch(`http://127.0.0.1:${internalPort}${readyPath}`, {
                headers: gatedWorker ? { 'x-painttrack-local-capability': secret } : {}, signal: AbortSignal.timeout(1000),
            });
            const ready = gatedWorker ? response.status === 200 && (await response.json()).database === 'ok' : response.status < 500;
            if (ready && !stopping && (!gatedWorker || gatedWorker.connected)) {
                nextReady = true;
                clearInterval(readyPoll);
                clearTimeout(startupDeadline);
                console.log(`LOCAL_ASSET_STORAGE_ROOT ${assetStorageRoot}`);
                // 只输出路径与来源，绝不输出密钥本身。
                console.log(mfaKey.source === 'ephemeral'
                    ? 'LOCAL_MFA_KEY_EPHEMERAL (--fresh: throwaway database, throwaway key)'
                    : `LOCAL_MFA_KEY_PERSISTED ${mfaKeyPath(localStateDir)} (${mfaKey.source})`);
                if (cleanupProcess) console.log('LOCAL_ASSET_CLEANUP_ENABLED (deleted assets are purged by a separate role)');
                if (settlementProcess) console.log('LOCAL_SETTLEMENT_ENABLED (ledger host runs independently from Worker)');
                console.log(`LOCAL_REGISTRATION_READY ${origin}/register`);
                if (trustedImage) console.log(`LOCAL_TRUSTED_IMAGE_READY ${origin}/login model=local-trusted-image task=image.generate quality=1k result=synthetic`);
                if (controlledImage) {
                    // operation 必须出现在终端：它决定提交白名单、目录声明与 Worker 领取三处，
                    // 而「看起来起来了」和「真的跑图生图」在日志里的差别只有这一行。
                    console.log(`CONTROLLED_IMAGE_READY ${origin}/login (fixture email: ${controlledImage.fixtureEmail}, operation: ${controlledImage.taskType})`);
                    if (controlledImage.real) {
                        console.log(`REAL_TRIAL_ACTIVE model=${controlledImage.profile.logicalModelId} permit=${process.env.PAINTTRACK_TRIAL_PERMIT_ID} limits=${process.env.PAINTTRACK_TRIAL_SUBMISSIONS}/${process.env.PAINTTRACK_TRIAL_QUERIES}/${process.env.PAINTTRACK_TRIAL_DOWNLOADS}`);
                    }
                    if (controlledImage.realVideo) {
                        // 视频轮次的许可形状是"N 查询 / 0 下载"：结果走需鉴权的 content 端点，计 query。
                        console.log(`REAL_VIDEO_TRIAL_ACTIVE model=${controlledImage.profile.logicalModelId} durationMs=${controlledImage.profile.durationMs} fps=${controlledImage.profile.fps} resolution=${controlledImage.profile.resolution} aspectRatio=${controlledImage.profile.aspectRatio} permit=${process.env.PAINTTRACK_TRIAL_PERMIT_ID} limits=${process.env.PAINTTRACK_TRIAL_SUBMISSIONS}/${process.env.PAINTTRACK_TRIAL_QUERIES}/${process.env.PAINTTRACK_TRIAL_DOWNLOADS}`);
                    }
                }
            }
        } catch { /* Next 尚未就绪。 */ }
        finally { checkingReady = false; }
    }, 500);
    const startupDeadline = controlledImage
        ? setTimeout(() => failControlledImage('CONTROLLED_IMAGE_STARTUP_TIMEOUT'), 120000)
        : trustedImage ? setTimeout(() => failControlledImage('LOCAL_TRUSTED_IMAGE_STARTUP_TIMEOUT'), 120000) : null;
    const upgradedSockets = new Set();
    server.on('upgrade', (_req, socket) => {
        upgradedSockets.add(socket);
        socket.once('close', () => upgradedSockets.delete(socket));
    });
    const stopChildren = (signal) => {
        if (controlledWorker && controlledWorker.exitCode === null && controlledWorker.signalCode === null) {
            if (controlledWorker.connected) {
                const stopMessage = controlledImage.realVideo ? 'real-video-stop'
                    : controlledImage.real ? 'real-image-stop' : 'controlled-image-stop';
                controlledWorker.send(stopMessage, () => {});
            }
            const deadline = setTimeout(() => controlledWorker.kill('SIGKILL'), 8000);
            controlledWorker.once('exit', () => clearTimeout(deadline));
        }
        if (trustedImageWorker && trustedImageWorker.exitCode === null && trustedImageWorker.signalCode === null) {
            if (trustedImageWorker.connected) trustedImageWorker.send('local-trusted-image-stop', () => {});
            const deadline = setTimeout(() => trustedImageWorker.kill('SIGKILL'), 8000);
            trustedImageWorker.once('exit', () => clearTimeout(deadline));
        }
        if (nextProcess.exitCode === null && nextProcess.signalCode === null) nextProcess.kill(signal);
        if (workerProcess && workerProcess.exitCode === null && workerProcess.signalCode === null) workerProcess.kill(signal);
        if (cleanupProcess && cleanupProcess.exitCode === null && cleanupProcess.signalCode === null) cleanupProcess.kill(signal);
        if (settlementProcess && settlementProcess.exitCode === null && settlementProcess.signalCode === null) settlementProcess.kill(signal);
    };
    function failControlledImage(code) {
        if (stopping) return;
        process.exitCode = 1;
        console.error(code);
        stop();
    }
    if (controlledWorker) {
        controlledWorker.once('error', () => failControlledImage('CONTROLLED_IMAGE_WORKER_FAILED'));
        controlledWorker.once('disconnect', () => failControlledImage('CONTROLLED_IMAGE_WORKER_DISCONNECTED'));
        controlledWorker.once('exit', () => failControlledImage('CONTROLLED_IMAGE_WORKER_EXITED'));
        nextProcess.once('error', () => failControlledImage('CONTROLLED_IMAGE_NEXT_FAILED'));
    }
    if (trustedImageWorker) {
        trustedImageWorker.once('error', () => failControlledImage('LOCAL_TRUSTED_IMAGE_WORKER_FAILED'));
        trustedImageWorker.once('disconnect', () => failControlledImage('LOCAL_TRUSTED_IMAGE_WORKER_DISCONNECTED'));
        trustedImageWorker.once('exit', () => failControlledImage('LOCAL_TRUSTED_IMAGE_WORKER_EXITED'));
        nextProcess.once('error', () => failControlledImage('LOCAL_TRUSTED_IMAGE_NEXT_FAILED'));
    }
    nextProcess.once('exit', (code) => {
        if (controlledImage || trustedImage) {
            failControlledImage(trustedImage ? 'LOCAL_TRUSTED_IMAGE_NEXT_EXITED' : 'CONTROLLED_IMAGE_NEXT_EXITED');
            return;
        }
        clearInterval(fixtureTimer);
        clearInterval(readyPoll);
        if (!stopping) {
            stopping = true;
            server.close();
            server.closeAllConnections();
            stopChildren('SIGTERM');
            process.exitCode = code ?? 1;
        }
    });
    workerProcess?.once('exit', (code) => {
        if (code && !stopping) {
            stopping = true;
            clearInterval(fixtureTimer);
            clearInterval(readyPoll);
            server.close();
            server.closeAllConnections();
            stopChildren('SIGTERM');
            process.exitCode = code;
        }
    });
    // 清理失败是可重试状态，不应带走整个本地栈；只在终端留一行诊断。
    cleanupProcess?.once('exit', (code) => {
        if (code && !stopping) console.error(`LOCAL_ASSET_CLEANUP_EXITED ${code} (deleted assets keep their objects until the next run)`);
    });
    settlementProcess?.once('exit', (code) => {
        if (code && !stopping) {
            console.error(`LOCAL_SETTLEMENT_EXITED ${code} (unknown settlement errors require operator review)`);
            stopping = true;
            clearInterval(fixtureTimer);
            clearInterval(readyPoll);
            server.close();
            server.closeAllConnections();
            stopChildren('SIGTERM');
            process.exitCode = code;
        }
    });

    function stop() {
        if (stopping) return;
        stopping = true;
        clearInterval(fixtureTimer);
        clearInterval(readyPoll);
        clearTimeout(startupDeadline);
        server.close();
        server.closeAllConnections();
        for (const socket of upgradedSockets) socket.destroy();
        stopChildren('SIGTERM');
    }
    for (const signal of ['SIGINT', 'SIGTERM']) process.on(signal, stop);
    try {
        await listen(server, port, '127.0.0.1');
        if (stopping) server.close();
        else console.log(`LOCAL_ENTRY_BOUND http://127.0.0.1:${port}`);
    } catch (error) {
        stop();
        throw error;
    }
}

if (require.main === module) {
    provision().catch((error) => {
        // 失败必须可诊断：不打印 error 对象/堆栈（可能带连接串），只打印错误码与
        // 脱敏后的 message。凭据值永远不会出现在这里。
        const code = (error && (error.code || error.name)) || 'UNKNOWN';
        const message = String((error && error.message) || '').replace(/postgres:\/\/\S+/gi, 'postgres://<redacted>');
        console.error('Local development startup failed.', code, message);
        console.error('No credentials printed; created resources are retained.');
        process.exitCode = 1;
    });
}

module.exports = { DEFAULT_LOCAL_DATABASE, assertChargedAcceptanceSettled, assertChargedAcceptanceTarget, assertIsolatedImageTargetAvailable, assertNoNextEnvironmentFiles, assertLedgerLaunchCombination, chargedAcceptanceDatabase, controlledImageEnvironment, copySystemEnvironment, createCleanupEnvironment, createLocalSecrets, createNextEnvironment, createSettlementEnvironment, createWorkerEnvironment, createTrustedImageWorkerEnvironment, databaseUrlForTarget, localAdminUrl, localAssetStorageRoot, localDatabasePlan, localExecutionOptions, controlledImageLaunch, localRoleUrl, localRolesFromOwner, prepareLocalMockRouting, validRequest };
