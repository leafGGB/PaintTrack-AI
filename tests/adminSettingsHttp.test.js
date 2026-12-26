'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const { createAdminSettingsHandler } = require('../lib/server/adminSettingsHttp');
const { SettingsReadError } = require('../lib/server/adminSettingsRead');

const actor = {
    id: 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa', role: 'admin', authLevel: 'mfa',
    mfaVerifiedAt: '2026-12-01T01:00:00.000Z', stepUpVerifiedAt: null,
};
const environment = { NODE_ENV: 'development', APP_BASE_URL: 'http://localhost/', AUTH_ALLOW_LOCAL_HTTP: '1' };
const result = {
    ok: true,
    data: {
        session: { role: 'admin', authLevel: 'mfa', mfaVerifiedAt: '2026-12-01T01:00:00.000Z', stepUpVerifiedAt: null, stepUpEnforced: false },
        runtime: { roleName: 'pt_local_runtime_000000000000', databaseName: 'pt_local_auth_000000000000', serverVersion: '16.3', checks: [] },
        switches: [], configurations: [], environment: { nodeEnv: 'development' },
    },
    error: null,
    meta: {
        source: 'api', mock: false, writesAvailable: false, contractVersion: 'admin_settings_read_v1',
        timeZone: 'UTC', asOf: '2026-12-01T01:05:00.000Z',
        capabilities: { settingsRead: true, environmentValuesRead: false, settingsWrite: false },
    },
};

function handler({ user = actor, payload = result, error, reads = () => {} } = {}) {
    return createAdminSettingsHandler({
        environment,
        database: {},
        session: () => ({ me: async () => ({ user }) }),
        reader: () => ({ read: async () => { reads(); return error ? Promise.reject(error) : payload; } }),
        sink: { warn() {}, error() {} },
    });
}

const request = (url = 'http://localhost/api/admin/settings', headers = {}, method = 'GET') =>
    new Request(url, { method, headers });

test('系统设置要求 admin+MFA，成功返回只读契约与统一 requestId', async () => {
    const response = await handler()(request());
    assert.equal(response.status, 200);
    const body = await response.json();
    assert.equal(body.ok, true);
    assert.equal(body.meta.source, 'api');
    assert.equal(body.meta.mock, false);
    assert.equal(body.meta.writesAvailable, false);
    assert.equal(body.meta.capabilities.settingsRead, true);
    assert.equal(body.meta.capabilities.environmentValuesRead, false);
    assert.equal(body.meta.capabilities.settingsWrite, false);
    assert.equal(body.meta.requestId, body.requestId);
    assert.equal(response.headers.get('cache-control'), 'no-store');
    assert.equal(response.headers.get('vary'), 'Cookie');
    assert.equal(response.headers.get('x-request-id'), body.requestId);
});

test('匿名、普通用户、未完成 MFA 均拒绝，且不触发自检读取', async () => {
    for (const user of [null, { id: actor.id, role: 'user', authLevel: 'mfa' }, { ...actor, authLevel: 'password' }]) {
        let reads = 0;
        const response = await handler({ user, reads: () => { reads += 1; } })(request());
        assert.ok([401, 403].includes(response.status));
        assert.equal(reads, 0);
        const body = await response.json();
        assert.ok(['UNAUTHENTICATED', 'FORBIDDEN', 'MFA_REQUIRED'].includes(body.error?.code ?? body.code));
    }
});

test('本页不接受查询参数：带上参数一律 400，且在读取之前拒绝', async () => {
    let reads = 0;
    const response = await handler({ reads: () => { reads += 1; } })(request('http://localhost/api/admin/settings?nodeEnv=production'));
    assert.equal(response.status, 400);
    assert.equal(reads, 0);
    assert.equal((await response.json()).error?.code, 'INVALID_QUERY');
});

test('非 GET 方法 405 且带 Allow: GET', async () => {
    const response = await handler()(request('http://localhost/api/admin/settings', {}, 'POST'));
    assert.equal(response.status, 405);
    assert.equal(response.headers.get('allow'), 'GET');
});

test('读取失败降级为 503，不泄露内部错误', async () => {
    const response = await handler({ error: new Error('boom at /secret/path') })(request());
    assert.equal(response.status, 503);
    const body = await response.json();
    assert.equal(body.error?.code, 'ADMIN_SETTINGS_UNAVAILABLE');
    assert.equal(JSON.stringify(body).includes('boom'), false);
});

test('结构非法按 503、显式非法参数按 400 区分', async () => {
    const invalidData = await handler({ error: new SettingsReadError('ADMIN_SETTINGS_INVALID_DATA') })(request());
    assert.equal(invalidData.status, 503);
    assert.equal((await invalidData.json()).error?.code, 'ADMIN_SETTINGS_INVALID_DATA');
});

test('同源 GET 不带 Origin 必须放行；跨源 Origin 必须拒绝', async () => {
    // 浏览器对同源 GET 不发送 Origin：若按 mutation 校验会恒 403（真实缺陷的回归门禁）。
    const sameSite = await handler()(request());
    assert.equal(sameSite.status, 200);
    const crossSite = await handler()(request('http://localhost/api/admin/settings', { origin: 'https://evil.example' }));
    assert.equal(crossSite.status, 403);
    assert.equal((await crossSite.json()).error?.code, 'ORIGIN_REJECTED');
});
