'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const {
    createAdminSettingsRead, CONTRACT_VERSION, PROJECTIONS, DIRECT_READS, GRANT_OBJECTS, buildGrantMatrix,
} = require('../lib/server/adminSettingsRead');

const actor = {
    id: 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa', role: 'admin', authLevel: 'mfa',
    mfaVerifiedAt: '2026-12-01T01:10:00.000Z', stepUpVerifiedAt: null,
};

const RUNTIME = 'pt_local_runtime_000000000000';
const WORKER = 'pt_local_worker_000000000000';
const MIGRATE = 'pt_local_migrate_000000000000';

function checkRow(overrides = {}) {
    const row = { role_name: RUNTIME, database_name: 'pt_local_auth_000000000000', server_version: '16.3' };
    for (const entry of PROJECTIONS) row[entry.key] = true;
    for (const entry of DIRECT_READS) row[entry.key] = entry.expected === 'granted';
    for (const entry of GRANT_OBJECTS) row[`obj_${entry.key}`] = true;
    return { ...row, ...overrides };
}

// ACL 行：真实库的形状（kind/name/grantee/privilege），默认取开发库实测的最小集。
function acl(kind, name, grantee, privilege) {
    return { kind, name, grantee, privilege };
}

function defaultAcl() {
    return [
        acl('table', 'generation_tasks', RUNTIME, 'SELECT'),
        acl('table', 'users', RUNTIME, 'SELECT'),
        acl('table', 'auth_sessions', RUNTIME, 'SELECT'),
        acl('table', 'auth_sessions', RUNTIME, 'INSERT'),
        acl('function', 'admin_audit_events_read', RUNTIME, 'EXECUTE'),
        acl('function', 'admin_provider_calls_read', RUNTIME, 'EXECUTE'),
        acl('table', 'provider_calls', WORKER, 'SELECT'),
        acl('table', 'provider_calls', WORKER, 'INSERT'),
        acl('table', 'credit_ledger_events', MIGRATE, 'UPDATE'),
        acl('table', 'credit_ledger_events', MIGRATE, 'SELECT'),
    ];
}

function reader({ rows, aclRows, options } = {}) {
    const database = {
        transaction: async (run, settings) => {
            if (options) Object.assign(options, { settings });
            // 顺序固定：SET LOCAL → 自检查询 → ACL 矩阵查询。
            const queue = [{ rows: [] }, { rows: rows ?? [checkRow()] }, { rows: aclRows ?? defaultAcl() }];
            let calls = 0;
            return run({ execute: async () => queue[calls++] ?? { rows: [] } });
        },
    };
    return createAdminSettingsRead({ database, environment: { NODE_ENV: 'development' } });
}

test('自检结果按「投影 / 基础直读 / 应拒绝」三组投影，且每项都标注是否与预期一致', async () => {
    const result = await reader().read({ actor });
    assert.equal(result.ok, true);
    assert.equal(result.meta.contractVersion, CONTRACT_VERSION);
    assert.equal(result.meta.writesAvailable, false);
    assert.equal(result.meta.capabilities.settingsRead, true);
    assert.equal(result.meta.capabilities.environmentValuesRead, false);
    assert.equal(result.meta.capabilities.settingsWrite, false);

    const checks = result.data.runtime.checks;
    assert.equal(checks.length, PROJECTIONS.length + DIRECT_READS.length);
    assert.equal(checks.filter(check => check.kind === 'projection').length, PROJECTIONS.length);
    // 全部符合预期时不应有任何漂移项。
    assert.equal(checks.every(check => check.matchesExpectation), true);
    assert.equal(result.data.runtime.roleName, 'pt_local_runtime_000000000000');
    assert.equal(result.data.runtime.serverVersion, '16.3');
});

test('敏感表被意外授予时标记为不符合预期，而不是让整包失败', async () => {
    const result = await reader({ rows: [checkRow({ providerCalls: true, migrationLedger: true })] }).read({ actor });
    const drift = result.data.runtime.checks.filter(check => !check.matchesExpectation);
    assert.deepEqual(drift.map(check => check.key).sort(), ['direct.migrationLedger', 'direct.providerCalls']);
    assert.equal(drift.every(check => check.granted === true && check.expected === 'denied'), true);
});

test('投影函数缺失（迁移未落库）时 present=false 且不算通过', async () => {
    const result = await reader({ rows: [checkRow({ audit: null })] }).read({ actor });
    const audit = result.data.runtime.checks.find(check => check.key === 'projection.audit');
    assert.equal(audit.present, false);
    assert.equal(audit.granted, false);
    assert.equal(audit.matchesExpectation, false);
});

test('开关只输出布尔，白名单外的环境变量（含密钥）完全不出现在响应里', async () => {
    const environment = {
        NODE_ENV: 'development',
        PAINTTRACK_CHARGED_SUBMISSION: '1',
        PAINTTRACK_LOCAL_MAILBOX: '0',
        PAINTTRACK_WORKER_DATABASE_URL: 'postgresql://worker:hunter2@127.0.0.1:5433/db',
        PAINTTRACK_LOCAL_MAILBOX_SECRET: 'f'.repeat(64),
        DATABASE_URL: 'postgresql://runtime:hunter2@127.0.0.1:5433/db',
    };
    const database = {
        transaction: async run => {
            const queue = [{ rows: [] }, { rows: [checkRow()] }, { rows: defaultAcl() }];
            let calls = 0;
            return run({ execute: async () => queue[calls++] ?? { rows: [] } });
        },
    };
    const result = await createAdminSettingsRead({ database, environment }).read({ actor });
    assert.equal(result.data.switches.find(item => item.key === 'PAINTTRACK_CHARGED_SUBMISSION').enabled, true);
    assert.equal(result.data.switches.find(item => item.key === 'PAINTTRACK_LOCAL_MAILBOX').enabled, false);
    assert.equal(result.data.configurations.find(item => item.key === 'workerDatabase').configured, true);
    const serialized = JSON.stringify(result);
    assert.equal(serialized.includes('hunter2'), false);
    assert.equal(serialized.includes('f'.repeat(64)), false);
});

test('非管理员 actor 与非法角色名均拒绝', async () => {
    await assert.rejects(() => reader().read({ actor: { ...actor, role: 'user' } }), error => error.code === 'ADMIN_SETTINGS_ACTOR_INVALID');
    await assert.rejects(() => reader().read({}), error => error.code === 'ADMIN_SETTINGS_ACTOR_INVALID');
    await assert.rejects(() => reader({ rows: [checkRow({ role_name: 'bad role!' })] }).read({ actor }),
        error => error.code === 'ADMIN_SETTINGS_INVALID_DATA');
    await assert.rejects(() => reader({ rows: [] }).read({ actor }), error => error.code === 'ADMIN_SETTINGS_INVALID_DATA');
});

test('会话门禁事实固定为 stepUpEnforced=false，且只读事务带超时', async () => {
    const options = {};
    const service = reader({ options });
    const result = await service.read({ actor });
    assert.equal(result.data.session.stepUpEnforced, false);
    assert.equal(result.data.session.authLevel, 'mfa');
    assert.equal(result.data.session.mfaVerifiedAt, '2026-12-01T01:10:00.000Z');
    assert.equal(result.data.session.stepUpVerifiedAt, null);
    assert.equal(options.settings?.isolationLevel, 'repeatable read');
    assert.equal(options.settings?.accessMode, 'read only');
});

test('角色权限矩阵按家族聚合，权限按固定顺序输出（不受 ACL 返回顺序影响）', async () => {
    const result = await reader().read({ actor });
    const { roles } = result.data;
    assert.equal(roles.objects.length, GRANT_OBJECTS.length);
    assert.equal(roles.objects.every(object => object.present), true);

    const order = roles.roles.map(role => role.family);
    assert.deepEqual(order, ['runtime', 'worker', 'migrate'], '家族顺序固定：运行身份 → Worker → 迁移');
    const runtime = roles.roles.find(role => role.family === 'runtime');
    const sessions = runtime.grants.find(grant => grant.key === 'authSessions');
    assert.deepEqual(sessions.privileges, ['SELECT', 'INSERT'], 'SELECT 必须排在 INSERT 之前');
    assert.equal(roles.flags.length, 0, '默认矩阵不应有任何漂移');
    assert.deepEqual(roles.scope, { objectCount: GRANT_OBJECTS.length, roleCount: 3, checkedBy: 'acl' });
});

test('PUBLIC 持有任何权限即红灯，且消息点名对象与权限', async () => {
    const rows = [...defaultAcl(), acl('function', 'admin_provider_calls_read', 'PUBLIC', 'EXECUTE')];
    const result = await reader({ aclRows: rows }).read({ actor });
    const flag = result.data.roles.flags.find(item => item.code === 'PUBLIC_GRANT');
    assert.equal(flag.severity, 'danger');
    assert.match(flag.message, /上游调用明细投影\(EXECUTE\)/);
    assert.equal(result.data.roles.roles[0].family, 'public', 'PUBLIC 排在最前');
});

test('运行身份直读投影专属表即红灯；Worker 直读不算（它本来就该写 provider_calls）', async () => {
    const rows = [...defaultAcl(), acl('table', 'provider_calls', RUNTIME, 'SELECT')];
    const result = await reader({ aclRows: rows }).read({ actor });
    const flags = result.data.roles.flags.filter(item => item.code === 'RUNTIME_DIRECT_READ');
    assert.equal(flags.length, 1);
    assert.equal(flags[0].role, RUNTIME);
    assert.match(flags[0].message, /上游调用明细表/);

    const workerOnly = await reader().read({ actor });
    assert.equal(workerOnly.data.roles.flags.some(item => item.code === 'RUNTIME_DIRECT_READ'), false);
});

test('非属主角色对账本表写权限红灯，迁移/属主家族不报', async () => {
    const rows = [...defaultAcl(), acl('table', 'credit_ledger_events', WORKER, 'UPDATE')];
    const result = await reader({ aclRows: rows }).read({ actor });
    const flag = result.data.roles.flags.find(item => item.code === 'LEDGER_MUTATION');
    assert.equal(flag.role, WORKER);
    assert.match(flag.message, /UPDATE/);

    // 默认矩阵里 MIGRATE 对账本有 UPDATE，不得因此报红。
    const baseline = await reader().read({ actor });
    assert.equal(baseline.data.roles.flags.some(item => item.code === 'LEDGER_MUTATION'), false);
});

test('被检对象缺失（迁移未应用）只告警不报错，且 present=false', async () => {
    const result = await reader({ rows: [checkRow({ obj_projectionCalls: false })] }).read({ actor });
    const target = result.data.roles.objects.find(object => object.key === 'projectionCalls');
    assert.equal(target.present, false);
    const flag = result.data.roles.flags.find(item => item.code === 'MISSING_OBJECT');
    assert.equal(flag.severity, 'warn');
    assert.match(flag.message, /上游调用明细投影/);
});

test('ACL 行结构不合法、权限不在白名单、对象未登记一律拒绝（防 SQL 与常量脱节）', async () => {
    const cases = [
        [acl('table', 'generation_tasks', RUNTIME, 'SELECT'), { ...acl('table', 'generation_tasks', RUNTIME, 'SELECT'), kind: 'view' }],
        [acl('table', 'generation_tasks', RUNTIME, 'SELECT'), acl('table', 'generation_tasks', RUNTIME, 'MAINTAIN')],
        [acl('table', 'generation_tasks', RUNTIME, 'SELECT'), acl('table', 'ghost_table', RUNTIME, 'SELECT')],
        [acl('table', 'generation_tasks', RUNTIME, 'SELECT'), acl('table', 'generation_tasks', 'bad role!', 'SELECT')],
    ];
    for (const [, broken] of cases) {
        await assert.rejects(() => reader({ aclRows: [broken] }).read({ actor }),
            error => error.code === 'ADMIN_SETTINGS_INVALID_DATA');
    }
});

test('纯函数可直接判定：家族推导与矩阵构造不依赖数据库', () => {
    const row = checkRow();
    const matrix = buildGrantMatrix(row, defaultAcl());
    assert.equal(matrix.roles.find(role => role.family === 'worker').familyLabel, 'Worker');
    // 运行身份的写权限只做「如实陈列」，不升级成红灯：会话表本来就要由 Web 进程写。
    assert.deepEqual(matrix.runtimeWrites.map(item => [item.key, item.privileges]), [['authSessions', ['SELECT', 'INSERT']]]);
});

test('当前连接身份即使名字里没有 runtime，也按运行身份对待（生产角色命名不同不至于漏红灯）', async () => {
    const ACCOUNT = 'app_account';
    const rows = [acl('table', 'provider_calls', ACCOUNT, 'SELECT')];
    const result = await reader({ rows: [checkRow({ role_name: ACCOUNT })], aclRows: rows }).read({ actor });
    const role = result.data.roles.roles.find(item => item.name === ACCOUNT);
    assert.equal(role.family, 'runtime');
    const flag = result.data.roles.flags.find(item => item.code === 'RUNTIME_DIRECT_READ');
    assert.equal(flag.role, ACCOUNT);
});
