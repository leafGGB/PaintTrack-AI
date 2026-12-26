'use strict';

const assert = require('node:assert/strict');
const { randomUUID, createHash } = require('node:crypto');
const { Pool } = require('pg');
const { grantAdminModelTogglePermission } = require('../../lib/server/db/runtimePermissions');

const signature = 'public.admin_model_toggle(uuid,uuid,boolean,integer,text,text,text,text)';
const state = error => error?.code;
const hash = value => createHash('sha256').update(value).digest('hex');

async function checkAdminModelToggle(admin, migration, runtimeUrl, names, record) {
    const db = names.database;
    const suffix = /^pt_acceptance_([a-z0-9]+_[a-f0-9]{6})$/.exec(db)?.[1];
    assert.ok(suffix);
    const web = new Pool({ connectionString: runtimeUrl, max: 2, connectionTimeoutMillis: 3000 });
    const id = () => 'SELECT current_database() AS db,current_user AS role,session_user AS session';
    const actor = randomUUID(), model = randomUUID(), provider = randomUUID(), providerModel = randomUUID();
    const keys = [randomUUID(), randomUUID(), randomUUID(), randomUUID(), randomUUID()].map(value => value.replaceAll('-', '_'));
    // 专门用于"未授权调用应被拒绝"的键：该调用必须在授权前完成，且不得留下任何副作用。
    const probeKey = randomUUID().replaceAll('-', '_');
    const requestHash = hash('toggle-disable');
    const call = (client, enabled, version, reason, key, digest = requestHash, requestId = randomUUID()) => client.query(
        `SELECT public.admin_model_toggle($1,$2,$3,$4,$5,$6,$7,$8) AS result`,
        [actor, model, enabled, version, reason, key, digest, requestId]);
    try {
        assert.deepEqual((await admin.query(id())).rows[0].db, db);
        assert.deepEqual((await migration.query(id())).rows[0], { db, role: names.migrationRole, session: names.migrationRole });
        assert.deepEqual((await web.query(id())).rows[0], { db, role: names.runtimeRole, session: names.runtimeRole });
        await admin.query(`REVOKE EXECUTE ON FUNCTION ${signature} FROM "${names.runtimeRole}"`);
        const rights = (await admin.query(`SELECT
            has_function_privilege($1,$2,'EXECUTE') AS web_execute,
            has_function_privilege($3,$2,'EXECUTE') AS migration_execute,
            has_table_privilege($1,'public.logical_models','UPDATE') AS web_model_update,
            has_table_privilege($1,'public.provider_config_audit_events','INSERT') AS web_audit_insert,
            has_column_privilege($4,'public.users','id','REFERENCES') AS owner_user_id_references,
            has_column_privilege($4,'public.logical_models','id','REFERENCES') AS owner_model_id_references,
            has_column_privilege($4,'public.provider_config_audit_events','id','REFERENCES') AS owner_audit_id_references`,
        [names.runtimeRole, signature, names.migrationRole, names.adminModelsOwnerRole])).rows[0];
        assert.deepEqual(rights, { web_execute: false, migration_execute: false, web_model_update: false, web_audit_insert: false,
            owner_user_id_references: true, owner_model_id_references: true, owner_audit_id_references: true });
        // 未授权状态必须是"函数不可执行"，而不是"执行后内部报错"：此处还没有任何模型行，
        // 若 EXECUTE 被误授予，调用会以 P0002（模型不存在）失败，只有真正的权限拒绝才是 42501。
        await assert.rejects(call(web, false, 1, 'probe', probeKey), error => state(error) === '42501');
        await grantAdminModelTogglePermission(admin, names.runtimeRole, names.adminModelsOwnerRole, names.migrationRole);
        assert.equal((await admin.query('SELECT has_function_privilege($1,$2,\'EXECUTE\') AS allowed', [names.runtimeRole, signature])).rows[0].allowed, true);
        assert.equal((await admin.query('SELECT EXISTS(SELECT 1 FROM pg_auth_members WHERE roleid=$1::regrole OR member=$1::regrole) AS member', [names.adminModelsOwnerRole])).rows[0].member, false);
        record('admin-toggle-owner-membership-grant-revoke', 'passed');

        await migration.query('BEGIN');
        try {
            await migration.query('INSERT INTO public.users(id,email,password_hash,email_verified_at,role) VALUES($1,$2,$3,clock_timestamp(),\'user\')',
                [actor, `toggle-${actor}@example.test`, `scrypt:32768:8:3:${'a'.repeat(32)}:${'b'.repeat(128)}`]);
            await migration.query(`INSERT INTO public.provider_instances(id,slug,display_name,adapter_type,base_url,credential_ref,enabled)
                VALUES($1,$2,'Toggle fixture','openai-compatible','https://toggle.invalid/v1','toggle-fixture',true)`, [provider, `toggle-${provider}`]);
            await migration.query(`INSERT INTO public.provider_models(id,provider_instance_id,upstream_model_name,media_type,operation_profile,
                capabilities,parameter_mapping,request_mapping_version,response_mapping_version,validation_state,enabled)
                VALUES($1,$2,'fixture-model','image','image.generate','{}','{}',1,1,'verified',true)`, [providerModel, provider]);
            await migration.query(`INSERT INTO public.logical_models(id,logical_model_id,display_name,provider_display_name,media_type,
                supported_operations,enabled,sort_order,catalog_version)
                VALUES($1,$2,'Toggle fixture','Fixture','image','["image.generate"]',true,1,1)`, [model, `toggle-${model}`]);
            await migration.query(`INSERT INTO public.model_provider_bindings(logical_model_pk,provider_model_id,priority,is_primary,enabled,binding_version)
                VALUES($1,$2,1,true,true,1)`, [model, providerModel]);
            await migration.query('COMMIT');
        } catch (error) {
            await migration.query('ROLLBACK');
            throw error;
        }
        await assert.rejects(web.query('UPDATE public.logical_models SET enabled=false WHERE id=$1', [model]), error => state(error) === '42501');
        await assert.rejects(web.query("INSERT INTO public.provider_config_audit_events(resource_type,resource_id,action,outcome) VALUES('logical_model',$1,'disable','succeeded')", [model]), error => state(error) === '42501');
        record('admin-toggle-web-direct-writes-denied', 'passed');

        const first = (await call(web, false, 1, 'maintenance', keys[0], requestHash, 'toggle-request-1')).rows[0].result;
        assert.deepEqual({ modelId: first.modelId, enabled: first.enabled, catalogVersion: first.catalogVersion,
            availabilityVersion: first.availabilityVersion, requestId: first.requestId },
            { modelId: model, enabled: false, catalogVersion: 1, availabilityVersion: 2, requestId: 'toggle-request-1' });
        const replay = (await call(web, false, 1, 'maintenance', keys[0], requestHash, 'toggle-request-replay')).rows[0].result;
        assert.deepEqual(replay, first);
        await assert.rejects(call(web, true, 1, 'stale-preview', keys[4], hash('stale-preview'), 'toggle-stale-preview'),
            error => state(error) === '40001' && error.message === 'ADMIN_MODEL_VERSION_CONFLICT');
        await assert.rejects(call(web, true, 2, 'different', keys[0], hash('different-request')), error => state(error) === '23505');
        const counts = (await admin.query(`SELECT
            (SELECT count(*)::int FROM public.provider_config_audit_events WHERE resource_type='logical_model' AND resource_id=$1) AS audits,
            (SELECT count(*)::int FROM public.admin_model_toggle_requests WHERE actor_user_id=$2 AND idempotency_key=$3) AS requests`, [model, actor, keys[0]])).rows[0];
        assert.deepEqual(counts, { audits: 1, requests: 1 });
        record('admin-toggle-success-idempotent-replay-and-conflict', 'passed');

        // 直接改回启用态时必须同时清空 disabled_at，否则会撞 logical_models_enabled_disabled_at_check（23514）。
        await migration.query('UPDATE public.logical_models SET enabled=true,disabled_at=NULL,catalog_version=3,availability_version=3 WHERE id=$1', [model]);
        const race = await Promise.allSettled([
            call(web, false, 3, 'race-a', keys[1], hash('race-a'), 'toggle-race-a'),
            call(web, false, 3, 'race-b', keys[2], hash('race-b'), 'toggle-race-b'),
        ]);
        assert.equal(race.filter(row => row.status === 'fulfilled').length, 1);
        assert.equal(race.filter(row => row.status === 'rejected' && row.reason?.message === 'ADMIN_MODEL_VERSION_CONFLICT').length, 1);
        const current = (await admin.query('SELECT enabled,catalog_version,availability_version FROM public.logical_models WHERE id=$1', [model])).rows[0];
        assert.deepEqual(current, { enabled: false, catalog_version: 3, availability_version: 4 });
        record('admin-toggle-concurrent-state-serialization-preserves-route-version', 'passed');

        await migration.query('UPDATE public.logical_models SET enabled=true,disabled_at=NULL,catalog_version=5,availability_version=3 WHERE id=$1', [model]);
        // 回滚断言只能证明"失败调用没留下新增行"，不能假设历史为零：
        // 前面成功停用 1 次、并发 CAS 获胜 1 次，此时该模型已有 2 条审计。先取基线再比对。
        const auditsBeforeProbe = (await admin.query(
            `SELECT count(*)::int AS audits FROM public.provider_config_audit_events
             WHERE resource_type='logical_model' AND resource_id=$1`, [model])).rows[0].audits;
        assert.equal(auditsBeforeProbe, 2);
        await migration.query(`CREATE FUNCTION public.reject_toggle_audit() RETURNS trigger LANGUAGE plpgsql AS $fn$
            BEGIN IF NEW.resource_type='logical_model' AND NEW.resource_id='${model}'::uuid THEN RAISE EXCEPTION USING ERRCODE='P0001',MESSAGE='fixture rollback'; END IF; RETURN NEW; END $fn$`);
        await migration.query('CREATE TRIGGER reject_toggle_audit BEFORE INSERT ON public.provider_config_audit_events FOR EACH ROW EXECUTE FUNCTION public.reject_toggle_audit()');
        await assert.rejects(call(web, false, 3, 'rollback-probe', keys[3], hash('rollback-probe'), 'toggle-rollback'), error => state(error) === 'P0001');
        await migration.query('DROP TRIGGER reject_toggle_audit ON public.provider_config_audit_events');
        await migration.query('DROP FUNCTION public.reject_toggle_audit()');
        const rolledBack = (await admin.query(`SELECT lm.enabled,lm.catalog_version,lm.availability_version,
            (SELECT count(*)::int FROM public.provider_config_audit_events WHERE resource_type='logical_model' AND resource_id=lm.id) AS audits,
            (SELECT count(*)::int FROM public.admin_model_toggle_requests WHERE actor_user_id=$2 AND idempotency_key=$3) AS requests
            FROM public.logical_models lm WHERE lm.id=$1`, [model, actor, keys[3]])).rows[0];
        assert.deepEqual(rolledBack, { enabled: true, catalog_version: 5, availability_version: 3, audits: auditsBeforeProbe, requests: 0 });
        const afterFailure = (await call(web, false, 3, 'after-failure', keys[3], hash('after-failure'), 'toggle-after-failure')).rows[0].result;
        assert.equal(afterFailure.catalogVersion, 5);
        assert.equal(afterFailure.availabilityVersion, 4);
        assert.equal((await web.query('SELECT 1 AS recovered')).rows[0].recovered, 1);
        assert.equal(web.waitingCount, 0);

        // Availability-only toggles still serialize with charged submissions, even though the route version stays fixed.
        await migration.query('UPDATE public.logical_models SET enabled=true,disabled_at=NULL WHERE id=$1', [model]);
        const lockHolder = await web.connect();
        try {
            await lockHolder.query('BEGIN');
            await lockHolder.query('SELECT pg_catalog.pg_advisory_xact_lock(pg_catalog.hashtextextended($1::text, 626))', [model]);
            const concurrentUpdate = migration.query('UPDATE public.logical_models SET enabled=false,disabled_at=clock_timestamp() WHERE id=$1', [model]);
            const deadline = Date.now() + 3000;
            let waiting = false;
            while (Date.now() < deadline) {
                const probe = await admin.query(`SELECT count(*)::int AS n FROM pg_catalog.pg_stat_activity
                    WHERE datname=current_database() AND pid<>pg_backend_pid() AND wait_event_type='Lock'
                      AND wait_event='advisory' AND query LIKE 'UPDATE public.logical_models SET enabled=false%'`);
                if (probe.rows[0].n > 0) { waiting = true; break; }
                await new Promise(resolve => setTimeout(resolve, 10));
            }
            assert.equal(waiting, true, 'catalog version update must wait for the charged submission model lock');
            await lockHolder.query('COMMIT');
            await concurrentUpdate;
            const serialized = (await admin.query('SELECT enabled,catalog_version,availability_version FROM public.logical_models WHERE id=$1', [model])).rows[0];
            assert.deepEqual(serialized, { enabled: false, catalog_version: 5, availability_version: 4 });
        } finally {
            await lockHolder.query('ROLLBACK').catch(() => {});
            lockHolder.release();
        }
        record('catalog-version-update-serializes-on-charged-submission-model-lock', 'passed');
        record('admin-toggle-transaction-rollback-and-connection-recovery', 'passed');
    } finally {
        // 本 fixture 与其它 fixture 共用同一个隔离验收库，必须按外键顺序清掉自己造的行：
        // 遗留 admin 用户会让后续 admin-bootstrap fixture 误判"已完成初始化"，此前就是这样被拖挂的。
        try {
            await admin.query('DROP TRIGGER IF EXISTS reject_toggle_audit ON public.provider_config_audit_events');
            await admin.query('DROP FUNCTION IF EXISTS public.reject_toggle_audit()');
            await admin.query("DELETE FROM public.provider_config_audit_events WHERE resource_type='logical_model' AND resource_id=$1", [model]);
            await admin.query('DELETE FROM public.admin_model_toggle_requests WHERE model_id=$1 OR actor_user_id=$2', [model, actor]);
            await admin.query('DELETE FROM public.model_provider_bindings WHERE logical_model_pk=$1', [model]);
            await admin.query('DELETE FROM public.logical_models WHERE id=$1', [model]);
            await admin.query('DELETE FROM public.provider_models WHERE id=$1', [providerModel]);
            await admin.query('DELETE FROM public.provider_instances WHERE id=$1', [provider]);
            await admin.query('DELETE FROM public.users WHERE id=$1', [actor]);
        } catch (error) {
            record('admin-toggle-fixture-cleanup', 'failed', { code: state(error) });
        }
        await web.end();
    }
}

module.exports = { checkAdminModelToggle };
