'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const { createAdminProviderCallsHandler } = require('../lib/server/adminProviderCallsHttp');
const { ProviderCallsQueryError } = require('../lib/server/adminProviderCallsRead');

const actor = { id: 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa', role: 'admin', authLevel: 'mfa' };
const environment = { NODE_ENV: 'development', APP_BASE_URL: 'http://localhost/', AUTH_ALLOW_LOCAL_HTTP: '1' };
const TASK_ID = '11111111-1111-4111-8111-111111111111';
const emptyPage = {
    ok: true,
    data: { taskId: TASK_ID, items: [], truncated: false },
    error: null,
    meta: {
        source: 'api', mock: false, writesAvailable: false, contractVersion: 'admin_provider_calls_read_v1',
        timeZone: 'UTC', asOf: '2026-12-01T02:00:00.000Z',
        capabilities: { providerCallsRead: true, taskActions: false },
    },
};

function handler({ user = actor, result = emptyPage, error, reads = () => {} } = {}) {
    return createAdminProviderCallsHandler({
        environment,
        database: {},
        session: () => ({ me: async () => ({ user }) }),
        projection: () => ({ read: async () => { reads(); return error ? Promise.reject(error) : result; } }),
        sink: { warn() {}, error() {} },
    });
}

const request = (url = `http://localhost/api/admin/tasks/calls?taskId=${TASK_ID}`, headers = {}) =>
    new Request(url, { method: 'GET', headers });

test('明细要求 admin+MFA，成功返回只读 API 来源与字段边界', async () => {
    const response = await handler()(request());
    assert.equal(response.status, 200);
    const body = await response.json();
    assert.equal(body.ok, true);
    assert.equal(body.data.taskId, TASK_ID);
    assert.equal(body.meta.source, 'api');
    assert.equal(body.meta.writesAvailable, false);
    assert.deepEqual(body.meta.capabilities, { providerCallsRead: true, taskActions: false });
    assert.equal(body.meta.requestId, body.requestId);
    assert.equal(response.headers.get('cache-control'), 'no-store');
    assert.equal(response.headers.get('vary'), 'Cookie');
});

test('匿名、普通用户、未完成 MFA 均拒绝，且不触发投影读取', async () => {
    for (const user of [null, { id: actor.id, role: 'user', authLevel: 'mfa' }, { ...actor, authLevel: 'password' }]) {
        let reads = 0;
        const response = await handler({ user, reads: () => { reads += 1; } })(request());
        assert.ok([401, 403].includes(response.status));
        assert.equal(reads, 0);
    }
});

test('非 GET 返回 405 并声明 Allow: GET', async () => {
    const response = await handler()(new Request(`http://localhost/api/admin/tasks/calls?taskId=${TASK_ID}`, { method: 'POST' }));
    assert.equal(response.status, 405);
    assert.equal(response.headers.get('allow'), 'GET');
});

test('浏览器同源 GET 不带 Origin 必须放行（回归：只读接口不按 mutation 校验）', async () => {
    assert.equal((await handler()(request(undefined, { 'sec-fetch-site': 'same-origin' }))).status, 200);
});

test('跨站请求仍被拒绝', async () => {
    const crossSite = await handler()(request(undefined, { 'sec-fetch-site': 'cross-site' }));
    assert.equal(crossSite.status, 403);
    const wrongOrigin = await handler()(request(undefined, { Origin: 'http://evil.example' }));
    assert.equal(wrongOrigin.status, 403);
    assert.equal((await wrongOrigin.json()).error?.code ?? '', 'ORIGIN_REJECTED');
});

test('缺少或非法 taskId 在读取前即 400，不会先去连库', async () => {
    let reads = 0;
    const urls = [
        'http://localhost/api/admin/tasks/calls',
        'http://localhost/api/admin/tasks/calls?taskId=all',
        `http://localhost/api/admin/tasks/calls?taskId=${TASK_ID}&limit=0`,
        `http://localhost/api/admin/tasks/calls?taskId=${TASK_ID}&limit=51`,
        `http://localhost/api/admin/tasks/calls?taskId=${TASK_ID}&other=1`,
    ];
    for (const url of urls) {
        const response = await handler({ reads: () => { reads += 1; } })(request(url));
        assert.equal(response.status, 400);
        const body = await response.json();
        assert.equal(body.error?.code ?? body.code, 'INVALID_ADMIN_PROVIDER_CALLS_QUERY');
    }
    assert.equal(reads, 0);
});

test('投影层参数错误映射 400，未知失败映射 503 且不泄露 SQL 与表名', async () => {
    const bad = await handler({ error: new ProviderCallsQueryError() })(request());
    assert.equal(bad.status, 400);

    const leaked = await handler({
        error: Object.assign(new Error('Failed query: select * from admin_provider_calls_read($1,$2)'), { code: '42P01' }),
    })(request());
    assert.equal(leaked.status, 503);
    const text = await leaked.text();
    assert.ok(!text.includes('Failed query'));
    assert.ok(!text.includes('admin_provider_calls_read'));
    assert.ok(text.includes('ADMIN_PROVIDER_CALLS_UNAVAILABLE'));
});

test('合法参数原样透传给投影层', async () => {
    let seen = null;
    const route = createAdminProviderCallsHandler({
        environment,
        database: {},
        session: () => ({ me: async () => ({ user: actor }) }),
        projection: () => ({ read: async params => { seen = params.toString(); return emptyPage; } }),
        sink: { warn() {}, error() {} },
    });
    const url = `http://localhost/api/admin/tasks/calls?taskId=${TASK_ID}&limit=50`;
    assert.equal((await route(request(url))).status, 200);
    assert.equal(seen, `taskId=${TASK_ID}&limit=50`);
});
