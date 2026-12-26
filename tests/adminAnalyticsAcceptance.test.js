'use strict';

const assert = require('node:assert/strict');
const { execFileSync } = require('node:child_process');
const path = require('node:path');
const { test } = require('node:test');
const { runAnalyticsAcceptance } = require('../scripts/accept-admin-analytics-local');
const { parseDatabaseTarget } = require('../lib/server/db/testIsolation');

const secret = 'synthetic-offline-only-value';
const url = `postgresql://offline_admin:${secret}@localhost:5433/postgres`;
const apply = { args: ['--apply'], environment: { LOCAL_DATABASE_ADMIN_URL: url } };

function forbidDependencies() {
    return new Proxy({ suffix: 'offline_abcdef' }, { get(target, key) {
        assert.equal(key, 'suffix', 'dry-run or blocked path must not start dependencies');
        return target[key];
    } });
}

test('默认及显式干跑不读取环境或启动依赖', async () => {
    const environment = new Proxy({}, { getOwnPropertyDescriptor() { assert.fail('unexpected environment read'); } });
    for (const args of [[], ['--dry-run']]) {
        const result = await runAnalyticsAcceptance({ args, environment }, forbidDependencies());
        assert.equal(result.exitCode, 0);
        assert.equal(result.report.status, 'dry-run');
        assert.deepEqual(result.report.routes, ['GET /api/admin/analytics']);
        assert.deepEqual(result.report.created, []);
        assert.equal(result.report.evidence.performance.status, 'skipped');
        assert.equal(result.log, undefined);
    }
});

test('CLI 默认干跑即使带伪连接配置也不建库或写报告', () => {
    const cli = path.join(__dirname, '..', 'scripts', 'accept-admin-analytics-local.js');
    const report = JSON.parse(execFileSync(process.execPath, [cli], { encoding: 'utf8',
        env: { ...process.env, LOCAL_DATABASE_ADMIN_URL: url } }));
    assert.equal(report.scope, 'admin-analytics-local');
    assert.equal(report.status, 'dry-run');
    assert.deepEqual(report.created, []);
    assert.equal(report.log, undefined);
    assert.ok(!JSON.stringify(report).includes(secret));
});

test('参数冲突、缺连接、本机目标不符时不启动依赖', async () => {
    for (const [options, code] of [
        [{ args: ['--apply', '--dry-run'] }, 'INVALID_ARGUMENTS'],
        [{ args: ['--apply'] }, 'LOCAL_DATABASE_ADMIN_URL_REQUIRED'],
        [{ ...apply, environment: { LOCAL_DATABASE_ADMIN_URL: url.replace('localhost', 'fixture.invalid') } }, 'LOCAL_DATABASE_ADMIN_URL_INVALID'],
        [{ ...apply, environment: { LOCAL_DATABASE_ADMIN_URL: url.replace(':5433', ':5432') } }, 'LOCAL_DATABASE_ADMIN_URL_INVALID'],
    ]) {
        const { exitCode, report } = await runAnalyticsAcceptance(options, forbidDependencies());
        assert.equal(exitCode, 2);
        assert.equal(report.code, code);
        assert.deepEqual(report.created, []);
    }
});

function harness(checks, { superuser = true, collision = false } = {}) {
    const sqlLog = [];
    const saved = [];
    class Client {
        constructor({ connectionString }) { this.target = parseDatabaseTarget(connectionString); }
        on() {}
        async connect() {}
        async end() {}
        async query(sql) {
            sqlLog.push(sql);
            if (sql.startsWith('SELECT current_database()')) {
                const { database, username, host, port } = this.target;
                return { rows: [{ database, username, session_username: username, address: host, port }] };
            }
            if (sql.includes('SELECT rolsuper')) return { rows: [{ rolsuper: superuser, version: 160015 }] };
            if (sql.includes('AS database_taken')) return { rows: [{ database_taken: collision, role_taken: false }] };
            return { rows: [] };
        }
    }
    class Pool extends Client {
        constructor(options) { super(options); assert.equal(options.max, 1); }
    }
    const dependencies = { suffix: 'offline_abcdef', pg: { Client, Pool },
        migrations: { async prepareLedgerOwner() {}, async prepareAdminModelsOwner() {}, async prepareAdminProvidersOwner() {}, async prepareAdminPricingOwner() {}, async migrateDatabase() {} },
        permissions: { async grantWebRuntimePermissions() {} },
        openReport(report) { return { log: 'offline.json', save: () => saved.push(JSON.stringify(report)) }; },
        loadFixture: () => async (owner, pool, names, record) => {
            assert.equal(names.database, owner.target.database);
            assert.equal(pool.target.username, names.runtimeRole);
            assert.notEqual(owner.target.username, pool.target.username);
            for (const check of checks) record(...check);
        },
    };
    return { sqlLog, saved, dependencies };
}

test('夹具加载失败必须在打开报告和建连前阻断，且不泄露原始错误', async () => {
    const { dependencies, sqlLog, saved } = harness([]);
    dependencies.loadFixture = () => { throw new Error(secret); };
    const { exitCode, report } = await runAnalyticsAcceptance(apply, dependencies);
    assert.equal(exitCode, 2);
    assert.equal(report.status, 'blocked');
    assert.equal(report.stage, 'fixture-load');
    assert.deepEqual(report.created, []);
    assert.deepEqual(sqlLog, []);
    assert.deepEqual(saved, []);
    assert.ok(!JSON.stringify(report).includes(secret));
});

test('实际夹具可离线加载，正确性种子保留微秒和带小数位的整数积分', async () => {
    const { seedCorrectness, seedVolume } = require('./fixtures/admin-analytics-postgres-seed.cjs');
    const { checkAnalyticsHttp } = require('./fixtures/admin-analytics-http-postgres.cjs');
    const { checkAnalyticsPerformance, planMetrics } = require('./fixtures/admin-analytics-performance-postgres.cjs');
    assert.equal(typeof checkAnalyticsHttp, 'function');
    assert.equal(typeof checkAnalyticsPerformance, 'function');
    const calls = [];
    const owner = { async query(sql, args = []) { calls.push({ sql, args }); } };
    const { expected, settlementOnlyUser } = await seedCorrectness(owner);
    const settles = calls.filter(call => call.sql.includes('INSERT INTO public.credit_ledger_events'));
    assert.equal(settles.filter(call => call.args[2] === '7.00').length, 4);
    for (const { sql } of settles) {
        assert.match(sql, /VALUES \(\$1::uuid,\$2::uuid,'settle',\$3::numeric,'task',\$2::uuid,'settle:' \|\| \(\$2::uuid\)::text,'system',\$4::timestamptz\)/);
    }
    assert.equal(settles.filter(call => call.args[2] === '9223372036854775807').length, 2);
    assert.ok(calls.some(call => call.args.includes('2025-01-31T23:59:59.999999Z')));
    assert.equal(expected.users[1].settledTenths, '14');
    assert.equal(expected.totals.settledTenths, (2n * 9223372036854775807n + 14n).toString());
    assert.equal(settlementOnlyUser.taskCount, '0');
    assert.equal(calls.at(-1).sql, 'COMMIT');
    const ranges = [];
    const result = await seedVolume({ async query(sql, args) {
        if (sql.includes('WITH src AS')) ranges.push(args.slice(0, 2));
        if (sql.startsWith('SELECT count(*)::int AS tasks')) return { rows: [{ tasks: 100000, typicalTasks: 20000, denseTasks: 70000 }] };
        if (sql.startsWith('SELECT count(*)::int AS settles')) return { rows: [{ settles: 50000, typicalSettles: 10000, denseSettles: 35000 }] };
    } });
    assert.deepEqual(ranges, Array.from({ length: 20 }, (_, i) => [i * 5000 + 1, (i + 1) * 5000]));
    for (const [from, to] of Object.values(result.windows)) assert.equal(Date.parse(to) - Date.parse(from), 31 * 86400000);
    const metrics = planMetrics([{ 'Execution Time': 12, Plan: { 'Shared Hit Blocks': 7, Plans: [
        { 'Relation Name': 'fixture', 'Actual Rows': 4, 'Rows Removed by Filter': 2, 'Actual Loops': 3 },
        { 'Sort Method': 'quicksort', 'Sort Space Type': 'Memory', 'Sort Space Used': 38 },
    ] } }]);
    assert.equal(metrics.scannedRows, 18);
    assert.equal(metrics.peakSortMemoryKb, 38);
});

test('夹具失败只记录驱动 SQLSTATE，不记录数据库错误详情', async () => {
    const { DatabaseError } = require('pg');
    const pgError = Object.assign(new DatabaseError(secret, 0, 'error'), {
        code: '42804', detail: secret, hint: secret, query: secret,
    });
    for (const [error, expected] of [
        [pgError, '42804'], [new Error(secret, { cause: pgError }), '42804'],
        [Object.assign(new Error(secret), { code: 'ABCDE' }), undefined],
        [Object.assign(new DatabaseError(secret, 0, 'error'), { code: secret }), undefined],
    ]) {
        const { dependencies, saved } = harness([]);
        dependencies.loadFixture = () => async () => { throw error; };
        const { report, exitCode } = await runAnalyticsAcceptance(apply, dependencies);
        assert.equal(exitCode, 1);
        assert.equal(report.stage, 'run-fixture');
        assert.equal(report.fixtureSqlState, expected);
        assert.ok(saved.every(snapshot => !snapshot.includes(secret)));
    }
});

test('主窗口失败报告只保留有效 HTTP 状态和对应白名单错误码', async () => {
    for (const [status, code, expected] of [
        [503, 'ADMIN_ANALYTICS_UNAVAILABLE', { status: 503, code: 'ADMIN_ANALYTICS_UNAVAILABLE' }],
        [502, 'ADMIN_ANALYTICS_UNAVAILABLE', { status: 502 }],
        [503, secret, { status: 503 }], [700, secret, undefined],
    ]) {
        const { dependencies, saved } = harness([]);
        dependencies.loadFixture = () => async () => {
            throw Object.assign(new Error(secret), { fixtureHttp: { status, code, body: secret } });
        };
        const { report, exitCode } = await runAnalyticsAcceptance(apply, dependencies);
        assert.equal(exitCode, 1);
        assert.deepEqual(report.fixtureHttp, expected);
        assert.ok(saved.every(snapshot => !snapshot.includes(secret)));
    }
});

const core = ['web-acl', 'analytics-http', 'timeout-recovery'].map(name => [name, 'passed']);
const volume = { counts: { tasks: 100000, settles: 50000 }, windows: Object.fromEntries(['typical', 'dense', 'empty'].map(name =>
    [name, Array.from({ length: 3 }, () => ({ executionMs: 220, requestMs: 350, sharedHitBlocks: 300, detail: secret }))])) };

test('正式路径必须先满足本机 PG16 超级用户及名称无碰撞门槛', async () => {
    for (const options of [{ superuser: false }, { collision: true }]) {
        const { dependencies, sqlLog } = harness([], options);
        const { exitCode, report } = await runAnalyticsAcceptance(apply, dependencies);
        assert.equal(exitCode, 2);
        assert.equal(report.status, 'blocked');
        assert.deepEqual(report.created, []);
        assert.ok(!sqlLog.some(sql => /^CREATE (ROLE|DATABASE)/.test(sql)));
    }
});

test('四证据与数值预算齐全才可通过，报告保留一库六角色但无原始详情', async () => {
    const { dependencies, saved } = harness([...core, ['volume-budget', 'passed', volume]]);
    const { exitCode, report } = await runAnalyticsAcceptance(apply, dependencies);
    assert.equal(exitCode, 0);
    assert.equal(report.status, 'passed');
    assert.equal(report.created.length, 7);
    assert.equal(report.performance.windows.typical[0].executionMs, 220);
    assert.equal(report.evidence.performance.status, 'passed');
    assert.ok(!saved.some(record => record.includes(secret)));
});

test('缺检查、跳过带量、欠缺性能样本、超预算或重复证据均不通过', async () => {
    for (const checks of [core, [...core, ['volume-budget', 'skipped']], [...core, ['volume-budget', 'passed', {}]],
        [...core, ['volume-budget', 'passed', { ...volume, windows: { ...volume.windows,
            dense: [{ executionMs: 5000, requestMs: 5100 }, ...volume.windows.dense.slice(1)] } }]],
        [...core, ['volume-budget', 'passed', { ...volume, counts: { tasks: 99999, settles: 50000 } }]],
        [...core, ['volume-budget', 'passed', { ...volume, counts: { tasks: 100000, settles: 49999 } }]],
        [...core, ['volume-budget', 'passed', { ...volume, windows: { ...volume.windows,
            empty: [...volume.windows.empty, volume.windows.empty[0]] } }]],
        [...core, ...core, ['volume-budget', 'passed', volume]]]) {
        const { dependencies } = harness(checks);
        const { report, exitCode } = await runAnalyticsAcceptance(apply, dependencies);
        assert.equal(exitCode, 1);
        assert.equal(report.status, 'failed');
        assert.equal(report.code, 'FIXTURE_EVIDENCE_INCOMPLETE');
    }
});
