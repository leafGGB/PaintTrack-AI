'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const { createRequire } = require('node:module');
const { parseTargets, parseOwnerTargets, runCleanup, runOwnerCleanup } = require('../scripts/cleanup-acceptance-databases.js');
const { adminModelsOwnerRole, adminPricingOwnerRole, adminProvidersOwnerRole, adminTaskActionsOwnerRole, ledgerOwnerRole, workflowOwnerRole } = require('../lib/server/db/migrate');

const suffix = 'mweb19lu_3c31d4';
const database = `pt_acceptance_${suffix}`;

test('只接受本脚本新建的隔离库名，后缀角色与六个 owner 角色都由库名推导', () => {
    assert.deepEqual(parseTargets([database]), [{
        database,
        roles: [
            `pt_bootstrap_${suffix}`, `pt_worker_${suffix}`, `pt_runtime_${suffix}`, `pt_migrate_${suffix}`, `pt_cleanup_${suffix}`,
            ledgerOwnerRole(database), adminModelsOwnerRole(database), adminProvidersOwnerRole(database), adminPricingOwnerRole(database),
            adminTaskActionsOwnerRole(database), workflowOwnerRole(database),
        ],
    }]);
    assert.equal(parseTargets([database, database]).length, 1, '重复参数只清理一次');
    for (const rejected of [
        'painttrack_dev', 'painttrack_test', 'painttrack_production', 'postgres', 'template0',
        'pt_acceptance_', 'pt_acceptance_short', `pt_acceptance_${suffix}x`, 'pt_local_runtime_abcdef012345',
        `pt_acceptance_${suffix}"; DROP DATABASE postgres; --`, '', null, undefined, 42,
    ]) assert.throws(() => parseTargets([rejected]), /只接受|至少需要/, `应拒绝 ${String(rejected)}`);
    assert.throws(() => parseTargets([]), /至少需要/);
});

test('验收报告显式登记 workflow owner 的派生角色与创建状态', () => {
    const source = fs.readFileSync(path.resolve(__dirname, '../scripts/accept-database-local.js'), 'utf8');
    assert.match(source, /workflowOwnerRole:\s*workflowOwnerRole\(database\)/);
    assert.match(source, /await prepareWorkflowOwner\(client, names\.database\)/);
    assert.match(source, /report\.created\.push\(\{ role: names\.workflowOwnerRole \}\)/);
});

test('孤儿 owner 角色只接受 16 位小写十六进制哈希，且与 lib 的命名规则一致', () => {
    const hash = ledgerOwnerRole(database).slice('pt_ledger_owner_'.length);
    assert.equal(hash.length, 16);
    assert.deepEqual(parseOwnerTargets([hash]), [{
        hash,
        roles: [ledgerOwnerRole(database), adminModelsOwnerRole(database), adminProvidersOwnerRole(database), adminPricingOwnerRole(database), adminTaskActionsOwnerRole(database), workflowOwnerRole(database)],
    }]);
    assert.equal(parseOwnerTargets([hash, hash]).length, 1, '重复参数只清理一次');
    for (const rejected of [
        '', ' ', 'ABCDEF0123456789', 'abcdef012345678', 'abcdef01234567890', 'abcdef012345678g_',
        'pt_ledger_owner_abcdef0123456789', `abcdef0123456789"`, null, undefined, 42,
    ]) assert.throws(() => parseOwnerTargets([rejected]), /只接受/, `应拒绝 ${String(rejected)}`);
});

test('有活动连接时跳过该库且不删除任何角色', async () => {
    const statements = [];
    const client = { async query(sql, values) {
        statements.push({ sql, values });
        if (/pg_stat_activity/.test(sql)) return { rows: [{ count: 2 }] };
        throw new Error(`不应执行：${sql}`);
    } };
    const [entry] = await runCleanup({ client, targets: parseTargets([database]) });
    assert.equal(entry.database_status, 'skipped_active_connections:2');
    assert.deepEqual(entry.roles, {});
    assert.equal(statements.length, 1);
});

test('库不存在时只探测角色，不执行 DROP DATABASE', async () => {
    const statements = [];
    const client = { async query(sql, values) {
        statements.push({ sql, values });
        if (/pg_stat_activity/.test(sql)) return { rows: [{ count: 0 }] };
        if (/pg_database/.test(sql)) return { rowCount: 0 };
        if (/pg_roles/.test(sql)) return { rowCount: 0 };
        throw new Error(`不应执行：${sql}`);
    } };
    const [entry] = await runCleanup({ client, targets: parseTargets([database]) });
    assert.equal(entry.database_status, 'absent');
    assert.deepEqual(Object.values(entry.roles), Array(11).fill('absent'));
    assert.equal(statements.filter(item => /^DROP/.test(item.sql)).length, 0);
});

test('存在时先删库再按 bootstrap/worker/runtime/migrate/cleanup/owner 顺序删角色，标识符全部加引号', async () => {
    const statements = [];
    const client = { async query(sql, values) {
        statements.push({ sql, values });
        if (/pg_stat_activity/.test(sql)) return { rows: [{ count: 0 }] };
        if (/pg_database/.test(sql)) return { rowCount: 1 };
        if (/pg_roles/.test(sql)) return { rowCount: 1 };
        return { rowCount: 1 };
    } };
    const [entry] = await runCleanup({ client, targets: parseTargets([database]) });
    assert.equal(entry.database_status, 'dropped');
    const drops = statements.filter(item => /^DROP/.test(item.sql)).map(item => item.sql);
    assert.deepEqual(drops, [
        `DROP DATABASE IF EXISTS "${database}"`,
        `DROP ROLE IF EXISTS "pt_bootstrap_${suffix}"`,
        `DROP ROLE IF EXISTS "pt_worker_${suffix}"`,
        `DROP ROLE IF EXISTS "pt_runtime_${suffix}"`,
        `DROP ROLE IF EXISTS "pt_migrate_${suffix}"`,
        `DROP ROLE IF EXISTS "pt_cleanup_${suffix}"`,
        `DROP ROLE IF EXISTS "${ledgerOwnerRole(database)}"`,
        `DROP ROLE IF EXISTS "${adminModelsOwnerRole(database)}"`,
        `DROP ROLE IF EXISTS "${adminProvidersOwnerRole(database)}"`,
        `DROP ROLE IF EXISTS "${adminPricingOwnerRole(database)}"`,
        `DROP ROLE IF EXISTS "${adminTaskActionsOwnerRole(database)}"`,
        `DROP ROLE IF EXISTS "${workflowOwnerRole(database)}"`,
    ]);
    // 必须先 DROP DATABASE 再 DROP ROLE（owner 角色拥有库内对象），
    // 且全程不得包裹事务（PostgreSQL 不允许事务内 DROP DATABASE）。
    assert.ok(
        statements.findIndex(item => /^DROP DATABASE/.test(item.sql)) < statements.findIndex(item => /^DROP ROLE/.test(item.sql)),
        'DROP DATABASE 必须早于 DROP ROLE',
    );
    assert.equal(statements.filter(item => /^(BEGIN|COMMIT|ROLLBACK)/.test(item.sql)).length, 0);
});

test('角色仍有依赖对象时记录为受阻而不伪装成功', async () => {
    const client = { async query(sql) {
        if (/pg_stat_activity/.test(sql)) return { rows: [{ count: 0 }] };
        if (/pg_database/.test(sql)) return { rowCount: 1 };
        if (/pg_roles/.test(sql)) return { rowCount: 1 };
        if (/DROP ROLE/.test(sql)) { const error = new Error('dependent objects'); error.code = '2BP01'; throw error; }
        return { rowCount: 1 };
    } };
    const [entry] = await runCleanup({ client, targets: parseTargets([database]) });
    assert.deepEqual(Object.values(entry.roles), Array(11).fill('blocked_dependent_objects'));
});

function ownerClient({ liveDatabases = [], present = {}, owns = {}, memberships = {} }) {
    const statements = [];
    const client = { async query(sql, values) {
        statements.push({ sql, values });
        if (sql === 'SELECT datname FROM pg_database') return { rows: liveDatabases.map(datname => ({ datname })) };
        if (/pg_shdepend/.test(sql)) return { rows: [{ owns: owns[values[0]] || 0, memberships: memberships[values[0]] || 0 }] };
        if (/FROM pg_roles WHERE rolname=\$1/.test(sql)) return { rowCount: present[values[0]] ? 1 : 0 };
        if (/DROP ROLE/.test(sql)) return { rowCount: 1 };
        throw new Error(`不应执行：${sql}`);
    } };
    return { client, statements };
}

test('孤儿 owner 角色：只删除存在且无依赖的角色，兼容旧库缺少 Provider / 定价 / 任务核查 owner', async () => {
    const hash = ledgerOwnerRole(database).slice('pt_ledger_owner_'.length);
    const owners = [ledgerOwnerRole(database), adminModelsOwnerRole(database), adminProvidersOwnerRole(database),
        adminPricingOwnerRole(database), adminTaskActionsOwnerRole(database), workflowOwnerRole(database)];
    for (const count of [2, 3, 4, 5, 6]) {
        const present = Object.fromEntries(owners.map((role, index) => [role, index < count]));
        const { client, statements } = ownerClient({ present });
        const [entry] = await runOwnerCleanup({ client, targets: parseOwnerTargets([hash]) });
        assert.equal(entry.status, 'cleaned');
        assert.deepEqual(entry.roles, Object.fromEntries(owners.map(role => [role, present[role] ? 'dropped' : 'absent'])));
        assert.deepEqual(statements.filter(item => /^DROP ROLE/.test(item.sql)).map(item => item.sql),
            owners.slice(0, count).map(role => `DROP ROLE IF EXISTS "${role}"`));
    }
});

test('孤儿 owner 角色：哈希仍属于现存库时整体跳过，一个 DROP 都不发', async () => {
    const hash = ledgerOwnerRole(database).slice('pt_ledger_owner_'.length);
    const { client, statements } = ownerClient({
        liveDatabases: [database],
        present: { [ledgerOwnerRole(database)]: true, [adminModelsOwnerRole(database)]: true },
    });
    const entries = await runOwnerCleanup({ client, targets: parseOwnerTargets([hash]) });
    assert.equal(entries[0].status, 'kept_in_use_by_live_database');
    assert.deepEqual(entries[0].roles, {});
    assert.equal(statements.filter(item => /^DROP/.test(item.sql)).length, 0);
});

test('孤儿 owner 角色：非验收活库也受保护', async () => {
    for (const name of ['pt_local_auth_ci_1099b921c9b1', 'painttrack_dev']) {
        const hash = ledgerOwnerRole(name).slice('pt_ledger_owner_'.length);
        const { client, statements } = ownerClient({ liveDatabases: [name] });
        const [entry] = await runOwnerCleanup({ client, targets: parseOwnerTargets([hash]) });
        assert.equal(entry.status, 'kept_in_use_by_live_database');
        assert.equal(statements.length, 1);
    }
});

test('孤儿 owner 角色：仍拥有对象或存在成员关系时保留并标注 partial', async () => {
    const hash = ledgerOwnerRole(database).slice('pt_ledger_owner_'.length);
    const ledger = ledgerOwnerRole(database);
    const models = adminModelsOwnerRole(database);
    const providers = adminProvidersOwnerRole(database);
    const pricing = adminPricingOwnerRole(database);
    const taskActions = adminTaskActionsOwnerRole(database);
    const workflow = workflowOwnerRole(database);
    const { client, statements } = ownerClient({
        present: { [ledger]: true, [models]: true, [providers]: true, [pricing]: true, [taskActions]: true, [workflow]: true },
        owns: { [ledger]: 19, [pricing]: 2, [taskActions]: 1, [workflow]: 3 },
        memberships: { [models]: 1, [providers]: 1 },
    });
    const [entry] = await runOwnerCleanup({ client, targets: parseOwnerTargets([hash]) });
    assert.equal(entry.status, 'partial');
    assert.deepEqual(entry.roles, {
        [ledger]: 'kept_dependencies', [models]: 'kept_dependencies',
        [providers]: 'kept_dependencies', [pricing]: 'kept_dependencies',
        [taskActions]: 'kept_dependencies', [workflow]: 'kept_dependencies',
    });
    assert.equal(statements.filter(item => /^DROP/.test(item.sql)).length, 0);
});

test('缺少管理员变量时在连接前退出且不读取.env', async () => {
    const script = path.resolve(__dirname, '../scripts/cleanup-acceptance-databases.js');
    const code = fs.readFileSync(script, 'utf8');
    const localRequire = createRequire(script);
    const output = [];
    const sandboxModule = { exports: {} };
    const sandboxRequire = (name) => {
        if (name === 'pg') return { Client: class { constructor() { assert.fail('未提供管理员变量不得连接DB'); } } };
        return localRequire(name);
    };
    sandboxRequire.main = sandboxModule;
    const sandboxProcess = {
        env: new Proxy({}, { get(_object, key) {
            assert.equal(key, 'LOCAL_DATABASE_ADMIN_URL', '缺少管理员变量时只检查其存在性');
            return undefined;
        } }),
        argv: ['node', script, '--database', database],
        loadEnvFile() { assert.fail('禁止加载.env'); },
    };
    vm.runInNewContext(code, {
        require: sandboxRequire, module: sandboxModule, __dirname: path.dirname(script),
        process: sandboxProcess, URL, console: { log() { assert.fail('不应输出成功结果'); }, error(text) { output.push(text); } },
    }, { filename: script });
    await new Promise((resolve) => setImmediate(resolve));
    assert.equal(sandboxProcess.exitCode, 2);
    assert.match(output[0], /缺少 LOCAL_DATABASE_ADMIN_URL/);
    assert.doesNotMatch(code, /loadEnvFile|\.env['"]/);
});
