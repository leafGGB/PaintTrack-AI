'use strict';

const assert = require('node:assert/strict');
const { execFileSync } = require('node:child_process');
const path = require('node:path');
const { test } = require('node:test');
const { createPlan, runAcceptance, runProvidersAcceptance, validateAdminUrl } = require('../scripts/accept-admin-readonly-local');
const { runPricingAcceptance } = require('../scripts/accept-admin-pricing-local');
const { buildPricingSeeds, checkPricingProjection, checkPricingRecovery } = require('./fixtures/admin-pricing-projection-postgres.cjs');
const { adminModelsOwnerRole, adminPricingOwnerRole, adminProvidersOwnerRole, ledgerOwnerRole, prepareAdminModelsOwner, prepareAdminPricingOwner, prepareAdminProvidersOwner, prepareLedgerOwner } = require('../lib/server/db/migrate');
const { parseDatabaseTarget } = require('../lib/server/db/testIsolation');
const { parseTargets, parseOwnerTargets, runOwnerCleanup } = require('../scripts/cleanup-acceptance-databases');

const suffix = 'offline_abcdef';
const fakeCredential = 'admin-secret-for-offline-tests';
const adminUrl = `postgresql://offline_admin:${fakeCredential}@localhost:5433/postgres`;
const apply = { args: ['--apply'], environment: { LOCAL_DATABASE_ADMIN_URL: adminUrl } };
const secretDetails = `SELECT private_column; ${adminUrl}; fixture@example.test; token-for-offline-tests`;
const evidenceNames = [
    '真实 PG｜隔离目标、Web 会话身份及账务列级权限',
    '回环 HTTP＋真实 PG｜三条 GET 的身份、跨站拒绝、零业务读取及 MFA 正向投影',
    '回环 HTTP＋真实 PG｜精确邮箱、同时间戳分页、详情 404 和读取边界',
    '受控故障注入｜三条 GET 各注入一次，验证脱敏 503、结构化日志和故障后复查',
];

function forbidDependencies() {
    return new Proxy({}, { get(_, key) {
        if (key === 'suffix') return suffix;
        assert.fail(`不可调用依赖 ${key}`);
    } });
}

function makeHarness({ serverIdentity, adminSuperuser = true, serverVersion = 160015, collision = false, failStage, records } = {}) {
    const events = [];
    const snapshots = [];
    const sessions = [];
    const loggedSecrets = [];
    const noLoginRoles = new Set();
    const plan = createPlan(suffix);
    class Client {
        constructor({ connectionString }) {
            this.identity = parseDatabaseTarget(connectionString);
            loggedSecrets.push(decodeURIComponent(new URL(connectionString).password));
            sessions.push(this);
        }
        on() {}
        async connect() { events.push({ step: 'connect', ...this.identity }); }
        async end() { this.ended = true; }
        async query(sql, params) {
            events.push({ step: 'query', sql, params, username: this.identity.username, database: this.identity.database });
            if (/^SELECT current_database\(/.test(sql)) {
                const { database, username, host, port } = this.identity;
                return { rows: [{ database, username, session_username: username, address: host, port, ...serverIdentity }] };
            }
            if (/^SELECT rolsuper,/.test(sql)) return { rows: [{ rolsuper: adminSuperuser, version: serverVersion }] };
            if (sql.includes('pg_catalog.has_function_privilege')) return { rows: [{ allowed: true }] };
            if (sql.includes('AS database_taken')) return { rows: [{ database_taken: collision, role_taken: false }] };
            if (sql.startsWith('SELECT rolcanlogin')) {
                return { rows: noLoginRoles.has(params[0]) ? [{ rolcanlogin: false, rolinherit: false, rolsuper: false,
                    rolcreatedb: false, rolcreaterole: false, rolreplication: false, rolbypassrls: false }] : [] };
            }
            const noLogin = /^CREATE ROLE "([^\"]+)" NOLOGIN/.exec(sql);
            if (noLogin) noLoginRoles.add(noLogin[1]);
            if ((failStage === 'create-database' && /^CREATE DATABASE/.test(sql))
                || (failStage === 'create-roles' && noLogin?.[1] === plan.adminModelsOwnerRole)) {
                throw new Error(secretDetails);
            }
            return { rows: [] };
        }
    }
    class Pool extends Client {}
    const dependencies = {
        suffix, pg: { Client, Pool },
        migrations: { prepareLedgerOwner, prepareAdminModelsOwner, prepareAdminProvidersOwner, prepareAdminPricingOwner, async migrateDatabase(config) {
            events.push({ step: 'migrate', config });
            if (failStage === 'migrate') throw Object.assign(new Error(secretDetails), { detail: secretDetails, code: secretDetails });
        } },
        loadFixture() {
            events.push({ step: 'load-fixture' });
            if (failStage === 'load-fixture') throw new Error(secretDetails);
            return { async checkAdminReadonlyHttp(owner, webPool, names, record) {
                events.push({ step: 'run-fixture', names, owner, webPool });
                for (const [name, status = 'passed'] of records || evidenceNames.map(name => [name])) {
                    record(name, status, { hint: secretDetails, error: new Error(secretDetails) });
                }
                if (failStage === 'fixture') {
                    const error = new Error(secretDetails);
                    error.stack += '\n    at checkAdminReadonlyHttp (C:\\repo\\tests\\fixtures\\admin-readonly-http-postgres.cjs:303:17)';
                    throw error;
                }
            } };
        },
        openReport(report, key) {
            events.push({ step: 'open-report', key });
            if (failStage === 'open-report') throw new Error(secretDetails);
            const save = () => snapshots.push(JSON.stringify(report));
            save();
            return { log: 'offline.json', save };
        },
    };
    return { dependencies, events, loggedSecrets, sessions, snapshots };
}

test('默认与显式 dry-run 只报告计划，不读取环境、建连、加载夹具或写文件', async () => {
    const environment = new Proxy({}, { getOwnPropertyDescriptor() { assert.fail('dry-run 不应访问环境'); } });
    for (const args of [[], ['--dry-run']]) {
        const { exitCode, report, log } = await runAcceptance({ args, environment }, forbidDependencies());
        assert.equal(exitCode, 0);
        assert.equal(report.status, 'dry-run');
        assert.equal(log, undefined);
        assert.deepEqual(report.created, []);
        assert.deepEqual(report.proposed, createPlan(suffix));
        assert.equal(report.evidence.http.status, 'skipped');
        assert.equal(report.evidence.browser.status, 'archived');
    }
});

test('命令行默认只把 dry-run 计划写到标准输出', () => {
    const cli = path.join(__dirname, '..', 'scripts', 'accept-admin-readonly-local.js');
    const output = execFileSync(process.execPath, [cli], { encoding: 'utf8', env: { ...process.env, LOCAL_DATABASE_ADMIN_URL: adminUrl } });
    const report = JSON.parse(output);
    assert.equal(report.status, 'dry-run');
    assert.deepEqual(report.created, []);
    assert.match(report.proposed.database, /^pt_acceptance_[a-z0-9]+_[a-f0-9]{6}$/);
    assert.ok(!output.includes(fakeCredential));
});

test('只有单独的 --apply 放行，不能传入目标、角色或其他开关', async () => {
    for (const args of [['--apply', '--dry-run'], ['--apply', '--apply'], ['--apply=false'], ['--worker'], ['--apply', '--database', 'postgres']]) {
        const { exitCode, report } = await runAcceptance({ ...apply, args }, forbidDependencies());
        assert.equal(exitCode, 2);
        assert.equal(report.code, 'INVALID_ARGUMENTS');
        assert.deepEqual(report.created, []);
    }
});

test('apply 只接受显式注入的管理员 URL，拒绝默认身份和回退配置', async () => {
    for (const environment of [
        { DATABASE_URL: adminUrl, TEST_DATABASE_URL: adminUrl, MIGRATION_DATABASE_URL: adminUrl, PGPASSWORD: fakeCredential },
        { LOCAL_DATABASE_ADMIN_URL: ' ' },
        Object.create({ LOCAL_DATABASE_ADMIN_URL: adminUrl }),
    ]) {
        const { exitCode, report } = await runAcceptance({ ...apply, environment }, forbidDependencies());
        assert.equal(exitCode, 2);
        assert.equal(report.status, 'blocked');
        assert.equal(report.code, 'LOCAL_DATABASE_ADMIN_URL_REQUIRED');
        assert.deepEqual(report.created, []);
    }
    for (const key of ['PGOPTIONS', 'PGREPLICATION']) {
        const { exitCode, report } = await runAcceptance({ ...apply, environment: { ...apply.environment, [key]: secretDetails } }, forbidDependencies());
        assert.equal(exitCode, 2);
        assert.equal(report.code, 'UNSUPPORTED_PG_STARTUP_OPTIONS');
        assert.ok(!JSON.stringify(report).includes(fakeCredential));
    }
});

test('URL 门禁限制协议、回环、显式 5433、postgres 及连接覆盖参数', async () => {
    const invalid = [
        'invalid', adminUrl.replace('localhost', '192.0.2.1'), adminUrl.replace('localhost', '/'),
        adminUrl.replace(':5433', ':5432'), adminUrl.replace(':5433', ''), adminUrl.replace('/postgres', '/painttrack_dev'),
        adminUrl.replace('postgresql:', 'https:'), adminUrl.replace('offline_admin:', ':'),
        adminUrl.replace(`:${fakeCredential}`, ''), adminUrl.replace(fakeCredential, '%00'),
        `${adminUrl}?host=192.0.2.1`, `${adminUrl}?port=5432`, `${adminUrl}?dbname=painttrack_dev`,
        `${adminUrl}?options=-c%20role%3Dother`, `${adminUrl}?sslmode=disable&sslmode=require`, `${adminUrl}#secret`,
    ];
    for (const value of invalid) {
        const { exitCode, report } = await runAcceptance({ ...apply, environment: { LOCAL_DATABASE_ADMIN_URL: value } }, forbidDependencies());
        assert.equal(exitCode, 2);
        assert.equal(report.code, 'LOCAL_DATABASE_ADMIN_URL_INVALID');
        assert.ok(!JSON.stringify(report).includes(fakeCredential));
        assert.deepEqual(report.created, []);
    }
    for (const [input, expected] of [['localhost', '127.0.0.1'], ['127.0.0.2', '127.0.0.2'], ['[::1]', '::1']]) {
        const validated = validateAdminUrl(adminUrl.replace('localhost', input));
        assert.equal(parseDatabaseTarget(validated).host, expected);
    }
});

test('资源计划恰好包含同后缀的库和两个登录角色，以及现有迁移推导的四个 owner', () => {
    const database = `pt_acceptance_${suffix}`;
    assert.deepEqual(createPlan(suffix), { database, migrationRole: `pt_migrate_${suffix}`, runtimeRole: `pt_runtime_${suffix}`,
        ledgerOwnerRole: ledgerOwnerRole(database), adminModelsOwnerRole: adminModelsOwnerRole(database),
        adminProvidersOwnerRole: adminProvidersOwnerRole(database), adminPricingOwnerRole: adminPricingOwnerRole(database) });
    assert.throws(() => createPlan('not-valid'), /INVALID_RESOURCE_SUFFIX/);
});

test('定价投影 owner 可随验收库清理，孤儿模式会保留仍被使用的角色', async () => {
    const { database, adminPricingOwnerRole: pricingOwner } = createPlan(suffix);
    const hash = pricingOwner.slice('pt_admin_pricing_owner_'.length);
    assert.ok(parseTargets([database])[0].roles.includes(pricingOwner));
    const targets = parseOwnerTargets([hash]);
    assert.ok(targets[0].roles.includes(pricingOwner));

    for (const [live, memberships, status] of [[true, 0, undefined], [false, 1, 'kept_dependencies'], [false, 0, 'dropped']]) {
        const drops = [];
        const client = { async query(sql, params) {
            if (sql === 'SELECT datname FROM pg_database') return { rows: live ? [{ datname: database }] : [] };
            if (sql.startsWith('SELECT 1 FROM pg_roles')) return { rowCount: Number(params[0] === pricingOwner) };
            if (sql.includes('pg_shdepend')) return { rows: [{ owns: 0, memberships }] };
            drops.push(sql);
        } };
        const [result] = await runOwnerCleanup({ client, targets });
        assert.equal(result.roles[pricingOwner], status);
        if (live) assert.equal(result.status, 'kept_in_use_by_live_database');
        assert.deepEqual(drops, status === 'dropped' ? [`DROP ROLE IF EXISTS "${pricingOwner}"`] : []);
    }
});

test('apply 预检发现连接身份、权限、版本或计划名称冲突时零 DDL', async () => {
    for (const [options, code] of [
        [{ serverIdentity: { address: '192.0.2.1' } }, 'ACCEPTANCE_STAGE_FAILED'],
        [{ serverIdentity: { database: 'painttrack_dev' } }, 'ACCEPTANCE_STAGE_FAILED'],
        [{ serverIdentity: { session_username: 'wrong_role' } }, 'ACCEPTANCE_STAGE_FAILED'],
        [{ serverIdentity: { port: 5432 } }, 'ACCEPTANCE_STAGE_FAILED'],
        [{ adminSuperuser: false }, 'ADMIN_REQUIRES_PG16_SUPERUSER'],
        [{ serverVersion: 150010 }, 'ADMIN_REQUIRES_PG16_SUPERUSER'],
        [{ collision: true }, 'RESOURCE_NAME_COLLISION'],
    ]) {
        const { dependencies, events, sessions } = makeHarness(options);
        const { exitCode, report } = await runAcceptance(apply, dependencies);
        assert.equal(exitCode, 2);
        assert.equal(report.code, code);
        assert.equal(report.status, 'blocked');
        assert.deepEqual(report.created, []);
        assert.equal(sessions.length, 1);
        assert.ok(sessions[0].ended);
        assert.ok(events.filter(item => item.sql).every(item => item.sql.startsWith('SELECT')));
    }
});

test('夹具加载与报告初始化均先于数据库会话', async () => {
    for (const failStage of ['load-fixture', 'open-report']) {
        const { dependencies, sessions } = makeHarness({ failStage });
        const { exitCode, report } = await runAcceptance(apply, dependencies);
        assert.equal(exitCode, 2);
        assert.equal(report.status, 'blocked');
        assert.deepEqual(report.created, []);
        assert.deepEqual(sessions, []);
        assert.ok(!JSON.stringify(report).includes(fakeCredential));
    }
});

test('apply 执行顺序、最小角色、连接分离和分层报告', async () => {
    const { dependencies, events, loggedSecrets, sessions, snapshots } = makeHarness();
    const { exitCode, report, log } = await runAcceptance(apply, dependencies);
    const plan = createPlan(suffix);
    const { database, migrationRole, runtimeRole } = plan;
    const queries = events.filter(item => item.step === 'query');
    assert.equal(exitCode, 0);
    assert.equal(report.status, 'passed');
    assert.equal(log, 'offline.json');
    assert.deepEqual(report.created, [...Object.values(plan).slice(1).map(role => ({ role })), { database }]);
    assert.equal(queries.filter(item => /^CREATE ROLE.+ LOGIN NOINHERIT/.test(item.sql)).length, 2);
    assert.equal(queries.filter(item => /^CREATE ROLE.+ NOLOGIN NOINHERIT/.test(item.sql)).length, 4);
    assert.deepEqual(queries.find(item => item.sql.includes('AS role_taken')).params, [database, Object.values(plan).slice(1)]);
    assert.deepEqual(queries.filter(item => /^CREATE DATABASE/.test(item.sql)).map(item => item.sql),
        [`CREATE DATABASE "${database}" OWNER "${migrationRole}" TEMPLATE template0 ALLOW_CONNECTIONS false`]);
    const revokeIndex = queries.findIndex(item => item.sql === `REVOKE ALL ON DATABASE "${database}" FROM PUBLIC`);
    assert.ok(revokeIndex >= 0);
    assert.equal(queries[revokeIndex + 1].sql, `ALTER DATABASE "${database}" ALLOW_CONNECTIONS true`);
    assert.ok(queries.some(item => item.sql === 'REVOKE CREATE, USAGE ON SCHEMA public FROM PUBLIC' && item.database === database));
    const grants = queries.filter(item => /^GRANT /.test(item.sql));
    assert.ok(grants.every(item => item.database === database && item.username === migrationRole && item.sql.endsWith(`TO "${runtimeRole}"`)));
    assert.ok(grants.some(item => item.sql === `GRANT CONNECT ON DATABASE "${database}" TO "${runtimeRole}"`));
    assert.ok(grants.some(item => item.sql === `GRANT USAGE ON SCHEMA public TO "${runtimeRole}"`));
    assert.ok(grants.some(item => item.sql.includes('ON credit_ledger_events')));
    // 路由快照四列自 #120 起属于 Web 基线（提交时要解析目录并锁路由），不再是「后台只读验收不该出现」的东西；
    // 其余项仍然禁止：函数执行权、定价表、trial 派发日志、provider_calls、清理进度列。
    assert.ok(grants.every(item => !/EXECUTE|pricing_versions|trial_dispatch_log|provider_calls|purged_at/.test(item.sql)));
    assert.ok(queries.every(item => !/^DROP /.test(item.sql)));
    const migrationIndex = events.findIndex(item => item.step === 'migrate');
    assert.ok(migrationIndex > events.findIndex(item => item.sql?.startsWith('REVOKE CREATE, USAGE')));
    assert.ok(migrationIndex < events.findIndex(item => item.sql?.startsWith('GRANT CONNECT')));
    const config = events[migrationIndex].config;
    assert.deepEqual(Object.keys(config).sort(), ['databaseUrl', 'localDatabaseAdminUrl', 'migrationDatabaseUrl']);
    assert.equal(parseDatabaseTarget(config.migrationDatabaseUrl).username, migrationRole);
    assert.equal(parseDatabaseTarget(config.databaseUrl).username, runtimeRole);
    assert.equal(parseDatabaseTarget(config.localDatabaseAdminUrl).database, 'postgres');
    const fixture = events.find(item => item.step === 'run-fixture');
    assert.deepEqual(fixture.names, { database, runtimeRole });
    assert.equal(fixture.owner.identity.username, migrationRole);
    assert.equal(fixture.webPool.identity.username, runtimeRole);
    assert.ok(sessions.every(item => item.ended));
    assert.deepEqual(Object.fromEntries(Object.entries(report.evidence).map(([key, value]) => [key, value.status])),
        { postgres: 'passed', http: 'passed', faultInjection: 'passed', browser: 'archived' });
    assert.deepEqual(JSON.parse(snapshots.at(-1)), report);
    for (const secret of [...loggedSecrets, 'private_column', 'fixture@example.test', 'token-for-offline-tests']) {
        assert.ok(snapshots.every(snapshot => !snapshot.includes(secret)));
    }
});

test('投影验收在隔离库中仅为 Web 角色授予定价投影执行权', async () => {
    const records = ['providers-acl', 'providers-pagination', 'providers-recovery'].map(name => [name]);
    const { dependencies, events, sessions } = makeHarness({ records });
    const { report, exitCode } = await runProvidersAcceptance(apply, dependencies);
    const { database, runtimeRole } = createPlan(suffix);
    assert.equal(exitCode, 0);
    assert.equal(report.status, 'passed');
    const pricingGrants = events.filter(({ sql }) => sql?.startsWith('GRANT EXECUTE ON FUNCTION public.admin_pricing_versions_read'));
    assert.deepEqual(pricingGrants.map(({ username, database, sql }) => [username, database, sql]), [[
        'offline_admin', database, `GRANT EXECUTE ON FUNCTION public.admin_pricing_versions_read(text, uuid, numeric, integer) TO "${runtimeRole}"`,
    ]]);
    assert.ok(events.indexOf(pricingGrants[0]) > events.findIndex(({ step }) => step === 'migrate'));
    assert.ok(events.indexOf(pricingGrants[0]) < events.findIndex(({ step }) => step === 'run-fixture'));
    assert.ok(sessions.every(item => item.ended));
});

test('定价 CLI 与 profile 默认和显式 dry-run 不读取凭据或触发数据库依赖', async () => {
    const environment = new Proxy({}, { getOwnPropertyDescriptor() { assert.fail('dry-run 不应读取环境'); } });
    for (const args of [[], ['--dry-run']]) {
        const { exitCode, report, log } = await runPricingAcceptance({ args, environment }, forbidDependencies());
        assert.equal(exitCode, 0);
        assert.equal(log, undefined);
        assert.equal(report.scope, 'admin-pricing-local');
        assert.equal(report.status, 'dry-run');
        assert.deepEqual(report.proposed, createPlan(suffix));
        assert.deepEqual(report.created, []);
        assert.deepEqual(report.routes, []);
        assert.ok(Object.values(report.evidence).every(entry => entry.status === 'skipped'));
    }
    const cli = path.join(__dirname, '..', 'scripts', 'accept-admin-pricing-local.js');
    const output = execFileSync(process.execPath, [cli, '--dry-run'], { encoding: 'utf8' });
    assert.equal(JSON.parse(output).status, 'dry-run');
    assert.equal((await runPricingAcceptance({ args: ['--apply'], environment: {} }, forbidDependencies())).report.code,
        'LOCAL_DATABASE_ADMIN_URL_REQUIRED');
    assert.equal((await runPricingAcceptance({ args: ['--apply', '--database', 'postgres'] }, forbidDependencies())).report.code,
        'INVALID_ARGUMENTS');
});

test('定价专项使用独立 Web 会话，只授主读取函数；任一专项缺证据不通过', async () => {
    const names = ['pricing-acl', 'pricing-timeline', 'pricing-head-and-summary', 'pricing-recovery'];
    const plan = createPlan(suffix);
    assert.equal(typeof checkPricingProjection, 'function');
    for (const omit of [null, 'pricing-recovery']) {
        const { dependencies, events, sessions } = makeHarness();
        dependencies.loadFixture = () => async (owner, web, identity, record, withProjectionAdmin) => {
            assert.deepEqual(identity, { database: plan.database, runtimeRole: plan.runtimeRole });
            assert.equal(owner.identity.username, plan.migrationRole);
            assert.equal(web.identity.username, plan.runtimeRole);
            assert.equal(typeof withProjectionAdmin, 'function');
            for (const name of names.filter(name => name !== omit)) record(name, 'passed');
        };
        const { report, exitCode } = await runPricingAcceptance(apply, dependencies);
        assert.equal(exitCode, omit ? 1 : 0);
        assert.equal(report.status, omit ? 'failed' : 'passed');
        assert.equal(report.code, omit ? 'FIXTURE_EVIDENCE_INCOMPLETE' : undefined);
        assert.deepEqual(report.created, [...Object.values(plan).slice(1).map(role => ({ role })), { database: plan.database }]);
        const grants = events.filter(({ sql }) => sql?.startsWith('GRANT EXECUTE'));
        assert.deepEqual(grants.map(({ username, database, sql }) => [username, database, sql]), [[
            'offline_admin', plan.database,
            `GRANT EXECUTE ON FUNCTION public.admin_pricing_versions_read(text, uuid, numeric, integer) TO "${plan.runtimeRole}"`,
        ]]);
        assert.equal(report.evidence.postgres.status, 'passed');
        assert.equal(report.evidence.faultInjection.status, omit ? 'skipped' : 'passed');
        assert.equal(report.evidence.http.status, 'skipped');
        assert.equal(report.evidence.browser.status, 'skipped');
        assert.ok(sessions.every(session => session.ended));
        assert.ok(events.every(item => !item.sql?.startsWith('DROP ')));
    }
});

test('定价撤权恢复全程使用借出的连接，PID 变化时恢复授权并释放连接', async () => {
    const { runtimeRole } = createPlan(suffix);
    const model = { id: 'fixture-pricing-timeline', pk: 'fixture-model' };
    const page = { modelPk: model.pk, asOfUs: '1234567', head: null, versions: [] };
    for (const changePid of [false, true]) {
        const events = [];
        let revoked = false;
        const web = {
            idleCount: 1,
            waitingCount: 0,
            query() { assert.fail('恢复检查不可使用 pool.query'); },
            async connect() {
                events.push('checkout');
                web.idleCount = 0;
                return {
                    async query(sql, params) {
                        if (sql.includes('pg_backend_pid()')) {
                            events.push('pid');
                            return { rows: [{ pid: changePid && revoked ? 43 : 42 }] };
                        }
                        assert.match(sql, /admin_pricing_versions_read/);
                        assert.deepEqual(params, [model.id, null, null, 2]);
                        events.push('read');
                        if (revoked) throw Object.assign(new Error('fixture denied'), { code: '42501' });
                        return { rows: [{ page }] };
                    },
                    release(error) {
                        events.push(error ? 'discard' : 'release');
                        web.idleCount = error ? 0 : 1;
                    },
                };
            },
        };
        const withAdmin = run => run({ async query(sql) {
            if (sql.startsWith('REVOKE EXECUTE')) {
                events.push('revoke');
                revoked = true;
            } else if (sql.startsWith('GRANT EXECUTE')) {
                events.push('grant');
                revoked = false;
            } else {
                assert.match(sql, /has_function_privilege/);
                events.push('verify-grant');
                return { rows: [{ allowed: true }] };
            }
        } });
        const recovery = checkPricingRecovery(web, runtimeRole, withAdmin, model, page);
        if (changePid) await assert.rejects(recovery, { code: 'ERR_ASSERTION' });
        else await recovery;
        assert.equal(revoked, false);
        assert.deepEqual(events, ['checkout', 'pid', 'read', 'revoke', 'read', 'pid', 'grant', 'verify-grant',
            ...(changePid ? ['discard'] : ['read', 'pid', 'release'])]);
    }
});

test('定价样本的微秒边界、外键、单模型时间唯一性及异常摘要可离线校验', () => {
    let id = 0;
    const anchor = BigInt(Date.parse('2026-11-27T08:31:05.123Z')) * 1000n + 456n;
    const { models, versions } = buildPricingSeeds(String(anchor), () => `fixture-${++id}`);
    const modelByPk = new Map(Object.values(models).map(model => [model.pk, model]));
    const keys = new Set();
    for (const row of Object.values(versions)) {
        assert.ok(modelByPk.has(row.modelPk));
        assert.equal(row.config.modelId, row.name === 'identity-head' ? models.empty.id : modelByPk.get(row.modelPk).id);
        assert.equal(row.config.pricingVersion, row.name);
        assert.equal(BigInt(row.effectiveUs) % 1000000n, 0n);
        assert.ok(BigInt(row.publishedUs) <= BigInt(row.effectiveUs));
        assert.ok(!keys.has(`${row.modelPk}:${row.effectiveUs}`));
        keys.add(`${row.modelPk}:${row.effectiveUs}`);
        assert.ok(!row.cancelledUs || !row.revokedUs);
        if (row.cancelledUs) assert.ok(BigInt(row.publishedUs) <= BigInt(row.cancelledUs) && BigInt(row.cancelledUs) < BigInt(row.effectiveUs));
        if (row.revokedUs) assert.ok(BigInt(row.publishedUs) <= BigInt(row.revokedUs));
    }
    assert.deepEqual(Object.values(versions).filter(row => row.modelPk === models.timeline.pk && BigInt(row.publishedUs) <= anchor)
        .sort((a, b) => BigInt(a.effectiveUs) > BigInt(b.effectiveUs) ? -1 : 1).map(row => row.name),
    ['scheduled', 'cancelled', 'revoked', 'old']);
    assert.ok(BigInt(versions.cancelled.effectiveUs) < anchor);
    assert.ok(BigInt(versions.cancelled.effectiveUs) > BigInt(versions.revoked.effectiveUs));
    assert.ok(BigInt(versions.scheduled.effectiveUs) > anchor);
    assert.ok(BigInt(versions.revoked.revokedUs) <= anchor);
    assert.ok(BigInt(versions['video-current'].revokedUs) > anchor);
    assert.equal(versions['invalid-video-head'].config.fpsRates.length, 51);
    assert.equal(new Set(versions['invalid-head'].config.resolutions.map(row => row.resolutionKey)).size, 1);
    assert.ok(Object.values(versions).every(row => row.modelPk !== models.empty.pk));
});

test('失败时仅登记已确认创建的资源，连接关闭，报告不含异常、SQL 或凭据', async () => {
    for (const [failStage, expectedCreated] of [['create-roles', 0], ['create-database', 6], ['migrate', 7], ['fixture', 7]]) {
        const { dependencies, events, sessions, snapshots } = makeHarness({ failStage });
        const { exitCode, report } = await runAcceptance(apply, dependencies);
        assert.equal(exitCode, 1);
        assert.equal(report.status, 'failed');
        assert.equal(report.created.length, expectedCreated);
        assert.equal(report.fixtureFailureLine, failStage === 'fixture' ? 303 : undefined);
        assert.ok(events.every(item => !item.sql?.startsWith('DROP ')));
        assert.ok(sessions.every(item => item.ended));
        assert.ok(snapshots.every(snapshot => !snapshot.includes(fakeCredential) && !snapshot.includes('private_column')));
        if (failStage === 'create-roles') assert.ok(events.some(item => item.sql === 'ROLLBACK'));
    }
});

test('夹具缺项、跳过或上报未知名称时不能给出通过结论', async () => {
    for (const records of [[], evidenceNames.slice(0, 3).map(name => [name]),
        evidenceNames.map((name, index) => [name, index === 3 ? 'skipped' : 'passed']),
        [...evidenceNames.map(name => [name]), [secretDetails, 'passed']]]) {
        const { dependencies, sessions } = makeHarness({ records });
        const { exitCode, report } = await runAcceptance(apply, dependencies);
        assert.equal(exitCode, 1);
        assert.equal(report.status, 'failed');
        assert.equal(report.code, 'FIXTURE_EVIDENCE_INCOMPLETE');
        assert.ok(sessions.every(item => item.ended));
        assert.ok(!JSON.stringify(report).includes(fakeCredential));
    }
});
