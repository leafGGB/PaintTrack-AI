'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const { adaptAudit, adaptEvent, loadAdminTaskAudit, submitAdminTaskReview } = require('../lib/adminTaskActionData');
const TASK = '11111111-1111-4111-8111-111111111111';
const EVENT = '22222222-2222-4222-8222-222222222222';
const envelope = overrides => ({ ok: true, error: null, requestId: 'req-1', data: {
    taskId: TASK, items: [{ id: EVENT, outcome: 'still_unknown', reason: 'Checked provider job status', evidenceRef: null,
        beforeStatus: 'unknown', afterStatus: 'unknown', createdAt: '2026-12-01T01:00:00.000Z' }], nextCursor: null,
}, meta: { contractVersion: 'admin_task_action_events_read_v1', source: 'api', mock: false, writesAvailable: false,
    timeZone: 'UTC', asOf: '2026-12-01T01:01:00.000Z', requestId: 'req-1', capabilities: { taskActionEventsRead: true, taskActions: false } }, ...overrides });

test('审计 DTO 只接受任务绑定的只读能力契约', () => {
    assert.equal(adaptAudit(envelope(), TASK).items[0].id, EVENT);
    assert.throws(() => adaptAudit(envelope(), '33333333-3333-4333-8333-333333333333'));
    const opened = envelope(); opened.meta.capabilities.taskActions = true;
    assert.throws(() => adaptAudit(opened, TASK));
    const bad = { id: EVENT, outcome: 'still_unknown', reason: 'x', evidenceRef: null, beforeStatus: 'failed', afterStatus: 'failed', createdAt: '2026-12-01T01:00:00.000Z' };
    assert.throws(() => adaptEvent(bad));
});

test('审计读取传入稳定游标且拒绝无效任务标识', async () => {
    let url;
    const cursor = Buffer.from(JSON.stringify({ v: 1, taskId: TASK, t: '2026-12-01T01:00:00.000000Z', i: EVENT })).toString('base64url');
    await loadAdminTaskAudit({ taskId: TASK, cursor, fetcher: async value => { url = value; return { ok: true, json: async () => envelope({ data: { ...envelope().data, nextCursor: null } }) }; } });
    assert.match(url, /taskId=/);
    assert.match(url, /cursor=/);
    await assert.rejects(loadAdminTaskAudit({ taskId: '33333333-3333-4333-8333-333333333333', cursor }));
    await assert.rejects(loadAdminTaskAudit({ taskId: 'bad' }));
});

test('备注提交要求幂等键并用 same-origin JSON POST', async () => {
    let request;
    const result = { ok: true, data: { outcome: 'still_unknown', taskStatus: 'unknown', eventId: EVENT, createdAt: '2026-12-01T01:00:00.000Z', replayed: false, conflict: false } };
    const sent = await submitAdminTaskReview({ taskId: TASK, reason: ' checked ', idempotencyKey: 'abcdefghijklmnop', fetcher: async (url, init) => { request = { url, init }; return { ok: true, json: async () => result }; } });
    assert.equal(sent.outcome, 'still_unknown');
    assert.equal(sent.conflict, false);
    assert.equal(request.init.method, 'POST');
    assert.equal(request.init.credentials, 'same-origin');
    assert.equal(request.init.headers['Idempotency-Key'], 'abcdefghijklmnop');
    assert.equal(JSON.parse(request.init.body).reason, 'checked');
    await assert.rejects(submitAdminTaskReview({ taskId: TASK, reason: 'x', idempotencyKey: 'short' }));
    await assert.rejects(submitAdminTaskReview({ taskId: TASK, reason: 'x', idempotencyKey: 'abcdefghijklmnop', fetcher: async () => ({ ok: true, json: async () => ({ ok: true, data: { ...result.data, conflict: undefined } }) }) }));
});
