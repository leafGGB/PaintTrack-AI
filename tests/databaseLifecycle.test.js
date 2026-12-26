const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { parseEnvironment } = require('../lib/server/env');
const { assertDistinctRuntimeIdentity, assertIsolatedTestTarget, assertMigrationIdentity, sameDatabaseTarget } = require('../lib/server/db/testIsolation');
const { migrateDatabase, migrationConfig } = require('../lib/server/db/migrate');

const runtime = 'postgres://runtime:secret@127.0.0.1:5433/painttrack_dev';
const migration = 'postgres://migrator:secret@127.0.0.1:5433/painttrack_dev';
const isolated = 'postgres://runtime:secret@127.0.0.1:5433/painttrack_test';

test('Web、Worker 与 Migration 必须使用同目标下彼此独立的身份', () => {
    const worker = 'postgres://worker:secret@127.0.0.1:5433/painttrack_dev';
    assert.deepEqual(assertDistinctRuntimeIdentity(runtime, worker).worker.username, 'worker');
    assert.throws(() => assertDistinctRuntimeIdentity(runtime, runtime), /identities must differ/);
    assert.throws(() => assertDistinctRuntimeIdentity(runtime, worker.replace('painttrack_dev', 'other')), /targets must match/);
    assert.throws(() => assertDistinctRuntimeIdentity(undefined, worker), /required/);
    assert.throws(() => assertDistinctRuntimeIdentity(runtime, undefined), /required/);
});

test('迁移必须显式使用同目标的独立身份，不能回退运行凭据', () => {
    assert.throws(() => assertMigrationIdentity(undefined, runtime), /MIGRATION_DATABASE_URL/);
    assert.throws(() => assertMigrationIdentity(runtime, runtime), /identities must differ/);
    assert.throws(() => assertMigrationIdentity(isolated, runtime), /targets must match/);
    assert.throws(() => assertMigrationIdentity(migration.replace('migrator', '%72untime'), runtime), /identities must differ/);
    assert.equal(assertMigrationIdentity(migration, runtime).database, 'painttrack_dev');
});

test('隔离守卫保留 loopback 实例地址并校验 URL 编码与连接参数', () => {
    assert.equal(sameDatabaseTarget(runtime, `postgres://other:other@127.0.0.1:5433/%70ainttrack_dev`), true);
    for (const host of ['localhost', 'localhost.', '127.0.0.2', '[::1]']) {
        assert.equal(sameDatabaseTarget(runtime, `postgres://other:other@${host}:5433/painttrack_dev`), false);
        assert.throws(() => assertIsolatedTestTarget({ testDatabaseUrl: isolated.replace('127.0.0.1', host), databaseUrl: isolated }), /must differ/);
    }
    for (const query of ['host=example.test', 'port=5555', 'database=other', 'user=admin', 'options=-csearch_path=evil', 'sslmode=disable&sslmode=require', 'application_name=x&host=localhost']) {
        assert.equal(parseEnvironment({ TEST_DATABASE_URL: `${isolated}?${query}` }).success, false);
        assert.throws(() => assertIsolatedTestTarget({ testDatabaseUrl: `${isolated}?${query}` }), /Invalid PostgreSQL/);
    }
    for (const value of ['not-a-url', isolated.replace('127.0.0.1', 'example.test'), isolated.replace('painttrack_test', 'painttrack_dev')]) {
        assert.throws(() => assertIsolatedTestTarget({ testDatabaseUrl: value }));
    }
    assert.throws(() => assertIsolatedTestTarget({ testDatabaseUrl: isolated, databaseUrl: 'broken' }));
    assert.throws(() => assertIsolatedTestTarget({ testDatabaseUrl: isolated, migrationDatabaseUrl: isolated }), /must differ/);
    assert.throws(() => assertIsolatedTestTarget({ testDatabaseUrl: isolated, databaseUrl: isolated.replace('127.0.0.1:5433', 'db.internal:6432') }), /must differ/);
    assert.throws(() => assertIsolatedTestTarget({ testDatabaseUrl: isolated, testMigrationDatabaseUrl: isolated }), /identities/);
});

test('本地验收索引检查保留列顺序、方向与非默认 NULL 排序', () => {
    const { expectedIndexColumns } = require('../scripts/accept-database-local');
    assert.equal(expectedIndexColumns([
        { expression: 'task_id', asc: true, nulls: 'last' },
        { expression: 'created_at', asc: false, nulls: 'last' },
        { expression: 'id', asc: false, nulls: 'last' },
    ]), 'task_id, created_at DESC NULLS LAST, id DESC NULLS LAST');
    assert.equal(expectedIndexColumns([
        { expression: 'created_at', asc: true, nulls: 'last' },
        { expression: 'id', asc: false, nulls: 'first' },
    ]), 'created_at, id DESC');
});

test('本地验收连接入口拒绝远端、覆盖参数及历史端口以外的目标', () => {
    const { localAdminUrl, localUrl } = require('../scripts/accept-database-local');
    assert.equal(new URL(localUrl(isolated)).hostname, '127.0.0.1');
    assert.equal(new URL(localUrl(isolated.replace('127.0.0.1', 'localhost'))).hostname, '127.0.0.1');
    assert.equal(new URL(localAdminUrl('postgres://admin:secret@127.0.0.1:5433/postgres')).pathname, '/postgres');
    for (const value of [isolated.replace('5433', '5432'), isolated.replace('127.0.0.1', 'remote.test'), `${isolated}?host=remote.test`]) {
        assert.throws(() => localUrl(value));
    }
    for (const value of [isolated, 'postgres://admin:secret@127.0.0.1:5433/template1', 'postgres://admin:secret@127.0.0.1:5433/%70ainttrack_dev']) {
        assert.throws(() => localAdminUrl(value), /postgres/);
    }
});

test('迁移配置缺失时 CLI 安全失败且无连接凭据输出', () => {
    const { spawnSync } = require('node:child_process');
    const env = { ...process.env, DATABASE_URL: runtime };
    delete env.MIGRATION_DATABASE_URL;
    const result = spawnSync(process.execPath, [path.join(__dirname, '../scripts/migrate.js')], { env, encoding: 'utf8' });
    assert.equal(result.status, 1);
    assert.match(result.stderr, /dedicated migration identity/);
    assert.doesNotMatch(result.stderr, /secret|postgres:\/\//);
});

test('所有数据库 URL 校验不回显凭据，新增迁移配置保持独立', () => {
    const result = parseEnvironment({ DATABASE_URL: runtime, MIGRATION_DATABASE_URL: migration, TEST_MIGRATION_DATABASE_URL: migration.replace('painttrack_dev', 'painttrack_test') });
    assert.equal(result.success, true);
    assert.equal(result.data.migrationDatabaseUrl, migration);
    for (const key of ['DATABASE_URL', 'TEST_DATABASE_URL', 'MIGRATION_DATABASE_URL', 'TEST_MIGRATION_DATABASE_URL']) {
        const invalid = parseEnvironment({ [key]: 'postgres://user:highly-secret@localhost/db?host=remote' });
        assert.equal(invalid.success, false);
        assert.doesNotMatch(invalid.errors.join(' '), /highly-secret/);
    }
});

for (const failure of ['none', 'connect', 'migration', 'unlock', 'admin-models-grant', 'admin-models-revoke']) {
    test(`迁移连接与 advisory lock 在 ${failure} 分支可靠关闭`, async () => {
        const events = [];
        class Client {
            constructor(options) { this.admin = options.application_name === 'painttrack-owner-preparation'; }
            async connect() { events.push(this.admin ? 'admin-connect' : 'connect'); if (failure === 'connect' && !this.admin) throw new Error('连接失败'); }
            async query(text) {
                events.push(text);
                if (failure === 'unlock' && text.includes('unlock')) throw new Error('解锁失败');
                if (failure === 'admin-models-grant' && text.startsWith('GRANT "pt_admin_models_owner_') && text.endsWith('WITH INHERIT FALSE, SET TRUE')) throw new Error('admin models grant failed');
                if (failure === 'admin-models-revoke' && text.startsWith('REVOKE "pt_admin_models_owner_')) throw new Error('admin models revoke failed');
                if (text.startsWith('SELECT current_database()')) return { rows: [{ database: 'painttrack_dev', username: 'migrator' }] };
                if (text.includes('FROM pg_catalog.pg_roles WHERE rolname = $1') && !text.includes('pg_auth_members')) {
                    return { rows: [{ rolcanlogin: false, rolinherit: false, rolsuper: false, rolcreatedb: false, rolcreaterole: false, rolreplication: false, rolbypassrls: false }] };
                }
                if (text.includes('FROM pg_catalog.pg_auth_members')) return { rows: [] };
                return { rows: [] };
            }
            async end() { events.push(this.admin ? 'admin-end' : 'end'); }
        }
        const action = migrateDatabase({ migrationDatabaseUrl: migration, databaseUrl: runtime, localDatabaseAdminUrl: 'postgres://admin:secret@127.0.0.1:5433/postgres' }, {
            Client,
            migrate: async (_db, config) => {
                assert.equal(config, migrationConfig);
                assert.ok(path.isAbsolute(config.migrationsFolder));
                events.push('migration');
                if (failure === 'migration') throw new Error('迁移失败');
            },
        });
        if (failure === 'none') await action;
        else if (failure === 'admin-models-revoke') {
            await assert.rejects(action, (error) => error.message === 'admin models revoke failed');
        } else await assert.rejects(action);
        assert.equal(events.at(-1), 'end');
        assert.equal(events.filter((value) => value === 'end').length, 1);
        assert.equal(events.some((value) => value.includes('unlock')), failure !== 'connect');
        const grant = events.find((value) => value.startsWith('GRANT "pt_admin_models_owner_') && value.endsWith('WITH INHERIT FALSE, SET TRUE'));
        const revoke = events.find((value) => value.startsWith('REVOKE "pt_admin_models_owner_'));
        assert.equal(Boolean(grant), failure !== 'connect');
        assert.equal(Boolean(revoke), failure !== 'connect');
        if (failure === 'migration' || failure === 'admin-models-revoke') {
            assert.ok(events.some((value) => value.startsWith('REVOKE "pt_admin_providers_owner_')));
            assert.ok(events.some((value) => value.startsWith('REVOKE "pt_ledger_owner_')));
            assert.ok(events.some((value) => value.includes('pg_advisory_unlock')));
        }
    });
}

test('最新 snapshot 与两个 schema 完整一致，历史迁移未被改写', async () => {
    const { generateDrizzleJson, generateMigration } = require('drizzle-kit/api');
    const journal = require('../drizzle/meta/_journal.json');
    const latest = journal.entries.at(-1);
    // snapshot 文件名跟随迁移的 tag 前缀，不能用 journal 下标推断：历史迁移 0009 已归档后，
    // idx 与 tag 编号不再相等（idx 10 对应 0011_provider_calls）。
    const latestSnapshotFile = latest.tag.split('_')[0];
    const snapshot = require(`../drizzle/meta/${latestSnapshotFile}_snapshot.json`);
    for (const name of ['schema.js', 'schema.cjs']) {
        const current = generateDrizzleJson(require(`../lib/server/db/${name}`), snapshot.id);
        current.id = snapshot.id;
        current.prevId = snapshot.prevId;
        assert.deepEqual(await generateMigration(snapshot, current), []);
    }
    // 从 journal 定位紧邻前驱，不能用 idx 推断含历史编号空洞的 snapshot 文件名。
    const previousPrefix = journal.entries.at(-2).tag.split('_')[0];
    const previousSnapshot = require(`../drizzle/meta/${previousPrefix}_snapshot.json`);
    assert.notEqual(snapshot.id, previousSnapshot.id);
    assert.equal(snapshot.prevId, previousSnapshot.id);
    const expectedSnapshot = generateDrizzleJson(require('../lib/server/db/schema.js'), previousSnapshot.id);
    expectedSnapshot.id = snapshot.id;
    expectedSnapshot.prevId = previousSnapshot.id;
    const generatedStatements = await generateMigration(previousSnapshot, expectedSnapshot);
    const migrationStatements = fs.readFileSync(path.join(migrationConfig.migrationsFolder, `${latest.tag}.sql`), 'utf8')
        .split('--> statement-breakpoint')
        .map((statement) => statement.replace(/^\s*--[^\n]*(?:\n|$)/gm, '').trim())
        .filter(Boolean);
    const schemaStatements = migrationStatements.filter((statement) => /^(?:CREATE TABLE|ALTER TABLE|CREATE (?:UNIQUE )?INDEX|DROP INDEX)\b/.test(statement));
    const extensionStatements = migrationStatements.filter((statement) => !schemaStatements.includes(statement));
    // 安全扩展（函数、触发器、授权）无法由 drizzle 生成器比对，只能逐条声明数量并由专项门禁与真实PG夹具覆盖。
    const expectedExtensions = { '0027_credit_settle_release': 8, '0028_credit_settlement_sweep': 4, '0029_credit_grant': 8, '0030_charged_task_submission': 6, '0031_verified_charge_amount': 3, '0032_admin_model_binding_projection': 4, '0033_trial_dispatch_log': 0, '0034_trial_dispatch_task_id': 0, '0035_resume_count': 0, '0036_admin_provider_instance_projection': 4, '0037_admin_pricing_version_projection': 6, '0038_admin_model_toggle': 4, '0039_admin_model_toggle_preview': 6, '0040_admin_audit_projection': 4, '0041_admin_provider_calls_projection': 4, '0042_admin_task_action_notes': 6, '0043_task_input_assets': 3, '0044_image_unit_pricing_wiring': 2, '0045_asset_expiry_retention': 4, '0046_asset_upload_rate_limit_bucket': 0, '0048_model_toggle_preserves_route_version': 4, '0051_cancel_settlement_boundary': 1, '0052_workflow_functions': 1, '0053_workflow_worker_readiness': 1 };
    // 启停函数的列级读取与"禁止整行读取"门禁固定在 0038；后续迁移不应让这两条断言失效。
    const toggleMigration = fs.readFileSync(path.join(migrationConfig.migrationsFolder, '0038_admin_model_toggle.sql'), 'utf8');
    assert.match(toggleMigration, /SELECT id,media_type,enabled,catalog_version INTO model_id,model_media_type,model_enabled,model_catalog_version/);
    assert.doesNotMatch(toggleMigration, /SELECT \* INTO model_row FROM public\.logical_models/);
    // 预览投影必须复用同一段主路由判定，不允许在 JS 侧另算一份。
    // 断言同样固定在 0039 文件：原先读的是"最新迁移"，一旦有更新的迁移就会静默变成检查错的对象。
    const previewMigration = fs.readFileSync(path.join(migrationConfig.migrationsFolder, '0039_admin_model_toggle_preview.sql'), 'utf8');
    assert.match(previewMigration, /CREATE FUNCTION public\.admin_model_toggle_preview\(p_model_id uuid\)/);
    assert.match(previewMigration, /pm\.validation_state = 'verified'/);
    assert.match(previewMigration, /pm\.media_type = p_media_type AND pi\.enabled/);
    assert.doesNotMatch(previewMigration, /GRANT SELECT[^;]*ON public\.(?:provider_models|provider_instances|model_provider_bindings) TO[^;]*pt_(?:local_)?runtime/);
    if (journal.entries.some(entry => entry.tag === '0048_model_toggle_preserves_route_version')) {
        const toggleMigration = fs.readFileSync(path.join(migrationConfig.migrationsFolder, '0048_model_toggle_preserves_route_version.sql'), 'utf8');
        assert.match(toggleMigration, /availability_version integer NOT NULL DEFAULT 1/);
        assert.match(toggleMigration, /availability_version = catalog_version/);
        assert.match(toggleMigration, /IF model_availability_version <> p_expected_version THEN/);
        assert.match(toggleMigration, /SET enabled=p_enabled, availability_version=next_version/);
        assert.doesNotMatch(toggleMigration, /SET enabled=p_enabled,\s*catalog_version=/);
        assert.match(toggleMigration, /'catalogVersion',model_catalog_version,'availabilityVersion',next_version/);
        const workerPrivilegeHarness = fs.readFileSync(path.join(__dirname, '../scripts/accept-database-local.js'), 'utf8');
        assert.match(workerPrivilegeHarness, /'catalog_version','availability_version','created_at'/);
        // Worker 的逻辑目录授权是整表 SELECT；schema 新列应反映在验收期望中。Web 仍仅列级 SELECT。
        // 0048 曾在真实 PG 上 42501：INHERIT FALSE 的 migration 必须显式 SET ROLE，
        // 且替换时临时持有 schema CREATE，不能靠扩大 migration 或 runtime 权限修复。
        assert.doesNotMatch(toggleMigration, /DROP FUNCTION/i);
        assert.match(toggleMigration, /pg_has_role\(CURRENT_USER, owner_name, 'SET'\)/);
        const replacement = toggleMigration.split('--> statement-breakpoint')
            .map(statement => statement.trim())
            .find(statement => statement.startsWith('DO $replace_admin_models$'));
        assert.ok(replacement, '两项替换必须位于 owner 切换保护块内');
        assert.equal((replacement.match(/CREATE OR REPLACE FUNCTION/g) || []).length, 2);
        const grantAt = replacement.indexOf('GRANT USAGE, CREATE ON SCHEMA public TO %I');
        const setAt = replacement.indexOf('SET ROLE %I');
        const firstReplaceAt = replacement.indexOf('CREATE OR REPLACE FUNCTION');
        const lastReplaceAt = replacement.lastIndexOf('CREATE OR REPLACE FUNCTION');
        const resetAt = replacement.indexOf('RESET ROLE;');
        const revokeCreateAt = replacement.indexOf('REVOKE CREATE ON SCHEMA public FROM %I');
        assert.ok(grantAt >= 0 && grantAt < setAt && setAt < firstReplaceAt);
        assert.ok(lastReplaceAt < resetAt && resetAt < revokeCreateAt);
        for (const signature of ['admin_model_toggle(uuid,uuid,boolean,integer,text,text,text,text)', 'admin_model_toggle_preview(uuid)']) {
            assert.ok(replacement.includes(`'public.${signature}'::pg_catalog.regprocedure`));
            const revokeAt = replacement.indexOf(`REVOKE ALL ON FUNCTION public.${signature} FROM PUBLIC`);
            assert.ok(lastReplaceAt < revokeAt && revokeAt < resetAt);
        }
        assert.equal((replacement.match(/actual_owner IS DISTINCT FROM owner_name/g) || []).length, 2);
        assert.match(replacement, /has_schema_privilege\(owner_name, 'public', 'CREATE'\)/);
    }
    if (journal.entries.some(entry => entry.tag === '0049_pricing_immediate_publication')) {
        const install = fs.readFileSync(path.join(migrationConfig.migrationsFolder, '0049_pricing_immediate_publication.sql'), 'utf8');
        assert.match(install, /SET LOCAL ROLE[\s\S]*CREATE OR REPLACE FUNCTION public\.pricing_guard_version/);
        assert.match(install, /IS DISTINCT FROM expected[\s\S]*UPDATE public\.pricing_versions SET cancelled_at_us[\s\S]*NEW\.effective_from_us := sampled/);
        assert.match(install, /session_user, 'cancelledVersionIds', targets/);
        assert.match(install, /REVOKE ALL ON FUNCTION public\.pricing_publish_immediate[^;]*FROM PUBLIC/);
        assert.match(install, /aclexplode\(p\.proacl\)[\s\S]*RESET ROLE[\s\S]*REVOKE CREATE ON SCHEMA/);
    }
    assert.equal(extensionStatements.length, ['0049_pricing_immediate_publication', '0050_image_price_head_read'].includes(latest.tag) ? 1 : expectedExtensions[latest.tag],
        `${latest.tag} 的安全扩展数量变化必须同步更新门禁与真实 PG fixture`);
    // Keep the cancellation ACL checks active after 0051 is no longer the latest migration.
    if (journal.entries.some(entry => entry.tag === '0051_cancel_settlement_boundary')) {
        const cancellation = fs.readFileSync(path.join(migrationConfig.migrationsFolder, '0051_cancel_settlement_boundary.sql'), 'utf8');
        assert.match(cancellation, /GRANT SELECT\(task_id,status,provider_job_id,last_error_code\) ON public\.provider_calls TO %I/);
        assert.match(cancellation, /SET LOCAL ROLE %I/);
        assert.match(cancellation, /RESET ROLE/);
        assert.match(cancellation, /REVOKE CREATE ON SCHEMA public FROM %I/);
        assert.match(cancellation, /REVOKE ALL ON FUNCTION public\.credit_task_outcome\(uuid, text\) FROM PUBLIC/);
        assert.match(cancellation, /REVOKE ALL ON FUNCTION public\.credit_finalize_task\(uuid, uuid, text\) FROM PUBLIC/);
        assert.match(cancellation, /REVOKE ALL ON FUNCTION public\.credit_pending_settlements\(integer\) FROM PUBLIC/);
        assert.doesNotMatch(cancellation, /GRANT (?:SELECT|INSERT|UPDATE|DELETE|ALL)[^;]*ON public\.provider_calls TO[^;]*(?:pt_runtime|pt_web|pt_worker|pt_cleanup)/i);
    }
    if (latest.tag === '0042_admin_task_action_notes') {
        const reviewMigration = fs.readFileSync(path.join(migrationConfig.migrationsFolder, latest.tag + '.sql'), 'utf8');
        assert.match(reviewMigration, /CREATE FUNCTION public\.admin_task_review_note\(/);
        assert.match(reviewMigration, /CREATE FUNCTION public\.admin_task_action_events_read\(/);
        assert.match(reviewMigration, /REVOKE ALL ON FUNCTION public\.admin_task_review_note\([^;]+FROM PUBLIC/);
        assert.match(reviewMigration, /REVOKE ALL ON FUNCTION public\.admin_task_action_events_read\([^;]+FROM PUBLIC/);
        assert.match(reviewMigration, /ALTER FUNCTION public\.admin_task_review_note\([^;]+OWNER TO %I/);
        assert.match(reviewMigration, /ALTER FUNCTION public\.admin_task_action_events_read\([^;]+OWNER TO %I/);
        assert.match(reviewMigration, /SECURITY DEFINER SET search_path = pg_catalog, pg_temp/);
        assert.match(reviewMigration, /GRANT UPDATE\(status\) ON public\.generation_tasks TO %I/);
        assert.doesNotMatch(reviewMigration, /GRANT UPDATE\((?!status\))[^;]*ON public\.generation_tasks TO %I/);
        assert.match(reviewMigration, /idempotency_key_conflict/);
        assert.match(reviewMigration, /task_action_conflict/);
        assert.doesNotMatch(reviewMigration, /GRANT (?:SELECT|INSERT|UPDATE|DELETE)[^;]*admin_task_action_(?:events|requests) TO[^;]*runtime/i);
    }
    if (latest.tag === '0044_image_unit_pricing_wiring') {
        const wiring = fs.readFileSync(path.join(migrationConfig.migrationsFolder, latest.tag + '.sql'), 'utf8');
        // 这是本项目第一条「替换已有 owner 函数」的迁移，不新建函数、不 DROP。
        // DROP 要求属主且会连 ACL 一起丢；替换必须走 CREATE OR REPLACE。
        assert.doesNotMatch(wiring, /DROP FUNCTION/i);
        assert.equal((wiring.match(/CREATE OR REPLACE FUNCTION/g) || []).length, 2);
        // 每个 DO 块都必须：校验可 SET ROLE → 临时给 schema CREATE → SET ROLE → 替换 → 收回 CREATE。
        // 少了 schema CREATE 那一步，SET ROLE 之后立刻 42501（实测踩过）。
        assert.equal((wiring.match(/pg_has_role\(CURRENT_USER, owner_name, 'SET'\)/g) || []).length, 2);
        assert.equal((wiring.match(/GRANT USAGE, CREATE ON SCHEMA public TO %I/g) || []).length, 2);
        assert.equal((wiring.match(/REVOKE CREATE ON SCHEMA public FROM %I/g) || []).length, 2);
        // 替换后复核属主：CREATE OR REPLACE 不改 owner，但这条断言能挡住「误改成新建函数」。
        assert.equal((wiring.match(/pg_get_userbyid\(p\.proowner\)/g) || []).length, 2);
        // 模板白名单必须三个都认，否则 image_unit_quantity 分支永远走不到。
        assert.match(wiring, /template NOT IN \('image_resolution_quantity', 'image_unit_quantity', 'video_duration_fps'\)/);
        // 数据库侧复算必须同时认图生图，0030 写于 #97 之前，从来就不认识 image.edit。
        assert.equal((wiring.match(/task_type IN \('image\.generate','image\.edit'\)/g) || []).length, 2);
        // 单价校验与 JS decimal() 对齐：无符号、无前导零、最多 18 位。
        assert.match(wiring, /\^\(0\|\[1-9\]\[0-9\]\*\)\$/);
        assert.match(wiring, /length\(unit_price\) > 18/);
    }
    if (latest.tag === '0046_asset_upload_rate_limit_bucket') {
        const uploadRateLimit = fs.readFileSync(path.join(migrationConfig.migrationsFolder, latest.tag + '.sql'), 'utf8');
        assert.match(uploadRateLimit, /DROP CONSTRAINT "auth_rate_limits_bucket_check"/);
        assert.match(uploadRateLimit, /asset-upload:\[0-9a-f\]\{8\}-\[0-9a-f\]\{4\}-\[1-8\]\[0-9a-f\]\{3\}-\[89ab\]\[0-9a-f\]\{3\}-\[0-9a-f\]\{12\}/);
    }
    if (latest.tag === '0045_asset_expiry_retention') {
        const retention = fs.readFileSync(path.join(migrationConfig.migrationsFolder, latest.tag + '.sql'), 'utf8');
        // 只加列与部分索引，不改既有状态机；过期软删必须有受控入口。
        assert.match(retention, /ALTER TABLE "assets" ADD COLUMN "expires_at" timestamp with time zone/);
        assert.match(retention, /CREATE INDEX "assets_expiry_pending_idx" ON "assets" USING btree \("expires_at"\) WHERE "assets"\."status" = 'ready'/);
        assert.match(retention, /CREATE FUNCTION public\.expire_ready_assets\(p_limit integer\)/);
        assert.match(retention, /SECURITY DEFINER SET search_path = pg_catalog, pg_temp/);
        assert.match(retention, /REVOKE ALL ON FUNCTION public\.expire_ready_assets\(integer\) FROM PUBLIC/);
        assert.match(retention, /ALTER FUNCTION public\.expire_ready_assets\(integer\) OWNER TO %I/);
        // 认领条件必须自带「未到期不选、有活跃引用不选」，不能依赖调用方传参。
        assert.match(retention, /a\.expires_at <= pg_catalog\.now\(\)/);
        assert.match(retention, /r\.released_at IS NULL/);
        // 这条迁移的关键约束：**不得**给运行角色开 status 写权限。
        // 清理角色「只删二进制、不改状态机」是被负例测过的边界（asset-purge-postgres.cjs），
        // 所以写权限只能补给它自己的属主，并且只能经 pg_catalog.format 动态授予。
        assert.doesNotMatch(retention, /^[ \t]*GRANT[^;]*ON public\.assets TO/im);
        assert.doesNotMatch(retention, /^[ \t]*GRANT[^;]*ON assets TO/im);
        assert.match(retention, /GRANT UPDATE\(status,deleted_at,updated_at\) ON public\.assets TO %I/);
    }
    if (latest.tag === '0043_task_input_assets') {
        const inputMigration = fs.readFileSync(path.join(migrationConfig.migrationsFolder, latest.tag + '.sql'), 'utf8');
        // 复合外键引用父表 (id, owner_id)：唯一索引必须先于外键建立，否则真实执行时报 42830。
        const uniqueAssets = inputMigration.indexOf('CREATE UNIQUE INDEX "assets_id_owner_unique"');
        const uniqueTasks = inputMigration.indexOf('CREATE UNIQUE INDEX "generation_tasks_id_owner_unique"');
        const firstForeignKey = inputMigration.indexOf('ADD CONSTRAINT "task_input_assets_');
        assert.ok(uniqueAssets > -1 && uniqueTasks > -1 && firstForeignKey > -1);
        assert.ok(uniqueAssets < firstForeignKey && uniqueTasks < firstForeignKey,
            '父表唯一索引必须先于复合外键创建');
        // 唯一事实来源是引用行，不允许在 assets 上另加计数器作为第二套真相。
        assert.doesNotMatch(inputMigration, /ALTER TABLE "assets" ADD COLUMN "(?:pin|ref_count|reference_count)"/i);
        // 软删除必须被数据库拦住，而不是只靠调用方记得检查。
        assert.match(inputMigration, /CREATE FUNCTION public\.assets_reject_active_task_input_delete\(\)/);
        assert.match(inputMigration, /SECURITY DEFINER SET search_path = pg_catalog, pg_temp/);
        assert.match(inputMigration, /CREATE TRIGGER assets_reject_active_task_input_delete\s+BEFORE UPDATE OF status ON public\.assets/);
        assert.match(inputMigration, /ASSET_HAS_ACTIVE_TASK_REFERENCE/);
        assert.match(inputMigration, /REVOKE ALL ON FUNCTION public\.assets_reject_active_task_input_delete\(\) FROM PUBLIC/);
        // 本迁移只建立 schema 不变量；未接线前不给任何运行角色开放引用表，
        // 避免"有权限但没人用、接线时又忘了收"的权限漂移。
        assert.doesNotMatch(inputMigration, /GRANT [^;]*ON (?:TABLE )?(?:public\.)?task_input_assets TO/i);
    }
    const normalizeStatement = (statement) => statement
        .replace(/;\s*$/, '')
        .replace(/"admin_model_toggle_requests"/g, 'admin_model_toggle_requests')
        .replace(/"admin_task_action_events"/g, 'admin_task_action_events')
        .replace(/"admin_task_action_requests"/g, 'admin_task_action_requests')
        .replace(/"admin_task_action_events\."/g, 'admin_task_action_events.')
        .replace(/"admin_task_action_requests\."/g, 'admin_task_action_requests.')
        .replace(/"admin_task_action_requests_pkey"/g, 'admin_task_action_requests_pkey')
        .replace(/"admin_task_action_events_[a-z_]+"/g, (name) => name.slice(1, -1))
        .replace(/"admin_task_action_requests_[a-z_]+"/g, (name) => name.slice(1, -1))
        .replace(/"actor_user_id"/g, 'actor_user_id')
        .replace(/"idempotency_key"/g, 'idempotency_key')
        .replace(/"request_hash"/g, 'request_hash')
        .replace(/"model_id"/g, 'model_id')
        .replace(/"enabled"/g, 'enabled')
        .replace(/"catalog_version"/g, 'catalog_version')
        .replace(/"availability_version"/g, 'availability_version')
        .replace(/"logical_models_availability_version_check"/g, 'logical_models_availability_version_check')
        .replace(/"admin_model_toggle_requests_availability_version_check"/g, 'admin_model_toggle_requests_availability_version_check')
        .replace(/"audit_event_id"/g, 'audit_event_id')
        .replace(/"response"/g, 'response')
        .replace(/"created_at"/g, 'created_at')
        .replace(/"admin_model_toggle_requests_pkey"/g, 'admin_model_toggle_requests_pkey')
        .replace(/"admin_model_toggle_requests_idempotency_key_check"/g, 'admin_model_toggle_requests_idempotency_key_check')
        .replace(/"admin_model_toggle_requests_request_hash_check"/g, 'admin_model_toggle_requests_request_hash_check')
        .replace(/"admin_model_toggle_requests_catalog_version_check"/g, 'admin_model_toggle_requests_catalog_version_check')
        .replace(/"admin_model_toggle_requests_response_object_check"/g, 'admin_model_toggle_requests_response_object_check')
        .replace(/timestamp with time zone/g, 'timestamptz')
        .replace(/DEFAULT clock_timestamp\(\)/g, 'DEFAULT pg_catalog.clock_timestamp()')
        .replace(/ON DELETE restrict ON UPDATE no action/g, 'ON DELETE RESTRICT ON UPDATE NO ACTION')
        .replace(/"public"\."(admin_model_toggle_requests|logical_models|generation_tasks|pricing_quotes)"/g, '$1')
        .replace(/\bpublic\.(admin_model_toggle_requests|logical_models|generation_tasks|pricing_quotes)\b/g, '$1')
        .replace(/"(admin_model_toggle_requests|logical_models|generation_tasks|pricing_quotes)"/g, '$1')
        .replace(/"(?:admin_model_toggle_requests|logical_models|generation_tasks|pricing_quotes)"\."([a-z_]+)"/g, '"$1"')
        .replace(/\b(admin_model_toggle_requests|logical_models)\.availability_version\b/g, 'availability_version')
        .replace(/integer NOT NULL DEFAULT 1/g, 'integer DEFAULT 1 NOT NULL')
        .replace(/\s+WHERE (?:pricing_quotes\.)?"?task_id"? IS NOT NULL\s*$/, '')
        .replace(/\s+/g, ' ')
        .trim();
    assert.deepEqual(
        generatedStatements.map(normalizeStatement).sort(),
        schemaStatements.map(normalizeStatement).sort(),
    );
    const crypto = require('node:crypto');
    const original = {
        '0000_initial.sql': 'b4e0497804e46e0a0b0b8c31975b062152d551bac49c3c2e80932567b4085dcd',
        '0001_generation_tasks.sql': '480ca5ffc3bcb280e9e5ddb3ec1f9f60ba4828736c343a359994a48914ec2747',
        '0002_assets.sql': '96b33e8f7d2a4014b9981744de43b11ed2af66a11a0dd49ceb879cabb4d91106',
    };
    // 迁移链必须单调递增，且 migrations 目录里的 SQL 与 journal 记录一一对应，不能有孤儿文件或漏记。
    const migrationFiles = fs.readdirSync(migrationConfig.migrationsFolder)
        .filter((name) => name.endsWith('.sql'))
        .sort();
    assert.deepEqual(
        journal.entries.map((entry) => `${entry.tag}.sql`).sort(),
        migrationFiles,
    );
    for (let i = 0; i < journal.entries.length; i++) {
        const entry = journal.entries[i];
        assert.equal(entry.idx, i);
        if (i) assert.ok(entry.when > journal.entries[i - 1].when);
        assert.ok(fs.existsSync(path.join(migrationConfig.migrationsFolder, `${entry.tag}.sql`)));
    }
    for (const [name, hash] of Object.entries(original)) {
        assert.equal(crypto.createHash('sha256').update(fs.readFileSync(path.join(migrationConfig.migrationsFolder, name))).digest('hex'), hash);
    }
    assert.equal(Object.keys(snapshot.tables['public.assets'].checkConstraints).length, 9);
    const taskChecks = snapshot.tables['public.generation_tasks'].checkConstraints;
    const priorTaskChecks = require('../drizzle/meta/0050_snapshot.json').tables['public.generation_tasks'].checkConstraints;
    assert.ok(priorTaskChecks.generation_tasks_cancel_request_check);
    assert.deepEqual(Object.keys(taskChecks).sort(), Object.keys(priorTaskChecks)
        .filter(name => name !== 'generation_tasks_cancel_request_check').sort());
    assert.equal(Object.keys(snapshot.tables['public.task_input_assets'].checkConstraints).length, 4);
    assert.deepEqual(Object.keys(snapshot.tables['public.task_input_assets'].foreignKeys).sort(),
        ['task_input_assets_asset_owner_fk', 'task_input_assets_task_owner_fk']);
    assert.equal(Object.keys(require('../drizzle/meta/0015_snapshot.json').tables['public.generation_tasks'].checkConstraints).length, 10);
    assert.match(snapshot.tables['public.logical_models'].checkConstraints.logical_models_template_pair_check.value, /capability_template_version.*IS NOT NULL/);
    assert.match(snapshot.tables['public.logical_models'].checkConstraints.logical_models_schema_pair_check.value, /parameter_schema_version.*IS NOT NULL/);
    assert.match(snapshot.tables['public.generation_tasks'].checkConstraints.generation_tasks_route_snapshot_consistency_check.value, /route_snapshot_version.*IS NOT NULL.*route_snapshot_hash.*IS NOT NULL.*logical_model_pk.*IS NOT NULL/);
    assert.ok(snapshot.tables['public.__painttrack_schema_version']);
});

test('运行连接关闭可重入，关闭期间不新建连接，失败不泄露环境', async () => {
    const vm = require('node:vm');
    let created = 0;
    let ended = 0;
    let finish;
    class Pool {
        constructor() { created++; }
        end() { ended++; return new Promise((resolve) => { finish = resolve; }); }
    }
    const sandboxModule = { exports: {} };
    vm.runInNewContext(fs.readFileSync(path.join(__dirname, '../lib/server/db/index.js'), 'utf8'), {
        module: sandboxModule,
        require(name) {
            if (name === 'pg') return { Pool };
            if (name === 'drizzle-orm/node-postgres') return { drizzle: (pool) => ({ pool, execute: async () => { throw new Error('secret'); } }) };
            if (name === 'drizzle-orm') return { sql: () => 'select 1' };
            if (name === '../env') return { getEnvironment: () => ({ databaseUrl: runtime }) };
            throw new Error('意外依赖');
        },
    });
    const db = sandboxModule.exports;
    assert.equal((await db.checkDatabaseHealth()).status, 'unavailable');
    const first = db.closeDatabase();
    const second = db.closeDatabase();
    assert.throws(() => db.getDatabase(), /closing/);
    assert.equal(ended, 1);
    finish();
    await Promise.all([first, second]);
    db.getDatabase();
    assert.equal(created, 2);
    const third = db.closeDatabase();
    finish();
    await third;
    await db.closeDatabase();
    assert.equal(ended, 2);
});
