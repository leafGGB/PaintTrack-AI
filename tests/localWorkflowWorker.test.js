'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const path = require('node:path');
const fs = require('node:fs');
const vm = require('node:vm');
const { createRequire } = require('node:module');
const { localDatabasePlan, localRoleUrl } = require('../scripts/local-registration');
const { createWorkflowWorkerEnvironment, readWorkflowWorkerLaunchConfig, readWorkflowWorkerDeploymentConfig,
    runLocalWorkflowWorkerEntry } = require('../scripts/local-workflow-worker');

const DB = 'PAINTTRACK_WORKER_DATABASE_URL';
const ROOT = 'PAINTTRACK_ASSET_STORAGE_ROOT';
const CONFIG = 'PAINTTRACK_WORKFLOW_WORKER_CONFIG_PATH';
const FLAG = 'PAINTTRACK_LOCAL_WORKFLOW_WORKER';
const INVALID = { code: 'LOCAL_WORKFLOW_WORKER_CONFIG_INVALID', message: 'LOCAL_WORKFLOW_WORKER_CONFIG_INVALID' };
const plan = localDatabasePlan({ environment: {}, fresh: true, randomSuffix: 'aabb00112233' });
const password = 'test-password-only';
const makeRoleUrl = (role = plan.workerRole, database = plan.database, admin = 'postgresql://admin@localhost:5433/postgres') =>
    localRoleUrl(admin, role, password, database);
const databaseUrl = makeRoleUrl();
const explicit = { databaseUrl, assetStorageRoot: 'F:\\isolated test\\archive', configPath: 'F:\\isolated test\\not-loaded.json' };
const makeEnv = () => createWorkflowWorkerEnvironment(explicit, {}, 'win32');
const child = (env, overrides) => ({ env, connected: true, send: () => assert.fail('configuration must not publish IPC'), ...overrides });

const forbiddenKeys = [
    'LOCAL_DATABASE_ADMIN_URL', 'MIGRATION_DATABASE_URL', 'DATABASE_URL', 'LEDGER_DATABASE_URL',
    'PAINTTRACK_CLEANUP_DATABASE_URL', 'PAINTTRACK_CHARGED_SUBMISSION', 'PAINTTRACK_CHARGED_DB_CATALOG',
    'PAINTTRACK_LOCAL_SETTLEMENT', 'PAINTTRACK_LOCAL_ASSET_CLEANUP', 'PAINTTRACK_PROVIDER_API_KEY',
    'PAINTTRACK_TRIAL_CREDENTIAL_FILE', 'PAINTTRACK_LOCAL_REAL_TRIAL', 'PAINTTRACK_LOCAL_REAL_VIDEO',
    'PAINTTRACK_LOCAL_CONTROLLED_IMAGE', 'PAINTTRACK_LOCAL_TRUSTED_IMAGE', 'PAINTTRACK_LOCAL_INTERNAL_GUARD',
    'PAINTTRACK_LOCAL_WORKER', 'PAINTTRACK_LOCAL_MOCK_ROUTING', 'PAINTTRACK_LOCAL_MOCK_IMAGE_EDIT',
    'PAINTTRACK_WORKER_PROVIDER', 'PAINTTRACK_WORKER_ID', 'PGHOST', 'PGOPTIONS', 'PGPASSWORD',
    'NODE_OPTIONS', 'NODE_PATH', 'HTTP_PROXY', 'UNRELATED_VALUE',
];

test('environment only carries explicit settings and a finite OS allowlist, without invoking excluded values', () => {
    const source = {
        Path: 'windows-path-value', SYSTEMROOT: 'C:\\Windows', TEMP: 'C:\\Temp',
        NODE_ENV: 'production', [FLAG]: '0', [DB]: 'parent database', [ROOT]: 'parent root', [CONFIG]: 'parent config',
        ...Object.fromEntries(forbiddenKeys.map(key => [key, 'do-not-forward'])),
        get UNREADABLE() { assert.fail('unlisted entry must not be read'); },
    };
    Object.setPrototypeOf(source, { TMP: 'inherited', WINDIR: 'inherited' });
    const env = createWorkflowWorkerEnvironment(explicit, source, 'win32');
    assert.deepEqual(env, {
        PATH: 'windows-path-value', SystemRoot: 'C:\\Windows', TEMP: 'C:\\Temp',
        NODE_ENV: 'development', [FLAG]: '1', [DB]: databaseUrl, [ROOT]: explicit.assetStorageRoot, [CONFIG]: explicit.configPath,
    });
    assert.deepEqual(readWorkflowWorkerLaunchConfig(child(env), 'win32'), explicit);
    assert.throws(() => createWorkflowWorkerEnvironment(Object.create(explicit), source, 'win32'), INVALID);
    assert.throws(() => createWorkflowWorkerEnvironment(null, source, 'win32'), INVALID);
});

test('child configuration requires an active IPC channel but sends no readiness message', () => {
    for (const overrides of [{ connected: false }, { connected: 'true' }, { send: undefined }]) {
        assert.throws(() => readWorkflowWorkerLaunchConfig(child(makeEnv(), overrides), 'win32'), { code: 'LOCAL_WORKFLOW_WORKER_IPC_REQUIRED' });
    }
    const config = readWorkflowWorkerLaunchConfig(child(makeEnv()), 'win32');
    assert.ok(Object.isFrozen(config));
    assert.deepEqual(config, explicit);
});

test('child rejects unexpected environment entries and missing or inherited required settings', () => {
    for (const key of [...forbiddenKeys, 'painttrack_local_workflow_worker', 'node_options']) {
        assert.throws(() => readWorkflowWorkerLaunchConfig(child({ ...makeEnv(), [key]: '' }), 'win32'), INVALID, key);
    }
    for (const key of ['NODE_ENV', FLAG, DB, ROOT, CONFIG]) {
        const env = makeEnv();
        const value = env[key];
        delete env[key];
        assert.throws(() => readWorkflowWorkerLaunchConfig(child(env), 'win32'), INVALID, key);
        Object.setPrototypeOf(env, { [key]: value });
        assert.throws(() => readWorkflowWorkerLaunchConfig(child(env), 'win32'), INVALID, key);
    }
    assert.throws(() => readWorkflowWorkerLaunchConfig(child({ ...makeEnv(), NODE_ENV: 'production' }), 'win32'), INVALID);
    assert.throws(() => readWorkflowWorkerLaunchConfig(child({ ...makeEnv(), [FLAG]: 'true' }), 'win32'), INVALID);
});

test('parent and child reject unsafe or mismatched database targets without echoing input', () => {
    const invalid = [
        undefined, '', ' postgres:', ` ${databaseUrl}`, databaseUrl.replace(password, ''),
        databaseUrl.replace('127.0.0.1', 'localhost'), databaseUrl.replace('127.0.0.1', 'db.example.test'),
        databaseUrl.replace(':5433', ':5432'), `${databaseUrl}?host=db.example.test`, `${databaseUrl}?options=-c`,
        `${databaseUrl}#fragment`, databaseUrl.replace(plan.workerRole, 'pt_local_worker_112233445566'),
        ...[plan.runtimeRole, plan.migrationRole, plan.cleanupRole, 'postgres', 'pt_workflow_readiness_owner_test']
            .map(role => makeRoleUrl(role)),
        ...['pt_local_auth_000000000000', 'pt_local_auth_ci_aabb00112233', 'pt_local_auth_tw_aabb00112233', 'postgres']
            .map(database => makeRoleUrl(plan.workerRole, database)),
        makeRoleUrl('pt_local_worker_000000000000', 'pt_local_auth_000000000000'),
    ];
    for (const value of invalid) {
        assert.throws(() => createWorkflowWorkerEnvironment({ ...explicit, databaseUrl: value }, {}, 'win32'), INVALID);
        assert.throws(() => readWorkflowWorkerLaunchConfig(child({ ...makeEnv(), [DB]: value }), 'win32'), INVALID);
    }
    const ipv6 = makeRoleUrl(undefined, undefined, 'postgresql://admin@[::1]:5433/postgres?sslmode=disable');
    const env = createWorkflowWorkerEnvironment({ ...explicit, databaseUrl: ipv6 }, {}, 'win32');
    assert.equal(readWorkflowWorkerLaunchConfig(child(env), 'win32').databaseUrl, ipv6);
});

test('storage and config references require local absolute path syntax and no filesystem access', () => {
    for (const value of [undefined, '', '  ', 'relative/config.json', 'F:relative.json', '\\rooted.json',
        '\\\\server\\share\\config.json', '\\\\?\\F:\\config.json', 'F:\\bad\u0000path', 'F:\\bad\npath']) {
        for (const [field, key] of [['assetStorageRoot', ROOT], ['configPath', CONFIG]]) {
            assert.throws(() => createWorkflowWorkerEnvironment({ ...explicit, [field]: value }, {}, 'win32'), INVALID);
            assert.throws(() => readWorkflowWorkerLaunchConfig(child({ ...makeEnv(), [key]: value }), 'win32'), INVALID);
        }
    }
    const posix = { databaseUrl, assetStorageRoot: '/not-used/archive', configPath: '/not-used/manifest.json' };
    const env = createWorkflowWorkerEnvironment(posix, { TMPDIR: '/tmp', Path: 'not a POSIX key' }, 'linux');
    assert.deepEqual(readWorkflowWorkerLaunchConfig(child(env), 'linux'), posix);
    assert.equal(env.TMPDIR, '/tmp');
    assert.ok(!Object.hasOwn(env, 'PATH'));
});

function deployment() {
    const descriptor = { providerInstanceId: 'offline-provider', credentialRef: 'offline-reference', credentialVersion: 2,
        adapterType: 'myvigna-image', baseUrl: 'https://provider.example.invalid/v1', upstreamModel: 'offline-image' };
    return { logicalModelId: 'offline-model', workerInstanceVersion: 'offline:v1', descriptor,
        approvedBindings: [{ ...descriptor }], expectedWorkflowRoute: { version: 1, hash: 'ab'.repeat(32) } };
}

function fixture(t) {
    const root = fs.mkdtempSync(path.join(__dirname, '.workflow-config-test-'));
    const file = path.join(root, 'deployment.json');
    t.after(() => {
        if (fs.existsSync(file)) fs.unlinkSync(file);
        fs.rmdirSync(root);
    });
    return { root, file, write: bytes => fs.writeFileSync(file, bytes), writeJson: value => fs.writeFileSync(file, JSON.stringify(value)) };
}

function nativeEnv(root, configPath) {
    return createWorkflowWorkerEnvironment({ databaseUrl, assetStorageRoot: path.join(root, 'unopened-archive'), configPath });
}

test('loads one local deployment with frozen binding and exact expected route without reading the archive', t => {
    const { root, file, write } = fixture(t);
    const config = deployment();
    write(JSON.stringify(config, null, 2));
    const loaded = readWorkflowWorkerDeploymentConfig(file);
    assert.deepEqual(loaded, config);
    for (const value of [loaded, loaded.descriptor, loaded.approvedBindings, loaded.approvedBindings[0], loaded.expectedWorkflowRoute]) {
        assert.ok(Object.isFrozen(value));
    }
    assert.ok(!fs.existsSync(path.join(root, 'unopened-archive')));
});

test('bad file sources, strict UTF-8/JSON, duplicate keys and the byte limit fail with no error details', t => {
    const { root, file, write } = fixture(t);
    const marker = 'offline-sensitive-marker';
    const valid = JSON.stringify(deployment());
    for (const pathname of [file, root, 'deployment.json', path.join(root, marker)]) {
        assert.throws(() => readWorkflowWorkerDeploymentConfig(pathname), INVALID);
    }
    if (process.platform !== 'win32') {
        fs.symlinkSync(file, `${file}.link`);
        try {
            write(valid);
            assert.throws(() => readWorkflowWorkerDeploymentConfig(`${file}.link`), INVALID);
        } finally { fs.unlinkSync(`${file}.link`); }
    }
    for (const bytes of ['', `{"broken":"${marker}`, Buffer.concat([Buffer.from(valid), Buffer.from([0xff])]),
        '\ufeff' + valid, valid.replace('{', `{"logicalModelId":"${marker}",`),
        valid.replace('"version":1', '"version":2,"ver\\u0073ion":1'), valid.padEnd(16 * 1024 + 1)]) {
        write(bytes);
        assert.throws(() => readWorkflowWorkerDeploymentConfig(file), error => {
            assert.equal(error.code, INVALID.code);
            assert.equal(error.message, INVALID.message);
            assert.ok(!Object.hasOwn(error, 'cause'));
            assert.ok(!error.stack.includes(marker));
            return true;
        });
    }
    write(valid.padEnd(16 * 1024));
    assert.deepEqual(readWorkflowWorkerDeploymentConfig(file), deployment());
});

test('requires only the deployment fields, one logical model, and a precise route expectation', t => {
    const { file, writeJson } = fixture(t);
    const baseline = deployment();
    const cases = [null, [], 'not-config', { ...baseline, secretResolver: 'must-not-be-a-config-option' },
        { ...baseline, logicalModelIds: ['offline-model'] }, { ...baseline, databaseUrl: 'must-not-be-here' },
        ...Object.keys(baseline).map(key => Object.fromEntries(Object.entries(baseline).filter(([name]) => name !== key))),
        ...[null, 'A', 'UPPER-MODEL', 'invalid/model', 'ok\n'].map(logicalModelId => ({ ...baseline, logicalModelId })),
        ...['', 'a b', 'v1\n', 'x'.repeat(129)].map(workerInstanceVersion => ({ ...baseline, workerInstanceVersion })),
        ...[[], null, {}, { ...baseline.expectedWorkflowRoute, historical: true },
            ...[0, -1, 1.5, '1', 2 ** 53].map(version => ({ ...baseline.expectedWorkflowRoute, version })),
            ...['aa', 'AB'.repeat(32), 'zz'.repeat(32), `${'ab'.repeat(32)}\n`]
                .map(hash => ({ ...baseline.expectedWorkflowRoute, hash }))]
            .map(expectedWorkflowRoute => ({ ...baseline, expectedWorkflowRoute }))];
    for (const value of cases) {
        writeJson(value);
        assert.throws(() => readWorkflowWorkerDeploymentConfig(file), INVALID);
    }
});

test('rejects credentials, extra bindings, unsupported adapters and each exact binding mismatch', t => {
    const { file, writeJson } = fixture(t);
    const baseline = deployment();
    const original = baseline.descriptor;
    const cases = [[], [original, original], [null], {},
        ...Object.entries({ providerInstanceId: 'another-provider', credentialRef: 'another-reference',
            credentialVersion: 3, adapterType: 'mock', baseUrl: 'https://other.example.invalid/v1', upstreamModel: 'another-image',
            apiKey: 'not-allowed' }).map(([field, value]) => [{ ...original, [field]: value }])];
    for (const approvedBindings of cases) {
        writeJson({ ...baseline, approvedBindings });
        assert.throws(() => readWorkflowWorkerDeploymentConfig(file), INVALID);
    }
    for (const patch of [{ credential: 'not-allowed' }, { credentialVersion: 0 }, { credentialRef: '' },
        { adapterType: 'mock' }, { adapterType: 'myvigna-video' },
        ...['http://provider.example.invalid/v1', 'https://@provider.example.invalid/v1',
            'https://user:pass@provider.example.invalid/v1', 'https://provider.example.invalid:444/v1',
            'https://provider.example.invalid/v1?query=1', 'https://provider.example.invalid/v1?',
            'https://provider.example.invalid/v1#fragment', 'https://provider.example.invalid/other',
            'https://provider.example.invalid/other/../v1'].map(baseUrl => ({ baseUrl }))]) {
        const descriptor = { ...original, ...patch };
        writeJson({ ...baseline, descriptor, approvedBindings: [descriptor] });
        assert.throws(() => readWorkflowWorkerDeploymentConfig(file), INVALID);
    }
});

test('the entry validates the file before stopping at the unimplemented host boundary', t => {
    const { root, file, writeJson } = fixture(t);
    const env = nativeEnv(root, file);
    assert.throws(() => runLocalWorkflowWorkerEntry(child(env)), INVALID);
    writeJson(deployment());
    assert.throws(() => runLocalWorkflowWorkerEntry(child(env)), { code: 'LOCAL_WORKFLOW_WORKER_HOST_NOT_WIRED' });
    assert.throws(() => runLocalWorkflowWorkerEntry(child({})), INVALID);
    assert.ok(!fs.existsSync(path.join(root, 'unopened-archive')));
});

test('the CLI reports only fixed error codes and disconnects without loading host modules', t => {
    const file = require.resolve('../scripts/local-workflow-worker');
    const source = fs.readFileSync(file, 'utf8');
    const requireFromEntry = createRequire(file);
    const config = fixture(t);
    config.writeJson(deployment());
    const launch = nativeEnv(config.root, config.file);
    for (const [env, connected, expected, reads] of [
        [launch, false, 'LOCAL_WORKFLOW_WORKER_IPC_REQUIRED', []],
        [{ ...launch, [DB]: 'bad-sensitive-value' }, true, INVALID.code, []],
        [{ ...launch, [CONFIG]: path.join(config.root, 'offline-sensitive-path.json') }, true, INVALID.code,
            [path.join(config.root, 'offline-sensitive-path.json')]],
        [launch, true, 'LOCAL_WORKFLOW_WORKER_HOST_NOT_WIRED', [config.file]],
    ]) {
        const module = { exports: {} };
        const writes = [];
        let disconnects = 0;
        const proc = child(env, { connected, platform: process.platform, stderr: { write: value => writes.push(value) },
            disconnect: () => { disconnects += 1; } });
        const opened = [];
        const checkedRequire = id => {
            if (id === 'node:fs') return { ...fs, lstatSync: pathname => {
                opened.push(pathname);
                return fs.lstatSync(pathname);
            } };
            assert.ok(['node:path', '../lib/server/db/testIsolation', '../lib/server/providers/providerRegistry'].includes(id),
                `unexpected import: ${id}`);
            return requireFromEntry(id);
        };
        checkedRequire.main = module;
        // Parse in the registry's realm, as normal CommonJS imports do.
        vm.runInNewContext(source, { require: checkedRequire, module, process: proc, URL, Buffer, TextDecoder, JSON });
        assert.deepEqual(writes, [`${expected}\n`]);
        assert.deepEqual(opened, reads);
        assert.equal(proc.exitCode, 1);
        assert.equal(disconnects, connected ? 1 : 0);
    }
});
