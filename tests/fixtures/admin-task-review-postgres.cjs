'use strict';

const assert = require('node:assert/strict');
const { createHash, randomUUID } = require('node:crypto');
const { Pool } = require('pg');
const { grantAdminTaskActionsPermission } = require('../../lib/server/db/runtimePermissions');

const WRITE_SIGNATURE = 'public.admin_task_review_note(uuid,uuid,text,text,text,text,text)';
const READ_SIGNATURE = 'public.admin_task_action_events_read(uuid,timestamptz,uuid,integer)';
const hash = value => createHash('sha256').update(value, 'utf8').digest('hex');

async function checkAdminTaskReview(admin, migration, runtimeUrl, names, record) {
    const runtime = new Pool({ connectionString: runtimeUrl, max: 2, connectionTimeoutMillis: 3000 });
    const actor = randomUUID();
    const unknownTask = randomUUID();
    const conflictTask = randomUUID();
    const callId = randomUUID();
    const unknownKey = `review:${randomUUID()}`;
    const conflictKey = `review:${randomUUID()}`;
    const requestHash = hash(`still-unknown:${unknownTask}`);
    const conflictHash = hash(`queued-conflict:${conflictTask}`);
    const requestId = `accept:${randomUUID()}`;
    const directRights = (await admin.query(`SELECT
        has_function_privilege($1,$2,'EXECUTE') AS write_execute,
        has_function_privilege($1,$3,'EXECUTE') AS read_execute,
        has_column_privilege($4,'public.generation_tasks','status','UPDATE') AS owner_status_update,
        has_column_privilege($4,'public.generation_tasks','last_error','UPDATE') AS owner_last_error_update,
        has_column_privilege($4,'public.generation_tasks','status','SELECT') AS owner_status_select,
        has_table_privilege($1,'public.admin_task_action_events','SELECT') AS events_select,
        has_table_privilege($1,'public.admin_task_action_events','INSERT') AS events_insert,
        has_table_privilege($1,'public.admin_task_action_events','UPDATE') AS events_update,
        has_table_privilege($1,'public.admin_task_action_events','DELETE') AS events_delete,
        has_table_privilege($1,'public.admin_task_action_requests','SELECT') AS requests_select,
        has_table_privilege($1,'public.admin_task_action_requests','INSERT') AS requests_insert,
        has_table_privilege($1,'public.admin_task_action_requests','UPDATE') AS requests_update,
        has_table_privilege($1,'public.admin_task_action_requests','DELETE') AS requests_delete,
        has_table_privilege($1,'public.provider_calls','SELECT') AS calls_select`,
    [names.runtimeRole, WRITE_SIGNATURE, READ_SIGNATURE, names.adminTaskActionsOwnerRole])).rows[0];
    assert.deepEqual(directRights, {
        write_execute: true, read_execute: true,
        owner_status_update: true, owner_last_error_update: false, owner_status_select: true,
        events_select: false, events_insert: false, events_update: false, events_delete: false,
        requests_select: false, requests_insert: false, requests_update: false, requests_delete: false,
        calls_select: false,
    });
    await assert.rejects(runtime.query('SELECT * FROM public.admin_task_action_events'), error => error.code === '42501');
    await assert.rejects(runtime.query('SELECT * FROM public.admin_task_action_requests'), error => error.code === '42501');
    await assert.rejects(runtime.query('SELECT status FROM public.provider_calls LIMIT 1'), error => error.code === '42501');
    await assert.rejects(runtime.query("INSERT INTO public.admin_task_action_events(actor_user_id,action,task_id,outcome,reason,before_status,after_status,request_hash,request_id) VALUES($1,'review_note',$2,'still_unknown','denied','unknown','unknown',$3,$4)", [actor, unknownTask, requestHash, requestId]), error => error.code === '42501');
    record('admin-task-review-runtime-functions-only-acl', 'passed');

    try {
        await grantAdminTaskActionsPermission(admin, names.runtimeRole, names.adminTaskActionsOwnerRole, names.migrationRole);
        const membership = await admin.query(`SELECT count(*)::int AS count FROM pg_auth_members
            WHERE roleid=$1::regrole OR member=$1::regrole`, [names.adminTaskActionsOwnerRole]);
        assert.equal(membership.rows[0].count, 0, 'temporary owner membership must be revoked after function grant');

        await migration.query('BEGIN');
        try {
            await migration.query(`INSERT INTO public.generation_tasks(
                id,task_type,payload,status,attempts,max_attempts,owner_id,idempotency_key,request_fingerprint,last_error,completed_at
            ) VALUES($1,'image.generate','{}','failed',1,3,$2,$3,$4,'PROVIDER_SUBMISSION_UNKNOWN',now()),
                     ($5,'image.generate','{}','queued',0,3,$2,$6,$7,NULL,NULL)`,
            [unknownTask, actor, `fixture-review-${unknownTask}`, hash(unknownTask), conflictTask,
                `fixture-review-${conflictTask}`, hash(conflictTask)]);
            await migration.query(`INSERT INTO public.provider_calls(id,task_id,attempt_no,provider_name,idempotency_key,status)
                VALUES($1,$2,1,'review-fixture',$3,'unknown')`, [callId, unknownTask, `call:${callId}`]);
            await migration.query('COMMIT');
        } catch (error) {
            await migration.query('ROLLBACK').catch(() => {});
            throw error;
        }

        const taskBefore = await admin.query(`SELECT id,status,attempts,resume_count,last_error,cancel_requested_at,result,completed_at
            FROM public.generation_tasks WHERE id=ANY($1::uuid[]) ORDER BY id`, [[unknownTask, conflictTask]]);
        const callsBefore = await admin.query(`SELECT id,task_id,attempt_no,status,idempotency_key,recovery_attempts,provider_job_id,last_error_code
            FROM public.provider_calls WHERE id=$1`, [callId]);
        const billingBefore = await admin.query(`SELECT
            (SELECT count(*)::int FROM public.credit_accounts WHERE user_id=$1) AS account_count,
            (SELECT count(*)::int FROM public.credit_ledger_events WHERE task_id=ANY($2::uuid[])) AS ledger_count,
            (SELECT count(*)::int FROM public.credit_reservations WHERE task_id=ANY($2::uuid[])) AS reservation_count,
            (SELECT count(*)::int FROM public.credit_settlements WHERE task_id=ANY($2::uuid[])) AS settlement_count`, [actor, [unknownTask, conflictTask]]);

        const invoke = (taskId, key, digest, reason, id = requestId) => runtime.query(
            `SELECT * FROM public.admin_task_review_note($1::uuid,$2::uuid,$3::text,$4::text,$5::text,NULL::text,$6::text)`,
            [actor, taskId, key, digest, reason, id]);
        const created = (await invoke(unknownTask, unknownKey, requestHash, 'Verified the original provider job identity')).rows[0];
        assert.equal(created.outcome, 'still_unknown');
        assert.equal(created.task_status, 'unknown');
        assert.equal(created.replayed, false);
        assert.equal(created.conflict, false);
        assert.ok(created.event_id);

        const replay = (await invoke(unknownTask, unknownKey, requestHash, 'Verified the original provider job identity', `replay:${randomUUID()}`)).rows[0];
        assert.equal(replay.outcome, created.outcome);
        assert.equal(replay.event_id, created.event_id);
        assert.equal(replay.created_at.toISOString(), created.created_at.toISOString());
        assert.equal(replay.replayed, true);
        assert.equal(replay.conflict, false);

        const reused = (await invoke(unknownTask, unknownKey, hash('different content'), 'Different content')).rows[0];
        assert.equal(reused.outcome, 'idempotency_key_conflict');
        assert.equal(reused.event_id, null);
        assert.equal(reused.conflict, true);

        const businessConflict = (await invoke(conflictTask, conflictKey, conflictHash, 'Task is no longer eligible')).rows[0];
        assert.equal(businessConflict.outcome, 'task_action_conflict');
        assert.equal(businessConflict.task_status, 'queued');
        assert.equal(businessConflict.conflict, true);
        assert.equal(businessConflict.replayed, false);
        const businessReplay = (await invoke(conflictTask, conflictKey, conflictHash, 'Task is no longer eligible', `replay:${randomUUID()}`)).rows[0];
        assert.equal(businessReplay.event_id, businessConflict.event_id);
        assert.equal(businessReplay.replayed, true);
        assert.equal(businessReplay.outcome, 'task_action_conflict');

        const audit = await runtime.query(`SELECT * FROM public.admin_task_action_events_read($1::uuid,NULL::timestamptz,NULL::uuid,20)`, [unknownTask]);
        assert.equal(audit.rows.length, 1);
        assert.equal(audit.rows[0].id, created.event_id);
        assert.equal(audit.rows[0].outcome, 'still_unknown');
        assert.equal(audit.rows[0].reason, 'Verified the original provider job identity');

        const taskAfter = await admin.query(`SELECT id,status,attempts,resume_count,last_error,cancel_requested_at,result,completed_at
            FROM public.generation_tasks WHERE id=ANY($1::uuid[]) ORDER BY id`, [[unknownTask, conflictTask]]);
        const callsAfter = await admin.query(`SELECT id,task_id,attempt_no,status,idempotency_key,recovery_attempts,provider_job_id,last_error_code
            FROM public.provider_calls WHERE id=$1`, [callId]);
        const billingAfter = await admin.query(`SELECT
            (SELECT count(*)::int FROM public.credit_accounts WHERE user_id=$1) AS account_count,
            (SELECT count(*)::int FROM public.credit_ledger_events WHERE task_id=ANY($2::uuid[])) AS ledger_count,
            (SELECT count(*)::int FROM public.credit_reservations WHERE task_id=ANY($2::uuid[])) AS reservation_count,
            (SELECT count(*)::int FROM public.credit_settlements WHERE task_id=ANY($2::uuid[])) AS settlement_count`, [actor, [unknownTask, conflictTask]]);
        assert.deepEqual(taskAfter.rows, taskBefore.rows, 'review notes must not alter task state');
        assert.deepEqual(callsAfter.rows, callsBefore.rows, 'review notes must not alter provider call state');
        assert.deepEqual(billingAfter.rows, billingBefore.rows, 'review notes must not alter account, ledger, reservation, or settlement facts');
        const events = await admin.query(`SELECT outcome,count(*)::int AS count FROM public.admin_task_action_events
            WHERE task_id=ANY($1::uuid[]) GROUP BY outcome ORDER BY outcome`, [[unknownTask, conflictTask]]);
        assert.deepEqual(events.rows, [
            { outcome: 'still_unknown', count: 1 },
            { outcome: 'task_action_conflict', count: 1 },
        ]);
        const requests = await admin.query(`SELECT count(*)::int AS count FROM public.admin_task_action_requests
            WHERE actor_user_id=$1 AND action='review_note' AND idempotency_key=ANY($2::text[])`, [actor, [unknownKey, conflictKey]]);
        assert.equal(requests.rows[0].count, 2);
        record('admin-task-review-idempotency-state-conflict-and-no-task-provider-billing-mutation', 'passed');
    } finally {
        await runtime.end();
        await admin.query('BEGIN').catch(() => {});
        try {
            await admin.query(`DELETE FROM public.admin_task_action_requests WHERE actor_user_id=$1 AND action='review_note' AND idempotency_key=ANY($2::text[])`, [actor, [unknownKey, conflictKey]]);
            await admin.query('DELETE FROM public.admin_task_action_events WHERE task_id=ANY($1::uuid[])', [[unknownTask, conflictTask]]);
            await admin.query('DELETE FROM public.provider_calls WHERE id=$1', [callId]);
            await admin.query('DELETE FROM public.generation_tasks WHERE id=ANY($1::uuid[])', [[unknownTask, conflictTask]]);
            await admin.query('COMMIT');
        } catch (error) {
            await admin.query('ROLLBACK').catch(() => {});
            record('admin-task-review-fixture-cleanup', 'failed', { code: error.code || 'CLEANUP_FAILED' });
            throw error;
        }
    }
}

module.exports = { checkAdminTaskReview };
