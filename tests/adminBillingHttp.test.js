'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const { createAdminBillingAccountsHandler, createAdminBillingEventsHandler, causeSqlState } = require('../lib/server/adminBillingHttp');
const { BillingQueryError } = require('../lib/server/adminBillingProjectionRead');

const actor = { id: 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa', role: 'admin', authLevel: 'mfa' };
const environment = { NODE_ENV: 'development', APP_BASE_URL: 'http://localhost/', AUTH_ALLOW_LOCAL_HTTP: '1' };

const accountsPayload = {
    ok: true,
    data: {
        summary: { accountCount: 0, totalAvailableTenths: '0', totalReservedTenths: '0', totalTenths: '0' },
        accounts: [],
        truncated: false,
    },
    error: null,
    meta: {
        source: 'api', mock: false, writesAvailable: false, contractVersion: 'admin_billing_read_v1',
        timeZone: 'UTC', asOf: '2026-11-30T08:10:00.000Z', unitVersion: 'credit_tenths_v1',
        capabilities: { billingRead: true, accountsRead: true, eventsRead: true, reservationsRead: false, settlementsRead: false, billingActions: false },
    },
};

const eventsPayload = {
    ok: true,
    data: { items: [], nextCursor: null, summary: { eventCount: 0, totalTenths: '0' } },
    error: null,
    meta: { ...accountsPayload.meta },
};

function build(create, { user = actor, result, error, reads = () => {}, logs = [] } = {}) {
    return create({
        environment,
        database: {},
        session: () => ({ me: async () => ({ user }) }),
        projection: () => ({ read: async () => { reads(); return error ? Promise.reject(error) : result; } }),
        sink: { warn: entry => logs.push(entry), error: entry => logs.push(entry) },
    });
}

const both = () => [
    ['accounts', createAdminBillingAccountsHandler, accountsPayload, '/api/admin/billing/accounts'],
    ['events', createAdminBillingEventsHandler, eventsPayload, '/api/admin/billing/events'],
];

const request = (url, headers = {}) => new Request(url, { method: 'GET', headers });

test('两个账务端点都要求 admin+MFA，成功返回只读契约与字段边界', async () => {
    for (const [label, create, payload, path] of both()) {
        const response = await build(create, { result: payload })(request(`http://localhost${path}`));
        assert.equal(response.status, 200, label);
        const body = await response.json();
        assert.equal(body.ok, true, label);
        assert.equal(body.meta.source, 'api');
        assert.equal(body.meta.writesAvailable, false);
        assert.equal(body.meta.unitVersion, 'credit_tenths_v1');
        assert.equal(body.meta.capabilities.billingRead, true);
        assert.equal(body.meta.capabilities.reservationsRead, false);
        assert.equal(body.meta.capabilities.settlementsRead, false);
        assert.equal(body.meta.capabilities.billingActions, false);
        assert.equal(body.meta.requestId, body.requestId);
        assert.ok(body.requestId);
        assert.equal(response.headers.get('cache-control'), 'no-store');
        assert.equal(response.headers.get('vary'), 'Cookie');
        assert.equal(response.headers.get('x-request-id'), body.requestId);
    }
});

test('匿名、普通用户、未完成 MFA 均拒绝，且不触发读取', async () => {
    for (const [label, create, payload, path] of both()) {
        for (const user of [null, { id: actor.id, role: 'user', authLevel: 'mfa' }, { ...actor, authLevel: 'password' }]) {
            let reads = 0;
            const response = await build(create, { user, result: payload, reads: () => { reads += 1; } })(request(`http://localhost${path}`));
            assert.ok([401, 403].includes(response.status), `${label} ${JSON.stringify(user)}`);
            assert.equal(reads, 0, label);
            const body = await response.json();
            assert.ok(['UNAUTHENTICATED', 'FORBIDDEN', 'MFA_REQUIRED'].includes(body.error?.code ?? body.code), label);
        }
    }
});

test('非 GET 返回 405 并声明 Allow: GET', async () => {
    for (const [label, create, payload, path] of both()) {
        const response = await build(create, { result: payload })(new Request(`http://localhost${path}`, { method: 'POST' }));
        assert.equal(response.status, 405, label);
        assert.equal(response.headers.get('allow'), 'GET', label);
    }
});

test('浏览器同源 GET 不带 Origin 必须放行（回归：只读接口不按 mutation 校验）', async () => {
    for (const [label, create, payload, path] of both()) {
        const response = await build(create, { result: payload })(request(`http://localhost${path}`, { 'sec-fetch-site': 'same-origin' }));
        assert.equal(response.status, 200, label);
    }
});

test('跨站请求与错误 Origin 仍被拒绝', async () => {
    for (const [label, create, payload, path] of both()) {
        const crossSite = await build(create, { result: payload })(request(`http://localhost${path}`, { 'sec-fetch-site': 'cross-site' }));
        assert.equal(crossSite.status, 403, label);
        const wrongOrigin = await build(create, { result: payload })(request(`http://localhost${path}`, { Origin: 'http://evil.example' }));
        assert.equal(wrongOrigin.status, 403, label);
        const body = await wrongOrigin.json();
        assert.equal(body.error?.code ?? body.code, 'ORIGIN_REJECTED', label);
    }
});

test('非法查询参数在读取前即返回 400，错误码稳定', async () => {
    const cases = {
        accounts: ['limit=99', 'limit=0', 'ownerEmail=nope', 'filter=1', 'kind=reserve'],
        events: ['kind=unknown', 'userId=not-uuid', 'limit=99', 'extra=1', 'cursor=not*cursor'],
    };
    for (const [label, create, payload, path] of both()) {
        let reads = 0;
        for (const query of cases[label]) {
            const response = await build(create, { result: payload, reads: () => { reads += 1; } })(
                request(`http://localhost${path}?${query}`),
            );
            assert.equal(response.status, 400, `${label} ${query}`);
            const body = await response.json();
            assert.equal(body.error?.code ?? body.code, 'INVALID_ADMIN_BILLING_QUERY', `${label} ${query}`);
        }
        assert.equal(reads, 0, label);
    }
});

test('投影层参数错误映射为 400，未知失败映射为 503 且不泄露 SQL', async () => {
    for (const [label, create, payload, path] of both()) {
        const bad = await build(create, { error: new BillingQueryError() })(request(`http://localhost${path}`));
        assert.equal(bad.status, 400, label);
        const badBody = await bad.json();
        assert.equal(badBody.error?.code ?? badBody.code, 'INVALID_ADMIN_BILLING_QUERY', label);

        const leaked = await build(create, {
            error: Object.assign(new Error('Failed query: select kind from credit_ledger_events params: 1'), { code: '42P01' }),
        })(request(`http://localhost${path}`));
        assert.equal(leaked.status, 503, label);
        const text = await leaked.text();
        assert.ok(!text.includes('Failed query'), label);
        assert.ok(!text.includes('credit_ledger_events'), label);
        assert.ok(text.includes('ADMIN_BILLING_UNAVAILABLE'), label);
    }
});

test('真实 SQLSTATE 只在日志里记录，不进响应体（drizzle 把它藏在 cause 链）', async () => {
    const logs = [];
    // 模拟 drizzle 0.45 的 DrizzleQueryError：顶层 code 为 undefined，SQLSTATE 在 cause.
    const wrapped = new Error('Failed query: select 1 params: ');
    wrapped.cause = Object.assign(new Error('permission denied for table credit_ledger_events'), { code: '42501' });
    assert.equal(wrapped.code, undefined);
    assert.equal(causeSqlState(wrapped), '42501');

    const response = await build(createAdminBillingEventsHandler, { error: wrapped, logs })(request('http://localhost/api/admin/billing/events'));
    assert.equal(response.status, 503);
    const text = await response.text();
    assert.ok(!text.includes('42501'));
    assert.ok(!text.includes('permission denied'));
    assert.equal(logs.length, 1);
    // sink 收到的是序列化后的行，且日志字段走过白名单——必须能原样读到 SQLSTATE。
    const entry = JSON.parse(logs[0]);
    assert.equal(entry.sqlState, '42501');
    assert.equal(entry.errorCode, 'ADMIN_BILLING_UNAVAILABLE');
    assert.equal(entry.service, 'admin-billing-events');
    // 无 SQLSTATE 的普通异常不该伪造一个。
    assert.equal(causeSqlState(new Error('boom')), null);
});
