const test = require('node:test');
const assert = require('node:assert/strict');
const {
    ROUTE_SNAPSHOT_COLUMNS, grantWebRuntimePermissions,
} = require('../lib/server/db/runtimePermissions');

function recordingClient() {
    const statements = [];
    return {
        statements,
        async query(text) {
            statements.push(String(text));
            return { rows: [{ allowed: true }] };
        },
    };
}

async function grantsFor(role = 'pt_runtime_webtest_abcdef') {
    const client = recordingClient();
    await grantWebRuntimePermissions(client, role);
    return client.statements;
}

function grantFor(statements, table) {
    const match = statements.filter((sql) => sql.includes(`ON ${table} TO`));
    return match.map((sql) => {
        const columns = /\((.*?)\)\s+ON/.exec(sql);
        return { sql, columns: columns ? columns[1].split(',').map((entry) => entry.trim()) : [] };
    });
}

test('routing snapshot column set is defined once and reused', () => {
    // 三处（免费 Web / 收费 / 本地启动器）各写一份已漂移过一次，表象是「本地能提交、线上 42501」。
    assert.equal(ROUTE_SNAPSHOT_COLUMNS, 'logical_model_pk,route_snapshot,route_snapshot_version,route_snapshot_hash');
});

test('web role may write exactly the route snapshot columns on generation_tasks', async () => {
    const statements = await grantsFor();
    const snapshotGrants = statements.filter((sql) => sql.includes('ON generation_tasks') && sql.includes('route_snapshot'));
    assert.equal(snapshotGrants.length, 1);
    assert.match(snapshotGrants[0], new RegExp(`GRANT INSERT\\(${ROUTE_SNAPSHOT_COLUMNS}\\)`));
});

test('web role may read the binding metadata required to build a route snapshot', async () => {
    const statements = await grantsFor();

    const instances = grantFor(statements, 'provider_instances');
    assert.equal(instances.length, 1);
    for (const column of ['id', 'enabled', 'adapter_type', 'config_version', 'credential_version']) {
        assert.ok(instances[0].columns.includes(column), `provider_instances.${column} 应可读`);
    }

    const models = grantFor(statements, 'provider_models');
    assert.equal(models.length, 1);
    for (const column of ['id', 'upstream_model_name', 'media_type', 'operation_profile',
        'capabilities', 'request_mapping_version', 'response_mapping_version', 'validation_state', 'enabled']) {
        assert.ok(models[0].columns.includes(column), `provider_models.${column} 应可读`);
    }

    const bindings = grantFor(statements, 'model_provider_bindings');
    assert.equal(bindings.length, 1);
    for (const column of ['id', 'logical_model_pk', 'provider_model_id', 'priority', 'is_primary', 'enabled', 'binding_version']) {
        assert.ok(bindings[0].columns.includes(column), `model_provider_bindings.${column} 应可读`);
    }
});

test('web role still cannot read secrets, upstream addresses, or parameter mappings', async () => {
    const statements = await grantsFor();
    // 负例与正例同等重要：边界扩大一次没人拦，下次就会扩大到凭据。
    for (const forbidden of ['base_url', 'credential_ref', 'parameter_mapping', 'created_by', 'updated_by']) {
        assert.equal(
            statements.some((sql) => sql.includes(forbidden)),
            false,
            `Web 授权里不应出现 ${forbidden}`,
        );
    }
    // 三张目录表必须保持列级授权：表级 SELECT 会让 `has_table_privilege` 变 true，等于放开整表。
    for (const table of ['provider_instances', 'provider_models', 'model_provider_bindings']) {
        assert.equal(
            statements.some((sql) => new RegExp(`GRANT SELECT ON ${table}\\b`).test(sql)),
            false,
            `${table} 不得授予表级 SELECT`,
        );
    }
});

test('web role grant list stays deterministic in count so silent additions are noticed', async () => {
    // 这条不是洁癖：自由新增授权语句等于在没人看的时候改安全边界。
    // 真要新增就同时改这个数字并说明理由（#120 就是这么加的 4 条）。
    const statements = await grantsFor();
    assert.equal(statements.length, 21);
});
