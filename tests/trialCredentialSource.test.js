'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

const {
    CREDENTIAL_FILE_ENV,
    createLocalTrialCredentialSource,
    defaultCredentialPath,
    readCredentialFile,
    resolveCredentialPath,
} = require('../lib/server/providers/trialCredentialSource');
const { runTrialPreflight, trialDescriptor } = require('../lib/server/providers/trialPreflight');

const DESCRIPTOR = trialDescriptor({});
const REFERENCE = Object.freeze({
    providerInstanceId: DESCRIPTOR.providerInstanceId,
    credentialRef: DESCRIPTOR.credentialRef,
    credentialVersion: DESCRIPTOR.credentialVersion,
});

// 刻意把"仓库"和"用户目录"放在两个并列的临时目录里，
// 以便断言凭据默认落在仓库之外。
function layout() {
    const base = fs.mkdtempSync(path.join(os.tmpdir(), 'pt-trial-cred-'));
    const repo = path.join(base, 'repo');
    const home = path.join(base, 'home');
    fs.mkdirSync(repo, { recursive: true });
    fs.mkdirSync(home, { recursive: true });
    return { base, repo, home };
}

function writeCredential(home, value, mode = 0o600) {
    const directory = path.join(home, '.painttrack', 'trial');
    fs.mkdirSync(directory, { recursive: true, mode: 0o700 });
    const file = path.join(directory, 'myvigna-image.credential');
    fs.writeFileSync(file, value, { mode });
    return file;
}

test('默认凭据路径在仓库之外的用户目录下', () => {
    const { repo, home } = layout();
    const resolved = resolveCredentialPath({ environment: {}, rootDirectory: repo, homeDirectory: home });
    assert.equal(resolved, defaultCredentialPath({ homeDirectory: home }));
    assert.equal(resolved, path.join(home, '.painttrack', 'trial', 'myvigna-image.credential'));
    assert.equal(resolved.startsWith(repo), false);
});

test('仓库目录内的凭据一律拒绝，无论是否被 gitignore', () => {
    const { repo, home } = layout();
    for (const target of [
        path.join(repo, '.local-state', 'trial', 'myvigna-image.credential'),
        path.join(repo, 'credential.txt'),
        repo,
    ]) {
        assert.throws(
            () => resolveCredentialPath({
                environment: { [CREDENTIAL_FILE_ENV]: target }, rootDirectory: repo, homeDirectory: home,
            }),
            { code: 'TRIAL_CREDENTIAL_PATH_REJECTED' },
            target,
        );
    }
});

test('环境变量必须是绝对路径，.env 一律拒绝', () => {
    const { repo, home } = layout();
    assert.throws(
        () => resolveCredentialPath({
            environment: { [CREDENTIAL_FILE_ENV]: 'relative.key' }, rootDirectory: repo, homeDirectory: home,
        }),
        { code: 'TRIAL_CREDENTIAL_CONFIG_INVALID' },
    );
    assert.throws(
        () => resolveCredentialPath({
            environment: { [CREDENTIAL_FILE_ENV]: path.join(home, '.env.local') }, rootDirectory: repo, homeDirectory: home,
        }),
        { code: 'TRIAL_CREDENTIAL_PATH_REJECTED' },
    );
});

test('凭据文件缺失时返回 SECRET_NOT_FOUND 且不创建任何文件', () => {
    const { repo, home } = layout();
    const source = createLocalTrialCredentialSource({
        environment: {}, rootDirectory: repo, homeDirectory: home, expectedReference: REFERENCE,
    });
    assert.equal(source.describe().present, false);
    assert.throws(() => readCredentialFile(source.filePath), { code: 'SECRET_NOT_FOUND' });
    assert.equal(fs.existsSync(source.filePath), false);
});

test('合法单行凭据可读取，允许一个结尾换行', () => {
    const { home } = layout();
    const file = writeCredential(home, 'sk-localtrial-abcd1234\n');
    assert.equal(readCredentialFile(file), 'sk-localtrial-abcd1234');
});

test('含空白、多行或占位符的凭据被拒绝', () => {
    const { home } = layout();
    for (const value of ['has space in token', 'line1\nline2', 'YOUR_API_KEY_HERE', '<token>']) {
        const file = writeCredential(home, value);
        assert.throws(() => readCredentialFile(file), { code: 'SECRET_INVALID' }, value);
    }
});

test('POSIX 下组/其他可读的凭据文件被拒绝', () => {
    const { home } = layout();
    const file = writeCredential(home, 'sk-localtrial-abcd1234');
    const statSync = () => ({ isFile: () => true, size: 24, mode: 0o644 });
    assert.throws(() => readCredentialFile(file, { platform: 'linux', statSync }), { code: 'SECRET_ACCESS_DENIED' });
});

test('引用不匹配时拒绝交出凭据，且不读取文件', async () => {
    const { repo, home } = layout();
    writeCredential(home, 'sk-localtrial-abcd1234');
    let reads = 0;
    const source = createLocalTrialCredentialSource({
        environment: {}, rootDirectory: repo, homeDirectory: home, expectedReference: REFERENCE,
        statSync: (...args) => { reads += 1; return fs.statSync(...args); },
    });
    await assert.rejects(
        source.secretResolver({ ...REFERENCE, credentialVersion: 2 }),
        { code: 'SECRET_ACCESS_DENIED' },
    );
    assert.equal(reads, 0);
    assert.equal(await source.secretResolver({ ...REFERENCE }), 'sk-localtrial-abcd1234');
});

test('preflight 无许可时直接失败，不触碰凭据', async () => {
    const { repo, home } = layout();
    const report = await runTrialPreflight({
        environment: { NODE_ENV: 'development' }, rootDirectory: repo, homeDirectory: home, permitId: 'p-1',
    });
    assert.equal(report.ok, false);
    assert.equal(report.error.code, 'TRIAL_PERMIT_REQUIRED');
    assert.equal(report.credential, null);
});

test('preflight 凭据缺失时报告路径但不回显内容', async () => {
    const { repo, home } = layout();
    const report = await runTrialPreflight({
        environment: { NODE_ENV: 'development' }, rootDirectory: repo, homeDirectory: home,
        permitId: 'p-2', approvedSubmissions: 1,
    });
    assert.equal(report.ok, false);
    assert.equal(report.error.code, 'SECRET_NOT_FOUND');
    assert.equal(report.credential.present, false);
    assert.ok(report.error.message.includes('.painttrack'));
});

test('preflight 对仓库内凭据路径给出明确拒绝', async () => {
    const { repo, home } = layout();
    const report = await runTrialPreflight({
        environment: {
            NODE_ENV: 'development',
            [CREDENTIAL_FILE_ENV]: path.join(repo, '.local-state', 'trial', 'myvigna-image.credential'),
        },
        rootDirectory: repo,
        homeDirectory: home,
        permitId: 'p-3',
        approvedSubmissions: 1,
    });
    assert.equal(report.ok, false);
    assert.equal(report.error.code, 'TRIAL_CREDENTIAL_PATH_REJECTED');
});

test('preflight 在生产环境直接拒绝', async () => {
    const { repo, home } = layout();
    const report = await runTrialPreflight({
        environment: { NODE_ENV: 'production' }, rootDirectory: repo, homeDirectory: home,
        permitId: 'p-4', approvedSubmissions: 1,
    });
    assert.equal(report.error.code, 'TRIAL_ENVIRONMENT_REJECTED');
});

test('preflight 通过时只构造适配器，不调用上游', async () => {
    const { repo, home } = layout();
    writeCredential(home, 'sk-localtrial-abcd1234');
    let factoryCalls = 0;
    const report = await runTrialPreflight({
        environment: { NODE_ENV: 'development' },
        rootDirectory: repo,
        homeDirectory: home,
        permitId: 'p-5',
        approvedSubmissions: 1,
        approvedQueries: 3,
        approvedDownloads: 1,
        providerFactory: async ({ descriptor, approvedBindings, secretResolver }) => {
            factoryCalls += 1;
            assert.deepEqual(descriptor, { ...DESCRIPTOR });
            assert.deepEqual(approvedBindings, [{ ...DESCRIPTOR }]);
            assert.equal(await secretResolver(REFERENCE), 'sk-localtrial-abcd1234');
            return { name: 'fake-myvigna' };
        },
    });
    assert.equal(factoryCalls, 1);
    assert.equal(report.ok, true);
    assert.equal(report.adapter.built, true);
    assert.deepEqual(report.permit.limits, { submit: 1, query: 3, download: 1 });
    assert.ok(report.warnings.some((warning) => warning.includes('PAINTTRACK_WORKER_DATABASE_URL')));
    assert.equal(JSON.stringify(report).includes('sk-localtrial-abcd1234'), false);
});

test('preflight 透传 registry 的拒绝码', async () => {
    const { repo, home } = layout();
    writeCredential(home, 'sk-localtrial-abcd1234');
    const report = await runTrialPreflight({
        environment: { NODE_ENV: 'development' }, rootDirectory: repo, homeDirectory: home,
        permitId: 'p-6', approvedSubmissions: 1,
        providerFactory: async () => { const error = new Error('x'); error.code = 'PROVIDER_BINDING_DENIED'; throw error; },
    });
    assert.equal(report.ok, false);
    assert.equal(report.error.code, 'PROVIDER_BINDING_DENIED');
});

test('试跑模型来自环境变量：缺省 2.6，可换名，非法名在 preflight 就拒绝', async () => {
    const { repo, home } = layout();
    writeCredential(home, 'sk-localtrial-abcd1234');
    const run = (environment) => runTrialPreflight({
        environment: { NODE_ENV: 'development', ...environment },
        rootDirectory: repo,
        homeDirectory: home,
        permitId: 'p-model',
        approvedSubmissions: 1,
        providerFactory: async ({ descriptor }) => ({ name: `fake-${descriptor.upstreamModel}` }),
    });

    // 缺省：当前要测的 gpt-image-2.6-flare
    const byDefault = await run({});
    assert.equal(byDefault.ok, true);
    assert.equal(byDefault.descriptor.upstreamModel, 'gpt-image-2.6-flare');

    // 换模型只改环境变量，不改代码
    const swapped = await run({ PAINTTRACK_TRIAL_MODEL: 'gpt-image-2.5-flare' });
    assert.equal(swapped.ok, true);
    assert.equal(swapped.descriptor.upstreamModel, 'gpt-image-2.5-flare');
    assert.equal(swapped.adapter.name, 'fake-gpt-image-2.5-flare');

    // 非法名字：在构造适配器之前就停
    for (const bad of ['bad name', 'model\r\ninject', '']) {
        const rejected = await run({ PAINTTRACK_TRIAL_MODEL: bad });
        if (bad === '') {
            assert.equal(rejected.descriptor.upstreamModel, 'gpt-image-2.6-flare');
        } else {
            assert.equal(rejected.ok, false);
            assert.equal(rejected.error.code, 'TRIAL_MODEL_INVALID');
        }
    }
});

test('preflight 恢复档：0 次提交 + 点名任务即可通过许可校验', async () => {
    const { repo, home } = layout();
    const report = await runTrialPreflight({
        environment: { NODE_ENV: 'development' }, rootDirectory: repo, homeDirectory: home,
        permitId: 'p-resume', approvedSubmissions: 0, approvedQueries: 5, approvedDownloads: 1,
        resumeTaskId: '4cbf02f1-e818-4a61-9115-83e2526708cb',
    });
    // 这个临时目录没有凭据文件，所以整体 ok=false；关键断言是"许可这一关过了"。
    assert.notEqual(report.error.code, 'TRIAL_PERMIT_REQUIRED');
    assert.deepEqual(report.permit.limits, { submit: 0, query: 5, download: 1 });
});
