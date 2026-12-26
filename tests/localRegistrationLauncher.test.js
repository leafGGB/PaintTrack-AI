const test = require('node:test');
const assert = require('node:assert/strict');
const path = require('node:path');
const { DEFAULT_LOCAL_DATABASE, assertIsolatedImageTargetAvailable, assertNoNextEnvironmentFiles, createCleanupEnvironment, createLocalSecrets, createNextEnvironment, createSettlementEnvironment, createTrustedImageWorkerEnvironment, createWorkerEnvironment, localAdminUrl, localAssetStorageRoot, localDatabasePlan, localRoleUrl, localRolesFromOwner, validRequest } = require('../scripts/local-registration');
const { spawnSync } = require('node:child_process');
const { localExecutionOptions, controlledImageLaunch, assertLedgerLaunchCombination, assertChargedAcceptanceTarget, assertChargedAcceptanceSettled } = require('../scripts/local-registration');

test('controlled image launcher requires explicit isolated mode and does not reuse the seeded database', () => {
    const environment = { PAINTTRACK_CONTROLLED_IMAGE_PASSWORD: 'synthetic-test-password' };
    const fixture = controlledImageLaunch(['--controlled-image'], environment);
    assert.equal(fixture.fixtureEmail, 'controlled-image@example.test');
    assert.equal(controlledImageLaunch([], environment), null);
    assert.throws(() => controlledImageLaunch([], { ...environment, PAINTTRACK_LOCAL_CONTROLLED_IMAGE: '1' }));
    assert.throws(() => controlledImageLaunch(['--controlled-image'], {}));
    assert.throws(() => controlledImageLaunch(['--controlled-image'], {}), { message: 'CONTROLLED_IMAGE_PASSWORD_REQUIRED' });
    for (const password of ['short', 'x'.repeat(129), 'has-control-\u0007-char']) {
        assert.throws(
            () => controlledImageLaunch(['--controlled-image'], { PAINTTRACK_CONTROLLED_IMAGE_PASSWORD: password }),
            { message: 'CONTROLLED_IMAGE_PASSWORD_INVALID' },
            `应拒绝不合格口令 ${JSON.stringify(password)}`,
        );
    }
    for (const option of ['--mock', '--worker', '--fresh', '--prune', '--authorization-fixtures']) {
        assert.throws(() => controlledImageLaunch(['--controlled-image', option], environment), /MODE_CONFLICT/);
    }
    for (const flag of ['PAINTTRACK_LOCAL_DATABASE', 'PAINTTRACK_ASSET_STORAGE_ROOT', 'PAINTTRACK_LOCAL_MOCK_ROUTING',
        'PAINTTRACK_WORKER_PROVIDER', 'PAINTTRACK_CHARGED_SUBMISSION', 'PAINTTRACK_LOCAL_SETTLEMENT']) {
        assert.throws(() => controlledImageLaunch(['--controlled-image'], { ...environment, [flag]: 'true' }), /MODE_CONFLICT/);
    }
    const plan = localDatabasePlan({ controlledImage: true, randomSuffix: 'aabb00112233' });
    assert.equal(plan.database, 'pt_local_auth_ci_aabb00112233');
    assert.equal(plan.runtimeRole, 'pt_local_runtime_ci_aabb00112233');
    assert.equal(plan.workerRole, 'pt_local_worker_ci_aabb00112233');
    assert.equal(plan.reuse, false);
    assert.throws(() => localDatabasePlan({ environment: { PAINTTRACK_LOCAL_DATABASE: plan.database } }), /DATABASE_NAME_INVALID/);
    assert.equal(require('../package.json').scripts['dev:controlled-image'], 'node scripts/local-registration.js --controlled-image');});

test('trusted image launch always gets a fresh tw_ database and refuses database or role collisions', () => {
    const plan = localDatabasePlan({ fresh: true, trustedImage: true, randomSuffix: 'aabb00112233' });
    assert.equal(plan.database, 'pt_local_auth_tw_aabb00112233');
    assert.equal(plan.runtimeRole, 'pt_local_runtime_aabb00112233');
    assert.equal(plan.workerRole, 'pt_local_worker_aabb00112233');
    assert.equal(plan.reuse, false);
    assert.throws(() => localDatabasePlan({ environment: { PAINTTRACK_LOCAL_DATABASE: plan.database } }),
        { message: 'LOCAL_DATABASE_NAME_INVALID' });
    assert.doesNotThrow(() => assertIsolatedImageTargetAvailable({ trustedImage: true }));
    assert.throws(() => assertIsolatedImageTargetAvailable({ trustedImage: true, databaseExists: true }),
        { message: 'LOCAL_TRUSTED_IMAGE_FRESH_TARGET_REQUIRED' });
    assert.throws(() => assertIsolatedImageTargetAvailable({ trustedImage: true, existingRoleCount: 1 }),
        { message: 'LOCAL_TRUSTED_IMAGE_FRESH_TARGET_REQUIRED' });
    assert.throws(() => assertIsolatedImageTargetAvailable({ controlledImage: true, databaseExists: true }),
        { message: 'CONTROLLED_IMAGE_FRESH_TARGET_REQUIRED' });
    assert.throws(() => assertIsolatedImageTargetAvailable({ controlledImage: true, trustedImage: true }),
        { message: 'LOCAL_IMAGE_MODE_CONFLICT' });
});

test('trusted Worker gets only its explicit isolated identity and reports readiness after a DB probe', () => {
    const root = path.resolve('trusted-image-private-assets');
    const env = createTrustedImageWorkerEnvironment('postgres://pt_local_worker_aabb00112233:secret@127.0.0.1:5433/pt_local_auth_tw_aabb00112233', root, {
        PATH: 'system-path', DATABASE_URL: 'postgres://web:secret@127.0.0.1:5433/shared',
        LOCAL_DATABASE_ADMIN_URL: 'postgres://admin:secret@127.0.0.1:5433/postgres',
        PAINTTRACK_PROVIDER_CREDENTIAL: 'must-not-leak', PAINTTRACK_WORKER_PROVIDER: 'real',
    });
    assert.equal(env.PAINTTRACK_WORKER_DATABASE_URL, 'postgres://pt_local_worker_aabb00112233:secret@127.0.0.1:5433/pt_local_auth_tw_aabb00112233');
    assert.equal(env[require('../lib/server/tasks/localTrustedImage').FLAG], '1');
    assert.equal(env.PAINTTRACK_LOCAL_INTERNAL_GUARD, '1');
    assert.equal(env.PAINTTRACK_ASSET_STORAGE_ROOT, root);
    assert.equal(env.DATABASE_URL, undefined);
    assert.equal(env.LOCAL_DATABASE_ADMIN_URL, undefined);
    assert.equal(env.PAINTTRACK_PROVIDER_CREDENTIAL, undefined);
    assert.equal(env.PAINTTRACK_WORKER_PROVIDER, undefined);
    assert.equal(env.PATH, 'system-path');
    assert.throws(() => createTrustedImageWorkerEnvironment('', root), TypeError);
    assert.throws(() => createTrustedImageWorkerEnvironment('postgres://worker', 'relative/path'), TypeError);

    const source = require('node:fs').readFileSync(path.resolve(__dirname, '../scripts/local-trusted-image-worker.js'), 'utf8');
    assert.match(source, /await pool\.query\(\{ text: 'SELECT 1', query_timeout: 3000 \}\);[\s\S]*?process\.send\('local-trusted-image-ready'/);
    assert.doesNotMatch(source, /checkStartupDatabase/);
});

test('trusted mode relies on the shared Web snapshot grant without adding a duplicate grant', async () => {
    const permissions = require('../lib/server/db/runtimePermissions');
    const queries = [];
    const client = { async query(sql) { queries.push(sql); return { rows: [] }; } };
    const runtime = 'pt_local_runtime_aabb00112233';
    await permissions.grantWebRuntimePermissions(client, runtime);
    const snapshotGrants = queries.filter(sql => /GRANT INSERT\([^)]*route_snapshot/.test(sql));
    assert.equal(snapshotGrants.length, 1);
    assert.match(snapshotGrants[0], new RegExp(`TO \\"${runtime}\\"$`));
    const source = require('node:fs').readFileSync(path.resolve(__dirname, '../scripts/local-registration.js'), 'utf8');
    assert.match(source, /seedTrustedImageCatalog\(owner\);\s*\/\/ grantWebRuntimePermissions below/);
});

test('受控启动器生成的隔离角色可通过实际授权函数的角色名校验', async () => {
    const plan = localDatabasePlan({ controlledImage: true, randomSuffix: 'aabb00112233' });
    const permissions = require('../lib/server/db/runtimePermissions');
    const statements = [];
    const client = { async query(sql, params) { statements.push([sql, params]); return { rows: [{ allowed: true }] }; } };
    await permissions.grantWebRuntimePermissions(client, plan.runtimeRole);
    await permissions.grantWorkerRuntimePermissions(client, plan.workerRole);
    await permissions.grantCleanupRuntimePermissions(client, plan.cleanupRole);
    await permissions.grantAdminModelsProjectionPermission(client, plan.runtimeRole);
    await permissions.grantAdminPricingProjectionPermission(client, plan.runtimeRole);
    assert.ok(statements.some(([sql]) => sql.includes('GRANT EXECUTE ON FUNCTION public.admin_pricing_versions_read') && sql.endsWith(`TO "${plan.runtimeRole}"`)));
    for (const role of [plan.runtimeRole, plan.workerRole, plan.cleanupRole]) {
        assert.ok(statements.some(([sql]) => sql.includes(`TO "${role}"`)));
    }
    assert.deepEqual(statements.at(-1)[1], [plan.runtimeRole]);
    const before = statements.length;
    await assert.rejects(permissions.grantAdminModelsProjectionPermission(client, plan.workerRole));
    await assert.rejects(permissions.grantAdminPricingProjectionPermission(client, plan.workerRole));
    await assert.rejects(permissions.grantWebRuntimePermissions(client, `${plan.runtimeRole}0`));
    assert.equal(statements.length, before);
});

test('声明式收费验收库只允许精确的 runtime/worker/cleanup 角色名', async () => {
    const permissions = require('../lib/server/db/runtimePermissions');
    const calls = [];
    const ownerRole = `pt_ledger_owner_${'a'.repeat(16)}`;
    const modelsOwnerRole = `pt_admin_models_owner_${'b'.repeat(16)}`;
    const taskActionsOwnerRole = `pt_admin_task_actions_owner_${'c'.repeat(16)}`;
    const migrationRole = 'pt_local_migrate_charged_accept01';
    const client = {
        async query(sql, params) {
            calls.push([sql, params]);
            if (sql === 'SELECT current_user AS role') return { rows: [{ role: ownerRole }] };
            if (sql.includes('AS write_allowed')) return { rows: [{ write_allowed: true, read_allowed: true }] };
            if (sql.includes('pg_catalog.has_function_privilege')) return { rows: [{ allowed: true }] };
            return { rows: [] };
        },
    };

    const runtime = 'pt_local_runtime_charged_accept01';
    const worker = 'pt_local_worker_charged_accept01';
    const cleanup = 'pt_local_cleanup_charged_accept01';
    await permissions.grantWebRuntimePermissions(client, runtime);
    await permissions.grantChargedSubmissionPermissions(client, runtime, ownerRole);
    await permissions.grantAdminModelsProjectionPermission(client, runtime);
    await permissions.grantAdminProvidersProjectionPermission(client, runtime);
    await permissions.grantAdminPricingProjectionPermission(client, runtime);
    await permissions.grantAdminAuditProjectionPermission(client, runtime);
    await permissions.grantAdminProviderCallsProjectionPermission(client, runtime);
    await permissions.grantAdminTaskActionsPermission(client, runtime, taskActionsOwnerRole, migrationRole);
    await permissions.grantAdminModelTogglePermission(client, runtime, modelsOwnerRole, migrationRole);
    await permissions.grantWorkerRuntimePermissions(client, worker);
    await permissions.grantCleanupRuntimePermissions(client, cleanup);
    assert.ok(calls.some(([sql]) => sql.includes(`TO "${runtime}"`)));
    assert.ok(calls.some(([sql]) => sql.includes(`TO "${worker}"`)));
    assert.ok(calls.some(([sql]) => sql.includes(`TO "${cleanup}"`)));

    const before = calls.length;
    for (const role of [
        'pt_local_runtime_charged_accept02',
        'pt_local_runtime_charged_accept01x',
        'pt_local_worker_charged_accept01"; GRANT ALL',
        'pt_local_migrate_charged_accept01',
    ]) {
        await assert.rejects(permissions.grantWebRuntimePermissions(client, role), { message: '无效隔离运行角色' });
        await assert.rejects(permissions.grantWorkerRuntimePermissions(client, role), { message: '无效隔离运行角色' });
        await assert.rejects(permissions.grantCleanupRuntimePermissions(client, role), { message: '无效隔离运行角色' });
    }
    assert.equal(calls.length, before);
});

test('受控快照绑定单图与本人，合成适配器返回可解码 PNG', async () => {
    const controlled = require('../lib/server/tasks/controlledImageDevelopment');
    const { createModelRouteResolver } = require('../lib/server/tasks/modelRouteResolver');
    const ownerId = '55555555-5555-4555-8555-555555555555';
    const environment = { NODE_ENV: 'development', PAINTTRACK_LOCAL_INTERNAL_GUARD: '1',
        PAINTTRACK_LOCAL_CONTROLLED_IMAGE: '1', PAINTTRACK_CONTROLLED_IMAGE_OWNER: ownerId };
    const url = 'postgres://pt_local_worker_ci_aabb00112233:fixture@127.0.0.1:5433/pt_local_auth_ci_aabb00112233';
    assert.equal(controlled.controlledImageOwner(environment, url, 'worker'), ownerId);
    for (const target of [url.replace('127.0.0.1', 'remote.example'), url.replaceAll('ci_', '')]) {
        assert.throws(() => controlled.controlledImageOwner(environment, target, 'worker'));
    }
    assert.throws(() => controlled.controlledImageOwner(environment, url, 'runtime'));
    const input = { taskType: 'image.generate', payload: { logicalModelId: controlled.logicalModelId, outputCount: 1, qualityTier: '1k' } };
    controlled.assertControlledImageSubmission({ user: { id: ownerId }, input }, ownerId);
    assert.throws(() => controlled.assertControlledImageSubmission({ user: { id: 'other' }, input }, ownerId), { code: 'FORBIDDEN' });
    assert.throws(() => controlled.assertControlledImageSubmission({ user: { id: ownerId }, input: { ...input, taskType: 'video.generate' } }, ownerId), { code: 'MODEL_UNAVAILABLE' });
    const snapshot = await createModelRouteResolver({ catalog: controlled.catalog }).resolve(input);
    assert.equal(snapshot.logicalModelPk, controlled.modelPk);
    assert.match(snapshot.routeSnapshotHash, /^[0-9a-f]{64}$/);
    const { result } = await controlled.createSyntheticImageAdapter().submit({ taskId: ownerId });
    assert.equal(result.mimeType, 'image/png');
    const bytes = result.bytes;
    assert.equal(bytes.readUInt32BE(16), 128);
    assert.equal(bytes.readUInt32BE(20), 96);
    const { crc32, inflateSync } = require('node:zlib');
    for (let start = 8; start < bytes.length;) {
        const end = start + 8 + bytes.readUInt32BE(start);
        assert.equal(crc32(bytes.subarray(start + 4, end)), bytes.readUInt32BE(end));
        if (bytes.toString('ascii', start + 4, start + 8) === 'IDAT') {
            assert.equal(inflateSync(bytes.subarray(start + 8, end)).length, 96 * (128 * 3 + 1));
        }
        start = end + 4;
    }
});

test('charged submission and settlement host require an explicit safe launch combination', () => {
    assert.deepEqual(assertLedgerLaunchCombination({}), { chargedSubmission: false, settlementEnabled: false });
    assert.deepEqual(assertLedgerLaunchCombination({ PAINTTRACK_LOCAL_SETTLEMENT: '1' }), {
        chargedSubmission: false, settlementEnabled: true,
    });
    // 原边界「收费必须 --fresh 全新库」已收窄为「--fresh 或显式验收库声明」；
    // 保留的是「不允许无声明地跑在既有库上」，而不是取消了这条限制。
    assert.throws(() => assertLedgerLaunchCombination({
        PAINTTRACK_CHARGED_SUBMISSION: '1', PAINTTRACK_LOCAL_SETTLEMENT: '1',
    }), { message: 'CHARGED_ACCEPTANCE_DATABASE_REQUIRED' });
    assert.deepEqual(assertLedgerLaunchCombination({
        PAINTTRACK_CHARGED_SUBMISSION: '1', PAINTTRACK_LOCAL_SETTLEMENT: '1',
    }, null, ['--fresh']), { chargedSubmission: true, settlementEnabled: true });
    assert.throws(() => assertLedgerLaunchCombination({ PAINTTRACK_CHARGED_SUBMISSION: '1' }), {
        message: 'CHARGED_SUBMISSION_REQUIRES_SETTLEMENT_HOST',
    });
    assert.deepEqual(assertLedgerLaunchCombination({
        PAINTTRACK_CHARGED_SUBMISSION: 'true', PAINTTRACK_LOCAL_SETTLEMENT: 'true',
    }), { chargedSubmission: false, settlementEnabled: false });
    assert.throws(() => assertLedgerLaunchCombination({
        PAINTTRACK_CHARGED_SUBMISSION: '1', PAINTTRACK_LOCAL_SETTLEMENT: '1',
    }, { real: true }, ['--fresh']), { message: 'CONTROLLED_IMAGE_LEDGER_MODE_CONFLICT' });
    assert.throws(() => assertLedgerLaunchCombination({
        PAINTTRACK_LOCAL_SETTLEMENT: '1',
    }, { realVideo: true }), { message: 'CONTROLLED_IMAGE_LEDGER_MODE_CONFLICT' });

    const source = require('node:fs').readFileSync(path.resolve(__dirname, '../scripts/local-registration.js'), 'utf8');
    assert.match(source, /const controlledImage = controlledImageLaunch\(process\.argv\.slice\(2\), process\.env\);[\s\S]*?assertLedgerLaunchCombination\(process\.env, controlledImage, process\.argv\.slice\(2\)\);[\s\S]*?const \{ mockRouting, mockImageEdit, localWorker \}/);
});

test('charged launch scope: 一次性全新库或显式验收库声明，二者缺一不可', async () => {
    const chargedEnv = { PAINTTRACK_CHARGED_SUBMISSION: '1', PAINTTRACK_LOCAL_SETTLEMENT: '1' };
    // 无声明、非 --fresh 一律拒绝：收窄的是「只能在一次性库跑」，不是「随便哪个库都能收费」。
    assert.throws(() => assertLedgerLaunchCombination(chargedEnv), { message: 'CHARGED_ACCEPTANCE_DATABASE_REQUIRED' });
    assert.deepEqual(assertLedgerLaunchCombination({
        ...chargedEnv, PAINTTRACK_CHARGED_ACCEPTANCE_DATABASE: DEFAULT_LOCAL_DATABASE,
    }), { chargedSubmission: true, settlementEnabled: true });
    // 声明必须是合法本地库名，且不能是受控图库：否则等于用声明绕过受控档冲突检查。
    assert.throws(() => assertLedgerLaunchCombination({
        ...chargedEnv, PAINTTRACK_CHARGED_ACCEPTANCE_DATABASE: 'pt_local_auth_ci_abcdef123456',
    }), { message: 'CHARGED_ACCEPTANCE_DATABASE_INVALID' });
    assert.throws(() => assertLedgerLaunchCombination({
        ...chargedEnv, PAINTTRACK_CHARGED_ACCEPTANCE_DATABASE: 'postgres',
    }), { message: 'CHARGED_ACCEPTANCE_DATABASE_INVALID' });
    assert.throws(() => assertLedgerLaunchCombination({
        ...chargedEnv, PAINTTRACK_CHARGED_ACCEPTANCE_DATABASE: '   ',
    }), { message: 'CHARGED_ACCEPTANCE_DATABASE_REQUIRED' });

    // 声明必须与真正连上的库名逐字相同：只写声明不比对，等于没有声明。
    assert.deepEqual(assertChargedAcceptanceTarget(chargedEnv, ['--fresh'], DEFAULT_LOCAL_DATABASE),
        { database: DEFAULT_LOCAL_DATABASE, scope: 'fresh', declared: false });
    assert.deepEqual(assertChargedAcceptanceTarget({
        ...chargedEnv, PAINTTRACK_CHARGED_ACCEPTANCE_DATABASE: DEFAULT_LOCAL_DATABASE,
    }, [], DEFAULT_LOCAL_DATABASE), { database: DEFAULT_LOCAL_DATABASE, scope: 'declared', declared: true });
    assert.throws(() => assertChargedAcceptanceTarget({
        ...chargedEnv, PAINTTRACK_CHARGED_ACCEPTANCE_DATABASE: DEFAULT_LOCAL_DATABASE,
    }, [], 'pt_local_auth_other0000'), { message: 'CHARGED_ACCEPTANCE_DATABASE_MISMATCH' });
    assert.throws(() => assertChargedAcceptanceTarget(chargedEnv, [], ''), { message: 'CHARGED_ACCEPTANCE_DATABASE_UNKNOWN' });
    // 收费关闭时不做任何目标约束，免费路径行为不变。
    assert.equal(assertChargedAcceptanceTarget({}, [], DEFAULT_LOCAL_DATABASE), null);

    // 未结清核对：只读；按「有 reservation 无 settlement」或「账户仍有冻结」判定，并带出计数供排障。
    const scope = { database: DEFAULT_LOCAL_DATABASE, scope: 'declared', declared: true };
    const clean = { async query() { return { rows: [{ open_reservations: '0', frozen_accounts: '0' }] }; } };
    assert.deepEqual(await assertChargedAcceptanceSettled(clean, scope), { openReservations: 0, frozenAccounts: 0 });
    const dirty = { async query() { return { rows: [{ open_reservations: '2', frozen_accounts: '1' }] }; } };
    await assert.rejects(assertChargedAcceptanceSettled(dirty, scope), (error) => {
        assert.equal(error.message, 'CHARGED_ACCEPTANCE_DATABASE_HAS_OPEN_LEDGER');
        assert.deepEqual(error.chargedLedger, { openReservations: 2, frozenAccounts: 1 });
        return true;
    });
    // 收费关闭时连一次库都不查：免费启动不该为此多一次查询。
    let queried = false;
    assert.equal(await assertChargedAcceptanceSettled({ async query() { queried = true; return { rows: [{}] }; } }, null), null);
    assert.equal(queried, false);

    const source = require('node:fs').readFileSync(path.resolve(__dirname, '../scripts/local-registration.js'), 'utf8');
    // 接线锚点：目标核对在拿到库名之后立即发生，未结清核对在 owner 连接之后、授权之前。
    assert.match(source, /const chargedScope = assertChargedAcceptanceTarget\(process\.env, process\.argv\.slice\(2\), database\);/);
    assert.match(source, /await assertChargedAcceptanceSettled\(owner, chargedScope\)/);
    assert.match(source, /const ledgerAdmin = new Client\(\{ connectionString: databaseUrlForTarget\(adminUrl, database\) \}\)/);
    assert.match(source, /await permissions\.grantChargedSubmissionPermissions\(ledgerAdmin, runtimeRole, ledgerOwnerRole\(database\)\)/);
    assert.match(source, /CHARGED_SUBMISSION_ENABLED database=\$\{chargedScope\.database\} scope=\$\{chargedScope\.scope\} permissions=ledger-owner-functions grants=applied/);
});

test('image price read requires explicit opt-in and a charged Mock acceptance launch', async () => {
    const flag = '--image-price-read';
    const charged = { PAINTTRACK_CHARGED_SUBMISSION: '1', PAINTTRACK_LOCAL_SETTLEMENT: '1' };
    assert.throws(() => assertLedgerLaunchCombination({}, null, ['--mock', flag]),
        { message: 'IMAGE_PRICE_READ_REQUIRES_CHARGED_MOCK' });
    assert.throws(() => assertLedgerLaunchCombination(charged, null, ['--fresh', flag]),
        { message: 'IMAGE_PRICE_READ_REQUIRES_CHARGED_MOCK' });
    assert.throws(() => assertLedgerLaunchCombination(charged, null, ['--mock', flag]),
        { message: 'CHARGED_ACCEPTANCE_DATABASE_REQUIRED' });
    assert.throws(() => assertLedgerLaunchCombination(charged, { realVideo: true }, ['--fresh', '--mock', flag]),
        { message: 'CONTROLLED_IMAGE_LEDGER_MODE_CONFLICT' });
    assert.doesNotThrow(() => assertLedgerLaunchCombination(charged, null, ['--fresh', '--mock', flag]));

    const config = { heapMb: 3072, origin: 'http://127.0.0.1:3000', mockRouting: true, chargedSubmission: true };
    const parent = { PAINTTRACK_IMAGE_PRICE_READ: '1' };
    const { imagePriceReadEnabled } = require('../lib/server/imagePriceHttp');
    const baseline = createNextEnvironment(config, parent);
    assert.equal(baseline.PAINTTRACK_IMAGE_PRICE_READ, undefined);
    assert.equal(imagePriceReadEnabled(baseline), false);
    assert.equal(imagePriceReadEnabled(createNextEnvironment({ ...config, imagePriceRead: true }, {})), true);

    const permissions = require('../lib/server/db/runtimePermissions');
    const queries = [];
    const client = { async query(sql) { queries.push(sql); } };
    const role = 'pt_local_runtime_charged_accept01';
    for (const otherRole of ['pt_local_worker_charged_accept01', 'pt_local_cleanup_charged_accept01', 'pt_local_migrate_charged_accept01']) {
        await assert.rejects(permissions.grantImagePriceHeadReadPermission(client, otherRole));
    }
    await permissions.grantImagePriceHeadReadPermission(client, role);
    assert.deepEqual(queries, [`GRANT EXECUTE ON FUNCTION public.image_price_head_read(uuid,text,integer,text) TO "${role}"`]);

    const source = require('node:fs').readFileSync(path.resolve(__dirname, '../scripts/local-registration.js'), 'utf8');
    assert.match(source, /if \(imagePriceRead\) await permissions\.grantImagePriceHeadReadPermission\(ledgerAdmin, runtimeRole\);/);
    assert.match(source, /chargedSubmission: Boolean\(chargedScope\), imagePriceRead,/);
});

test('explicit Mock launcher options default closed and preserve exact environment opt-in', () => {
    assert.deepEqual(localExecutionOptions([], {}), { mockRouting: false, mockImageEdit: false, localWorker: false });
    assert.deepEqual(localExecutionOptions(['--mock', '--worker'], {}), { mockRouting: true, mockImageEdit: false, localWorker: true });
    assert.deepEqual(localExecutionOptions(['--mock'], {}), { mockRouting: true, mockImageEdit: false, localWorker: false });
    assert.deepEqual(localExecutionOptions(['--worker'], {}), { mockRouting: false, mockImageEdit: false, localWorker: true });
    assert.deepEqual(localExecutionOptions([], { PAINTTRACK_LOCAL_MOCK_ROUTING: '1', PAINTTRACK_LOCAL_WORKER: '1' }), { mockRouting: true, mockImageEdit: false, localWorker: true });
    assert.deepEqual(localExecutionOptions([], { PAINTTRACK_LOCAL_MOCK_ROUTING: 'true', PAINTTRACK_LOCAL_WORKER: '1 ' }), { mockRouting: false, mockImageEdit: false, localWorker: false });
    assert.deepEqual(localExecutionOptions(['--mock', '--mock-image-edit', '--worker'], {}), { mockRouting: true, mockImageEdit: true, localWorker: true });
    assert.deepEqual(localExecutionOptions([], { PAINTTRACK_LOCAL_MOCK_ROUTING: '1', PAINTTRACK_LOCAL_MOCK_IMAGE_EDIT: '1' }), { mockRouting: true, mockImageEdit: true, localWorker: false });
    assert.throws(() => localExecutionOptions(['--mock-image-edit'], {}), { message: 'LOCAL_MOCK_IMAGE_EDIT_REQUIRES_MOCK' });
    assert.throws(() => localExecutionOptions(['--mock', '--mock-image-edit'], { PAINTTRACK_CHARGED_SUBMISSION: '1' }), { message: 'LOCAL_MOCK_IMAGE_EDIT_CHARGED_CONFLICT' });
});

test('dev:mock keeps image.edit closed; the explicit Mock image-edit option reaches both child environments', () => {
    const scripts = require('../package.json').scripts;
    assert.equal(scripts['dev:mock'], 'node scripts/local-registration.js --mock --worker');
    assert.equal(scripts['dev:mock:image-edit'], 'node scripts/local-registration.js --mock --mock-image-edit --worker');
    const source = require('node:fs').readFileSync(path.resolve(__dirname, '../scripts/local-registration.js'), 'utf8');
    assert.match(source, /const \{ mockRouting, mockImageEdit, localWorker \} = localExecutionOptions\(process\.argv\.slice\(2\), process\.env\)/);
    assert.match(source, /prepareLocalMockRouting\(owner, runtimeRole, \{ allowImageEdit: mockImageEdit \}\)/);
    assert.match(source, /const workerProcess = localWorker/);
    assert.match(source, /createWorkerEnvironment\(workerUrl, process\.env, \{ mockRouting, mockImageEdit, assetStorageRoot \}\)/);
    assert.match(source, /const nextEnv = createNextEnvironment\(\{[\s\S]*?\bmockRouting, mockImageEdit,/);

    const config = { runtimeUrl: 'postgres://synthetic', internalPort: 3001,
        origin: 'http://127.0.0.1:3000', secret: 'a'.repeat(64), mfaEncryptionKey: 'b'.repeat(64), suffix: 'test', heapMb: 3072 };
    const defaults = localExecutionOptions(['--mock', '--worker'], {});
    const defaultNext = createNextEnvironment({ ...config, ...defaults }, {});
    const defaultWorker = createWorkerEnvironment('postgres://synthetic-worker', {}, defaults);
    for (const env of [defaultNext, defaultWorker]) {
        assert.equal(env.PAINTTRACK_LOCAL_MOCK_ROUTING, '1');
        assert.equal(env.PAINTTRACK_LOCAL_MOCK_IMAGE_EDIT, undefined);
        assert.equal(env.PAINTTRACK_LOCAL_INTERNAL_GUARD, '1');
        assert.equal(env.NODE_ENV, 'development');
    }

    const options = localExecutionOptions(['--mock', '--mock-image-edit', '--worker'], {});
    const next = createNextEnvironment({ ...config, ...options }, {});
    const worker = createWorkerEnvironment('postgres://synthetic-worker', {}, options);
    for (const env of [next, worker]) {
        assert.equal(env.PAINTTRACK_LOCAL_MOCK_IMAGE_EDIT, '1');
    }
});

test('local admin URL is explicit, loopback:5433/postgres only, and errors never echo input', () => {
    for (const value of [undefined, '', '   ']) assert.throws(() => localAdminUrl(value), { message: 'LOCAL_DATABASE_ADMIN_URL_REQUIRED' });
    for (const value of [
        'not-a-url-secret', 'https://admin:synthetic-secret@127.0.0.1:5433/postgres',
        'postgres://admin:synthetic-secret@remote.example:5433/postgres',
        'postgres://admin:synthetic-secret@127.0.0.1:5432/postgres',
        'postgres://admin:synthetic-secret@127.0.0.1:5433/painttrack_dev',
        'postgres://admin:synthetic-secret@127.0.0.1:5433/painttrack_test',
        'postgres://admin:synthetic-secret@127.0.0.1:5433/postgres?host=remote.example',
        'postgres://admin:synthetic-secret@127.0.0.1:5433/postgres?port=5432',
        'postgres://admin:synthetic-secret@127.0.0.1:5433/postgres#secret',
        'postgres://admin:synthetic-secret@127.0.0.1:5433/postgres?sslmode=disable&sslmode=require',
    ]) assert.throws(() => localAdminUrl(value), { message: 'LOCAL_DATABASE_ADMIN_URL_INVALID' });
    for (const host of ['127.0.0.1', 'localhost', '[::1]']) {
        const parsed = new URL(localAdminUrl(`postgresql://admin:synthetic-secret@${host}:5433/postgres?sslmode=disable`));
        assert.equal(parsed.hostname, host === '[::1]' ? '[::1]' : '127.0.0.1');
        assert.equal(parsed.port, '5433');
    }
});

test('derived role URL preserves approved endpoint and replaces all admin identity', () => {
    const parsed = new URL(localRoleUrl('postgres://admin:synthetic-admin@[::1]:5433/postgres?sslmode=disable',
        'pt_local_worker_test', 'synthetic-role', 'pt_local_auth_test'));
    assert.equal(parsed.hostname, '[::1]');
    assert.equal(parsed.username, 'pt_local_worker_test');
    assert.equal(parsed.password, 'synthetic-role');
    assert.equal(parsed.pathname, '/pt_local_auth_test');
    assert.equal(parsed.searchParams.get('sslmode'), 'disable');
    assert.ok(!parsed.href.includes('synthetic-admin'));
});

test('real launcher rejects missing/invalid explicit admin before port probes or database loading', () => {
    const script = path.resolve(__dirname, '../scripts/local-registration.js');
    for (const value of ['', 'postgres://admin:synthetic-secret@remote.example:5433/postgres']) {
        const env = { ...process.env, LOCAL_DATABASE_ADMIN_URL: value, NODE_ENV: 'development',
            DATABASE_URL: 'postgres://must-not-use', TEST_DATABASE_URL: 'postgres://must-not-use' };
        delete env.NODE_OPTIONS;
        const child = spawnSync(process.execPath, ['-e', `
            const Module = require('node:module');
            const original = Module._load;
            Module._load = function(name, ...args) {
                if (name === 'pg') { process.stderr.write('FORBIDDEN_PG_LOAD'); throw new Error(); }
                return original.call(this, name, ...args);
            };
            require('node:net').Server.prototype.listen = () => { process.stderr.write('FORBIDDEN_LISTEN'); throw new Error(); };
            require('node:fs').lstatSync = () => { process.stderr.write('FORBIDDEN_ENV_PROBE'); throw new Error(); };
            process.argv[1] = ${JSON.stringify(script)};
            require('node:module').runMain();
        `], { env, encoding: 'utf8', timeout: 5000 });
        assert.equal(child.status, 1);
        assert.equal(child.stdout, '');
        // 失败必须可诊断（错误码/原因），但凭据永远不能进终端。
        assert.match(child.stderr, /^Local development startup failed\. [A-Za-z]+ [A-Z0-9_]+\n/);
        assert.match(child.stderr, /No credentials printed; created resources are retained\.\n$/);
        assert.ok(!child.stderr.includes('synthetic-secret'));
    }
});

function workflowLauncherFixture({ args = ['--workflow-worker', '--fresh'], environment = {}, grantResult = true,
    grantError, closeError, databaseExists = false, roleExists = false, onAdminClose } = {}) {
    const source = require('node:fs').readFileSync(path.resolve(__dirname, '../scripts/local-registration.js'), 'utf8');
    const events = [];
    const roles = [];
    let migratedDatabase;
    const mark = name => () => { events.push(name); };
    const migration = require('../lib/server/db/migrate');
    class Client {
        constructor({ connectionString }) {
            this.url = new URL(connectionString);
            this.kind = this.url.pathname === '/postgres' ? 'cluster'
                : this.url.username === 'admin' ? 'projection' : 'migration-owner';
            events.push(`${this.kind}:new`);
        }
        async connect() { events.push(`${this.kind}:connect`); }
        async end() {
            events.push(`${this.kind}:closing`);
            if (this.kind === 'projection') {
                if (onAdminClose) await onAdminClose();
                if (closeError) throw closeError;
            }
            events.push(`${this.kind}:closed`);
        }
        async query(sql, params) {
            if (sql.includes('FROM pg_database')) return { rows: databaseExists ? [{ datname: params[0] }] : [] };
            if (sql.includes('FROM pg_roles')) return { rows: roleExists ? [{ rolname: params[0][0] }] : [] };
            if (/^(?:CREATE |ALTER )/.test(sql)) events.push('database-write');
            return { rows: [] };
        }
    }
    const permissions = {
        grantWebRuntimePermissions: mark('base:web'), grantWorkerRuntimePermissions: mark('base:worker'),
        grantAdminModelsProjectionPermission() {}, grantAdminProvidersProjectionPermission() {},
        grantAdminPricingProjectionPermission() {}, grantAdminAuditProjectionPermission() {},
        grantAdminProviderCallsProjectionPermission() {}, grantAdminModelTogglePermission() {}, grantAdminTaskActionsPermission() {},
        grantWorkflowRuntimePermissions: mark('base:workflow-web'), grantWorkflowWorkerPermission: mark('base:workflow-worker'),
        grantCleanupRuntimePermissions: mark('base:cleanup'), grantChargedSubmissionPermissions: mark('charged:grant'),
        async grantWorkflowReadinessPermissions(client, requestedRoles) {
            events.push('readiness:grant');
            assert.equal(client.kind, 'projection');
            assert.equal(client.url.pathname, migratedDatabase);
            roles.push({ ...requestedRoles });
            if (grantError) throw grantError;
            return grantResult;
        },
    };
    const stubs = {
        'node:fs': { mkdirSync: mark('mkdir'), lstatSync() { throw Object.assign(new Error(), { code: 'ENOENT' }); } },
        'node:net': { createServer() { return { once() {}, listen(_port, _host, callback) { events.push('probe'); callback(); }, close(callback) { callback(); } }; } },
        'node:child_process': { spawn() { events.push('spawn'); throw new Error('UNEXPECTED_SPAWN'); } },
        './local-secrets': { defaultLocalStateDir: mark('runtime:secrets'), resolveMfaEncryptionKey: () => ({ key: 'b'.repeat(64) }) },
        '../lib/server/tasks/localTrustedImage': { trustedImageLaunch: () => false },
        pg: { Client },
        '../lib/server/db/migrate': { ...migration, async migrateDatabase({ databaseUrl }) {
            events.push('migrate');
            migratedDatabase = new URL(databaseUrl).pathname;
        } },
        '../lib/server/db/runtimePermissions': permissions,
    };
    const run = require('node:vm').runInNewContext(`${source}\nprovision;`, {
        __dirname: path.resolve(__dirname, '../scripts'), URL,
        module: { exports: {} }, require: name => Object.hasOwn(stubs, name) ? stubs[name] : require(name),
        process: { argv: ['node', 'local-registration.js', ...args], env: {
            LOCAL_DATABASE_ADMIN_URL: 'postgres://admin:synthetic@127.0.0.1:5433/postgres', ...environment,
        } },
        console: { log() {}, error() {} },
    });
    return { run, events, roles, database: () => migratedDatabase?.slice(1) };
}

test('workflow launcher rejects other modes and reuse before touching resources', async () => {
    const fresh = ['--workflow-worker', '--fresh'];
    for (const other of ['--worker', '--mock', '--mock-image-edit', '--trusted-image', '--controlled-image', '--real-trial', '--real-video', '--prune']) {
        const fixture = workflowLauncherFixture({ args: [...fresh, other] });
        await assert.rejects(fixture.run(), { message: 'LOCAL_WORKFLOW_WORKER_MODE_CONFLICT' });
        assert.deepEqual(fixture.events, []);
    }
    for (const key of ['PAINTTRACK_LOCAL_WORKER', 'PAINTTRACK_LOCAL_MOCK_ROUTING', 'PAINTTRACK_LOCAL_MOCK_IMAGE_EDIT',
        'PAINTTRACK_LOCAL_TRUSTED_IMAGE', 'PAINTTRACK_LOCAL_CONTROLLED_IMAGE', 'PAINTTRACK_TRIAL_CREDENTIAL_FILE']) {
        const fixture = workflowLauncherFixture({ environment: { [key]: '1' } });
        await assert.rejects(fixture.run(), { message: 'LOCAL_WORKFLOW_WORKER_MODE_CONFLICT' });
        assert.deepEqual(fixture.events, []);
    }
    for (const options of [{ args: ['--workflow-worker'] }, { environment: { PAINTTRACK_LOCAL_DATABASE: 'pt_local_auth_existing' } }]) {
        const fixture = workflowLauncherFixture(options);
        await assert.rejects(fixture.run(), { message: 'LOCAL_WORKFLOW_WORKER_FRESH_TARGET_REQUIRED' });
        assert.deepEqual(fixture.events, []);
    }
});

test('ordinary launch does not grant readiness even if a workflow environment alias is supplied', async () => {
    const fixture = workflowLauncherFixture({ args: ['--fresh'], environment: { PAINTTRACK_LOCAL_WORKFLOW_WORKER: '1' } });
    await assert.rejects(fixture.run(), { message: 'UNEXPECTED_SPAWN' });
    assert.ok(!fixture.events.includes('readiness:grant'));
    assert.deepEqual(fixture.events.slice(-5), ['projection:closed', 'migration-owner:closing', 'migration-owner:closed', 'runtime:secrets', 'spawn']);
});

test('a fresh workflow target collision is rejected before role or database writes', async () => {
    for (const options of [{ databaseExists: true }, { roleExists: true }]) {
        const fixture = workflowLauncherFixture(options);
        await assert.rejects(fixture.run(), { message: 'LOCAL_WORKFLOW_WORKER_FRESH_TARGET_REQUIRED' });
        assert.deepEqual(fixture.events.slice(-3), ['cluster:connect', 'cluster:closing', 'cluster:closed']);
        assert.ok(!fixture.events.includes('database-write'));
        assert.ok(!fixture.events.includes('migrate'));
    }
});

test('workflow permissions use the migrated target and wait for admin close before the unimplemented child boundary', async () => {
    let releaseClose;
    let closingStarted;
    const waitForClose = new Promise(resolve => { releaseClose = resolve; });
    const closeStarted = new Promise(resolve => { closingStarted = resolve; });
    const fixture = workflowLauncherFixture({ onAdminClose() { closingStarted(); return waitForClose; } });
    const outcome = assert.rejects(fixture.run(), { message: 'LOCAL_WORKFLOW_WORKER_CHILD_NOT_WIRED' });
    await Promise.race([closeStarted, outcome]);
    assert.deepEqual(fixture.events.slice(fixture.events.indexOf('migrate')), [
        'migrate', 'migration-owner:new', 'migration-owner:connect', 'base:web', 'base:worker',
        'projection:new', 'projection:connect', 'base:workflow-web', 'base:workflow-worker', 'base:cleanup',
        'readiness:grant', 'projection:closing',
    ]);
    const database = fixture.database();
    const suffix = /^pt_local_auth_([0-9a-f]{12})$/.exec(database)[1];
    assert.deepEqual(fixture.roles, [{ webRole: `pt_local_runtime_${suffix}`, workerRole: `pt_local_worker_${suffix}`,
        ownerRole: require('../lib/server/db/migrate').workflowReadinessOwnerRole(database), migrationRole: `pt_local_migrate_${suffix}` }]);
    assert.ok(!fixture.events.includes('migration-owner:closing'));
    releaseClose();
    await outcome;
    assert.deepEqual(fixture.events.slice(-3), ['projection:closed', 'migration-owner:closing', 'migration-owner:closed']);
    assert.ok(!fixture.events.some(event => ['charged:grant', 'runtime:secrets', 'spawn'].includes(event)));
});

test('workflow launcher does not pass the gate on non-boolean success, grant errors or admin close errors', async () => {
    for (const [options, message] of [
        ...[false, 1, 'true', null].map(grantResult => [{ grantResult }, 'LOCAL_WORKFLOW_READINESS_GRANT_REQUIRED']),
        [{ grantError: new Error('GRANT_FAILED') }, 'GRANT_FAILED'],
        [{ closeError: new Error('CLOSE_FAILED') }, 'CLOSE_FAILED'],
    ]) {
        const fixture = workflowLauncherFixture(options);
        await assert.rejects(fixture.run(), { message });
        assert.ok(fixture.events.includes('readiness:grant'));
        assert.ok(fixture.events.includes('projection:closing'));
        assert.equal(fixture.events.includes('projection:closed'), !options.closeError);
        assert.equal(fixture.events.at(-1), 'migration-owner:closed');
        assert.ok(!fixture.events.some(event => ['charged:grant', 'runtime:secrets', 'spawn'].includes(event)));
    }
});

function request(headers = {}, remoteAddress = '127.0.0.1') {
    return { socket: { remoteAddress }, headers: { host: '127.0.0.1:3000', ...headers } };
}

test('local launcher creates independent 32-byte mailbox and MFA secrets', () => {
    const values = [Buffer.alloc(32, 1), Buffer.alloc(32, 2)];
    const secrets = createLocalSecrets((size) => values.shift().subarray(0, size));
    assert.equal(secrets.mailboxSecret, '01'.repeat(32));
    assert.equal(secrets.mfaEncryptionKey, '02'.repeat(32));
    assert.notEqual(secrets.mailboxSecret, secrets.mfaEncryptionKey);
});

test('Worker receives its dedicated database identity without Web or migration environment', () => {
    const env = createWorkerEnvironment('postgres://worker:secret@127.0.0.1:5433/painttrack_dev', {
        PATH: 'system-path', DATABASE_URL: 'postgres://web:secret@127.0.0.1:5433/painttrack_dev',
        MIGRATION_DATABASE_URL: 'postgres://migration:secret@127.0.0.1:5433/painttrack_dev',
        PAINTTRACK_PROVIDER_CREDENTIAL: 'must-not-leak-to-local-mock',
    });
    assert.equal(env.PAINTTRACK_WORKER_DATABASE_URL, 'postgres://worker:secret@127.0.0.1:5433/painttrack_dev');
    assert.equal(env.PAINTTRACK_WORKER_PROVIDER, 'mock');
    assert.equal(env.DATABASE_URL, undefined);
    assert.equal(env.MIGRATION_DATABASE_URL, undefined);
    assert.equal(env.PAINTTRACK_PROVIDER_CREDENTIAL, undefined);
    assert.equal(env.PATH, 'system-path');
    assert.throws(() => createWorkerEnvironment('', {}), /workerUrl is required/);
});

test('asset storage root is explicitly shared with Next and Worker only when absolute', () => {
    const root = path.resolve('painttrack-private-assets');
    const next = createNextEnvironment({ runtimeUrl: 'postgres://web:secret@127.0.0.1:5433/isolated',
        internalPort: 3001, origin: 'http://127.0.0.1:3000', secret: 'a'.repeat(64), mfaEncryptionKey: 'b'.repeat(64),
        suffix: 'test', heapMb: 3072, assetStorageRoot: root }, { PAINTTRACK_ASSET_STORAGE_ROOT: 'untrusted-inherited' });
    const worker = createWorkerEnvironment('postgres://worker:secret@127.0.0.1:5433/isolated',
        { PAINTTRACK_ASSET_STORAGE_ROOT: 'untrusted-inherited' }, { assetStorageRoot: root });
    assert.equal(next.PAINTTRACK_ASSET_STORAGE_ROOT, root);
    assert.equal(worker.PAINTTRACK_ASSET_STORAGE_ROOT, root);
    assert.throws(() => localAssetStorageRoot('relative/path'), { message: 'LOCAL_ASSET_STORAGE_ROOT_INVALID' });
    assert.equal(createWorkerEnvironment('postgres://worker', {}, {}).PAINTTRACK_ASSET_STORAGE_ROOT, undefined);
});

test('cleanup 子进程只拿到 cleanup 连接，不携带 Web/Worker 身份', () => {
    const root = path.resolve('painttrack-private-assets');
    const env = createCleanupEnvironment('postgres://cleanup:secret@127.0.0.1:5433/isolated', {
        PAINTTRACK_ASSET_STORAGE_ROOT: 'untrusted-inherited',
        PAINTTRACK_WORKER_DATABASE_URL: 'postgres://worker:leaked@127.0.0.1:5433/isolated',
        DATABASE_URL: 'postgres://web:leaked@127.0.0.1:5433/isolated',
    }, { assetStorageRoot: root });
    assert.equal(env.PAINTTRACK_CLEANUP_DATABASE_URL, 'postgres://cleanup:secret@127.0.0.1:5433/isolated');
    assert.equal(env.PAINTTRACK_ASSET_STORAGE_ROOT, root);
    assert.equal(env.DATABASE_URL, undefined);
    assert.equal(env.PAINTTRACK_WORKER_DATABASE_URL, undefined);
    assert.throws(() => createCleanupEnvironment(''), TypeError);
    assert.equal(createCleanupEnvironment('postgres://cleanup', {}, {}).PAINTTRACK_ASSET_STORAGE_ROOT, undefined);
});

test('settlement host receives only explicit ledger and target connections', () => {
    const env = createSettlementEnvironment('postgres://ledger:secret@127.0.0.1:5433/isolated', 'postgres://web:secret@127.0.0.1:5433/isolated', {
        PATH: 'system-path', DATABASE_URL: 'postgres://inherited', LEDGER_DATABASE_URL: 'postgres://inherited-ledger',
        PAINTTRACK_WORKER_DATABASE_URL: 'postgres://worker:leaked', PAINTTRACK_SETTLEMENT_INTERVAL_MS: '5000',
    });
    assert.equal(env.LEDGER_DATABASE_URL, 'postgres://ledger:secret@127.0.0.1:5433/isolated');
    assert.equal(env.DATABASE_URL, 'postgres://web:secret@127.0.0.1:5433/isolated');
    assert.equal(env.PAINTTRACK_SETTLEMENT_INTERVAL_MS, '5000');
    assert.equal(env.PAINTTRACK_WORKER_DATABASE_URL, undefined);
    assert.equal(env.PATH, 'system-path');
    assert.throws(() => createSettlementEnvironment('', 'postgres://web'), /ledgerUrl is required/);
    assert.throws(() => createSettlementEnvironment('postgres://ledger', ''), /targetUrl is required/);
});

test('Next environment contains only system keys and explicit local runtime settings', () => {
    const env = createNextEnvironment({
        runtimeUrl: 'postgres://web:secret@127.0.0.1:5433/isolated', internalPort: 3001,
        origin: 'http://127.0.0.1:3000', secret: 'a'.repeat(64), mfaEncryptionKey: 'b'.repeat(64),
        suffix: 'test', heapMb: 3072,
    }, {
        PATH: 'system-path', DATABASE_URL: 'postgres://inherited', PAINTTRACK_PROVIDER_CREDENTIAL: 'must-not-leak',
        MIGRATION_DATABASE_URL: 'postgres://migration',
        NODE_OPTIONS: '--require parent-untrusted.cjs --inspect',
    });
    assert.equal(env.PATH, 'system-path');
    assert.equal(env.DATABASE_URL, 'postgres://web:secret@127.0.0.1:5433/isolated');
    assert.equal(env.PAINTTRACK_PROVIDER_CREDENTIAL, undefined);
    assert.equal(env.MIGRATION_DATABASE_URL, undefined);
    assert.equal(env.PORT, '3001');
    const preloadPath = path.resolve(__dirname, '../scripts/local-next-env-preload.cjs').replace(/\\/g, '/');
    assert.equal(env.NODE_OPTIONS, `--max-old-space-size=3072 --require ${JSON.stringify(preloadPath)}`);
    assert.equal(env.NODE_OPTIONS.includes('parent-untrusted'), false);
    assert.equal(env.NODE_OPTIONS.includes('--inspect'), false);
});

test('Next environment file guard rejects each env file Next loads in development', () => {
    const names = ['.env.development.local', '.env.local', '.env.development', '.env'];
    assert.doesNotThrow(() => assertNoNextEnvironmentFiles('/project', () => false));
    for (const name of names) {
        assert.throws(() => assertNoNextEnvironmentFiles('/project', (file) => file.endsWith(name)), /Next environment files are not allowed/);
    }
});

test('受控档子进程由启动器自己打开阶段秒表，父终端设不进来', () => {
    const { controlledImageEnvironment } = require('../scripts/local-registration');
    for (const options of [{}, { real: true }, { realVideo: true }]) {
        const env = controlledImageEnvironment('55555555-5555-4555-8555-555555555555', options);
        assert.equal(env.PAINTTRACK_LOCAL_DIAGNOSTICS, '1');
        assert.equal(env.PAINTTRACK_LOCAL_INTERNAL_GUARD, '1');
        // 视频档与生图档共用同一个开关函数，互斥由调用方保证，这里只保证各自标记正确。
        assert.equal(env.PAINTTRACK_LOCAL_REAL_VIDEO, options.realVideo ? '1' : undefined);
        assert.equal(env.PAINTTRACK_LOCAL_REAL_TRIAL, options.real ? '1' : undefined);
        // 真正决定是否打印的是这个判定，不是变量本身。
        assert.equal(require('../lib/server/worker/phaseTimer').diagnosticsEnabled({ ...env, NODE_ENV: 'development' }), true);
    }
    // 父进程里即使设了也进不来（白名单只放系统变量），所以只能由启动器置位。
    const next = createNextEnvironment({ runtimeUrl: 'postgres://synthetic', internalPort: 3001,
        origin: 'http://127.0.0.1:3000', secret: 'a'.repeat(64), mfaEncryptionKey: 'b'.repeat(64),
        suffix: 'test', heapMb: 3072, controlledOwnerId: '55555555-5555-4555-8555-555555555555', realTrial: true },
    { PAINTTRACK_LOCAL_DIAGNOSTICS: '0' });
    assert.equal(next.PAINTTRACK_LOCAL_DIAGNOSTICS, '1');
    assert.equal(next.PAINTTRACK_LOCAL_REAL_TRIAL, '1');
});

test('single-port local launcher accepts only exact loopback same-origin requests', () => { 
    assert.equal(validRequest(request(), 3000), true);
    assert.equal(validRequest(request({ origin: 'http://127.0.0.1:3000', 'sec-fetch-site': 'same-origin' }), 3000), true);
    assert.equal(validRequest(request({ host: 'evil.example' }), 3000), false);
    assert.equal(validRequest(request({ origin: 'http://localhost:3000' }), 3000), false);
    assert.equal(validRequest(request({ 'sec-fetch-site': 'cross-site' }), 3000), false);
    assert.equal(validRequest(request(), 3000, '::1'), false);
    assert.equal(validRequest(request(), 3000, '::1'), false);
});

test('single-port local launcher refuses client-supplied capability headers', () => {
    assert.equal(validRequest(request({ 'x-painttrack-local-capability': 'a'.repeat(64) }), 3000), false);
});

test('默认复用固定本地库，--fresh 才生成一次性随机库', () => {
    const reuse = localDatabasePlan({ environment: {}, randomSuffix: 'abcdef123456' });
    assert.equal(reuse.database, DEFAULT_LOCAL_DATABASE);
    assert.equal(reuse.database, 'pt_local_auth_000000000000');
    assert.equal(reuse.migrationRole, 'pt_local_migrate_000000000000');
    assert.equal(reuse.runtimeRole, 'pt_local_runtime_000000000000');
    assert.equal(reuse.workerRole, 'pt_local_worker_000000000000');
    assert.equal(reuse.cleanupRole, 'pt_local_cleanup_000000000000');
    assert.equal(reuse.reuse, true);
    // 随机后缀仍只用于一次性资源，不参与数据库命名。
    assert.equal(reuse.distSuffix, 'abcdef123456');

    const fresh = localDatabasePlan({ environment: {}, fresh: true, randomSuffix: 'abcdef123456' });
    assert.equal(fresh.database, 'pt_local_auth_abcdef123456');
    assert.equal(fresh.runtimeRole, 'pt_local_runtime_abcdef123456');
    assert.equal(fresh.cleanupRole, 'pt_local_cleanup_abcdef123456');
    assert.equal(fresh.reuse, false);
});

test('本地库名可覆盖但只接受 pt_local_auth_ 前缀，拒绝其它库与注入串', () => {
    const custom = localDatabasePlan({ environment: { PAINTTRACK_LOCAL_DATABASE: ' pt_local_auth_mydev ' }, randomSuffix: 'abc' });
    assert.equal(custom.database, 'pt_local_auth_mydev');
    assert.equal(custom.migrationRole, 'pt_local_migrate_mydev');
    assert.equal(custom.runtimeRole, 'pt_local_runtime_mydev');
    // 历史随机库可直接复用，账号保留。
    const legacy = localDatabasePlan({ environment: { PAINTTRACK_LOCAL_DATABASE: 'pt_local_auth_5fabde425ae3' }, randomSuffix: 'abc' });
    assert.equal(legacy.runtimeRole, 'pt_local_runtime_5fabde425ae3');
    for (const value of [
        'painttrack_dev', 'postgres', 'pt_local_auth_', 'pt_local_auth_dev"; DROP ROLE x',
        'pt_acceptance_abcdef123456', 'pt_local_auth_' + 'x'.repeat(25),
    ]) {
        assert.throws(
            () => localDatabasePlan({ environment: { PAINTTRACK_LOCAL_DATABASE: value }, randomSuffix: 'abc' }),
            { message: 'LOCAL_DATABASE_NAME_INVALID' },
            `应拒绝库名 ${value}`,
        );
    }
});

test('复用既有库时从 owner 派生角色名，避免 auth_ 前缀错位', () => {
    assert.deepEqual(localRolesFromOwner('pt_local_migrate_5fabde425ae3'), {
        migrationRole: 'pt_local_migrate_5fabde425ae3',
        runtimeRole: 'pt_local_runtime_5fabde425ae3',
        workerRole: 'pt_local_worker_5fabde425ae3',
        cleanupRole: 'pt_local_cleanup_5fabde425ae3',
    });
    assert.deepEqual(localRolesFromOwner('pt_local_migrate_000000000000'), {
        migrationRole: 'pt_local_migrate_000000000000',
        runtimeRole: 'pt_local_runtime_000000000000',
        workerRole: 'pt_local_worker_000000000000',
        cleanupRole: 'pt_local_cleanup_000000000000',
    });
    for (const value of ['postgres', 'pt_local_runtime_x', 'pt_local_migrate_', 'pt_local_migrate_x"; GRANT ALL', undefined, null]) {
        assert.equal(localRolesFromOwner(value), null);
    }
});

test('视频档启动要求显式隔离与完整参数，且与生图真实档互斥', () => {
    const base = {
        PAINTTRACK_CONTROLLED_IMAGE_PASSWORD: 'synthetic-test-password',
        PAINTTRACK_TRIAL_CREDENTIAL_FILE: 'C:/outside-repo/myvigna-video.credential',
        PAINTTRACK_TRIAL_PERMIT_ID: 'trial-synthetic-video',
        PAINTTRACK_TRIAL_SUBMISSIONS: '1',
        // 20 分钟窗口在"前 2 分钟 5 秒、之后 15 秒"的节奏下需要 97 次查询（96 次轮询 + 1 次取内容）。
        PAINTTRACK_TRIAL_QUERIES: '100',
        // 视频结果走需鉴权的 content 端点，计 query；0 下载是如实的许可形状。
        PAINTTRACK_TRIAL_DOWNLOADS: '0',
        PAINTTRACK_VIDEO_MODEL: 'video-synthetic',
        PAINTTRACK_VIDEO_DURATION_MS: '5000',
        PAINTTRACK_VIDEO_RESOLUTION: '480p',
        PAINTTRACK_VIDEO_ASPECT_RATIO: '16:9',
    };
    const fixture = controlledImageLaunch(['--real-video'], base);
    assert.equal(fixture.realVideo, true);
    assert.equal(fixture.real, false);
    assert.equal(fixture.profile.mode, 'video');
    assert.equal(fixture.fixtureEmail, 'video-trial@example.test');
    assert.equal(require('../package.json').scripts['dev:real-video'], 'node scripts/local-registration.js --real-video');
    assert.equal(require('../package.json').scripts['trial:diagnose'], 'node scripts/diagnose-trial-task.js');
    // 两个真实档不能同时开：否则"这次测图像还是视频"无法从环境判断。
    assert.throws(() => controlledImageLaunch(['--real-trial', '--real-video'], base), { message: 'CONTROLLED_IMAGE_MODE_CONFLICT' });
    // 缺视频参数时给具体错误码，而不是笼统的冲突码。
    for (const key of ['PAINTTRACK_VIDEO_MODEL', 'PAINTTRACK_VIDEO_DURATION_MS',
        'PAINTTRACK_VIDEO_RESOLUTION', 'PAINTTRACK_VIDEO_ASPECT_RATIO']) {
        const missing = { ...base };
        delete missing[key];
        assert.throws(() => controlledImageLaunch(['--real-video'], missing),
            (error) => /^VIDEO_TRIAL_/.test(error.message), `缺 ${key} 时应报 VIDEO_TRIAL_*`);
    }
    // 缺许可参数时仍是统一的 REAL_TRIAL_CONFIG_REQUIRED，避免先起服务再发现没有许可。
    const noPermit = { ...base };
    delete noPermit.PAINTTRACK_TRIAL_PERMIT_ID;
    assert.throws(() => controlledImageLaunch(['--real-video'], noPermit), { message: 'REAL_TRIAL_CONFIG_REQUIRED' });
    // 视频档同样要求口令与隔离前提。
    assert.throws(() => controlledImageLaunch(['--real-video'], { ...base, PAINTTRACK_CONTROLLED_IMAGE_PASSWORD: '' }),
        { message: 'CONTROLLED_IMAGE_PASSWORD_REQUIRED' });
    // 许可次数覆盖不了等待窗口时拒绝启动：提交会先预扣额度，跑到一半才被门禁拦住
    // 等于"已计费、拿不回"。错误码里带上需要的次数，便于直接照着补许可。
    assert.throws(() => controlledImageLaunch(['--real-video'], { ...base, PAINTTRACK_TRIAL_QUERIES: '60' }),
        (error) => error.code === 'VIDEO_POLL_BUDGET_EXCEEDS_PERMIT' && /needs 97/.test(error.message));
    // 窗口可缩短，次数随之下降；非法窗口值单独报码。
    const shortWindow = controlledImageLaunch(['--real-video'], {
        ...base, PAINTTRACK_VIDEO_POLL_BUDGET_MS: '300000', PAINTTRACK_TRIAL_QUERIES: '37',
    });
    assert.equal(shortWindow.realVideo, true);
    assert.throws(() => controlledImageLaunch(['--real-video'], { ...base, PAINTTRACK_VIDEO_POLL_BUDGET_MS: '1000' }),
        (error) => error.code === 'VIDEO_POLL_BUDGET_INVALID');
});
