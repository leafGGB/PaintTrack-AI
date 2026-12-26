'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const { createAdminAnalyticsHandler } = require('../lib/server/adminAnalyticsHttp');
const { RegistrationError } = require('../lib/server/registration');

const origin = 'https://painttrack.example.test';
const requestId = 'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb';
const userId = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa';
const token = Buffer.alloc(32, 19).toString('base64url');
const admin = { id: userId, role: 'admin', auth_level: 'mfa', email_verified_at: new Date('2026-11-01T00:00:00Z') };
const large = '92233720368547758070';
const marker = 'synthetic-private-diagnostic';

function request({ method = 'GET', cookie = `painttrack_session=${token}`, headers = {}, query = '' } = {}) {
    return new Request(`${origin}/api/admin/analytics${query}`, {
        method, headers: { cookie, 'x-request-id': requestId, ...headers },
    });
}

function fixture({ actor = admin, rows = [], faultAt, error, analytics } = {}) {
    const calls = { session: 0, transaction: 0, statements: 0 };
    const records = [];
    const database = {
        async execute() {
            calls.session++;
            if (faultAt === 'session') throw error;
            return { rows: actor ? [actor] : [] };
        },
        async transaction(callback, options) {
            calls.transaction++;
            assert.deepEqual(options, { isolationLevel: 'repeatable read', accessMode: 'read only' });
            return callback({ async execute() {
                calls.statements++;
                if (calls.statements === 1) return { rows: [] };
                if (calls.statements === 2) return { rows: [{ as_of: '2026-11-27T01:00:00.123456Z' }] };
                if (faultAt === 'ranking') throw error;
                return { rows: [...rows, { section: 'totals', task_count: rows.length ? '1' : '0',
                    succeeded_task_count: '0', settled_tenths: rows.length ? large : '0',
                    model_count: rows.length ? '1' : '0', user_count: rows.length ? '1' : '0' }] };
            } });
        },
    };
    const handler = createAdminAnalyticsHandler({ database, analytics, environment: { APP_BASE_URL: origin },
        sink: { warn: message => records.push(JSON.parse(message)), error: message => records.push(JSON.parse(message)) } });
    return { handler, calls, records };
}

function checkHeaders(response) {
    assert.equal(response.headers.get('cache-control'), 'no-store');
    assert.equal(response.headers.get('vary'), 'Cookie');
    assert.equal(response.headers.get('referrer-policy'), 'no-referrer');
    assert.equal(response.headers.get('x-request-id'), requestId);
}

async function checkError(response, status, code) {
    assert.equal(response.status, status);
    checkHeaders(response);
    assert.deepEqual(await response.json(), { error: { code, message: 'Request failed', requestId } });
}

for (const [name, actor, options, status, code, sessionQueries] of [
    ['匿名', admin, { cookie: '' }, 401, 'UNAUTHENTICATED', 0],
    ['无有效会话行', null, {}, 401, 'UNAUTHENTICATED', 1],
    ['普通用户', { ...admin, role: 'user' }, {}, 403, 'FORBIDDEN', 1],
    ['密码级管理员', { ...admin, auth_level: 'password' }, {}, 403, 'MFA_REQUIRED', 1],
    ['不匹配的 Origin', admin, { headers: { origin: 'https://other.example.test' } }, 403, 'ORIGIN_REJECTED', 0],
    ['跨站 Fetch Metadata', admin, { headers: { 'sec-fetch-site': 'cross-site' } }, 403, 'ORIGIN_REJECTED', 0],
]) {
    test(`${name}被拒绝且零聚合调用`, async () => {
        let analyticsCalls = 0;
        const { handler, calls } = fixture({ actor, analytics() { analyticsCalls++; } });
        await checkError(await handler(request(options)), status, code);
        assert.equal(analyticsCalls, 0);
        assert.deepEqual(calls, { session: sessionQueries, transaction: 0, statements: 0 });
    });
}

test('非 GET 返回 405，HEAD 无响应正文，均不查会话或业务', async () => {
    const { handler, calls } = fixture();
    for (const method of ['POST', 'PUT', 'PATCH', 'DELETE', 'OPTIONS', 'HEAD']) {
        const response = await handler(request({ method }));
        assert.equal(response.status, 405);
        assert.equal(response.headers.get('allow'), 'GET');
        checkHeaders(response);
        if (method === 'HEAD') assert.equal(await response.text(), '');
        else await checkError(response, 405, 'METHOD_NOT_ALLOWED');
    }
    assert.deepEqual(calls, { session: 0, transaction: 0, statements: 0 });
});

test('沿用窗口校验，重复参数在事务前拒绝，未来窗口不执行排名 SQL', async () => {
    const malformed = fixture();
    await checkError(await malformed.handler(request({ query: '?from=a&from=b&to=c' })), 400, 'INVALID_ADMIN_ANALYTICS_QUERY');
    assert.deepEqual(malformed.calls, { session: 1, transaction: 0, statements: 0 });
    const future = fixture();
    const query = '?from=2026-11-27T00:00:00Z&to=2026-11-28T00:00:00Z';
    await checkError(await future.handler(request({ query })), 400, 'INVALID_ADMIN_ANALYTICS_QUERY');
    assert.deepEqual(future.calls, { session: 1, transaction: 1, statements: 2 });
});

test('MFA 管理员读取真实服务 DTO，空榜和零总计原样返回', async () => {
    const { handler, calls } = fixture();
    const response = await handler(request());
    assert.equal(response.status, 200);
    checkHeaders(response);
    const body = await response.json();
    assert.equal(body.requestId, requestId);
    assert.deepEqual(body.data.models, []);
    assert.deepEqual(body.data.users, []);
    assert.deepEqual(body.data.totals, { taskCount: '0', succeededTaskCount: '0', settledTenths: '0', modelCount: '0', userCount: '0' });
    assert.equal(body.data.window.asOf, '2026-11-27T01:00:00.123456Z');
    assert.equal(body.data.window.defaultDays, 31);
    assert.deepEqual(calls, { session: 1, transaction: 1, statements: 3 });
});

test('白名单逐层剔除额外字段且保留大额积分字符串', async () => {
    const aggregate = { task_count: '1', succeeded_task_count: '0' };
    const rows = [
        { section: 'model', id: userId, label: 'fixture-model', ...aggregate },
        { section: 'user', id: userId, label: 'fixture@example.test', settled_tenths: large, ...aggregate },
    ];
    const rawResponse = await fixture({ rows }).handler(request());
    assert.equal(rawResponse.status, 200);
    const expected = (await rawResponse.json()).data;
    assert.equal(expected.users[0].settledTenths, large);
    assert.equal(expected.totals.settledTenths, large);
    const withExtraFields = value => {
        if (Array.isArray(value)) return value.map(withExtraFields);
        if (value === null || typeof value !== 'object') return value;
        return { ...Object.fromEntries(Object.entries(value).map(([key, child]) => [key, withExtraFields(child)])), secret: marker };
    };
    const unfiltered = withExtraFields(expected);
    Object.assign(unfiltered.capabilities, { attemptsAvailable: true, attemptCount: '9' });
    const { handler } = fixture({ analytics: () => ({ read: async () => unfiltered }) });
    const response = await handler(request({ headers: { origin, 'sec-fetch-site': 'same-origin' } }));
    assert.equal(response.status, 200);
    assert.deepEqual((await response.json()).data, expected);
});

for (const [name, overrides] of [
    ['会话查询故障', { faultAt: 'session', error: Object.assign(new Error(marker), { code: '08006' }) }],
    ['账本读取权限故障', { faultAt: 'ranking', error: Object.assign(new Error(marker), { code: '42501' }) }],
    ['聚合超时', { faultAt: 'ranking', error: Object.assign(new Error(marker), { code: '57014' }) }],
    ['意外业务错误', { faultAt: 'ranking', error: new RegistrationError('PRIVATE_INTERNAL_CODE', 400) }],
    ['输出投影故障', { analytics: () => ({ read: async () => ({ models: [], secret: marker }) }) }],
]) {
    test(`${name}返回固定 503 和安全日志`, async () => {
        const { handler, records } = fixture(overrides);
        await checkError(await handler(request()), 503, 'ADMIN_ANALYTICS_UNAVAILABLE');
        assert.equal(records.length, 1);
        const [{ timestamp, environment, ...fields }] = records;
        assert.ok(timestamp && environment);
        assert.deepEqual(fields, { requestId, service: 'admin-analytics', event: 'request.rejected',
            errorCode: 'ADMIN_ANALYTICS_UNAVAILABLE', status: 503 });
    });
}
