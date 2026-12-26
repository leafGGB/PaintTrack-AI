'use strict';

const { randomBytes } = require('node:crypto');
const fs = require('node:fs');
const path = require('node:path');
const { assertIsolatedTestTarget, parseDatabaseTarget } = require('../lib/server/db/testIsolation');

const adminVariable = 'LOCAL_DATABASE_ADMIN_URL';
const endpoint = 'loopback:5433';
const connectionOptions = { connectionTimeoutMillis: 3000, application_name: 'painttrack-admin-readonly-acceptance' };
// 与 fixture 的 record(name, status) 契约对应。只采集这里声明的检查，避免自由文本或错误细节入报告。
const fixtureChecks = new Map([
    ['真实 PG｜隔离目标、Web 会话身份及账务列级权限', 'postgres'],
    ['回环 HTTP＋真实 PG｜三条 GET 的身份、跨站拒绝、零业务读取及 MFA 正向投影', 'http'],
    ['回环 HTTP＋真实 PG｜精确邮箱、同时间戳分页、详情 404 和读取边界', 'http'],
    ['受控故障注入｜三条 GET 各注入一次，验证脱敏 503、结构化日志和故障后复查', 'faultInjection'],
]);
const readonlyProfile = Object.freeze({
    scope: 'admin-readonly-local',
    routes: ['GET /api/admin/summary', 'GET /api/admin/users', 'GET /api/admin/users/:id'],
    checks: fixtureChecks,
    loadFixture: () => require('../tests/fixtures/admin-readonly-http-postgres.cjs').checkAdminReadonlyHttp,
    fixtureFiles: /admin-readonly-http-postgres\.cjs$/,
    poolSize: 4,
    browser: { status: 'archived', runInThisAcceptance: false, pages: ['/admin', '/zh/admin'],
        source: 'docs/ImplementationPlan/PAINTTRACK_DEVELOPMENT_PROCESS.md#104-当前状态与下一步' },
});
const analyticsProfile = Object.freeze({
    scope: 'admin-analytics-local',
    routes: ['GET /api/admin/analytics'],
    checks: new Map([['web-acl', 'postgres'], ['analytics-http', 'http'], ['timeout-recovery', 'faultInjection'], ['volume-budget', 'performance']]),
    loadFixture: () => {
        const { checkAnalyticsHttp } = require('../tests/fixtures/admin-analytics-http-postgres.cjs');
        const { checkAnalyticsPerformance } = require('../tests/fixtures/admin-analytics-performance-postgres.cjs');
        const { seedCorrectness, seedVolume } = require('../tests/fixtures/admin-analytics-postgres-seed.cjs');
        if ([checkAnalyticsHttp, checkAnalyticsPerformance, seedCorrectness, seedVolume].some(entry => typeof entry !== 'function')) return null;
        return async (...args) => {
            const cookie = await checkAnalyticsHttp(...args);
            await checkAnalyticsPerformance(...args, cookie);
        };
    },
    fixtureFiles: /admin-analytics-(?:http-postgres|performance-postgres|postgres-seed)\.cjs$/,
    poolSize: 1,
    browser: { status: 'skipped', runInThisAcceptance: false },
});

const providersProfile = Object.freeze({
    scope: 'admin-providers-local',
    routes: [],
    checks: new Map([['providers-acl', 'postgres'], ['providers-pagination', 'postgres'], ['providers-recovery', 'faultInjection']]),
    loadFixture: () => require('../tests/fixtures/admin-providers-projection-postgres.cjs').checkProvidersProjection,
    fixtureFiles: /admin-providers-projection-postgres\.cjs$/,
    projectionGrants: ['grantAdminModelsProjectionPermission', 'grantAdminProvidersProjectionPermission', 'grantAdminPricingProjectionPermission'],
    grantStage: 'grant-provider-projection',
    poolSize: 1,
    browser: { status: 'skipped', runInThisAcceptance: false },
});

const pricingProfile = Object.freeze({
    scope: 'admin-pricing-local',
    routes: [],
    checks: new Map([['pricing-acl', 'postgres'], ['pricing-timeline', 'postgres'], ['pricing-head-and-summary', 'postgres'], ['pricing-recovery', 'faultInjection']]),
    loadFixture: () => require('../tests/fixtures/admin-pricing-projection-postgres.cjs').checkPricingProjection,
    fixtureFiles: /admin-pricing-projection-postgres\.cjs$/,
    projectionGrants: ['grantAdminPricingProjectionPermission'],
    grantStage: 'grant-pricing-projection',
    poolSize: 1,
    browser: { status: 'skipped', runInThisAcceptance: false },
});

function analyticsMetrics(report, metrics) {
    const numbers = object => Object.fromEntries(Object.entries(object || {}).filter(([key, value]) =>
        /^[a-z][a-zA-Z0-9]{0,39}$/.test(key) && !['constructor', 'prototype'].includes(key)
        && typeof value === 'number' && Number.isFinite(value) && value >= 0).slice(0, 40));
    const windows = Object.fromEntries(['typical', 'dense', 'empty'].map(name => [name,
        Array.isArray(metrics?.windows?.[name]) ? metrics.windows[name].slice(0, 3).map(numbers) : []]));
    const counts = numbers(metrics?.counts);
    report.performance = { counts, windows };
    return Number.isSafeInteger(counts.tasks) && counts.tasks >= 100000
        && Number.isSafeInteger(counts.settles) && counts.settles >= 50000
        && Object.entries(windows).every(([name, runs]) => metrics.windows?.[name]?.length === 3
            && runs.length === 3 && runs.every(run => Number.isFinite(run.executionMs)
                && run.executionMs < 5000 && Number.isFinite(run.requestMs)));
}
const fixtureStatuses = new Set(['passed', 'failed', 'skipped', 'blocked']);
const quote = (identifier) => `"${identifier.replaceAll('"', '""')}"`;

function validateAdminUrl(value) {
    if (typeof value !== 'string' || /[\s\x00-\x1f\x7f#]/.test(value)) throw new Error('LOCAL_DATABASE_ADMIN_URL_INVALID');
    const target = parseDatabaseTarget(value);
    const url = new URL(value);
    if (!target.loopback || target.port !== 5433 || target.database !== 'postgres'
        || !url.password || /[\x00-\x1f\x7f]/.test(target.username + decodeURIComponent(url.password))) {
        throw new Error('LOCAL_DATABASE_ADMIN_URL_INVALID');
    }
    if (target.host === '::1') url.hostname = '[::1]';
    else url.hostname = target.host === 'localhost' ? '127.0.0.1' : target.host;
    url.pathname = '/postgres';
    url.searchParams.delete('application_name');
    if (!url.searchParams.has('sslmode')) url.searchParams.set('sslmode', 'disable');
    return url.href;
}

function createPlan(suffix = `${Date.now().toString(36)}_${randomBytes(3).toString('hex')}`) {
    if (typeof suffix !== 'string' || !/^[a-z0-9]{1,32}_[a-f0-9]{6}$/.test(suffix)) throw new Error('INVALID_RESOURCE_SUFFIX');
    const { ledgerOwnerRole, adminModelsOwnerRole, adminProvidersOwnerRole, adminPricingOwnerRole } = require('../lib/server/db/migrate');
    const database = `pt_acceptance_${suffix}`;
    return {
        database,
        migrationRole: `pt_migrate_${suffix}`,
        runtimeRole: `pt_runtime_${suffix}`,
        ledgerOwnerRole: ledgerOwnerRole(database),
        adminModelsOwnerRole: adminModelsOwnerRole(database),
        adminProvidersOwnerRole: adminProvidersOwnerRole(database),
        adminPricingOwnerRole: adminPricingOwnerRole(database),
    };
}

function roleUrl(template, role, password, database) {
    const url = new URL(template);
    url.username = role;
    url.password = password;
    url.pathname = `/${database}`;
    return url.href;
}

async function readIdentity(client, connectionString) {
    const target = parseDatabaseTarget(connectionString);
    const { rows: [identity] } = await client.query(`SELECT current_database() AS database, current_user AS username,
        session_user AS session_username, pg_catalog.host(pg_catalog.inet_server_addr()) AS address,
        pg_catalog.inet_server_port() AS port`);
    if (identity?.database !== target.database || identity.username !== target.username || identity.session_username !== target.username
        || identity.address !== target.host || identity.port !== target.port) {
        throw new Error('DATABASE_IDENTITY_MISMATCH');
    }
}

async function withClient(Client, connectionString, run) {
    const client = new Client({ ...connectionOptions, connectionString, statement_timeout: 60000, lock_timeout: 5000 });
    let connectionError;
    client.on('error', (error) => { connectionError = error; });
    try {
        await client.connect();
        await readIdentity(client, connectionString);
        const result = await run(client);
        if (connectionError) throw connectionError;
        return result;
    } finally {
        await client.end();
    }
}

function createReport(profile) {
    return {
        scope: profile.scope,
        startedAt: new Date().toISOString(),
        endpoint,
        routes: [...profile.routes],
        status: 'blocked',
        proposed: null,
        created: [],
        retention: { policy: 'keep-created-database-and-roles', credentialsStored: false },
        evidence: {
            postgres: { status: 'skipped' },
            http: { status: 'skipped' },
            faultInjection: { status: 'skipped' },
            ...(profile === analyticsProfile ? { performance: { status: 'skipped' } } : {}),
            browser: { ...profile.browser },
        },
        skipped: ['Next.js application', 'browser replay', 'TOTP login flow', 'Worker', 'admin bootstrap', 'resource deletion', 'charged submission', 'external Provider'],
        checks: [],
    };
}

function openReport(report, suffix) {
    const directory = path.join(__dirname, '..', '.workbuddy');
    fs.mkdirSync(directory, { recursive: true });
    const log = path.join(directory, `database-acceptance-${report.scope.replace(/-local$/, '')}-${suffix}.json`);
    const data = () => `${JSON.stringify(report, null, 2)}\n`;
    fs.writeFileSync(log, data(), { flag: 'wx', mode: 0o600 });
    return { log, save: () => fs.writeFileSync(log, data(), { mode: 0o600 }) };
}

async function runProfile({ args = [], environment = {} } = {}, dependencies = {}, profile) {
    const report = createReport(profile);
    const fixtureLevels = [...new Set(profile.checks.values())];
    const result = (exitCode, code) => {
        if (code) report.code = code;
        return { exitCode, report };
    };
    const apply = args.length === 1 && args[0] === '--apply';
    if (args.length && !apply && !(args.length === 1 && args[0] === '--dry-run')) return result(2, 'INVALID_ARGUMENTS');
    report.mode = apply ? 'apply' : 'dry-run';
    if (!apply) {
        report.proposed = createPlan(dependencies.suffix);
        report.status = 'dry-run';
        return result(0);
    }

    const rawAdminUrl = Object.hasOwn(environment, adminVariable) ? environment[adminVariable] : undefined;
    if (rawAdminUrl === undefined || (typeof rawAdminUrl === 'string' && !rawAdminUrl.trim())) {
        return result(2, 'LOCAL_DATABASE_ADMIN_URL_REQUIRED');
    }
    let adminUrl;
    try {
        adminUrl = validateAdminUrl(rawAdminUrl);
    } catch {
        return result(2, 'LOCAL_DATABASE_ADMIN_URL_INVALID');
    }
    // pg 会从进程环境补齐这两项启动参数，迁移器也会使用相同的 pg 默认行为。
    if (environment.PGOPTIONS || environment.PGREPLICATION || process.env.PGOPTIONS || process.env.PGREPLICATION) {
        return result(2, 'UNSUPPORTED_PG_STARTUP_OPTIONS');
    }

    let stage = 'plan';
    let log;
    let save;
    let exitCode = 1;
    try {
        const names = report.proposed = createPlan(dependencies.suffix);
        const { database, migrationRole, runtimeRole, ledgerOwnerRole, adminModelsOwnerRole, adminProvidersOwnerRole, adminPricingOwnerRole } = names;
        const { username: adminRole } = parseDatabaseTarget(adminUrl);
        const roles = [migrationRole, runtimeRole, ledgerOwnerRole, adminModelsOwnerRole, adminProvidersOwnerRole, adminPricingOwnerRole];
        const loginRoles = [migrationRole, runtimeRole].map(role => ({ role, password: randomBytes(32).toString('hex') }));
        const [migrationDatabaseUrl, databaseUrl] = loginRoles.map(({ role, password }) => roleUrl(adminUrl, role, password, database));
        assertIsolatedTestTarget({ testDatabaseUrl: databaseUrl, testMigrationDatabaseUrl: migrationDatabaseUrl, databaseUrl: adminUrl });
        if (roles.includes(adminRole)) return result(2, 'LOCAL_DATABASE_ADMIN_URL_INVALID');

        stage = 'fixture-load';
        const fixture = dependencies.loadFixture ? await dependencies.loadFixture() : await profile.loadFixture();
        const checkFixture = typeof fixture === 'function' ? fixture : fixture?.checkAdminReadonlyHttp;
        if (typeof checkFixture !== 'function') throw new Error('INVALID_FIXTURE_EXPORT');

        stage = 'report-open';
        report.status = 'running';
        ({ log, save } = (dependencies.openReport || openReport)(report, database.slice('pt_acceptance_'.length)));
        const { Client, Pool } = dependencies.pg || require('pg');
        const migrations = dependencies.migrations || require('../lib/server/db/migrate');
        const permissions = dependencies.permissions || require('../lib/server/db/runtimePermissions');

        stage = 'admin-preflight';
        await withClient(Client, adminUrl, async (admin) => {
            const { rows: [capability] } = await admin.query(`SELECT rolsuper,
                current_setting('server_version_num')::int AS version FROM pg_catalog.pg_roles WHERE rolname = current_user`);
            // PG16 起，CREATEROLE 非超级用户创建角色时自动成为其成员，违反专用 owner 的无成员约束。
            if (capability?.rolsuper !== true || !(capability.version >= 160000)) {
                report.code = 'ADMIN_REQUIRES_PG16_SUPERUSER';
                throw new Error(report.code);
            }
            stage = 'check-resource-names';
            const { rows: [conflicts] } = await admin.query(`SELECT
                EXISTS (SELECT 1 FROM pg_catalog.pg_database WHERE datname = $1) AS database_taken,
                EXISTS (SELECT 1 FROM pg_catalog.pg_roles WHERE rolname = ANY($2::text[])) AS role_taken`, [database, roles]);
            if (conflicts?.database_taken !== false || conflicts.role_taken !== false) {
                report.code = 'RESOURCE_NAME_COLLISION';
                throw new Error(report.code);
            }

            stage = 'create-roles';
            await admin.query('BEGIN');
            try {
                for (const { role, password } of loginRoles) {
                    await admin.query(`CREATE ROLE ${quote(role)} LOGIN NOINHERIT NOSUPERUSER NOCREATEDB NOCREATEROLE NOREPLICATION NOBYPASSRLS PASSWORD '${password}'`);
                }
                await migrations.prepareLedgerOwner(admin, database);
                await migrations.prepareAdminModelsOwner(admin, database);
                await migrations.prepareAdminProvidersOwner(admin, database);
                await migrations.prepareAdminPricingOwner(admin, database);
                await admin.query('COMMIT');
            } catch (error) {
                await admin.query('ROLLBACK').catch(() => {});
                throw error;
            }
            report.created.push(...roles.map(role => ({ role })));
            save();

            stage = 'create-database';
            await admin.query(`CREATE DATABASE ${quote(database)} OWNER ${quote(migrationRole)} TEMPLATE template0 ALLOW_CONNECTIONS false`);
            report.created.push({ database });
            save();
            await admin.query(`REVOKE ALL ON DATABASE ${quote(database)} FROM PUBLIC`);
            await admin.query(`ALTER DATABASE ${quote(database)} ALLOW_CONNECTIONS true`);
        });

        stage = 'lock-down-schema';
        await withClient(Client, migrationDatabaseUrl, client => client.query('REVOKE CREATE, USAGE ON SCHEMA public FROM PUBLIC'));
        stage = 'migrate';
        await migrations.migrateDatabase({ migrationDatabaseUrl, databaseUrl, localDatabaseAdminUrl: adminUrl });
        report.checks.push({ level: 'postgres', name: 'apply-current-migration-journal', status: 'passed' });

        stage = 'grant-web-baseline';
        await withClient(Client, migrationDatabaseUrl, async (client) => {
            await client.query(`GRANT CONNECT ON DATABASE ${quote(database)} TO ${quote(runtimeRole)}`);
            await client.query(`GRANT USAGE ON SCHEMA public TO ${quote(runtimeRole)}`);
            await permissions.grantWebRuntimePermissions(client, runtimeRole);
        });
        report.checks.push({ level: 'postgres', name: 'grant-web-baseline', status: 'passed' });
        const withProjectionAdmin = profile.projectionGrants ? run => {
            const target = new URL(adminUrl);
            target.pathname = `/${database}`;
            return withClient(Client, target.href, run);
        } : undefined;
        if (withProjectionAdmin) {
            stage = profile.grantStage;
            await withProjectionAdmin(async admin => {
                for (const grant of profile.projectionGrants) {
                    if (grant === 'grantAdminModelTogglePermission') await permissions[grant](admin, runtimeRole, require('../lib/server/db/migrate').adminModelsOwnerRole(database), migrationRole);
                    else await permissions[grant](admin, runtimeRole);
                }
            });
        }
        save();

        stage = 'verify-web-identity';
        const webPool = new Pool({ ...connectionOptions, application_name: `painttrack-${profile.scope}-acceptance`,
            connectionString: databaseUrl, max: profile.poolSize, statement_timeout: 15000 });
        let poolError;
        webPool.on('error', (error) => { poolError = error; });
        try {
            await readIdentity(webPool, databaseUrl);
            stage = 'run-fixture';
            const recorded = new Map();
            let fixtureContractFailed = false;
            try {
                await withClient(Client, migrationDatabaseUrl, ownerClient => checkFixture(ownerClient, webPool,
                    { database, runtimeRole }, (name, status, metrics) => {
                        const level = profile.checks.get(name);
                        if (!level || recorded.has(name)) {
                            fixtureContractFailed = true;
                            return;
                        }
                        const metricsValid = level !== 'performance' || analyticsMetrics(report, metrics);
                        const check = { level, name, status: fixtureStatuses.has(status) && (status !== 'passed' || metricsValid) ? status : 'failed' };
                        recorded.set(name, check);
                        report.checks.push(check);
                    }, withProjectionAdmin));
            } finally {
                for (const level of fixtureLevels) {
                    const statuses = [...profile.checks].filter(([, category]) => category === level)
                        .map(([name]) => recorded.get(name)?.status);
                    if (statuses.includes('failed')) report.evidence[level].status = 'failed';
                    else if (statuses.includes('blocked')) report.evidence[level].status = 'blocked';
                    else if (statuses.every(status => status === 'passed')) report.evidence[level].status = 'passed';
                }
            }
            if (poolError) throw poolError;
            if (fixtureContractFailed || !fixtureLevels.every(level => report.evidence[level].status === 'passed')) {
                report.code = 'FIXTURE_EVIDENCE_INCOMPLETE';
                throw new Error(report.code);
            }
            stage = 'close-web-pool';
        } finally {
            await webPool.end();
        }
        report.status = 'passed';
        exitCode = 0;
    } catch (error) {
        report.status = ['plan', 'fixture-load', 'report-open', 'admin-preflight', 'check-resource-names'].includes(stage) ? 'blocked' : 'failed';
        report.code ||= 'ACCEPTANCE_STAGE_FAILED';
        report.stage = stage;
        if (profile === analyticsProfile && stage === 'run-fixture') {
            const { DatabaseError } = require('pg');
            const databaseError = [error, error?.cause].find(candidate => candidate instanceof DatabaseError);
            if (typeof databaseError?.code === 'string' && /^[0-9A-Z]{5}$/.test(databaseError.code)) {
                report.fixtureSqlState = databaseError.code;
            }
            const { status, code } = error?.fixtureHttp || {};
            if (Number.isInteger(status) && status >= 100 && status <= 599) {
                const allowed = new Map([
                    [400, ['INVALID_ADMIN_ANALYTICS_QUERY']], [401, ['UNAUTHENTICATED']],
                    [403, ['ORIGIN_REJECTED', 'FORBIDDEN', 'MFA_REQUIRED']],
                    [405, ['METHOD_NOT_ALLOWED']], [503, ['ADMIN_ANALYTICS_UNAVAILABLE']],
                ]);
                report.fixtureHttp = { status, ...(allowed.get(status)?.includes(code) ? { code } : {}) };
            }
        }
        if (stage === 'run-fixture' && typeof error?.stack === 'string') {
            const lines = error.stack.split('\n').slice(1)
                .map(frame => /^\s+at .*[/\\]tests[/\\]fixtures[/\\]([a-z-]+\.cjs):(\d+):\d+\)?$/.exec(frame))
                .filter(frame => frame && profile.fixtureFiles.test(frame[1])).slice(0, 4);
            if (profile === analyticsProfile && lines.length) {
                report.fixtureFailureLocations = lines.map(frame => ({ file: frame[1], line: Number(frame[2]) }));
            }
            if (lines.length) {
                report.fixtureFailureLine = Number(lines[0][2]);
                report.fixtureFailureFrames = lines.map(frame => Number(frame[2]));
            }
        }
        if (!['plan', 'fixture-load', 'report-open', 'run-fixture', 'close-web-pool'].includes(stage)) {
            report.evidence.postgres.status = report.status;
        }
        exitCode = report.status === 'blocked' ? 2 : 1;
    }
    report.finishedAt = new Date().toISOString();
    try {
        save?.();
    } catch {
        report.status = 'failed';
        report.code = 'REPORT_WRITE_FAILED';
        exitCode = 1;
    }
    return { exitCode, report, log };
}

const runAcceptance = (options, dependencies) => runProfile(options, dependencies, readonlyProfile);
const runAnalyticsAcceptance = (options, dependencies) => runProfile(options, dependencies, analyticsProfile);

if (require.main === module) {
    runAcceptance({ args: process.argv.slice(2), environment: process.env }).then(({ exitCode, report, log }) => {
        process.exitCode = exitCode;
        console.log(JSON.stringify({ ...report, log }, null, 2));
    }).catch(() => {
        process.exitCode = 1;
        console.log(JSON.stringify({ scope: 'admin-readonly-local', status: 'failed', code: 'ACCEPTANCE_FAILED' }));
    });
}

const runProvidersAcceptance = (options, dependencies) => runProfile(options, dependencies, providersProfile);

const runPricingAcceptance = (options, dependencies) => runProfile(options, dependencies, pricingProfile);

module.exports = { createPlan, runAcceptance, runAnalyticsAcceptance, runProvidersAcceptance, runPricingAcceptance, validateAdminUrl };
