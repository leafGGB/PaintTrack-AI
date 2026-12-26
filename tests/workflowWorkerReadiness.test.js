const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const test = require('node:test');
const permissions = require('../lib/server/db/runtimePermissions');

const tag = '0053_workflow_worker_readiness';
const read = file => fs.readFileSync(path.resolve(__dirname, '..', file), 'utf8');
const migration = read(`drizzle/${tag}.sql`);
const statements = migration.split('--> statement-breakpoint').map(sql => sql.trim());
const install = statements.at(-1);
const normalize = sql => sql.replace(/\s+/g, ' ').trim();
const definitions = [...install.matchAll(/EXECUTE \$function\$\s+CREATE FUNCTION public\.workflow_worker_readiness_(\w+)\(([^)]*)\)\s+RETURNS ([\s\S]+?)\s+LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path = pg_catalog AS \$fn\$([\s\S]*?)\$fn\$ \$function\$;/g)];
// Multi-line return declarations use the same signature contract as one-line declarations.
const bodies = new Map(definitions.map(([, name, , , body]) => [name, normalize(body)]));
const signatures = {
    register: 'text,text,text,uuid,text,integer,text,jsonb,uuid,integer,integer,uuid,uuid,integer,text,text,text,text,jsonb,jsonb,jsonb,integer,integer',
    mark_ready: 'uuid',
    heartbeat: 'uuid',
    begin_draining: 'uuid,timestamp with time zone',
    stop: 'uuid,text',
    revoke: 'uuid,text',
    fail: 'uuid,text',
    admit: 'text,uuid,integer,text,jsonb,jsonb',
    claim_gate: 'uuid,uuid,text,uuid,integer,text,jsonb,jsonb',
    expire_stale: 'integer',
};
const probe = "pg_catalog.jsonb_build_object('status', 'ready', 'probeVersion', 1, 'checkedAtSource', 'postgresql.clock_timestamp')";
const capability = "pg_catalog.jsonb_build_object('taskType', 'image.generate', 'mediaType', 'image', 'operation', 'image.generate', 'qualityTiers', pg_catalog.jsonb_build_array('1k'), 'outputCount', 1, 'inputAssets', '[]'::jsonb)";
const readyStates = "('starting', 'ready', 'draining')";

function contains(sql, ...fragments) {
    for (const fragment of fragments) assert.ok(sql.includes(fragment), `missing SQL fragment: ${fragment}`);
}

function inOrder(sql, ...fragments) {
    let end = 0;
    for (const fragment of fragments) {
        const at = sql.indexOf(fragment, end);
        assert.ok(at >= end, `missing or out of order: ${fragment}`);
        end = at + fragment.length;
    }
}

test('0053 only adds the readiness table, four named foreign keys and four indexes to the Drizzle chain', async () => {
    const { entries } = require('../drizzle/meta/_journal.json');
    const position = entries.findIndex(entry => entry.tag === tag);
    assert.ok(position > 0);
    assert.equal(entries.filter(entry => entry.tag === tag).length, 1);
    const entry = entries[position];
    const predecessor = entries[position - 1];
    assert.equal(predecessor.tag, '0052_workflow_functions');
    assert.equal(entry.idx, predecessor.idx + 1);
    assert.ok(entry.when > predecessor.when);
    assert.equal(entry.breakpoints, true);

    const previous = require('../drizzle/meta/0052_snapshot.json');
    const current = require('../drizzle/meta/0053_snapshot.json');
    const { tables: { 'public.workflow_worker_readiness': table, ...oldTables }, id, prevId, ...metadata } = current;
    assert.equal(prevId, previous.id);
    assert.notEqual(id, previous.id);
    assert.deepEqual(oldTables, previous.tables);
    const { tables: _tables, id: _id, prevId: _prevId, ...oldMetadata } = previous;
    assert.deepEqual(metadata, oldMetadata);
    assert.ok(table);
    for (const column of ['route_snapshot', 'capability_snapshot', 'database_probe', 'object_store_probe']) {
        assert.equal(table.columns[column].type, 'jsonb');
        assert.equal(table.columns[column].notNull, true);
    }
    assert.doesNotMatch(Object.keys(table.columns).join(','), /secret|connection|password|signed|raw_bytes|error_body/i);
    const foreignKeys = Object.values(table.foreignKeys);
    assert.deepEqual(foreignKeys.map(key => [key.name, key.columnsFrom, key.tableTo, key.columnsTo, key.onDelete, key.onUpdate]), [
        ['workflow_worker_readiness_logical_model_fk', ['logical_model_pk'], 'logical_models', ['id'], 'restrict', 'no action'],
        ['workflow_worker_readiness_provider_instance_fk', ['provider_instance_id'], 'provider_instances', ['id'], 'restrict', 'no action'],
        ['workflow_worker_readiness_provider_model_fk', ['provider_model_id'], 'provider_models', ['id'], 'restrict', 'no action'],
        ['workflow_worker_readiness_binding_fk', ['binding_id'], 'model_provider_bindings', ['id'], 'restrict', 'no action'],
    ]);
    const active = table.indexes.workflow_worker_readiness_active_worker_unique;
    assert.equal(active.isUnique, true);
    assert.deepEqual(active.columns.map(column => column.expression), ['worker_id']);
    assert.ok(active.where.includes(readyStates));
    assert.deepEqual(Object.keys(table.indexes).sort(), ['workflow_worker_readiness_active_worker_unique',
        'workflow_worker_readiness_history_idx', 'workflow_worker_readiness_route_match_idx', 'workflow_worker_readiness_state_lease_idx']);
    for (const identifier of [...Object.keys(table.indexes), ...Object.keys(table.foreignKeys), ...Object.keys(table.checkConstraints)]) {
        assert.ok(Buffer.byteLength(identifier, 'utf8') <= 63, identifier);
    }
    const { generateMigration } = require('drizzle-kit/api');
    assert.equal(statements.length, 10);
    assert.deepEqual((await generateMigration(previous, current)).map(normalize), statements.slice(0, 9).map(normalize));
});

test('0053 installs only the ten fixed owner functions, with explicit PUBLIC revokes and seven task columns', () => {
    assert.match(install, /^DO \$workflow_worker_readiness_owner_install\$[\s\S]+END;\s+\$workflow_worker_readiness_owner_install\$;$/);
    assert.equal((install.match(/CREATE FUNCTION /g) || []).length, 10);
    assert.equal((install.match(/\$function\$/g) || []).length, 20);
    assert.equal((install.match(/\$fn\$/g) || []).length, 20);
    const actual = Object.fromEntries(definitions.map(([, name, args]) => [name, args.split(',').map(arg => arg.trim().replace(/^p_\w+\s+/, '').split(' DEFAULT ')[0]).join(',')]));
    assert.deepEqual(actual, signatures);
    const revokes = [...install.matchAll(/REVOKE ALL ON FUNCTION public\.workflow_worker_readiness_(\w+)\(([^)]+)\) FROM PUBLIC;/g)];
    assert.equal(revokes.length, 10);
    assert.deepEqual(Object.fromEntries(revokes.map(([, name, args]) => [name, args])), signatures);
    assert.deepEqual(install.match(/\bGRANT [^';]+/g), [
        'GRANT USAGE, CREATE ON SCHEMA public TO %I',
        'GRANT SELECT(id,task_type,payload,logical_model_pk,route_snapshot,route_snapshot_version,route_snapshot_hash) ON public.generation_tasks TO %I',
    ]);
    inOrder(install, 'pg_has_role(CURRENT_USER, owner_name, \'SET\')', 'GRANT USAGE, CREATE ON SCHEMA',
        'GRANT SELECT(', 'ALTER TABLE public.workflow_worker_readiness OWNER TO %I', 'SET ROLE %I', 'CREATE FUNCTION',
        'REVOKE ALL ON FUNCTION', 'REVOKE ALL ON TABLE public.workflow_worker_readiness FROM PUBLIC;', 'RESET ROLE;',
        'pg_get_userbyid(c.relowner)', 'pg_get_userbyid(p.proowner)', 'REVOKE CREATE ON SCHEMA', 'has_schema_privilege(');
});

test('0053 pins registration to fixed V1 and closed route, capability and probe objects', () => {
    const table = normalize(statements[0]);
    const register = bodies.get('register');
    contains(table, '"heartbeat_interval_ms" integer DEFAULT 10000 NOT NULL', '"lease_ttl_seconds" integer DEFAULT 30 NOT NULL',
        '"heartbeat_interval_ms"::numeric < "workflow_worker_readiness"."lease_ttl_seconds"::numeric * 500', capability,
        `"database_probe" = ${probe}`, `"object_store_probe" = ${probe}`);
    contains(normalize(definitions.find(([, name]) => name === 'register')[2]), 'p_heartbeat_interval_ms integer DEFAULT 10000', 'p_lease_ttl_seconds integer DEFAULT 30');
    contains(register, 'p_heartbeat_interval_ms::numeric >= p_lease_ttl_seconds::numeric * 500',
        `p_capability_snapshot IS DISTINCT FROM ${capability}`, `p_database_probe IS DISTINCT FROM ${probe}`, `p_object_store_probe IS DISTINCT FROM ${probe}`);
    const routeKeys = ['snapshotVersion', 'logicalModelId', 'logicalModelVersion', 'providerInstanceId', 'providerConfigVersion',
        'credentialRefVersion', 'providerModelId', 'upstreamModelName', 'adapterType', 'adapterVersion', 'operationProfile',
        'bindingId', 'bindingVersion', 'requestMappingVersion', 'responseMappingVersion', 'capabilitySnapshot'];
    for (const [sql, route, guard] of [[table, '"workflow_worker_readiness"."route_snapshot"', 'IS TRUE'], [register, 'p_route_snapshot', 'IS NOT TRUE']]) {
        const start = sql.indexOf(`${route} = pg_catalog.jsonb_build_object(`);
        assert.ok(start >= 0);
        const selected = sql.slice(start);
        const boundary = "'capabilitySnapshot', pg_catalog.jsonb_build_object('operation', 'image.generate', 'mediaType', 'image'))";
        assert.ok(selected.includes(boundary));
        const object = selected.slice(0, selected.indexOf(boundary) + boundary.length);
        assert.deepEqual([...object.matchAll(/'([^']+)', (?=(?:p_|"workflow_worker_readiness"|pg_catalog\.jsonb_build_object))/g)].map(match => match[1]), routeKeys);
        for (const key of ['logicalModelVersion', 'requestMappingVersion', 'responseMappingVersion']) {
            contains(selected, `pg_catalog.jsonb_typeof(${route} -> '${key}') = 'number'`, `(${route} ->> '${key}') ~ '^[1-9][0-9]*$'`);
        }
        inOrder(selected, boundary, `'responseMappingVersion') ~ '^[1-9][0-9]*$')`, guard);
    }
});

test('0053 lifecycle takes wall-clock time after its lock and cannot revive a terminal readiness ID', () => {
    for (const [name, body] of bodies) {
        assert.doesNotMatch(body, /\b(?:now|statement_timestamp|transaction_timestamp)\s*\(|\bCURRENT_TIMESTAMP\b/i);
        if (['admit', 'expire_stale'].includes(name)) continue;
        inOrder(body, 'FOR UPDATE;', 'v_now := pg_catalog.clock_timestamp();');
    }
    const register = bodies.get('register');
    inOrder(register, `state IN ${readyStates}`, 'FOR UPDATE;', 'v_active.lease_expires_at > v_now', 'v_active.drain_deadline <= v_active.lease_expires_at', "CASE WHEN v_deadline_reached THEN 'stopped' ELSE 'expired' END", 'INSERT INTO public.workflow_worker_readiness');
    inOrder(bodies.get('mark_ready'), "v_row.state IS DISTINCT FROM 'starting'", 'v_row.lease_expires_at <= v_now', "SET state = 'ready'");
    const heartbeat = bodies.get('heartbeat');
    inOrder(heartbeat, "v_row.state NOT IN ('ready', 'draining')", 'v_row.drain_deadline <= v_now', 'v_row.drain_deadline <= v_row.lease_expires_at',
        'v_row.lease_expires_at <= v_now', 'v_expiry := LEAST(v_expiry, v_row.drain_deadline)', 'UPDATE public.workflow_worker_readiness');
    inOrder(bodies.get('begin_draining'), "v_row.state IS DISTINCT FROM 'ready' OR v_row.lease_expires_at <= v_now",
        "SET state = 'draining'", 'lease_expires_at = LEAST(v_row.lease_expires_at, p_drain_deadline)');
    for (const [name, state] of [['stop', 'stopped'], ['revoke', 'revoked'], ['fail', 'failed']]) {
        inOrder(bodies.get(name), `v_state NOT IN ${readyStates}`, 'WORKFLOW_WORKER_READINESS_TERMINAL', `SET state = '${state}'`, 'lease_expires_at = v_now');
    }
    inOrder(bodies.get('expire_stale'), 'p_limit IS NULL OR p_limit < 1 OR p_limit > 500', 'r.drain_deadline <= r.lease_expires_at',
        `r.state IN ${readyStates}`, 'r.lease_expires_at <= v_now', 'LIMIT p_limit FOR UPDATE SKIP LOCKED',
        "CASE WHEN stale.deadline_reached THEN 'stopped' ELSE 'expired' END");
});

test('0053 admit and claim fail closed on stale or mismatched readiness; claim checks the stored task', () => {
    const admit = bodies.get('admit');
    const claim = bodies.get('claim_gate');
    for (const sql of [admit, claim]) contains(sql, `v_probe jsonb := ${probe}`, `v_capability jsonb := ${capability}`, 'p_capability_snapshot IS DISTINCT FROM v_capability');
    for (const field of ['task_type', 'logical_model_pk', 'route_snapshot_version', 'route_snapshot_hash', 'route_snapshot', 'capability_snapshot']) {
        contains(admit, `r.${field} = p_${field}`);
        contains(claim, `v_row.${field} IS DISTINCT FROM p_${field}`);
        if (field !== 'capability_snapshot') contains(claim, `v_task.${field} IS DISTINCT FROM p_${field}`);
    }
    inOrder(admit, 'v_scan_at := pg_catalog.clock_timestamp();', "r.state = 'ready'", 'r.revoked_at IS NULL', 'r.lease_expires_at > v_scan_at',
        'r.database_probe = v_probe', 'r.object_store_probe = v_probe', 'FOR UPDATE LOOP v_now := pg_catalog.clock_timestamp();',
        'v_row.lease_expires_at > v_now', 'RETURN v_row.id;', 'END LOOP;', 'WORKFLOW_WORKER_READINESS_UNAVAILABLE');
    inOrder(claim, 'FOR UPDATE;', 'v_now := pg_catalog.clock_timestamp();', "v_row.state = 'revoked'", 'v_row.lease_expires_at <= v_now',
        "v_row.state IS DISTINCT FROM 'ready' OR v_row.revoked_at IS NOT NULL", 'v_row.database_probe IS DISTINCT FROM v_probe',
        'v_row.object_store_probe IS DISTINCT FROM v_probe', 'FROM public.generation_tasks AS t WHERE t.id = p_task_id;');
    contains(claim, "jsonb_typeof(v_task.payload) IS DISTINCT FROM 'object'", "v_task.payload -> 'logicalModelId' IS DISTINCT FROM pg_catalog.to_jsonb(v_row.logical_model_id)",
        "v_task.payload -> 'qualityTier' IS DISTINCT FROM '\"1k\"'::jsonb", "v_task.payload -> 'outputCount' IS DISTINCT FROM '1'::jsonb");
    for (const key of ['prompt', 'aspectRatio', 'size']) contains(claim, `jsonb_typeof(v_task.payload -> '${key}') IS DISTINCT FROM 'string'`);
    contains(claim, "jsonb_typeof(v_task.payload -> '_workflow') IS DISTINCT FROM 'object'",
        "OR (CASE WHEN pg_catalog.jsonb_typeof(v_task.payload) = 'object' THEN (v_task.payload - ARRAY['logicalModelId','prompt','aspectRatio','qualityTier','size','outputCount','_workflow']::text[]) IS DISTINCT FROM '{}'::jsonb ELSE true END) THEN");
    // Offline contract checks the trusted payload, not independent task_input_assets rows.
    assert.doesNotMatch(claim, /\btask_input_assets\b/);
});

const roles = {
    webRole: 'pt_runtime_check_aabbcc',
    workerRole: 'pt_local_worker_ci_0123456789ab',
    cleanupRole: 'pt_cleanup_check_aabbcc',
    ownerRole: 'pt_worker_readiness_owner_0123456789abcdef',
    migrationRole: 'pt_local_migrate_ci_0123456789ab',
};
const fullSignature = name => `public.workflow_worker_readiness_${name}(${signatures[name]})`;
const installedSignatures = Object.keys(signatures).map(fullSignature).sort();
const expectedGrants = [
    [roles.webRole, ['admit']],
    [roles.workerRole, ['register', 'mark_ready', 'heartbeat', 'begin_draining', 'stop', 'fail', 'claim_gate']],
    [roles.cleanupRole, ['expire_stale']],
];

function provisioningClient(overrides = () => undefined) {
    const calls = [];
    return {
        calls,
        query: async (sql, params) => {
            calls.push([sql, params]);
            const overridden = overrides(sql, params);
            if (overridden !== undefined) return { rows: overridden };
            if (sql.includes('to_regprocedure')) return { rows: [{ installed: 10, valid: true }] };
            if (sql.includes('pg_auth_members')) return { rows: [{ absent: true }] };
            if (sql === 'SELECT current_user AS role') return { rows: [{ role: roles.ownerRole }] };
            if (sql.includes('has_function_privilege')) return { rows: [{ functions_ok: true, table_ok: true }] };
            return { rows: [] };
        },
    };
}

for (const includeCleanup of [true, false]) {
    test(`readiness provisions exact least-privilege EXECUTE ACLs ${includeCleanup ? 'with' : 'without'} optional cleanup`, async () => {
        const client = provisioningClient();
        const config = includeCleanup ? roles : { ...roles, cleanupRole: undefined };
        const expected = includeCleanup ? expectedGrants : expectedGrants.slice(0, 2);
        assert.equal(await permissions.grantWorkflowReadinessPermissions(client, config), true);
        const sql = client.calls.map(([statement]) => normalize(statement));
        const [probe, probeParams] = client.calls.find(([statement]) => statement.includes('to_regprocedure'));
        assert.deepEqual([[...probeParams[0]].sort(), probeParams[1]], [installedSignatures, roles.ownerRole]);
        contains(probe, 'p.prosecdef', "p.proconfig = ARRAY['search_path=pg_catalog']");
        const temporaryGrant = `GRANT "${roles.ownerRole}" TO "${roles.migrationRole}" WITH INHERIT FALSE, SET TRUE`;
        const functionGrants = expected.flatMap(([role, names]) => names.map(name => `GRANT EXECUTE ON FUNCTION ${fullSignature(name)} TO "${role}"`));
        assert.deepEqual(sql.filter(statement => statement.startsWith('GRANT ')), [temporaryGrant, ...functionGrants]);
        inOrder(sql.join(';'), 'BEGIN;', 'pg_advisory_xact_lock(724196231)', 'to_regprocedure', 'pg_auth_members', temporaryGrant,
            `SET LOCAL ROLE "${roles.migrationRole}"`, `SET LOCAL ROLE "${roles.ownerRole}"`, 'current_user AS role', ...functionGrants,
            'RESET ROLE', `REVOKE "${roles.ownerRole}" FROM "${roles.migrationRole}"`, 'pg_auth_members', 'has_function_privilege', 'COMMIT');
        const verification = client.calls.filter(([statement]) => statement.includes('has_function_privilege'));
        assert.deepEqual(verification.map(([, [role, all, allowed]]) => [role, [...all].sort(), allowed]),
            [...expected, [roles.migrationRole, []]].map(([role, names]) => [role, installedSignatures, names.map(fullSignature)]));
        for (const [statement] of verification) {
            contains(statement, '= (expected.signature = ANY($3::text[]))', 'EXECUTE WITH GRANT OPTION', 'has_table_privilege', 'has_any_column_privilege');
        }
        assert.equal(sql.includes('ROLLBACK'), false);
    });
}

test('readiness skips an entirely missing function set, but rolls back on partial, invalid or unknown probe results', async () => {
    for (const [rows, expectedError] of [
        [[{ installed: 0, valid: null }], null],
        [[{ installed: 9, valid: true }], 'WORKFLOW_READINESS_FUNCTION_SET_INCOMPLETE'],
        [[{ installed: 10, valid: false }], 'WORKFLOW_READINESS_FUNCTION_OWNER_INVALID'],
        [[], 'WORKFLOW_READINESS_FUNCTION_SET_INCOMPLETE'],
    ]) {
        const client = provisioningClient(sql => sql.includes('to_regprocedure') ? rows : undefined);
        if (expectedError) await assert.rejects(permissions.grantWorkflowReadinessPermissions(client, roles), { message: expectedError });
        else assert.equal(await permissions.grantWorkflowReadinessPermissions(client, roles), false);
        const sql = client.calls.map(([statement]) => statement);
        assert.doesNotMatch(sql.join('\n'), /GRANT |SET LOCAL ROLE/);
        assert.equal(sql.at(-1), expectedError ? 'ROLLBACK' : 'COMMIT');
    }
});

test('readiness rejects wrong-role, unsafe, or foreign owner identities before sending SQL', async () => {
    for (const patch of [
        { webRole: roles.workerRole }, { workerRole: roles.webRole }, { cleanupRole: roles.webRole },
        { webRole: 'pt_runtime_webprobe_aabbcc' }, { cleanupRole: null },
        { ownerRole: 'pt_workflow_owner_0123456789abcdef' }, { migrationRole: roles.workerRole },
        { migrationRole: 'pt_local_migrate_ci_0123456789ab"' },
    ]) {
        const client = provisioningClient();
        await assert.rejects(permissions.grantWorkflowReadinessPermissions(client, { ...roles, ...patch }), undefined, JSON.stringify(patch));
        assert.deepEqual(client.calls, []);
    }
});

test('readiness rolls back ACLs and temporary owner membership on any grant or verification failure', async () => {
    for (const scenario of ['prior-membership', 'owner-switch', 'function-grant', 'membership-revoke', 'remaining-membership', 'extra-execute', 'table-access', 'missing-acl']) {
        let membershipChecks = 0;
        const client = provisioningClient((sql, params) => {
            if (sql.includes('pg_auth_members')) {
                membershipChecks += 1;
                if (scenario === 'prior-membership' || (scenario === 'remaining-membership' && membershipChecks === 2)) return [{ absent: false }];
            }
            if (scenario === 'owner-switch' && sql === 'SELECT current_user AS role') return [{ role: roles.migrationRole }];
            if (scenario === 'function-grant' && sql.startsWith(`GRANT EXECUTE ON FUNCTION ${fullSignature('heartbeat')}`)) throw new Error(scenario);
            if (scenario === 'membership-revoke' && sql.startsWith('REVOKE ')) throw new Error(scenario);
            if (sql.includes('has_function_privilege')) {
                if (scenario === 'extra-execute' && params[0] === roles.migrationRole) return [{ functions_ok: false, table_ok: true }];
                if (scenario === 'table-access') return [{ functions_ok: true, table_ok: false }];
                if (scenario === 'missing-acl') return [];
            }
            return undefined;
        });
        await assert.rejects(permissions.grantWorkflowReadinessPermissions(client, roles), /WORKFLOW_READINESS_|function-grant|membership-revoke/);
        const sql = client.calls.map(([statement]) => statement);
        assert.equal(sql.at(-1), 'ROLLBACK', scenario);
        assert.equal(sql.includes('COMMIT'), false, scenario);
        if (scenario === 'prior-membership' || scenario === 'owner-switch') assert.doesNotMatch(sql.join('\n'), /GRANT EXECUTE/);
    }
});
