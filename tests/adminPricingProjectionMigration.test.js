'use strict';

const assert = require('node:assert/strict');
const test = require('node:test');
const fs = require('node:fs');
const path = require('node:path');
const { adminPricingOwnerRole, migrationConfig } = require('../lib/server/db/migrate');
const { grantAdminPricingProjectionPermission } = require('../lib/server/db/runtimePermissions');

const tag = '0037_admin_pricing_version_projection';
const migration = fs.readFileSync(path.join(migrationConfig.migrationsFolder, `${tag}.sql`), 'utf8');
const signature = 'public.admin_pricing_versions_read(text, uuid, numeric, integer)';

test('pricing migration registers function-only changes in the snapshot chain', () => {
    const previous = require('../drizzle/meta/0036_snapshot.json');
    const current = require('../drizzle/meta/0037_snapshot.json');
    const journal = require('../drizzle/meta/_journal.json');
    // 只断言 0037 紧随 0036 且时间递增；后续新增迁移（如 0038）不影响本切片证据。
    const index = journal.entries.findIndex(entry => entry.tag === tag);
    assert.ok(index > 0, `journal 缺少 ${tag}`);
    assert.equal(journal.entries[index - 1].tag, '0036_admin_provider_instance_projection');
    assert.ok(journal.entries[index].when > journal.entries[index - 1].when);
    assert.equal(current.prevId, previous.id);
    assert.notEqual(current.id, previous.id);
    assert.deepEqual({ ...current, id: previous.id, prevId: previous.prevId }, previous);
    assert.equal(migration.split('--> statement-breakpoint').length, 6);
});

test('pricing migration isolates the owner and only exposes the fixed projection signature', () => {
    assert.match(adminPricingOwnerRole('isolated_catalog'), /^pt_admin_pricing_owner_[0-9a-f]{16}$/);
    assert.match(migration, /pg_has_role\(CURRENT_USER, owner_name, 'SET'\)/);
    assert.match(migration, /SECURITY DEFINER SET search_path = pg_catalog, pg_temp/);
    assert.ok(migration.includes(`REVOKE ALL ON FUNCTION ${signature} FROM PUBLIC`));
    assert.match(migration, /REVOKE ALL ON FUNCTION public\.admin_pricing_tier_summary\(jsonb, text\) FROM PUBLIC/);
    assert.match(migration, /GRANT SELECT\(id,logical_model_pk,pricing_version,config,effective_from_us,published_at_us,revoked_at_us,cancelled_at_us\)/);
    assert.match(migration, /REVOKE CREATE ON SCHEMA public FROM %I/);
    assert.doesNotMatch(migration, /pricing_quotes|config_hash|credit_ledger|unitPriceTenths|SELECT\s+\*/i);
});

test('pricing SQL chooses the head independent of the cursor and uses one precise database clock', () => {
    const [, head] = migration.split('INTO head_version');
    const headQuery = head.split('IF FOUND')[0];
    assert.doesNotMatch(headQuery, /p_before_us|p_limit|revoked_at_us|config/);
    assert.match(headQuery, /published_at_us <= sampled_at AND v\.effective_from_us <= sampled_at/);
    assert.match(headQuery, /cancelled_at_us IS NULL OR v\.cancelled_at_us > sampled_at/);
    assert.match(migration, /page\.id = head_id THEN 'effective' ELSE 'superseded'/);
    assert.match(migration, /v\.effective_from_us < p_before_us/);
    assert.match(migration, /LIMIT \(p_limit \+ 1\)/);
    assert.equal([...migration.matchAll(/pg_catalog\.clock_timestamp\(\)/g)].length, 1);
    assert.match(migration, /'effectiveFromUs', trunc\(page\.effective_from_us\)::text/);
    for (const state of ['cancelled', 'revoked', 'disabled', 'model_version_mismatch', 'unsupported_template', 'scheduled']) {
        assert.ok(migration.includes(`'${state}'`), state);
    }
    assert.match(migration, /p_cursor_model_pk <> model\.id/);
    assert.match(migration, /IF NOT FOUND THEN RETURN NULL/);
    assert.match(migration, /'\[\]'::jsonb/);
    assert.equal([...migration.matchAll(/jsonb_array_length\(items\) NOT BETWEEN 1 AND 50/g)].length, 2);
});

test('Web receives one function grant, checked by signature, with no grant on invalid roles', async () => {
    const calls = [];
    const client = { async query(sql, args) { calls.push({ sql, args }); return { rows: [{ allowed: true }] }; } };
    const role = 'pt_runtime_example_abcdef';
    await grantAdminPricingProjectionPermission(client, role);
    assert.equal(calls.length, 2);
    assert.equal(calls[0].sql, `GRANT EXECUTE ON FUNCTION ${signature} TO "${role}"`);
    assert.deepEqual(calls[1].args, [role]);
    await assert.rejects(grantAdminPricingProjectionPermission(client, 'pt_worker_example_abcdef'), /无效定价投影/);
    assert.equal(calls.length, 2);
    await assert.rejects(grantAdminPricingProjectionPermission({ async query() { return { rows: [] }; } }, role), /ADMIN_PRICING_EXECUTE_GRANT_FAILED/);
});
