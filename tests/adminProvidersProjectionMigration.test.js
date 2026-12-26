'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { adminProvidersOwnerRole } = require('../lib/server/db/migrate');
const { grantAdminProvidersProjectionPermission, grantWebRuntimePermissions } = require('../lib/server/db/runtimePermissions');

const migration = fs.readFileSync(path.join(__dirname, '../drizzle/0036_admin_provider_instance_projection.sql'), 'utf8');
const runtimeRole = 'pt_runtime_offline_abcdef';

test('实例投影固定五列、启停过滤、C 排序和有界游标', () => {
    assert.match(migration, /RETURNS TABLE\(provider_instance_id uuid, slug text, display_name text, enabled boolean, config_version integer\)/);
    assert.match(migration, /FROM public\.provider_instances AS instance/);
    assert.match(migration, /p_enabled IS NULL OR instance\.enabled = p_enabled/);
    assert.match(migration, /p_limit IS NULL OR p_limit NOT BETWEEN 1 AND 50/);
    assert.match(migration, /instance\.slug COLLATE "C" > p_after_slug COLLATE "C"/);
    assert.match(migration, /ORDER BY instance\.slug COLLATE "C"\s+LIMIT \(p_limit \+ 1\)/);
    assert.doesNotMatch(migration, /\bJOIN\b|base_url|credential_ref|health_state|validation_state|provider_models|model_provider_bindings/i);
});

test('专用属主只有五列权限，函数撤销 PUBLIC 执行与临时 schema CREATE', () => {
    assert.match(adminProvidersOwnerRole('pt_acceptance_offline_abcdef'), /^pt_admin_providers_owner_[a-f0-9]{16}$/);
    assert.match(migration, /STABLE SECURITY DEFINER SET search_path = pg_catalog, pg_temp/);
    assert.match(migration, /REVOKE ALL ON FUNCTION public\.admin_provider_instances_read\(boolean, text, integer\) FROM PUBLIC/);
    assert.match(migration, /GRANT SELECT\(id,slug,display_name,enabled,config_version\) ON public\.provider_instances TO %I/);
    assert.match(migration, /OWNER TO %I[\s\S]+REVOKE CREATE ON SCHEMA public/);
});

test('授权只接受 Web 角色且核验固定函数执行权限，通用基线保持独立', async () => {
    const queries = [];
    const client = { async query(sql, params) { queries.push({ sql, params }); return { rows: [{ allowed: true }] }; } };
    await grantWebRuntimePermissions(client, runtimeRole);
    // #120 起 Web 基线需要读 `provider_instances` 的 5 列来拼路由快照（设计 D2），
    // 所以「基线里一个字都不许提 provider_instances」这条旧不变量收窄为：
    // 只能有这**一条**精确列级的 SELECT，且不得出现后台只读投影函数。
    // 仍然成立的部分：slug / display_name / base_url / credential_ref / health_state 一律读不到，
    // 后台 providers 页依旧只能经 `admin_provider_instances_read()` 投影。
    const webGrantSql = queries.map(({ sql }) => sql).join('\n');
    assert.ok(!/admin_provider_instances_read/.test(webGrantSql));
    const instanceGrants = queries.filter(({ sql }) => sql.includes('ON provider_instances'));
    assert.equal(instanceGrants.length, 1);
    assert.equal(instanceGrants[0].sql,
        `GRANT SELECT (id,enabled,adapter_type,config_version,credential_version) ON provider_instances TO "${runtimeRole}"`);
    queries.length = 0;
    await assert.rejects(grantAdminProvidersProjectionPermission(client, 'pt_worker_offline_abcdef'));
    assert.deepEqual(queries, []);
    await grantAdminProvidersProjectionPermission(client, runtimeRole);
    assert.equal(queries.length, 2);
    assert.equal(queries[0].sql, `GRANT EXECUTE ON FUNCTION public.admin_provider_instances_read(boolean, text, integer) TO "${runtimeRole}"`);
    assert.deepEqual(queries[1].params, [runtimeRole]);
    await assert.rejects(grantAdminProvidersProjectionPermission({ async query() { return { rows: [{ allowed: false }] }; } }, runtimeRole), /ADMIN_PROVIDERS_EXECUTE_GRANT_FAILED/);
});
