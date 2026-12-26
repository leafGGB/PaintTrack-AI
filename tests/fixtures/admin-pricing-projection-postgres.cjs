'use strict';

const assert = require('node:assert/strict');
const { randomUUID } = require('node:crypto');
const { adminPricingOwnerRole } = require('../../lib/server/db/migrate');
const { grantAdminPricingProjectionPermission } = require('../../lib/server/db/runtimePermissions');

const signature = 'public.admin_pricing_versions_read(text, uuid, numeric, integer)';
const helper = 'public.admin_pricing_tier_summary(jsonb, text)';
const charged = 'public.pricing_versions_for_submission(uuid)';
const clockSql = 'SELECT trunc(extract(epoch FROM pg_catalog.clock_timestamp()) * 1000000)::text AS us';
const second = 1000000n;

function buildPricingSeeds(asOfUs, createId = randomUUID) {
    const now = BigInt(asOfUs) / second * second;
    const at = seconds => String(now + BigInt(seconds) * second);
    const models = Object.fromEntries([
        ['timeline', 'image'], ['video', 'video'], ['disabled', 'image'], ['mismatch', 'image'],
        ['identity', 'image'], ['unknown', 'image'], ['invalid', 'image'], ['invalid-video', 'video'], ['empty', 'image'],
    ].map(([key, media]) => [key, { pk: createId(), id: `fixture-pricing-${key}`, media }]));
    const versions = {};
    function add(key, name, effective, { published = -7200, revoked = null, cancelled = null, override = {} } = {}) {
        const model = models[key];
        const template = model.media === 'image'
            ? { templateType: 'image_resolution_quantity', maxOutputCount: 4, resolutions: [
                { resolutionKey: '768x512', creditTenths: 813 }, { resolutionKey: '1024x1024', creditTenths: 917 },
            ] }
            : { templateType: 'video_duration_fps', minDurationMs: 2000, maxDurationMs: 8000,
                fpsRates: [{ fps: 60, creditTenths: 813 }, { fps: 24, creditTenths: 917 }] };
        return versions[name] = { id: createId(), modelPk: model.pk, name,
            config: { modelId: model.id, modelVersion: 2, pricingVersion: name, enabled: true,
                ...template, internalFixtureMarker: 'not-for-web', ...override },
            effectiveUs: at(effective), publishedUs: at(published),
            revokedUs: revoked === null ? null : at(revoked), cancelledUs: cancelled === null ? null : at(cancelled) };
    }
    add('timeline', 'hidden', 10800, { published: 7200 });
    add('timeline', 'scheduled', 7200);
    add('timeline', 'cancelled', -300, { cancelled: -900 });
    add('timeline', 'revoked', -1200, { revoked: -600 });
    add('timeline', 'old', -2400);
    add('video', 'video-current', -1800, { revoked: 3600 });
    add('disabled', 'disabled-old', -2400);
    add('disabled', 'disabled-head', -1200, { override: { enabled: false } });
    add('mismatch', 'mismatch-old', -2400);
    add('mismatch', 'mismatch-head', -1200, { override: { modelVersion: 1 } });
    add('identity', 'identity-old', -2400);
    add('identity', 'identity-head', -1200, { override: { modelId: models.empty.id } });
    add('unknown', 'unknown-head', -1200, { override: { templateType: 'fixture-future-template' } });
    add('invalid', 'invalid-head', -1200, { override: { resolutions: [{ resolutionKey: '768x512' }, { resolutionKey: '768x512' }] } });
    add('invalid-video', 'invalid-video-head', -1200, { override: { fpsRates: Array.from({ length: 51 }, (_, i) => ({ fps: i + 1 })) } });
    return { models, versions };
}

async function seedFixture(owner, database, migrationRole, seeds) {
    // 只在独享验收库内生成历史/异常快照；不走发布链。两次 DDL 和插入同事务，失败会回滚触发器状态。
    const identity = (await owner.query('SELECT current_database() AS db, current_user AS role, session_user AS session')).rows[0];
    assert.deepEqual(identity, { db: database, role: migrationRole, session: migrationRole });
    await owner.query('BEGIN');
    try {
        await owner.query('ALTER TABLE public.pricing_versions DISABLE TRIGGER pricing_versions_guard');
        for (const model of Object.values(seeds.models)) {
            await owner.query(`INSERT INTO public.logical_models
                (id, logical_model_id, display_name, media_type, supported_operations, catalog_version, enabled)
                VALUES ($1,$2,'Isolated pricing fixture',$3,$4::jsonb,2,true)`,
            [model.pk, model.id, model.media, JSON.stringify([`${model.media}.generate`])]);
        }
        for (const row of Object.values(seeds.versions)) {
            await owner.query(`INSERT INTO public.pricing_versions
                (id, logical_model_pk, pricing_version, config, config_hash, effective_from_us, published_at_us, revoked_at_us, cancelled_at_us)
                VALUES ($1,$2,$3,$4::jsonb,repeat('a',64),$5,$6,$7,$8)`,
            [row.id, row.modelPk, row.name, JSON.stringify(row.config), row.effectiveUs, row.publishedUs, row.revokedUs, row.cancelledUs]);
        }
        await owner.query('ALTER TABLE public.pricing_versions ENABLE TRIGGER pricing_versions_guard');
        const guard = (await owner.query(`SELECT tgenabled FROM pg_catalog.pg_trigger
            WHERE tgrelid = 'public.pricing_versions'::regclass AND tgname = 'pricing_versions_guard'`)).rows[0];
        assert.equal(guard?.tgenabled, 'O');
        await owner.query('COMMIT');
    } catch (error) {
        await owner.query('ROLLBACK');
        throw error;
    }
    // 不删历史行；样本随专项隔离库留存，由现有独立清理流程管理。
}

async function queryProjection(pool, modelId, cursorPk = null, beforeUs = null, limit = 20) {
    return (await pool.query(`SELECT public.admin_pricing_versions_read($1::text,$2::uuid,$3::numeric,$4::integer) AS page`,
        [modelId, cursorPk, beforeUs, limit])).rows[0].page;
}

async function verifyAcl(owner, web, ownerRole, runtimeRole, migrationRole) {
    for (const [fn, definer, volatility] of [[signature, true, 's'], [helper, false, 'i']]) {
        const acl = (await owner.query(`SELECT p.prosecdef AS definer, p.provolatile AS volatility, p.proconfig AS config,
            r.rolname AS role, NOT (r.rolcanlogin OR r.rolinherit OR r.rolsuper OR r.rolcreatedb OR r.rolcreaterole
                OR r.rolreplication OR r.rolbypassrls) AS restricted,
            has_schema_privilege(r.oid, 'public', 'CREATE') AS ddl,
            EXISTS (SELECT 1 FROM pg_auth_members WHERE roleid=r.oid OR member=r.oid) AS memberships,
            EXISTS (SELECT 1 FROM aclexplode(coalesce(p.proacl, acldefault('f',p.proowner)))
                WHERE grantee=0 AND privilege_type='EXECUTE') AS public_execute
            FROM pg_proc p JOIN pg_roles r ON r.oid=p.proowner WHERE p.oid=$1::regprocedure`, [fn])).rows[0];
        assert.deepEqual(acl, { definer, volatility, config: ['search_path=pg_catalog, pg_temp'], role: ownerRole,
            restricted: true, ddl: false, memberships: false, public_execute: false });
    }
    for (const [role, fn, expected] of [[runtimeRole, signature, true], [migrationRole, signature, false],
        [runtimeRole, helper, false], [runtimeRole, charged, false], [ownerRole, charged, false]]) {
        const { rows: [row] } = await owner.query("SELECT has_function_privilege($1,$2,'EXECUTE') AS allowed", [role, fn]);
        assert.equal(row.allowed, expected);
    }
    for (const [table, expected] of [
        ['public.logical_models', ['catalog_version', 'id', 'logical_model_id', 'media_type']],
        ['public.pricing_versions', ['cancelled_at_us', 'config', 'effective_from_us', 'id', 'logical_model_pk', 'pricing_version', 'published_at_us', 'revoked_at_us']],
    ]) {
        const { rows } = await owner.query(`SELECT attname FROM pg_attribute
            WHERE attrelid=$2::regclass AND attnum>0 AND NOT attisdropped
            AND has_column_privilege($1,attrelid,attnum,'SELECT')`, [ownerRole, table]);
        assert.deepEqual(rows.map(row => row.attname).sort(), expected);
    }
    for (const table of ['public.pricing_versions', 'public.pricing_quotes']) {
        for (const privilege of ['SELECT', 'INSERT', 'UPDATE', 'DELETE']) {
            const { rows: [row] } = await web.query('SELECT has_table_privilege(current_user,$1,$2) AS allowed', [table, privilege]);
            assert.equal(row.allowed, false);
        }
    }
    for (const sql of [
        'SELECT config FROM public.pricing_versions LIMIT 0',
        'SELECT config_hash FROM public.pricing_versions LIMIT 0',
        'SELECT credit_tenths FROM public.pricing_quotes LIMIT 0',
        "SELECT public.admin_pricing_tier_summary('{}'::jsonb, 'image')",
        'SELECT public.pricing_versions_for_submission(NULL::uuid)',
    ]) await assert.rejects(web.query(sql), { code: '42501' });
}

function assertPage(page, model, head, versions) {
    assert.deepEqual(Object.keys(page).sort(), ['asOfUs', 'head', 'modelPk', 'versions']);
    assert.match(page.asOfUs, /^(0|[1-9]\d*)$/);
    assert.equal(page.modelPk, model.pk);
    assert.deepEqual(page.head, head);
    assert.deepEqual(page.versions, versions);
}

const imageSummary = { resolutionKeys: ['1024x1024', '768x512'], maxOutputCount: 4 };
function expectedRow(row, status, template = 'image_resolution_quantity', tierSummary = imageSummary) {
    return { versionId: row.id, version: row.name, template, effectiveFromUs: row.effectiveUs, status, tierSummary };
}
const headOf = (row, state) => ({ versionId: row.id, state });

async function checkPricingProjection(owner, web, { database, runtimeRole }, record, withProjectionAdmin) {
    const suffix = /^pt_acceptance_([a-z0-9]{1,32}_[a-f0-9]{6})$/.exec(database)?.[1];
    assert.ok(suffix);
    assert.equal(runtimeRole, `pt_runtime_${suffix}`);
    assert.equal(typeof withProjectionAdmin, 'function');
    const migrationRole = `pt_migrate_${suffix}`;
    const identity = await web.query('SELECT current_database() AS db,current_user AS role,session_user AS session');
    assert.deepEqual(identity.rows[0], { db: database, role: runtimeRole, session: runtimeRole });
    await verifyAcl(owner, web, adminPricingOwnerRole(database), runtimeRole, migrationRole);
    record('pricing-acl', 'passed');

    const anchor = (await owner.query(clockSql)).rows[0].us;
    const seeds = buildPricingSeeds(anchor);
    await seedFixture(owner, database, migrationRole, seeds);
    const { models: m, versions: v } = seeds;
    const before = (await web.query(clockSql)).rows[0].us;
    const first = await queryProjection(web, m.timeline.id, null, null, 2);
    const after = (await web.query(clockSql)).rows[0].us;
    assertPage(first, m.timeline, headOf(v.revoked, 'revoked'), [
        expectedRow(v.scheduled, 'scheduled'), expectedRow(v.cancelled, 'cancelled'), expectedRow(v.revoked, 'revoked'),
    ]);
    assert.ok(BigInt(before) <= BigInt(first.asOfUs) && BigInt(first.asOfUs) <= BigInt(after));
    assert.ok(BigInt(v.revoked.revokedUs) <= BigInt(first.asOfUs) && BigInt(first.asOfUs) < BigInt(v.scheduled.effectiveUs));
    assert.ok(BigInt(first.asOfUs) < BigInt(v.hidden.publishedUs));
    const next = await queryProjection(web, m.timeline.id, m.timeline.pk, first.versions[1].effectiveFromUs, 2);
    assertPage(next, m.timeline, first.head, [expectedRow(v.revoked, 'revoked'), expectedRow(v.old, 'superseded')]);
    assertPage(await queryProjection(web, m.timeline.id, m.timeline.pk, v.old.effectiveUs, 2), m.timeline, first.head, []);
    assertPage(await queryProjection(web, m.empty.id), m.empty, null, []);
    assert.equal(await queryProjection(web, 'fixture-pricing-not-found'), null);
    for (const args of [[m.empty.pk, v.old.effectiveUs, 2], [m.timeline.pk, null, 2],
        [null, v.old.effectiveUs, 2], [m.timeline.pk, String(BigInt(v.old.effectiveUs) + 1n), 2],
        [null, null, 0], [null, null, 51]]) {
        await assert.rejects(queryProjection(web, m.timeline.id, ...args), { code: '22023' });
    }
    record('pricing-timeline', 'passed');

    const video = v['video-current'];
    assertPage(await queryProjection(web, m.video.id), m.video, headOf(video, 'current'), [
        expectedRow(video, 'effective', 'video_duration_fps', { minDurationMs: 2000, maxDurationMs: 8000, fps: [24, 60] }),
    ]);
    for (const [key, state] of [['disabled', 'disabled'], ['mismatch', 'model_version_mismatch'], ['identity', 'model_version_mismatch']]) {
        const head = v[`${key}-head`];
        assertPage(await queryProjection(web, m[key].id), m[key], headOf(head, state),
            [expectedRow(head, 'effective'), expectedRow(v[`${key}-old`], 'superseded')]);
    }
    assertPage(await queryProjection(web, m.unknown.id), m.unknown, headOf(v['unknown-head'], 'unsupported_template'),
        [expectedRow(v['unknown-head'], 'effective', null, null)]);
    for (const key of ['invalid', 'invalid-video']) {
        await assert.rejects(queryProjection(web, m[key].id), { code: '22000' });
    }
    record('pricing-head-and-summary', 'passed');

    await checkPricingRecovery(web, runtimeRole, withProjectionAdmin, m.timeline, first);
    record('pricing-recovery', 'passed');
}

async function checkPricingRecovery(web, runtimeRole, withProjectionAdmin, model, first) {
    // pool.query 会在 SQL 出错时移除连接。显式借用同一连接完成整个恢复检查。
    const client = await web.connect();
    const readPid = async () => (await client.query('SELECT pg_backend_pid() AS pid')).rows[0].pid;
    let failure;
    try {
        const pid = await readPid();
        assert.ok(Number.isInteger(pid) && pid > 0);
        assertPage(await queryProjection(client, model.id, null, null, 2), model, first.head, first.versions);
        await withProjectionAdmin(async admin => {
            assert.match(runtimeRole, /^pt_runtime_[a-z0-9]{1,32}_[a-f0-9]{6}$/);
            await admin.query(`REVOKE EXECUTE ON FUNCTION ${signature} FROM "${runtimeRole}"`);
            try {
                await assert.rejects(queryProjection(client, model.id, null, null, 2), { code: '42501' });
                assert.equal(await readPid(), pid);
            } finally {
                await grantAdminPricingProjectionPermission(admin, runtimeRole);
            }
        });
        assertPage(await queryProjection(client, model.id, null, null, 2), model, first.head, first.versions);
        assert.equal(await readPid(), pid);
    } catch (error) {
        failure = error;
        throw error;
    } finally {
        client.release(failure);
    }
    assert.equal(web.waitingCount, 0);
    assert.equal(web.idleCount, 1);
}

module.exports = { buildPricingSeeds, checkPricingProjection, checkPricingRecovery };
