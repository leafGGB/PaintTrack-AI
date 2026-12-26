'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const { createAdminModelToggleHandler } = require('../lib/server/adminModelToggleHttp');

const origin = 'https://painttrack.example';
const modelPk = '11111111-1111-4111-8111-111111111111';
// 2026-11-30 起启停不再要求 step-up：默认会话刻意不带 stepUpVerifiedAt，
// 这样任何"偷偷把 step-up 加回来"的改动都会直接打挂下面所有用例。
const actor = { id: 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa', role: 'admin', authLevel: 'mfa', stepUpVerifiedAt: null };
const quiet = { warn() {}, error() {} };
function make({ user = actor, preview = async () => ({ modelPk }), execute = async input => input } = {}) {
    return createAdminModelToggleHandler({ environment: { APP_BASE_URL: origin }, database: {}, sink: quiet,
        session: { async me() { return { user }; } }, command: () => ({ preview, execute }) });
}

test('GET preview 和 POST mutation 只要求管理员 MFA 会话（step-up 已取消），POST actor 来自 session', async () => {
    const handler = make();
    const preview = await handler(new Request(`${origin}/api/admin/models/toggle?modelPk=${modelPk}`, { headers: { origin } }));
    assert.equal(preview.status, 200);
    let body = await preview.json();
    assert.equal(body.data.modelPk, modelPk);
    const mutation = await handler(new Request(`${origin}/api/admin/models/toggle`, { method: 'POST', headers: {
        origin, 'content-type': 'application/json', 'idempotency-key': 'abcdefghijklmnopqrstuv',
    }, body: JSON.stringify({ modelPk, enabled: false, expectedVersion: 3, reason: 'maintenance' }) }));
    assert.equal(mutation.status, 200);
    body = await mutation.json();
    assert.equal(body.data.actorId, actor.id);
    // step-up 完全不参与判定：NULL 与已过期 301 秒都必须照常通过（这是本轮的回归门禁）。
    for (const stepUpVerifiedAt of [null, new Date(Date.now() - 301000)]) {
        const allowed = await make({ user: { ...actor, stepUpVerifiedAt } })(
            new Request(`${origin}/api/admin/models/toggle?modelPk=${modelPk}`, { headers: { origin } }));
        assert.equal(allowed.status, 200);
    }
    for (const user of [null, { ...actor, role: 'user' }, { ...actor, authLevel: 'password' }]) {
        const rejected = await make({ user })(new Request(`${origin}/api/admin/models/toggle?modelPk=${modelPk}`, { headers: { origin } }));
        assert.equal(rejected.status, user ? 403 : 401);
    }
});

test('POST 拒绝非 JSON、超大声明体和跨源请求', async () => {
    const handler = make();
    const base = { method: 'POST', headers: { origin, 'idempotency-key': 'abcdefghijklmnopqrstuv' }, body: '{}' };
    assert.equal((await handler(new Request(`${origin}/api/admin/models/toggle`, base))).status, 400);
    assert.equal((await handler(new Request(`${origin}/api/admin/models/toggle`, { ...base, headers: { ...base.headers, 'content-type': 'application/json', 'content-length': '9000' } }))).status, 413);
    assert.equal((await handler(new Request(`${origin}/api/admin/models/toggle`, { ...base, headers: { ...base.headers, origin: 'https://evil.example', 'content-type': 'application/json' } }))).status, 403);
});

test('会话失效与 MFA 缺失分别以稳定 code 拒绝，不泄露细节；step-up 不再参与判定', async () => {
  const get = user => make({ user })(new Request(`${origin}/api/admin/models/toggle?modelPk=${modelPk}`, { headers: { origin } }));
  const cases = [
    [null, 401, 'UNAUTHENTICATED'],
    [{ ...actor, role: 'user' }, 403, 'FORBIDDEN'],
    [{ ...actor, authLevel: 'password' }, 403, 'MFA_REQUIRED'],
    // 曾经的第四种拒绝 STEP_UP_REQUIRED 已按 2026-11-30 决定取消，不得再出现在错误码里。
    [{ ...actor, stepUpVerifiedAt: null }, 200, null],
  ];
  for (const [user, status, code] of cases) {
    const response = await get(user);
    assert.equal(response.status, status, code || 'ALLOWED_WITHOUT_STEP_UP');
    const body = await response.json();
    if (code) assert.equal(body.error.code, code); else assert.equal(body.ok, true);
    assert.equal(response.headers.get('cache-control'), 'no-store');
    assert.ok(response.headers.get('x-request-id'));
    assert.equal(JSON.stringify(body).includes('stepUpVerifiedAt'), false);
  }
});

test('命令层冲突与校验错误以固定 code 映射到 HTTP，未知异常统一 503 且不外泄原文', async () => {
  const { AdminModelToggleError } = require('../lib/server/adminModelToggle');
  const post = execute => make({ execute })(new Request(`${origin}/api/admin/models/toggle`, {
    method: 'POST', headers: { origin, 'content-type': 'application/json', 'idempotency-key': 'abcdefghijklmnopqrstuv' },
    body: JSON.stringify({ modelPk, enabled: false, expectedVersion: 3, reason: 'maintenance' }),
  }));
  const cases = [
    [async () => { throw new AdminModelToggleError('ADMIN_MODEL_VERSION_CONFLICT', 409); }, 409, 'ADMIN_MODEL_VERSION_CONFLICT'],
    [async () => { throw new AdminModelToggleError('ADMIN_MODEL_PRIMARY_ROUTE_REQUIRED', 409); }, 409, 'ADMIN_MODEL_PRIMARY_ROUTE_REQUIRED'],
    [async () => { throw new AdminModelToggleError('IDEMPOTENCY_KEY_REUSED', 409); }, 409, 'IDEMPOTENCY_KEY_REUSED'],
    [async () => { throw new AdminModelToggleError('INVALID_ADMIN_MODEL_TOGGLE', 400); }, 400, 'INVALID_ADMIN_MODEL_TOGGLE'],
    [async () => { throw new Error('connect ECONNREFUSED 127.0.0.1:5433 密码=秘密'); }, 503, 'ADMIN_MODEL_TOGGLE_UNAVAILABLE'],
  ];
  for (const [execute, status, code] of cases) {
    const response = await post(execute);
    assert.equal(response.status, status, code);
    const body = await response.json();
    assert.equal(body.error.code, code);
    assert.equal(JSON.stringify(body).includes('ECONNREFUSED'), false);
  }
});

test('浏览器同源 GET 不带 Origin 必须放行，错误 Origin 仍拒绝，写入方法不放松', async () => {
  const handler = make();
  // 浏览器对同源 GET 不发送 Origin；若强制要求会把正常预览拒成 403 ORIGIN_REJECTED。
  const noOrigin = await handler(new Request(`${origin}/api/admin/models/toggle?modelPk=${modelPk}`,
    { headers: { 'sec-fetch-site': 'same-origin' } }));
  assert.equal(noOrigin.status, 200);
  assert.equal((await noOrigin.json()).data.modelPk, modelPk);

  const crossSite = await handler(new Request(`${origin}/api/admin/models/toggle?modelPk=${modelPk}`,
    { headers: { origin: 'https://evil.example' } }));
  assert.equal(crossSite.status, 403);
  assert.equal((await crossSite.json()).error.code, 'ORIGIN_REJECTED');

  const crossFetchSite = await handler(new Request(`${origin}/api/admin/models/toggle?modelPk=${modelPk}`,
    { headers: { 'sec-fetch-site': 'cross-site' } }));
  assert.equal(crossFetchSite.status, 403);

  // 写入仍要求 Origin 等于站点 origin：缺 Origin 的 POST 必须拒绝。
  const postWithoutOrigin = await handler(new Request(`${origin}/api/admin/models/toggle`, {
    method: 'POST', headers: { 'content-type': 'application/json', 'idempotency-key': 'abcdefghijklmnopqrstuv', 'sec-fetch-site': 'same-origin' },
    body: JSON.stringify({ modelPk, enabled: false, expectedVersion: 3, reason: 'maintenance' }),
  }));
  assert.equal(postWithoutOrigin.status, 403);
  assert.equal((await postWithoutOrigin.json()).error.code, 'ORIGIN_REJECTED');
});
