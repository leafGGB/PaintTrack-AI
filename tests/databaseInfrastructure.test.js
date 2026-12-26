const test = require('node:test');
const assert = require('node:assert/strict');
const { parseEnvironment } = require('../lib/server/env');
const { sameDatabaseTarget } = require('../lib/server/db/testIsolation');
const { getTableConfig, PgDialect } = require('drizzle-orm/pg-core');
const { checkPostgresWorkers, localUrl } = require('../scripts/accept-database-local');

test('本地真实 Worker 验收拒绝远端、错误端口和非本次生成格式的运行目标', async () => {
    const urls = [
        'postgres://runtime:unused@remote.invalid:5433/pt_acceptance_local_abcdef',
        'postgres://runtime:unused@127.0.0.1:5432/pt_acceptance_local_abcdef',
        'postgres://pt_runtime_local_abcdef:unused@127.0.0.1:5433/painttrack_dev',
        'postgres://admin:unused@127.0.0.1:5433/pt_acceptance_local_abcdef',
        'postgres://pt_runtime_other_abcdef:unused@127.0.0.1:5433/pt_acceptance_local_abcdef',
    ];
    for (const runtimeUrl of urls) {
        await assert.rejects(checkPostgresWorkers({ runtimeUrl, record() { assert.fail('禁止目标不应启动验收'); } }));
    }
    assert.equal(new URL(localUrl('postgres://runtime:unused@localhost:5433/painttrack_test')).hostname, '127.0.0.1');
});

for (const entry of ['schema.js', 'schema.cjs']) {
    test(`${entry} resolves table configurations and asset checks without a database`, () => {
        const schema = require(`../lib/server/db/${entry}`);
        const assets = getTableConfig(schema.assets);

        assert.equal(assets.name, 'assets');
        assert.deepEqual(assets.checks.map((constraint) => constraint.name).sort(), [
            'assets_abandoned_state_check',
            'assets_checksum_sha256_format_check',
            'assets_deleted_at_consistency_check',
            'assets_media_type_check',
            'assets_purge_attempts_check',
            'assets_purge_state_check',
            'assets_size_bytes_check',
            'assets_status_check',
            'assets_status_storage_consistency_check',
        ]);
        assert.equal(getTableConfig(schema.generationTasks).name, 'generation_tasks');
        assert.equal(getTableConfig(schema.providerCalls).name, 'provider_calls');
        assert.equal(getTableConfig(schema.providerInstances).name, 'provider_instances');
        assert.equal(getTableConfig(schema.providerModels).name, 'provider_models');
        assert.equal(getTableConfig(schema.logicalModels).name, 'logical_models');
        assert.equal(getTableConfig(schema.modelProviderBindings).name, 'model_provider_bindings');
        assert.equal(getTableConfig(schema.providerConfigAuditEvents).name, 'provider_config_audit_events');
        assert.equal(getTableConfig(schema.authSessions).name, 'auth_sessions');
        assert.equal(getTableConfig(schema.adminMfaFactors).name, 'admin_mfa_factors');
        assert.equal(getTableConfig(schema.adminRecoveryCodes).name, 'admin_recovery_codes');
        assert.equal(getTableConfig(schema.schemaVersion).name, '__painttrack_schema_version');
    });
}

const workflowSchema = require('../lib/server/db/schema');
const columnNames = (columns) => columns.map((column) => column.name);
const dialect = new PgDialect();
const checkSql = (config, name) => {
    const constraint = config.checks.find((entry) => entry.name === name);
    assert.ok(constraint, `missing CHECK ${name}`);
    return dialect.sqlToQuery(constraint.value).sql.replace(/\s+/g, ' ').trim();
};

test('工作流模板按版本标识并分开公开 schema 与内部 definition', () => {
    const templates = getTableConfig(workflowSchema.workflowTemplates);
    assert.equal(templates.name, 'workflow_templates');
    assert.deepEqual(templates.primaryKeys.map((key) => columnNames(key.columns)), [['template_id', 'template_version']]);
    assert.deepEqual(templates.columns.filter((column) => !column.notNull).map((column) => column.name), ['published_at', 'disabled_at']);
    const jsonColumns = templates.columns.filter((column) => column.getSQLType() === 'jsonb');
    assert.deepEqual(columnNames(jsonColumns), ['public_schema', 'definition']);
    const shape = checkSql(templates, 'workflow_templates_json_shape_check');
    for (const column of jsonColumns) assert.ok(shape.includes(`jsonb_typeof("workflow_templates"."${column.name}") = 'object'`));
    assert.ok(checkSql(templates, 'workflow_templates_definition_hash_check').includes('^[0-9a-f]{64}$'));
});

test('工作流模板时间约束区分草稿、发布和停用，停用保留发布时间', () => {
    const templates = getTableConfig(workflowSchema.workflowTemplates);
    const lifecycle = checkSql(templates, 'workflow_templates_lifecycle_check').replaceAll('"workflow_templates".', '');
    assert.deepEqual(lifecycle.split(' OR '), [
        `("status" = 'draft' AND "published_at" IS NULL AND "disabled_at" IS NULL)`,
        `("status" = 'published' AND "published_at" IS NOT NULL AND "published_at" >= "created_at" AND "disabled_at" IS NULL)`,
        `("status" = 'disabled' AND "published_at" IS NOT NULL AND "published_at" >= "created_at" AND "disabled_at" IS NOT NULL AND "disabled_at" >= "published_at")`,
    ]);
});

test('工作流 run 用版本外键和复合 owner 外键关联模板、任务与输出', () => {
    const runs = getTableConfig(workflowSchema.workflowRuns);
    assert.equal(runs.name, 'workflow_runs');
    const references = runs.foreignKeys.map((fk) => {
        const { columns, foreignColumns, foreignTable } = fk.reference();
        return [columnNames(columns), getTableConfig(foreignTable).name, columnNames(foreignColumns), fk.onDelete];
    });
    assert.deepEqual(references, [
        [['template_id', 'template_version'], 'workflow_templates', ['template_id', 'template_version'], 'restrict'],
        [['task_id', 'owner_id'], 'generation_tasks', ['id', 'owner_id'], 'restrict'],
        [['output_asset_id', 'owner_id'], 'assets', ['id', 'owner_id'], 'restrict'],
    ]);
    assert.equal(runs.columns.find((column) => column.name === 'id')?.primary, true);
    assert.deepEqual(runs.columns.filter((column) => !column.notNull).map((column) => column.name), ['output_asset_id']);
    assert.deepEqual(columnNames(runs.columns), [
        'id', 'owner_id', 'template_id', 'template_version', 'contract_version', 'definition_hash',
        'catalog_policy_version', 'pricing_policy_version', 'task_id', 'idempotency_key_hash',
        'request_fingerprint', 'output_asset_id', 'created_at',
    ]);
});

test('工作流 run 约束单任务、owner 作用域幂等以及稳定的历史分页顺序', () => {
    const runs = getTableConfig(workflowSchema.workflowRuns);
    const indexes = new Map(runs.indexes.map(({ config }) => [config.name, config]));
    for (const [name, columns] of [
        ['workflow_runs_task_unique', ['task_id']],
        ['workflow_runs_owner_key_unique', ['owner_id', 'idempotency_key_hash']],
        ['workflow_runs_id_owner_unique', ['id', 'owner_id']],
    ]) {
        const config = indexes.get(name);
        assert.equal(config?.unique, true);
        assert.deepEqual(columnNames(config.columns), columns);
    }
    const history = indexes.get('workflow_runs_owner_history_idx');
    assert.deepEqual(history.columns.map((column) => [column.name, column.indexConfig.order]), [
        ['owner_id', 'asc'], ['created_at', 'desc'], ['id', 'desc'],
    ]);
    const hashes = checkSql(runs, 'workflow_runs_hashes_check');
    for (const column of ['definition_hash', 'idempotency_key_hash', 'request_fingerprint']) {
        assert.ok(hashes.includes(`"workflow_runs"."${column}" ~ '^[0-9a-f]{64}$'`));
    }
    for (const config of [runs, getTableConfig(workflowSchema.workflowTemplates)]) {
        const versions = checkSql(config, `${config.name}_versions_check`);
        for (const column of ['template_version', 'contract_version', 'catalog_policy_version', 'pricing_policy_version']) {
            assert.ok(versions.includes(`"${config.name}"."${column}" > 0`));
        }
        const createdAt = config.columns.find((column) => column.name === 'created_at');
        assert.equal(dialect.sqlToQuery(createdAt.default).sql, 'clock_timestamp()');
    }
});

const validDatabaseUrl = 'postgresql://painttrack:local-only@127.0.0.1:5432/painttrack_dev';

test('database URLs are optional at startup and accept PostgreSQL schemes', () => {
    const result = parseEnvironment({
        DATABASE_URL: validDatabaseUrl,
        TEST_DATABASE_URL: 'postgres://painttrack_test:local-only@127.0.0.1:5432/painttrack_test',
    });

    assert.equal(result.success, true);
    assert.equal(result.data.databaseUrl, validDatabaseUrl);
    assert.match(result.data.testDatabaseUrl, /^postgres:/);
});

test('rejects non-PostgreSQL and malformed database URLs without echoing credentials', () => {
    const result = parseEnvironment({ DATABASE_URL: 'https://user:secret@example.test/db' });

    assert.equal(result.success, false);
    assert.match(result.errors[0], /DATABASE_URL must use postgres or postgresql/);
    assert.doesNotMatch(result.errors.join(' '), /secret|user/);
});

test('database target isolation ignores credential and query-string differences', () => {
    assert.equal(
        sameDatabaseTarget(
            'postgresql://dev:secret@localhost:5432/painttrack?sslmode=disable',
            'postgres://test:other@localhost/painttrack?application_name=integration'
        ),
        true
    );
    assert.equal(
        sameDatabaseTarget(validDatabaseUrl, 'postgresql://painttrack_test:local-only@127.0.0.1:5432/painttrack_test'),
        false
    );
    assert.equal(sameDatabaseTarget(undefined, validDatabaseUrl), false);
});

test('database URL validation remains independent from the other server settings', () => {
    const result = parseEnvironment({
        NODE_ENV: 'test',
        PORT: '4000',
        DATABASE_URL: validDatabaseUrl,
    });

    assert.equal(result.success, true);
    assert.equal(result.data.port, 4000);
    assert.equal(result.data.databaseUrl, validDatabaseUrl);
});
