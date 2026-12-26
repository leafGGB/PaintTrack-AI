'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const { createAdminAuditHandler } = require('../lib/server/adminAuditHttp');
const { AuditQueryError, parseQuery } = require('../lib/server/adminAuditProjectionRead');

const actor = { id: 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa', role: 'admin', authLevel: 'mfa' };
const environment = { NODE_ENV: 'development', APP_BASE_URL: 'http://localhost/', AUTH_ALLOW_LOCAL_HTTP: '1' };
const emptyPage = {
    ok: true,
    data: { items: [], nextCursor: null },
    error: null,
    meta: {
        source: 'api', mock: false, writesAvailable: false, contractVersion: 'admin_audit_read_v1',
        timeZone: 'UTC', asOf: '2026-11-30T08:10:00.000Z',
        capabilities: { auditRead: true, changeSummaryValuesRead: false, auditActions: false },
    },
};

function handler({ user = actor, result = emptyPage, error, reads = () => {} } = {}) {
    return createAdminAuditHandler({
        environment,
        database: {},
        session: () => ({ me: async () => ({ user }) }),
        projection: () => ({ read: async () => { reads(); return error ? Promise.reject(error) : result; } }),
        sink: { warn() {}, error() {} },
    });
}

const request = (url = 'http://localhost/api/admin/audit', headers = {}) =>
    new Request(url, { method: 'GET', headers });

test('审计列表要求 admin+MFA，成功返回只读 API 来源与字段边界', async () => {
    const response = await handler()(request());
    assert.equal(response.status, 200);
    const body = await response.json();
    assert.equal(body.ok, true);
    assert.equal(body.meta.source, 'api');
    assert.equal(body.meta.writesAvailable, false);
    assert.equal(body.meta.capabilities.auditRead, true);
    assert.equal(body.meta.capabilities.changeSummaryValuesRead, false);
    assert.equal(body.meta.capabilities.auditActions, false);
    assert.equal(body.meta.requestId, body.requestId);
    assert.equal(response.headers.get('cache-control'), 'no-store');
    assert.equal(response.headers.get('vary'), 'Cookie');
    assert.equal(response.headers.get('x-request-id'), body.requestId);
});

test('匿名、普通用户、未完成 MFA 均拒绝，且不触发投影读取', async () => {
    for (const user of [null, { id: actor.id, role: 'user', authLevel: 'mfa' }, { ...actor, authLevel: 'password' }]) {
        let reads = 0;
        const response = await handler({ user, reads: () => { reads += 1; } })(request());
        assert.ok([401, 403].includes(response.status));
        assert.equal(reads, 0);
        const body = await response.json();
        assert.ok(['UNAUTHENTICATED', 'FORBIDDEN', 'MFA_REQUIRED'].includes(body.error?.code ?? body.code));
    }
});

test('非 GET 返回 405 并声明 Allow: GET', async () => {
    const response = await handler()(new Request('http://localhost/api/admin/audit', { method: 'POST' }));
    assert.equal(response.status, 405);
    assert.equal(response.headers.get('allow'), 'GET');
});

test('浏览器同源 GET 不带 Origin 必须放行（回归：只读接口不按 mutation 校验）', async () => {
    const response = await handler()(request('http://localhost/api/admin/audit', { 'sec-fetch-site': 'same-origin' }));
    assert.equal(response.status, 200);
});

test('跨站请求仍被拒绝', async () => {
    const crossSite = await handler()(request('http://localhost/api/admin/audit', { 'sec-fetch-site': 'cross-site' }));
    assert.equal(crossSite.status, 403);
    const wrongOrigin = await handler()(request('http://localhost/api/admin/audit', { Origin: 'http://evil.example' }));
    assert.equal(wrongOrigin.status, 403);
    const body = await wrongOrigin.json();
    assert.equal(body.error?.code ?? body.code, 'ORIGIN_REJECTED');
});

test('非法查询参数在读取前即返回 400，错误码稳定', async () => {
    let reads = 0;
    for (const query of ['action=promote', 'resourceType=user', 'outcome=maybe', 'limit=99', 'filter=1']) {
        const response = await handler({ reads: () => { reads += 1; } })(request(`http://localhost/api/admin/audit?${query}`));
        assert.equal(response.status, 400);
        const body = await response.json();
        assert.equal(body.error?.code ?? body.code, 'INVALID_ADMIN_AUDIT_QUERY');
    }
    assert.equal(reads, 0);
});

test('投影层参数错误映射为 400，未知失败映射为 503 且不泄露 SQL', async () => {
    const bad = await handler({ error: new AuditQueryError() })(request('http://localhost/api/admin/audit'));
    assert.equal(bad.status, 400);
    const badBody = await bad.json();
    assert.equal(badBody.error?.code ?? badBody.code, 'INVALID_ADMIN_AUDIT_QUERY');

    const leaked = await handler({
        error: Object.assign(new Error('Failed query: select * from provider_config_audit_events params: 1'), { code: '42P01' }),
    })(request('http://localhost/api/admin/audit'));
    assert.equal(leaked.status, 503);
    const text = await leaked.text();
    assert.ok(!text.includes('Failed query'));
    assert.ok(!text.includes('provider_config_audit_events'));
    assert.ok(text.includes('ADMIN_AUDIT_UNAVAILABLE'));
});

test('合法参数与游标可透传到投影层', async () => {
    const search = new URLSearchParams({ action: 'disable', resourceType: 'logical_model', outcome: 'succeeded', limit: '5' });
    const fingerprint = parseQuery(search).fingerprint;
    const cursor = Buffer.from(JSON.stringify({
        v: 1, f: fingerprint, t: '2026-11-30T08:00:00.000000Z', i: '11111111-1111-4111-8111-111111111111',
    })).toString('base64url');
    search.set('cursor', cursor);
    let seen = null;
    const route = createAdminAuditHandler({
        environment,
        database: {},
        session: () => ({ me: async () => ({ user: actor }) }),
        projection: () => ({ read: async params => { seen = params.toString(); return emptyPage; } }),
        sink: { warn() {}, error() {} },
    });
    const response = await route(request(`http://localhost/api/admin/audit?${search}`));
    assert.equal(response.status, 200);
    assert.equal(seen, search.toString());
});
