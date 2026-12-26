'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const { createAdminTaskReview, AdminTaskReviewError } = require('../lib/server/adminTaskReview');
const ACTOR = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa';
const TASK = '11111111-1111-4111-8111-111111111111';
const EVENT = '22222222-2222-4222-8222-222222222222';

test('写服务只调用固定 SECURITY DEFINER 函数并校验结果', async () => {
    let query;
    const service = createAdminTaskReview({ database: { execute: async value => { query = value; return { rows: [{ outcome: 'still_unknown', event_id: EVENT, task_status: 'unknown', created_at: '2026-12-01T01:00:00.000Z', replayed: false, conflict: false }] }; } } });
    const result = await service.execute({ actorId: ACTOR, requestId: 'req-1', idempotencyKey: 'abcdefghijklmnop', body: { taskId: TASK, reason: 'checked', evidenceRef: null } });
    assert.equal(result.outcome, 'still_unknown');
    assert.equal(result.conflict, false);
    const queryText = query.queryChunks.filter(chunk => Array.isArray(chunk?.value)).flatMap(chunk => chunk.value).join('');
    assert.match(queryText, /admin_task_review_note/);
    assert.ok(query.queryChunks.filter(chunk => chunk?.constructor?.name === 'String').length >= 6);
});

test('同键异请求映射为409，而持久化状态冲突按已记录结果返回', async () => {
    const conflictService = createAdminTaskReview({ database: { execute: async () => ({ rows: [{
        outcome: 'idempotency_key_conflict', event_id: null, task_status: null, created_at: null, replayed: false, conflict: true,
    }] }) } });
    await assert.rejects(conflictService.execute({ actorId: ACTOR, requestId: 'req-1', idempotencyKey: 'abcdefghijklmnop', body: { taskId: TASK, reason: 'checked' } }),
        error => error instanceof AdminTaskReviewError && error.code === 'IDEMPOTENCY_KEY_REUSED' && error.status === 409);

    const stateConflict = createAdminTaskReview({ database: { execute: async () => ({ rows: [{
        outcome: 'task_action_conflict', event_id: EVENT, task_status: 'succeeded', created_at: '2026-12-01T01:00:00.000Z', replayed: false, conflict: true,
    }] }) } });
    const result = await stateConflict.execute({ actorId: ACTOR, requestId: 'req-2', idempotencyKey: 'qrstuvwxyzABCDEF', body: { taskId: TASK, reason: 'state changed' } });
    assert.equal(result.outcome, 'task_action_conflict');
    assert.equal(result.taskStatus, 'succeeded');
    assert.equal(result.conflict, true);
});

test('同键同请求重放复用持久化事件响应', async () => {
    const service = createAdminTaskReview({ database: { execute: async () => ({ rows: [{
        outcome: 'still_unknown', event_id: EVENT, task_status: 'unknown', created_at: '2026-12-01T01:00:00.000Z', replayed: true, conflict: false,
    }] }) } });
    const result = await service.execute({ actorId: ACTOR, requestId: 'req-replay', idempotencyKey: 'abcdefghijklmnop', body: { taskId: TASK, reason: 'checked' } });
    assert.equal(result.eventId, EVENT);
    assert.equal(result.replayed, true);
});

test('寫服務拒絕多餘字段和不完整輸入，讀取游標穩定分頁', async () => {
    const service = createAdminTaskReview({ database: { execute: async () => ({ rows: [
        { id: EVENT, outcome: 'still_unknown', reason: 'checked', evidence_ref: null, before_status: 'unknown', after_status: 'unknown', created_at: new Date('2026-12-01T01:00:00.000Z'), cursor_time: '2026-12-01T01:00:00.000000Z' },
        { id: '33333333-3333-4333-8333-333333333333', outcome: 'still_unknown', reason: 'checked', evidence_ref: null, before_status: 'unknown', after_status: 'unknown', created_at: new Date('2026-12-01T00:59:00.000Z'), cursor_time: '2026-12-01T00:59:00.000000Z' },
    ] }) } });
    await assert.rejects(service.execute({ actorId: ACTOR, requestId: 'r', idempotencyKey: 'abcdefghijklmnop', body: { taskId: TASK, reason: 'x', unexpected: true } }), AdminTaskReviewError);
    const page = await service.read({ taskId: TASK, limit: 1 });
    assert.equal(page.items.length, 1);
    assert.deepEqual(page.nextCursor, { time: '2026-12-01T01:00:00.000000Z', id: EVENT });
});
