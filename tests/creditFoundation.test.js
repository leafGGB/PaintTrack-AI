const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const root = path.resolve(__dirname, '..');
const migrationPath = path.join(root, 'drizzle/0024_credit_ledger_foundation.sql');
const source = fs.readFileSync(migrationPath, 'utf8');
const statements = source.split('--> statement-breakpoint').map((statement) => statement.replace(/^\s*--[^\n]*(?:\n|$)/gm, '').trim()).filter(Boolean);
const { adminModelsOwnerRole, adminPricingOwnerRole, adminProvidersOwnerRole, adminTaskActionsOwnerRole, ledgerOwnerRole, workflowOwnerRole, workflowReadinessOwnerRole, migrateDatabase, prepareLedgerOwner, prepareWorkflowOwner, prepareWorkflowReadinessOwner } = require('../lib/server/db/migrate');
const functions = [...source.matchAll(/CREATE FUNCTION public\.(\w+)\([^]*?\$fn\$;/g)].map((match) => match[0]);

// 这里仅验证离线结构与授权棘轮；数据库行为由真实 PG fixture 验证，不能互相替代。
test('0024 保持 LF、连续journal编号和snapshot前驱，不改写历史快照', () => {
    assert.equal(fs.readFileSync(migrationPath).includes(13), false);
    const journal = require('../drizzle/meta/_journal.json');
    const entry = journal.entries.find(entry => entry.tag === '0024_credit_ledger_foundation');
    assert.equal(entry.idx, journal.entries[journal.entries.indexOf(entry) - 1].idx + 1);
    assert.equal(require('../drizzle/meta/0024_snapshot.json').prevId, require('../drizzle/meta/0023_snapshot.json').id);
    const identityIndex = statements.findIndex((sql) => sql.startsWith('CREATE UNIQUE INDEX "credit_ledger_events_identity_unique"'));
    const identityFk = statements.findIndex((sql) => sql.includes('ADD CONSTRAINT "credit_reservations_event_identity_fk"'));
    assert.ok(identityIndex >= 0 && identityIndex < identityFk, '复合外键依赖的唯一索引必须先创建');
});

test('内部函数全部固定安全路径、对象限定、PUBLIC撤权且专用owner无事件/余额写权限', () => {
    assert.deepEqual(functions.map((sql) => sql.match(/public\.(\w+)\(/)[1]).sort(), [
        'credit_assert_reservation_replay', 'credit_check_task_owner', 'credit_initialize_zero_account', 'credit_reject_mutation',
    ]);
    for (const sql of functions) {
        assert.match(sql, /SECURITY DEFINER SET search_path = pg_catalog, pg_temp/);
        assert.match(sql, /END;\s*\$fn\$;$/);
        assert.doesNotMatch(sql, /\bEXECUTE\b|\bFROM credit_|\bINTO credit_/);
    }
    const revoke = statements.find((sql) => sql.startsWith('REVOKE ALL ON FUNCTION'));
    for (const sql of functions) assert.ok(revoke.includes(sql.match(/public\.(\w+)\(/)[1]));
    assert.match(revoke, /FROM PUBLIC/);
    assert.match(source, /NOT rolcanlogin AND NOT rolsuper AND NOT rolcreatedb/);
    assert.match(source, /NOT rolcreaterole AND NOT rolreplication AND NOT rolbypassrls AND NOT rolinherit/);
    assert.doesNotMatch(source, /GRANT EXECUTE|GRANT (?:ALL|UPDATE|DELETE|TRUNCATE)|CREATE ROLE/);
    assert.match(source, /REVOKE CREATE ON SCHEMA public/);
    assert.match(source, /GRANT SELECT\(user_id\), INSERT\(user_id\) ON public.credit_accounts/);
    assert.doesNotMatch(source, /GRANT .*ON public.credit_ledger_events TO/);
});

test('没有创建reserve/通用加钱函数，重放核验缺记录明确拒绝且异额冲突', () => {
    const initialize = functions.find((sql) => sql.includes('credit_initialize_zero_account('));
    assert.match(initialize, /INSERT INTO public.credit_accounts \(user_id\) VALUES \(p_user_id\) ON CONFLICT \(user_id\) DO NOTHING/);
    assert.doesNotMatch(initialize, /available_tenths|reserved_tenths|UPDATE|credit_ledger_events/);
    const replay = functions.find((sql) => sql.includes('credit_assert_reservation_replay('));
    assert.doesNotMatch(replay, /INSERT|UPDATE|DELETE|p_owner|p_user/);
    assert.match(replay, /CREDIT_RESERVE_NOT_CONNECTED/);
    assert.match(replay, /existing.credit_tenths <> p_credit_tenths/);
    assert.match(replay, /ERRCODE = '23505', MESSAGE = 'CREDIT_REPLAY_AMOUNT_CONFLICT'/);
    assert.match(replay, /pg_catalog.trunc\(p_credit_tenths\)/);
    assert.equal((source.match(/BEFORE UPDATE OR DELETE OR TRUNCATE/g) || []).length, 2);
    assert.equal((source.match(/BEFORE INSERT ON public.credit_/g) || []).length, 2);
});

test('金额使用无预取整numeric加整数/上界CHECK，不接受小数被类型隐式舍入', () => {
    const snapshot = require('../drizzle/meta/0024_snapshot.json');
    for (const table of ['credit_accounts', 'credit_ledger_events', 'credit_reservations']) {
        const definition = snapshot.tables[`public.${table}`];
        const amountColumns = Object.values(definition.columns).filter((column) => column.name.endsWith('tenths'));
        assert.ok(amountColumns.length > 0);
        for (const column of amountColumns) {
            assert.equal(column.type, 'numeric');
            assert.ok(Object.values(definition.checkConstraints).some((check) => check.value.includes(column.name) && check.value.includes('trunc(') && check.value.includes('9223372036854775807')));
        }
    }
    assert.match(source, /idempotency_key" = 'reserve:' \|\|/);
    assert.match(source, /FOREIGN KEY \("reserve_event_id","user_id","task_id","credit_tenths"\)/);
});

test('账户页仅获得账务投影只读列，Worker与cleanup不涉及账务，隔离PG入口预建NOLOGIN角色并撤回DDL成员关系', async () => {
    const permissions = require('../lib/server/db/runtimePermissions');
    const cases = [
        { grant: permissions.grantWebRuntimePermissions, role: 'pt_runtime_check_aabbcc', kind: 'web' },
        { grant: permissions.grantWorkerRuntimePermissions, role: 'pt_worker_check_aabbcc', kind: 'worker' },
        { grant: permissions.grantCleanupRuntimePermissions, role: 'pt_cleanup_check_aabbcc', kind: 'cleanup' },
    ];
    for (const { grant, role, kind } of cases) {
        const calls = [];
        await grant({ query: async (sql) => calls.push(sql) }, role);
        assert.ok(calls.length > 0);
        const joined = calls.join('\n');
        if (kind === 'web') {
            // 账户中心需要余额/账单投影；只允许明确的列级 SELECT，禁止账务写入、函数执行和宽泛授权。
            assert.match(joined, /GRANT SELECT \(user_id,available_tenths,reserved_tenths,unit_version\) ON credit_accounts TO/);
            assert.match(joined, /GRANT SELECT \(id,user_id,task_id,kind,credit_tenths,source_type,created_at\) ON credit_ledger_events TO/);
            assert.doesNotMatch(joined, /GRANT (?:INSERT|UPDATE|DELETE|TRUNCATE|ALL|REFERENCES).*credit_/i);
            assert.doesNotMatch(joined, /GRANT .*ON .*credit_.* TO .* WITH GRANT OPTION/i);
            assert.doesNotMatch(joined, /EXECUTE/i);
        } else {
            assert.doesNotMatch(joined, /credit_|ledger|EXECUTE/);
        }
    }
    const acceptance = fs.readFileSync(path.join(root, 'scripts/accept-database-local.js'), 'utf8');
    assert.match(acceptance, /await prepareLedgerOwner\(client, names.database\)/);
    assert.match(acceptance, /localDatabaseAdminUrl: adminUrl/);
    assert.doesNotMatch(acceptance, /GRANT \$\{quote\(names.ledgerOwnerRole\)\}/);
    assert.match(acceptance, /runFixture\('credit-foundation-postgres'/);
    const fixture = require('./fixtures/credit-foundation-postgres.cjs');
    assert.equal(typeof fixture.checkCreditFoundation, 'function');
});

const safeOwner = () => ({ rolcanlogin: false, rolinherit: false, rolsuper: false, rolcreatedb: false, rolcreaterole: false, rolreplication: false, rolbypassrls: false });
const migrationSettings = {
    databaseUrl: 'postgres://runtime:synthetic@127.0.0.1:5433/pt_local_auth_owner_test',
    migrationDatabaseUrl: 'postgres://migrator:synthetic@127.0.0.1:5433/pt_local_auth_owner_test',
    localDatabaseAdminUrl: 'postgres://admin:synthetic@127.0.0.1:5433/postgres',
};

function migrationHarness({ failures = [], attrs = safeOwner(), memberships = [], exists = true, identity } = {}) {
    const events = [];
    const granted = new Set();
    const existing = new Set();
    const fault = (stage) => { if (failures.includes(stage)) throw new Error(stage); };
    class Client {
        constructor(options) { this.kind = options.application_name === 'painttrack-migrator' ? 'migration' : 'admin'; events.push({ stage: `${this.kind}-construct`, options }); }
        async connect() { const stage = `${this.kind}-connect`; events.push({ stage }); fault(stage); }
        async query(sql, values) {
            events.push({ stage: 'query', kind: this.kind, sql, values });
            if (sql.startsWith('SELECT current_database()')) return { rows: [identity || { database: 'pt_local_auth_owner_test', username: 'migrator' }] };
            if (sql.startsWith('SELECT rolcanlogin')) { fault('inspect'); return { rows: exists || existing.has(values[0]) ? [attrs] : [] }; }
            if (sql.startsWith('SELECT granted.rolname AS granted_role')) return { rows: granted.has(values[0])
                ? [{ granted_role: values[0], member_role: 'migrator', admin_option: false, inherit_option: false, set_option: true }]
                : memberships };
            if (sql.startsWith('SELECT 1 FROM pg_catalog.pg_auth_members')) return { rows: granted.has(values[0])
                ? [{ roleid: values[0], member: 'migrator' }]
                : memberships };
            const role = sql.match(/"([^"]+)"/)?.[1];
            if (sql.startsWith('CREATE ROLE')) { fault('create'); existing.add(role); }
            // 模拟服务端已经提交 GRANT、客户端却收到错误；仍必须尝试撤权。
            if (sql.startsWith('GRANT')) {
                granted.add(role);
                fault('grant');
                if (role.startsWith('pt_admin_models_owner_')) fault('projection-grant');
                if (role.startsWith('pt_admin_providers_owner_')) fault('providers-grant');
                if (role.startsWith('pt_admin_pricing_owner_')) fault('pricing-grant');
                if (role.startsWith('pt_admin_task_actions_owner_')) fault('task-actions-grant');
                if (role.startsWith('pt_workflow_owner_')) fault('workflow-grant');
                if (role.startsWith('pt_worker_readiness_owner_')) fault('readiness-grant');
            }
            if (sql.startsWith('REVOKE')) {
                fault('revoke');
                if (!failures.includes('revoke-noop') && !(role.startsWith('pt_worker_readiness_owner_') && failures.includes('readiness-revoke-noop'))) granted.delete(role);
            }
            if (sql.includes('pg_advisory_unlock')) fault('unlock');
            return { rows: [] };
        }
        async end() { const stage = `${this.kind}-end`; events.push({ stage }); fault(stage); }
    }
    return {
        events,
        run: (settings = migrationSettings) => migrateDatabase(settings, {
            Client,
            migrate: async (database) => {
                assert.equal(database.$client.kind, 'migration');
                const name = 'pt_local_auth_owner_test';
                assert.deepEqual([...granted], [ledgerOwnerRole(name), adminModelsOwnerRole(name), adminProvidersOwnerRole(name), adminPricingOwnerRole(name), adminTaskActionsOwnerRole(name), workflowOwnerRole(name), workflowReadinessOwnerRole(name)]);
                events.push({ stage: 'apply' });
                fault('apply');
            },
        }),
    };
}

test('ledger owner 名称按数据库 UTF-8 MD5 稳定推导，与0024一致且不依赖登录角色', () => {
    const crypto = require('node:crypto');
    assert.match(source, /'pt_ledger_owner_' \|\| pg_catalog.substr\(pg_catalog.md5\(pg_catalog.current_database\(\)\), 1, 16\)/);
    for (const database of ['pt_local_auth_000000000000', 'pt_acceptance_test_abcdef', '测试库']) {
        assert.equal(ledgerOwnerRole(database), `pt_ledger_owner_${crypto.createHash('md5').update(database, 'utf8').digest('hex').slice(0, 16)}`);
        assert.match(ledgerOwnerRole(database), /^pt_ledger_owner_[a-f0-9]{16}$/);
    }
    assert.notEqual(ledgerOwnerRole('one'), ledgerOwnerRole('two'));
});

test('workflow owner 名称按数据库 UTF-8 MD5 稳定推导并与其它 owner 角色隔离', () => {
    const crypto = require('node:crypto');
    for (const database of ['pt_local_auth_000000000000', 'pt_acceptance_test_abcdef', '工作流验收库']) {
        assert.equal(workflowOwnerRole(database), `pt_workflow_owner_${crypto.createHash('md5').update(database, 'utf8').digest('hex').slice(0, 16)}`);
        assert.match(workflowOwnerRole(database), /^pt_workflow_owner_[a-f0-9]{16}$/);
        assert.notEqual(workflowOwnerRole(database), ledgerOwnerRole(database));
    }
});

test('workflow owner 只在属性全关闭且无任何成员关系时准备成功', async () => {
    const queries = [];
    let exists = false;
    let memberships = [];
    let attributes = safeOwner();
    const admin = { query: async (sql, values) => {
        queries.push({ sql, values });
        if (sql.startsWith('SELECT rolcanlogin')) return { rows: exists ? [attributes] : [] };
        if (sql.includes('FROM pg_catalog.pg_auth_members')) return { rows: memberships };
        if (sql.startsWith('CREATE ROLE')) exists = true;
        return { rows: [] };
    } };
    const role = workflowOwnerRole('pt_local_auth_owner_test');
    assert.equal(await prepareWorkflowOwner(admin, 'pt_local_auth_owner_test'), role);
    assert.equal(await prepareWorkflowOwner(admin, 'pt_local_auth_owner_test'), role);
    assert.deepEqual(queries.filter(({ sql }) => sql.startsWith('CREATE ROLE')).map(({ sql }) => sql), [
        `CREATE ROLE "${role}" NOLOGIN NOINHERIT NOSUPERUSER NOCREATEDB NOCREATEROLE NOREPLICATION NOBYPASSRLS`,
    ]);
    assert.equal(queries.filter(({ sql }) => sql.includes('FROM pg_catalog.pg_auth_members')).length, 2);
    assert.doesNotMatch(queries.map(({ sql }) => sql).join('\\n'), /ALTER ROLE|GRANT|PASSWORD/);
    memberships = [{ roleid: 'owner', member: 'migrator' }];
    await assert.rejects(prepareWorkflowOwner(admin, 'pt_local_auth_owner_test'), /WORKFLOW_OWNER_MEMBERSHIP_INVALID/);
    memberships = [];
    attributes = { ...safeOwner(), rolcanlogin: true };
    const beforeInvalidAttributes = queries.length;
    await assert.rejects(prepareWorkflowOwner(admin, 'pt_local_auth_owner_test'), /WORKFLOW_OWNER_ATTRIBUTES_INVALID/);
    assert.equal(queries.slice(beforeInvalidAttributes).some(({ sql }) => sql.includes('pg_auth_members')), false);
});

test('readiness owner 单独派生、只在属性全关闭且无双向成员关系时准备', async () => {
    const database = '工作流就绪验收库';
    const digest = require('node:crypto').createHash('md5').update(database, 'utf8').digest('hex').slice(0, 16);
    const role = workflowReadinessOwnerRole(database);
    assert.equal(role, `pt_worker_readiness_owner_${digest}`);
    assert.notEqual(role, workflowOwnerRole(database));
    assert.notEqual(role, workflowReadinessOwnerRole(`${database}2`));

    let attributes;
    let memberships = [];
    const statements = [];
    const admin = { query: async (sql, values) => {
        statements.push(sql);
        if (sql.startsWith('SELECT rolcanlogin')) {
            assert.deepEqual(values, [role]);
            return { rows: attributes ? [attributes] : [] };
        }
        if (sql.includes('pg_auth_members')) {
            assert.deepEqual(values, [role]);
            assert.match(sql, /WHERE roleid = [\s\S]+ OR member = /);
            return { rows: memberships };
        }
        if (sql.startsWith('CREATE ROLE')) attributes = safeOwner();
        return { rows: [] };
    } };
    assert.equal(await prepareWorkflowReadinessOwner(admin, database), role);
    assert.equal(await prepareWorkflowReadinessOwner(admin, database), role);
    for (const attribute of Object.keys(safeOwner())) {
        attributes = { ...safeOwner(), [attribute]: true };
        await assert.rejects(prepareWorkflowReadinessOwner(admin, database), /WORKFLOW_READINESS_OWNER_ATTRIBUTES_INVALID/);
    }
    attributes = safeOwner();
    for (const membership of [{ roleid: role, member: 'migrator' }, { roleid: 'unrelated', member: role }]) {
        memberships = [membership];
        await assert.rejects(prepareWorkflowReadinessOwner(admin, database), /WORKFLOW_READINESS_OWNER_MEMBERSHIP_INVALID/);
    }
    assert.deepEqual(statements.filter(sql => /^(?:CREATE|ALTER|GRANT|REVOKE)/.test(sql)), [
        `CREATE ROLE "${role}" NOLOGIN NOINHERIT NOSUPERUSER NOCREATEDB NOCREATEROLE NOREPLICATION NOBYPASSRLS`,
    ]);
});

test('owner准备首次严格创建、再次仅校验，保持幂等且绝不ALTER未知角色', async () => {
    const queries = [];
    let exists = false;
    const admin = { query: async (sql, values) => {
        queries.push({ sql, values });
        if (sql.startsWith('SELECT rolcanlogin')) return { rows: exists ? [safeOwner()] : [] };
        if (sql.startsWith('CREATE ROLE')) exists = true;
        return { rows: [] };
    } };
    const first = await prepareLedgerOwner(admin, 'pt_local_auth_owner_test');
    assert.equal(await prepareLedgerOwner(admin, 'pt_local_auth_owner_test'), first);
    assert.deepEqual(queries.filter(({ sql }) => sql.startsWith('CREATE ROLE')).map(({ sql }) => sql), [
        `CREATE ROLE "${first}" NOLOGIN NOINHERIT NOSUPERUSER NOCREATEDB NOCREATEROLE NOREPLICATION NOBYPASSRLS`,
    ]);
    assert.doesNotMatch(queries.map(({ sql }) => sql).join('\n'), /ALTER ROLE|GRANT|PASSWORD/);
});

for (const attribute of Object.keys(safeOwner())) {
    test(`已有owner ${attribute}异常时fail closed，不修复、不迁移、不授权`, async () => {
        const harness = migrationHarness({ attrs: { ...safeOwner(), [attribute]: true } });
        await assert.rejects(harness.run(), /LEDGER_OWNER_ATTRIBUTES_INVALID/);
        assert.ok(!harness.events.some(({ sql, stage }) => /^(?:ALTER|CREATE|GRANT|REVOKE)/.test(sql || '') || stage === 'apply'));
        assert.equal(harness.events.at(-1).stage, 'migration-end');
    });
}

for (const membership of [{ roleid: 'unrelated', member: 'owner' }, { roleid: 'owner', member: 'runtime' }, { roleid: 'owner', member: 'migrator' }]) {
    test(`已有owner成员关系异常 ${membership.member} 时拒绝，不能继承身份或接纳运行成员`, async () => {
        const harness = migrationHarness({ memberships: [membership] });
        await assert.rejects(harness.run(), /LEDGER_OWNER_MEMBERSHIP_INVALID/);
        assert.ok(!harness.events.some(({ sql, stage }) => /^GRANT/.test(sql || '') || stage === 'apply'));
    });
}

test('收费验收库仅接受指定账务登录角色的NOINHERIT、不可转授、SET-only owner成员关系', async () => {
    const { ledgerOwnerRole: ownerFor } = require('../lib/server/db/migrate');
    const database = 'pt_local_auth_charged_accept01';
    const ownerRole = ownerFor(database);
    const accepted = {
        granted_role: ownerRole, member_role: 'pt_local_ledger_admin_charged_accept01',
        admin_option: false, inherit_option: false, set_option: true,
    };
    async function inspect(memberships, target = database) {
        const calls = [];
        const client = { query: async (sql, values) => {
            calls.push({ sql, values });
            if (sql.startsWith('SELECT rolcanlogin')) return { rows: [safeOwner()] };
            if (sql.startsWith('SELECT granted.rolname AS granted_role')) return { rows: memberships };
            return { rows: [] };
        } };
        return { result: await prepareLedgerOwner(client, target), calls };
    }
    const allowed = await inspect([accepted]);
    assert.equal(allowed.result, ownerRole);
    await assert.rejects(inspect([accepted], 'pt_local_auth_other'), /LEDGER_OWNER_MEMBERSHIP_INVALID/);
    await assert.rejects(inspect([{ ...accepted, admin_option: true }]), /LEDGER_OWNER_MEMBERSHIP_INVALID/);
    await assert.rejects(inspect([{ ...accepted, inherit_option: true }]), /LEDGER_OWNER_MEMBERSHIP_INVALID/);
    await assert.rejects(inspect([{ ...accepted, set_option: false }]), /LEDGER_OWNER_MEMBERSHIP_INVALID/);
    await assert.rejects(inspect([accepted, { ...accepted, member_role: 'pt_local_runtime_charged_accept01' }]), /LEDGER_OWNER_MEMBERSHIP_INVALID/);
});

test('普通迁移仅锁内临时授migration SET能力，重复运行均撤回且owner不进入连接', async () => {
    const harness = migrationHarness({ exists: false });
    await harness.run();
    await harness.run();
    const owner = ledgerOwnerRole('pt_local_auth_owner_test');
    const queries = harness.events.filter(({ stage }) => stage === 'query');
    const projection = adminModelsOwnerRole('pt_local_auth_owner_test');
    const providers = adminProvidersOwnerRole('pt_local_auth_owner_test');
    const pricing = adminPricingOwnerRole('pt_local_auth_owner_test');
    const taskActions = adminTaskActionsOwnerRole('pt_local_auth_owner_test');
    const workflow = workflowOwnerRole('pt_local_auth_owner_test');
    const readiness = workflowReadinessOwnerRole('pt_local_auth_owner_test');
    assert.equal(queries.filter(({ sql }) => sql.startsWith('CREATE ROLE')).length, 7);
    const cycle = [
        `GRANT "${owner}" TO "migrator" WITH INHERIT FALSE, SET TRUE`,
        `GRANT "${projection}" TO "migrator" WITH INHERIT FALSE, SET TRUE`,
        `GRANT "${providers}" TO "migrator" WITH INHERIT FALSE, SET TRUE`,
        `GRANT "${pricing}" TO "migrator" WITH INHERIT FALSE, SET TRUE`,
        `GRANT "${taskActions}" TO "migrator" WITH INHERIT FALSE, SET TRUE`,
        `GRANT "${workflow}" TO "migrator" WITH INHERIT FALSE, SET TRUE`,
        `GRANT "${readiness}" TO "migrator" WITH INHERIT FALSE, SET TRUE`,
        `REVOKE "${readiness}" FROM "migrator"`,
        `REVOKE "${workflow}" FROM "migrator"`,
        `REVOKE "${taskActions}" FROM "migrator"`,
        `REVOKE "${pricing}" FROM "migrator"`,
        `REVOKE "${providers}" FROM "migrator"`,
        `REVOKE "${projection}" FROM "migrator"`, `REVOKE "${owner}" FROM "migrator"`,
    ];
    assert.deepEqual(queries.filter(({ sql }) => /^(?:GRANT|REVOKE)/.test(sql)).map(({ sql }) => sql), [...cycle, ...cycle]);
    const firstGrant = harness.events.findIndex(({ sql }) => sql?.startsWith('GRANT'));
    const firstRevoke = harness.events.findIndex(({ sql }) => sql?.startsWith('REVOKE'));
    assert.ok(harness.events.findIndex(({ sql }) => sql?.includes('pg_advisory_lock')) < firstGrant);
    assert.ok(firstGrant < harness.events.findIndex(({ stage }) => stage === 'apply'));
    assert.ok(firstRevoke < harness.events.findIndex(({ sql }) => sql?.includes('pg_advisory_unlock')));
    for (const { options } of harness.events.filter(({ options }) => options)) {
        assert.ok(!options.connectionString.includes(owner));
        assert.ok([migrationSettings.migrationDatabaseUrl, migrationSettings.localDatabaseAdminUrl].includes(options.connectionString));
    }
});

for (const failure of ['migration-connect', 'admin-connect', 'inspect', 'create', 'grant', 'projection-grant', 'providers-grant', 'pricing-grant', 'task-actions-grant', 'workflow-grant', 'readiness-grant', 'apply', 'revoke', 'revoke-noop', 'readiness-revoke-noop', 'unlock', 'admin-end', 'migration-end']) {
    test(`迁移准备 ${failure} 分支拒绝且可靠关闭，授权已尝试则finally撤回`, async () => {
        const harness = migrationHarness({ failures: [failure], exists: failure !== 'create' });
        if (failure === 'readiness-revoke-noop') {
            await assert.rejects(harness.run(), /WORKFLOW_READINESS_OWNER_MEMBERSHIP_INVALID/);
        } else {
            await assert.rejects(harness.run());
        }
        const roles = prefix => harness.events.filter(({ sql }) => sql?.startsWith(prefix)).map(({ sql }) => sql.split('"')[1]);
        assert.deepEqual(roles('REVOKE'), roles('GRANT').reverse());
        assert.equal(harness.events.filter(({ stage }) => stage === 'admin-end').length, 1);
        assert.equal(harness.events.filter(({ stage }) => stage === 'migration-end').length, 1);
        if (failure === 'revoke-noop') assert.ok(harness.events.some(({ sql }) => sql?.startsWith('REVOKE')));
    });
}

test('迁移失败、撤权失败及关闭失败同时保留，不允许清理错误掩盖撤权错误', async () => {
    const harness = migrationHarness({ failures: ['apply', 'revoke', 'unlock', 'admin-end', 'migration-end'] });
    await assert.rejects(harness.run(), (error) => {
        assert.ok(error instanceof AggregateError);
        assert.deepEqual(error.errors.map(({ message }) => message), ['apply', 'revoke', 'revoke', 'revoke', 'revoke', 'revoke', 'revoke', 'revoke', 'unlock', 'admin-end', 'migration-end']);
        return true;
    });
});

test('管理员连接缺失、目标错误或owner混入登录身份时，连接构造前拒绝', async () => {
    const owner = ledgerOwnerRole('pt_local_auth_owner_test');
    const workflowOwner = workflowOwnerRole('pt_local_auth_owner_test');
    const readinessOwner = workflowReadinessOwnerRole('pt_local_auth_owner_test');
    for (const settings of [
        { ...migrationSettings, localDatabaseAdminUrl: undefined },
        { ...migrationSettings, localDatabaseAdminUrl: migrationSettings.localDatabaseAdminUrl.replace('5433', '5432') },
        { ...migrationSettings, localDatabaseAdminUrl: migrationSettings.localDatabaseAdminUrl.replace('127.0.0.1', 'remote.test') },
        { ...migrationSettings, localDatabaseAdminUrl: migrationSettings.localDatabaseAdminUrl.replace('/postgres', '/business') },
        { ...migrationSettings, localDatabaseAdminUrl: migrationSettings.localDatabaseAdminUrl.replace('admin:', 'migrator:') },
        { ...migrationSettings, localDatabaseAdminUrl: migrationSettings.localDatabaseAdminUrl.replace('admin:', 'runtime:') },
        { ...migrationSettings, migrationDatabaseUrl: migrationSettings.migrationDatabaseUrl.replace('migrator:', `${owner}:`) },
        { ...migrationSettings, migrationDatabaseUrl: migrationSettings.migrationDatabaseUrl.replace('migrator:', `${workflowOwner}:`) },
        { ...migrationSettings, databaseUrl: migrationSettings.databaseUrl.replace('runtime:', `${owner}:`) },
        { ...migrationSettings, databaseUrl: migrationSettings.databaseUrl.replace('runtime:', `${workflowOwner}:`) },
        { ...migrationSettings, migrationDatabaseUrl: migrationSettings.migrationDatabaseUrl.replace('migrator:', `${readinessOwner}:`) },
        { ...migrationSettings, databaseUrl: migrationSettings.databaseUrl.replace('runtime:', `${readinessOwner}:`) },
        { ...migrationSettings, localDatabaseAdminUrl: migrationSettings.localDatabaseAdminUrl.replace('admin:', `${readinessOwner}:`) },
        { ...migrationSettings, localDatabaseAdminUrl: `${migrationSettings.localDatabaseAdminUrl}?options=-crole=owner` },
    ]) {
        const harness = migrationHarness();
        await assert.rejects(harness.run(settings));
        assert.deepEqual(harness.events, []);
    }
    const harness = migrationHarness({ identity: { database: 'other', username: 'migrator' } });
    await assert.rejects(harness.run(), /MIGRATION_IDENTITY_MISMATCH/);
    assert.ok(!harness.events.some(({ stage }) => stage === 'admin-connect'));
});

test('本地启动沿用历史owner派生登录角色，业务子进程环境不带准备连接或owner', () => {
    const launcher = require('../scripts/local-registration');
    const adminUrl = migrationSettings.localDatabaseAdminUrl;
    const owner = ledgerOwnerRole('pt_local_auth_owner_test');
    assert.throws(() => launcher.localRoleUrl(adminUrl, owner, 'synthetic', 'pt_local_auth_owner_test'), /LEDGER_OWNER_RUNTIME_IDENTITY_FORBIDDEN/);
    assert.deepEqual(launcher.localRolesFromOwner('pt_local_migrate_history'), {
        migrationRole: 'pt_local_migrate_history', runtimeRole: 'pt_local_runtime_history', workerRole: 'pt_local_worker_history', cleanupRole: 'pt_local_cleanup_history',
    });
    const source = { LOCAL_DATABASE_ADMIN_URL: adminUrl, MIGRATION_DATABASE_URL: migrationSettings.migrationDatabaseUrl, LEDGER_OWNER_ROLE: owner };
    const environments = [
        launcher.createNextEnvironment({ runtimeUrl: migrationSettings.databaseUrl, internalPort: 3001, origin: 'http://127.0.0.1:3000', secret: 'synthetic', mfaEncryptionKey: 'synthetic', suffix: 'test', heapMb: 3072 }, source),
        launcher.createWorkerEnvironment('postgres://worker:synthetic@127.0.0.1:5433/pt_local_auth_owner_test', source),
        launcher.createCleanupEnvironment('postgres://cleanup:synthetic@127.0.0.1:5433/pt_local_auth_owner_test', source),
    ];
    for (const environment of environments) assert.doesNotMatch(JSON.stringify(environment), /LOCAL_DATABASE_ADMIN_URL|MIGRATION_DATABASE_URL|LEDGER_OWNER_ROLE|pt_ledger_owner_|admin:|migrator:/);
    const startup = fs.readFileSync(path.join(root, 'scripts/local-registration.js'), 'utf8');
    assert.match(startup, /await migrateDatabase\(\{ databaseUrl: runtimeUrl, migrationDatabaseUrl: migrationUrl, localDatabaseAdminUrl: adminUrl \}\)/);
    const cli = fs.readFileSync(path.join(root, 'scripts/migrate.js'), 'utf8');
    assert.match(cli, /localDatabaseAdminUrl: process.env.LOCAL_DATABASE_ADMIN_URL/);
});

test('worker 只对 assets 增加 expires_at 所需列权限，cleanup 只拿到期函数的执行权', async () => {
    const permissions = require('../lib/server/db/runtimePermissions');

    const workerCalls = [];
    await permissions.grantWorkerRuntimePermissions({ query: async (sql) => workerCalls.push(sql) }, 'pt_worker_check_aabbcc');
    const workflowWorkerCalls = [];
    const workflowOwner = 'pt_workflow_owner_0123456789abcdef';
    const workflowMigration = 'pt_local_migrate_ci_0123456789ab';
    const allWorkflowFunctions = {
        present_0: true, present_1: true, present_2: true,
        present_3: true, present_4: true, present_5: true,
    };
    await permissions.grantWorkflowWorkerPermission({
        query: async (sql, params) => {
            workflowWorkerCalls.push([sql, params]);
            if (sql.includes('to_regprocedure')) return { rows: [allWorkflowFunctions] };
            if (sql.includes('current_user AS role')) return { rows: [{ role: workflowOwner }] };
            if (sql.includes('SELECT EXISTS')) return { rows: [{ present: false }] };
            if (sql.includes('SELECT NOT EXISTS')) return { rows: [{ absent: true }] };
            if (sql.includes('has_function_privilege')) return { rows: [{ allowed: true }] };
            return { rows: [] };
        },
    }, 'pt_worker_check_aabbcc', workflowOwner, workflowMigration);
    const worker = workerCalls.join('\n');
    // 归档要写保留期；终态 CTE 检查 expires_at 是否为空后才设置用后即删期限。
    assert.match(worker, /GRANT INSERT\(owner_id,media_type,mime_type,size_bytes,metadata,status,expires_at\) ON assets TO/);
    assert.match(worker, /GRANT UPDATE\(status,storage_key,thumbnail_storage_key,checksum_sha256,updated_at,deleted_at,expires_at\) ON assets TO/);
    assert.match(worker, /GRANT SELECT\(media_type,mime_type,size_bytes,storage_key,deleted_at,expires_at\) ON assets TO/);
    // 仍然没有 DELETE、没有表级 assets 授权。
    assert.doesNotMatch(worker, /GRANT (?:DELETE|ALL)[^;(]*ON assets/);
    // 表级授权会让列级边界失效（新增列会自动落进权限范围）；列级授权带括号，因此这个正则只匹配表级。
    assert.doesNotMatch(worker, /GRANT (?:SELECT|INSERT|UPDATE|DELETE|ALL)[^;(]*ON assets TO/i);
    const workflowWorkerSql = workflowWorkerCalls.map(([sql]) => sql).join('\n');
    assert.equal(workflowWorkerCalls.filter(([sql]) => sql.startsWith('GRANT EXECUTE')).length, 1);
    assert.match(workflowWorkerSql, /workflow_run_attach_output\(uuid,uuid,uuid\)/);
    assert.match(workflowWorkerSql, /GRANT "pt_workflow_owner_0123456789abcdef" TO "pt_local_migrate_ci_0123456789ab" WITH INHERIT FALSE, SET TRUE/);
    assert.match(workflowWorkerSql, /REVOKE "pt_workflow_owner_0123456789abcdef" FROM "pt_local_migrate_ci_0123456789ab"/);
    assert.match(workflowWorkerSql, /pg_advisory_xact_lock\(724196231\)/);
    assert.match(workflowWorkerSql, /SELECT EXISTS/);
    assert.match(workflowWorkerSql, /SELECT NOT EXISTS/);
    assert.match(workflowWorkerSql, /COMMIT/);
    assert.doesNotMatch(workflowWorkerSql, /workflow_(?:templates|runs)\s+TO/);

    const cleanupCalls = [];
    await permissions.grantCleanupRuntimePermissions({
        query: async (sql) => {
            cleanupCalls.push(sql);
            if (/to_regprocedure/.test(sql)) return { rows: [{ present: true }] };
            if (/has_function_privilege/.test(sql)) return { rows: [{ allowed: true }] };
            return { rows: [] };
        },
    }, 'pt_cleanup_check_aabbcc', {
        ownerRole: 'pt_admin_models_owner_0123456789abcdef',
        migrationRole: 'pt_local_migrate_ci_0123456789ab',
    });
    const cleanup = cleanupCalls.join('\n');
    assert.match(cleanup, /GRANT EXECUTE ON FUNCTION public\.expire_ready_assets\(integer\) TO/);
    assert.match(cleanup, /created_at,abandoned_at,expires_at\) ON assets TO/);
    // 这条是整套边界的守卫：一旦给 cleanup 补 status 写权限，
    // tests/fixtures/asset-purge-postgres.cjs 里 `UPDATE assets SET status='ready'` 的 42501 负例就会失效。
    assert.doesNotMatch(cleanup, /GRANT UPDATE\([^)]*\bstatus\b[^)]*\) ON assets/);
    assert.doesNotMatch(cleanup, /GRANT (?:INSERT|DELETE|ALL)[^;]*ON assets/);

    // 迁移还没跑时不得授予执行权（否则启动顺序一变就 42883 打挂准备脚本）。
    const missingCalls = [];
    await permissions.grantCleanupRuntimePermissions({
        query: async (sql) => {
            missingCalls.push(sql);
            if (/to_regprocedure/.test(sql)) return { rows: [{ present: false }] };
            return { rows: [] };
        },
    }, 'pt_cleanup_check_aabbcc');
    assert.doesNotMatch(missingCalls.join('\n'), /GRANT EXECUTE/);
});

test('Web 只对 assets 增加上传归档所需列，owner_id 与 DELETE 仍不可写', async () => {
    const permissions = require('../lib/server/db/runtimePermissions');

    const webCalls = [];
    await permissions.grantWebRuntimePermissions({ query: async (sql) => webCalls.push(sql) }, 'pt_runtime_check_aabbcc');
    const web = webCalls.join('\n');
    // 上传复用 assetArchive：INSERT 必须含 expires_at（语句里点名该列，值为 NULL 也要权限），
    // UPDATE 只有归档收尾写的四列。
    assert.match(web, /GRANT INSERT\(owner_id,media_type,mime_type,size_bytes,metadata,status,expires_at\) ON assets TO/);
    assert.match(web, /GRANT UPDATE\(status,storage_key,checksum_sha256,updated_at\) ON assets TO/);
    // 软删除能力保持不变（另一条列级 UPDATE）。
    assert.match(web, /GRANT UPDATE\(status,updated_at,deleted_at\) ON assets TO/);
    // owner_id 不能出现在任何 UPDATE 授权里：能改 owner 就能把资产送人/抢来。
    assert.doesNotMatch(web, /GRANT UPDATE\([^)]*\bowner_id\b[^)]*\) ON assets/);
    // 仍然没有 assets 的 DELETE，也没有表级 INSERT/UPDATE（表级授权会让列级边界失效）。
    // 注意用 [^;\n]：授权语句是按行拼接的，跨行匹配会把别表的授权误算进来。
    assert.doesNotMatch(web, /GRANT (?:DELETE|ALL)[^;\n]*ON assets/);
    assert.doesNotMatch(web, /GRANT (?:INSERT|UPDATE)[^(][^;\n]*ON assets/);
    // 表级 SELECT 保留：资产列表与内容读取依赖它。
    assert.match(web, /GRANT SELECT ON assets TO/);
});

test('workflow 函数授权仅在整套函数存在时由 owner 短暂 SET 授予 Web/Worker 权限', async () => {
    const permissions = require('../lib/server/db/runtimePermissions');
    const ownerRole = 'pt_workflow_owner_0123456789abcdef';
    const migrationRole = 'pt_local_migrate_ci_0123456789ab';
    const installed = {
        present_0: true, present_1: true, present_2: true,
        present_3: true, present_4: true, present_5: true,
    };
    const makeClient = (calls, verifyRows) => ({
        query: async (sql, params) => {
            calls.push([sql, params]);
            if (sql.includes('to_regprocedure')) return { rows: [installed] };
            if (sql.includes('current_user AS role')) return { rows: [{ role: ownerRole }] };
            if (sql.includes('SELECT EXISTS')) return { rows: [{ present: false }] };
            if (sql.includes('SELECT NOT EXISTS')) return { rows: [{ absent: true }] };
            if (sql.includes('has_function_privilege')) return { rows: [verifyRows] };
            return { rows: [] };
        },
    });

    const webCalls = [];
    await permissions.grantWorkflowRuntimePermissions(makeClient(webCalls, {
        public_read: true, execution_read: true, run_create: true, run_read: true,
    }), 'pt_runtime_check_aabbcc', ownerRole, migrationRole);
    const webSql = webCalls.map(([sql]) => sql).join('\n');
    assert.equal(webCalls.filter(([sql]) => sql.startsWith('GRANT EXECUTE')).length, 4);
    assert.match(webSql, /workflow_templates_public_read\(\)/);
    assert.match(webSql, /workflow_template_for_execution\(text,integer\)/);
    assert.match(webSql, /workflow_run_create\(uuid,text,integer,uuid,text,text,text,boolean\)/);
    assert.match(webSql, /workflow_runs_read\(uuid,uuid,timestamp with time zone,uuid,integer\)/);
    assert.match(webSql, /GRANT "pt_workflow_owner_0123456789abcdef" TO "pt_local_migrate_ci_0123456789ab" WITH INHERIT FALSE, SET TRUE/);
    assert.match(webSql, /REVOKE "pt_workflow_owner_0123456789abcdef" FROM "pt_local_migrate_ci_0123456789ab"/);
    assert.match(webSql, /BEGIN/);
    assert.match(webSql, /COMMIT/);
    assert.match(webSql, /pg_advisory_xact_lock\(724196231\)/);
    assert.match(webSql, /SELECT EXISTS/);
    assert.match(webSql, /SELECT NOT EXISTS/);
    assert.doesNotMatch(webSql, /GRANT (?:SELECT|INSERT|UPDATE|DELETE|ALL)[^;]*ON public\.workflow_(?:templates|runs)/i);

    const workerCalls = [];
    await permissions.grantWorkflowWorkerPermission(makeClient(workerCalls, { allowed: true }),
        'pt_worker_check_aabbcc', ownerRole, migrationRole);
    const workerSql = workerCalls.map(([sql]) => sql).join('\n');
    assert.equal(workerCalls.filter(([sql]) => sql.startsWith('GRANT EXECUTE')).length, 1);
    assert.match(workerSql, /workflow_run_attach_output\(uuid,uuid,uuid\)/);
    assert.doesNotMatch(workerSql, /workflow_(?:templates|runs)\s+TO/);

    const absentCalls = [];
    const absent = { present_0: false, present_1: false, present_2: false, present_3: false, present_4: false, present_5: false };
    const absentResult = await permissions.grantWorkflowRuntimePermissions({
        query: async (sql) => {
            absentCalls.push(sql);
            if (sql.includes('to_regprocedure')) return { rows: [absent] };
            return { rows: [] };
        },
    }, 'pt_runtime_check_aabbcc', ownerRole, migrationRole);
    assert.equal(absentResult, false);
    assert.doesNotMatch(absentCalls.join('\n'), /GRANT|SET ROLE/);

    const partialCalls = [];
    await assert.rejects(permissions.grantWorkflowRuntimePermissions({
        query: async (sql) => {
            partialCalls.push(sql);
            if (sql.includes('to_regprocedure')) return { rows: [{ ...installed, present_5: false }] };
            return { rows: [] };
        },
    }, 'pt_runtime_check_aabbcc', ownerRole, migrationRole), /WORKFLOW_FUNCTION_SET_INCOMPLETE/);
    assert.doesNotMatch(partialCalls.join('\n'), /GRANT|SET ROLE/);

    const invalidRoleCalls = [];
    await assert.rejects(permissions.grantWorkflowRuntimePermissions({ query: async (sql) => invalidRoleCalls.push(sql) },
        'pt_worker_check_aabbcc', ownerRole, migrationRole));
    await assert.rejects(permissions.grantWorkflowWorkerPermission({ query: async (sql) => invalidRoleCalls.push(sql) },
        'pt_runtime_check_aabbcc', ownerRole, migrationRole));
    await assert.rejects(permissions.grantWorkflowRuntimePermissions({ query: async (sql) => invalidRoleCalls.push(sql) },
        'pt_runtime_check_aabbccx', ownerRole, migrationRole));
    await assert.rejects(permissions.grantWorkflowWorkerPermission({ query: async (sql) => invalidRoleCalls.push(sql) },
        'pt_worker_check_aabbcc', 'pt_admin_models_owner_0123456789abcdef', migrationRole));
    assert.deepEqual(invalidRoleCalls, []);

    const cleanupCalls = [];
    await permissions.grantCleanupRuntimePermissions({
        query: async (sql) => {
            cleanupCalls.push(sql);
            if (/to_regprocedure/.test(sql)) return { rows: [{ present: false }] };
            return { rows: [] };
        },
    }, 'pt_cleanup_check_aabbcc');
    assert.doesNotMatch(cleanupCalls.join('\n'), /workflow_(?:templates|runs)|workflow_run_/);
});

test('workflow 权限中途失败时事务回滚，撤权失败也不会提交部分 EXECUTE', async () => {
    const permissions = require('../lib/server/db/runtimePermissions');
    const ownerRole = 'pt_workflow_owner_0123456789abcdef';
    const migrationRole = 'pt_local_migrate_ci_0123456789ab';
    const installed = {
        present_0: true, present_1: true, present_2: true,
        present_3: true, present_4: true, present_5: true,
    };

    for (const failureStage of ['second-function-grant', 'membership-revoke']) {
        const calls = [];
        let functionGrants = 0;
        let failed = false;
        await assert.rejects(permissions.grantWorkflowRuntimePermissions({
            query: async (sql) => {
                calls.push(sql);
                if (sql.includes('to_regprocedure')) return { rows: [installed] };
                if (sql.includes('SELECT EXISTS')) return { rows: [{ present: false }] };
                if (sql.includes('current_user AS role')) return { rows: [{ role: ownerRole }] };
                if (sql.includes('SELECT NOT EXISTS')) return { rows: [{ absent: true }] };
                if (sql.startsWith('GRANT EXECUTE')) {
                    functionGrants += 1;
                    if (!failed && failureStage === 'second-function-grant' && functionGrants === 2) {
                        failed = true;
                        throw new Error('synthetic grant failure');
                    }
                }
                if (sql.startsWith('REVOKE') && failureStage === 'membership-revoke' && !failed) {
                    failed = true;
                    throw new Error('synthetic revoke failure');
                }
                return { rows: [{ public_read: true, execution_read: true, run_create: true, run_read: true }] };
            },
        }, 'pt_runtime_check_aabbcc', ownerRole, migrationRole));
        assert.ok(calls.includes('BEGIN'));
        assert.ok(calls.includes('ROLLBACK'));
        assert.ok(calls.includes('RESET ROLE'));
        assert.equal(calls.includes('COMMIT'), false);
    }

    const preexistingCalls = [];
    await assert.rejects(permissions.grantWorkflowWorkerPermission({
        query: async (sql) => {
            preexistingCalls.push(sql);
            if (sql.includes('to_regprocedure')) return { rows: [installed] };
            if (sql.includes('SELECT EXISTS')) return { rows: [{ present: true }] };
            return { rows: [] };
        },
    }, 'pt_worker_check_aabbcc', ownerRole, migrationRole), /WORKFLOW_OWNER_MEMBERSHIP_INVALID/);
    assert.equal(preexistingCalls.some((sql) => sql.startsWith('GRANT EXECUTE')), false);
    assert.ok(preexistingCalls.includes('ROLLBACK'));
});
