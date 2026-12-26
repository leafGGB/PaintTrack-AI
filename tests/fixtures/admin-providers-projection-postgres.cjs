'use strict';

const assert = require('node:assert/strict');
const { randomUUID } = require('node:crypto');
const { adminProvidersOwnerRole } = require('../../lib/server/db/migrate');
const { grantAdminProvidersProjectionPermission } = require('../../lib/server/db/runtimePermissions');

const signature = 'public.admin_provider_instances_read(boolean, text, integer)';

function expectSqlState(expected) {
    return error => {
        const candidate = error?.code;
        const actual = typeof candidate === 'string' && /^[0-9A-Z]{5}$/.test(candidate) ? candidate : 'unknown';
        assert.equal(actual, expected, 'Unexpected PostgreSQL SQLSTATE');
        return true;
    };
}

async function queryProjection(pool, enabled, afterSlug, limit) {
    const result = await pool.query(
        `SELECT provider_instance_id, slug, display_name, enabled, config_version
           FROM public.admin_provider_instances_read($1::boolean, $2::text, $3::integer)`,
        [enabled, afterSlug, limit],
    );
    return result.rows;
}

async function checkProvidersProjection(ownerClient, webPool, { database, runtimeRole }, record, withProjectionAdmin) {
    const suffix = /^pt_acceptance_([a-z0-9]+_[a-f0-9]{6})$/.exec(database)?.[1];
    assert.ok(suffix);
    assert.equal(runtimeRole, `pt_runtime_${suffix}`);
    assert.equal(typeof withProjectionAdmin, 'function');

    const ownerRole = adminProvidersOwnerRole(database);
    const identity = await webPool.query('SELECT current_database() AS db, current_user AS role, session_user AS session');
    assert.deepEqual(identity.rows[0], { db: database, role: runtimeRole, session: runtimeRole });

    const acl = (await ownerClient.query(`
        SELECT p.prosecdef AS definer, p.provolatile AS volatility, p.proconfig AS config,
               r.rolname AS owner, r.rolcanlogin AS login, r.rolinherit AS inherit,
               r.rolcreaterole AS create_role, r.rolcreatedb AS create_db,
               r.rolbypassrls AS bypass_rls,
               has_schema_privilege(r.oid, 'public', 'CREATE') AS ddl,
               EXISTS (SELECT 1 FROM pg_auth_members WHERE roleid = r.oid OR member = r.oid) AS memberships,
               EXISTS (SELECT 1 FROM aclexplode(coalesce(p.proacl, acldefault('f', p.proowner)))
                       WHERE grantee = 0 AND privilege_type = 'EXECUTE') AS public_execute
          FROM pg_proc p
          JOIN pg_roles r ON r.oid = p.proowner
         WHERE p.oid = $1::regprocedure`, [signature])).rows[0];
    assert.deepEqual(acl, {
        definer: true,
        volatility: 's',
        config: ['search_path=pg_catalog, pg_temp'],
        owner: ownerRole,
        login: false,
        inherit: false,
        create_role: false,
        create_db: false,
        bypass_rls: false,
        ddl: false,
        memberships: false,
        public_execute: false,
    });

    const ownerColumns = (await ownerClient.query(`SELECT attname AS column_name
        FROM pg_catalog.pg_attribute
       WHERE attrelid = 'public.provider_instances'::regclass AND attnum > 0 AND NOT attisdropped
         AND has_column_privilege($1, attrelid, attnum, 'SELECT')
       ORDER BY attnum`, [ownerRole])).rows.map(row => row.column_name);
    assert.deepEqual(ownerColumns, ['id', 'slug', 'display_name', 'enabled', 'config_version']);
    assert.equal((await ownerClient.query('SELECT has_function_privilege($1, $2, \'EXECUTE\') AS allowed', [runtimeRole, signature])).rows[0].allowed, true);
    assert.equal((await ownerClient.query('SELECT has_function_privilege($1, $2, \'EXECUTE\') AS allowed', ['pt_migrate_' + suffix, signature])).rows[0].allowed, false);
    assert.equal((await ownerClient.query("SELECT has_function_privilege($1, 'public.admin_model_bindings_read(uuid[])', 'EXECUTE') AS allowed", [runtimeRole])).rows[0].allowed, true);
    for (const privilege of ['SELECT', 'INSERT', 'UPDATE', 'DELETE']) {
        assert.equal((await webPool.query('SELECT has_table_privilege(current_user, $1, $2) AS allowed', ['public.provider_instances', privilege])).rows[0].allowed, false);
    }
    await assert.rejects(webPool.query('SELECT id FROM public.provider_instances LIMIT 1'), expectSqlState('42501'));
    record('providers-acl', 'passed');

    const ids = [randomUUID(), randomUUID(), randomUUID(), randomUUID()];
    const rows = [
        [ids[0], 'alpha-provider', 'Alpha Provider', true, 3],
        [ids[1], 'bravo-provider', 'Bravo Provider', false, 4],
        [ids[2], 'charlie-provider', 'Charlie Provider', true, 7],
        [ids[3], 'zulu-provider', 'Zulu Provider', false, 9],
    ];
    try {
        for (const row of rows) {
            await ownerClient.query(`INSERT INTO public.provider_instances
                (id, slug, display_name, adapter_type, base_url, credential_ref, enabled, config_version)
                VALUES ($1, $2, $3, 'test-only', 'https://fixture.invalid', 'fixture-private-reference', $4, $5)`, row);
        }

        const all = await queryProjection(webPool, null, null, 2);
        assert.deepEqual(all.map(row => row.slug), ['alpha-provider', 'bravo-provider', 'charlie-provider']);
        assert.deepEqual(Object.keys(all[0]).sort(), ['config_version', 'display_name', 'enabled', 'provider_instance_id', 'slug']);
        assert.deepEqual(all[0], {
            provider_instance_id: ids[0], slug: 'alpha-provider', display_name: 'Alpha Provider', enabled: true, config_version: 3,
        });
        const next = await queryProjection(webPool, null, all[1].slug, 2);
        assert.deepEqual(next.map(row => row.slug), ['charlie-provider', 'zulu-provider']);
        assert.deepEqual((await queryProjection(webPool, null, next[1].slug, 2)), []);
        assert.deepEqual((await queryProjection(webPool, true, null, 50)).map(row => row.slug), ['alpha-provider', 'charlie-provider']);
        assert.deepEqual((await queryProjection(webPool, false, null, 50)).map(row => row.slug), ['bravo-provider', 'zulu-provider']);
        assert.deepEqual((await queryProjection(webPool, true, 'alpha-provider', 50)).map(row => row.slug), ['charlie-provider']);
        await assert.rejects(queryProjection(webPool, null, null, 0), expectSqlState('22023'));
        await assert.rejects(queryProjection(webPool, null, null, 51), expectSqlState('22023'));
        await assert.rejects(queryProjection(webPool, null, 'bad_slug!', 20), expectSqlState('22023'));
        await assert.rejects(queryProjection(webPool, null, 'a', 20), expectSqlState('22023'));
        record('providers-pagination', 'passed');

        await withProjectionAdmin(async admin => {
            await admin.query(`REVOKE EXECUTE ON FUNCTION ${signature} FROM "${runtimeRole.replaceAll('"', '""')}"`);
            try {
                await assert.rejects(queryProjection(webPool, null, null, 20), expectSqlState('42501'));
            } finally {
                await grantAdminProvidersProjectionPermission(admin, runtimeRole);
            }
        });
        assert.deepEqual((await queryProjection(webPool, null, null, 2)).map(row => row.slug), ['alpha-provider', 'bravo-provider', 'charlie-provider']);
        assert.equal(webPool.waitingCount, 0);
        assert.equal(webPool.idleCount, 1);
        record('providers-recovery', 'passed');
    } finally {
        await ownerClient.query('DELETE FROM public.provider_instances WHERE id = ANY($1::uuid[])', [ids]);
    }
}

module.exports = { checkProvidersProjection };
