'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const { createAdminTaskAuditReadHandler, createAdminTaskReviewHandler } = require('../lib/server/adminTaskReviewHttp');
const actor = { id: 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa', role: 'admin', authLevel: 'mfa' };
const environment = { NODE_ENV: 'development', APP_BASE_URL: 'http://localhost/', AUTH_ALLOW_LOCAL_HTTP: '1' };
const eventId = 'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb';
function session(user = actor) { return () => ({ me: async () => ({ user }) }); }
const sink = { warn() {}, error() {} };
const request = (url, method, headers = {}, body) => new Request(url, { method, headers: { Origin: 'http://localhost', ...headers }, ...(body === undefined ? {} : { body }) });

test('核查备注 POST 要求 admin+MFA、同源与 JSON，并透传幂等键', async () => {
    let input;
    const handler = createAdminTaskReviewHandler({ environment, database: {}, session: session(), command: () => ({ execute: async value => { input = value; return { outcome: 'still_unknown', taskStatus: 'unknown', eventId, createdAt: '2026-12-01T01:00:00.000Z', replayed: false, conflict: false }; } }), sink });
    const response = await handler(request('http://localhost/api/admin/tasks/review', 'POST', { 'Content-Type': 'application/json', 'Idempotency-Key': 'abcdefghijklmnop' }, JSON.stringify({ taskId: eventId, reason: 'checked' })));
    assert.equal(response.status, 200);
    assert.deepEqual((await response.json()).data, { outcome: 'still_unknown', taskStatus: 'unknown', eventId, createdAt: '2026-12-01T01:00:00.000Z', replayed: false, conflict: false });
    assert.equal(input.idempotencyKey, 'abcdefghijklmnop');
    for (const user of [null, { ...actor, role: 'user' }, { ...actor, authLevel: 'password' }]) {
        const denied = createAdminTaskReviewHandler({ environment, database: {}, session: session(user), command: () => ({ execute: async () => assert.fail('must not write') }), sink });
        const result = await denied(request('http://localhost/api/admin/tasks/review', 'POST', { 'Content-Type': 'application/json' }, '{}'));
        assert.ok([401, 403].includes(result.status));
    }
    const cross = await handler(request('http://localhost/api/admin/tasks/review', 'POST', { Origin: 'http://evil.example', 'Content-Type': 'application/json' }, '{}'));
    assert.equal(cross.status, 403);
});

test('核查备注 POST 对无 Content-Length 的分块请求执行 8192 字节流式上限', async () => {
    let sessionChecks = 0;
    let writes = 0;
    const handler = createAdminTaskReviewHandler({ environment, database: {}, session: () => ({ me: async () => { sessionChecks++; return { user: actor }; } }),
        command: () => ({ execute: async () => { writes++; return { outcome: 'still_unknown', taskStatus: 'unknown', eventId, createdAt: '2026-12-01T01:00:00.000Z', replayed: false, conflict: false }; } }), sink });
    const chunks = [new Uint8Array(5000).fill(65), new Uint8Array(3193).fill(66)];
    let index = 0;
    const body = new ReadableStream({
        pull(controller) { if (index < chunks.length) controller.enqueue(chunks[index++]); else controller.close(); },
    });
    const oversized = new Request('http://localhost/api/admin/tasks/review', { method: 'POST',
        headers: { Origin: 'http://localhost', 'Content-Type': 'application/json' }, body, duplex: 'half' });
    const response = await handler(oversized);
    assert.equal(response.status, 413);
    assert.equal(sessionChecks, 1, 'session and MFA checks run before reading a chunked body');
    assert.equal(writes, 0);
});

test('任务审计 GET 强制提供 taskId 且只读授权失败不访问投影', async () => {
    let reads = 0;
    const handler = createAdminTaskAuditReadHandler({ environment, database: {}, session: session(), command: () => ({ read: async value => { reads++; return { taskId: value.taskId, items: [], nextCursor: null, asOf: '2026-12-01T01:00:00.000Z' }; } }), sink });
    assert.equal((await handler(request('http://localhost/api/admin/tasks/audit', 'GET'))).status, 400);
    const ok = await handler(request(`http://localhost/api/admin/tasks/audit?taskId=${eventId}`, 'GET'));
    assert.equal(ok.status, 200);
    assert.equal(reads, 1);
    const denied = createAdminTaskAuditReadHandler({ environment, database: {}, session: session({ ...actor, authLevel: 'password' }), command: () => ({ read: async () => assert.fail('must not read') }), sink });
    assert.equal((await denied(request(`http://localhost/api/admin/tasks/audit?taskId=${eventId}`, 'GET'))).status, 403);
});
