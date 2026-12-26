'use strict';

const assert = require('node:assert/strict');
const test = require('node:test');
const fs = require('node:fs');
const path = require('node:path');
const { PgDialect } = require('drizzle-orm/pg-core');
const { createAdminPricingProjectionRead, parseQuery } = require('../lib/server/adminPricingProjectionRead');
const { createAdminPricingHandler } = require('../lib/server/adminPricingHttp');

const id = index => `11111111-1111-4111-8111-${String(index).padStart(12, '0')}`;
const modelId = 'fixture-pricing';
const modelPk = id(1);
const asOfUs = '9007199256000001';
const effective = '9007199255000000';
const prior = '9007199254000000';
const encode = value => Buffer.from(JSON.stringify(value)).toString('base64url');
const cursor = (override = {}) => encode({ v: 1, modelId, modelPk, beforeUs: effective, ...override });
const qs = (overrides = {}) => new URLSearchParams({ modelId, ...overrides });
const row = (index, effectiveFromUs, status = 'effective') => ({ versionId: id(index), version: `version-${index}`,
    template: 'image_resolution_quantity', effectiveFromUs, status,
    tierSummary: { resolutionKeys: ['1024x1024', '768x512'], maxOutputCount: 4, secret: 'private-value' }, configHash: 'private-value' });
const head = { versionId: id(2), state: 'current', config: 'private-value' };
const raw = (...versions) => ({ modelPk, asOfUs, head, versions, creditTenths: 'private-value' });

function setup(page, error) {
    const statements = [];
    const dialect = new PgDialect();
    const database = { async transaction(run, options) {
        assert.deepEqual(options, { isolationLevel: 'repeatable read', accessMode: 'read only' });
        return run({ async execute(statement) {
            statements.push(dialect.sqlToQuery(statement));
            if (statements.at(-1).sql.startsWith('SET LOCAL')) return {};
            if (error) throw error;
            return { rows: [{ page }] };
        } });
    } };
    return { statements, projection: createAdminPricingProjectionRead({ database }) };
}

const origin = 'https://painttrack.example';
const admin = { role: 'admin', authLevel: 'mfa' };
function handler(projection, { user = admin, sink = { warn() {}, error() {} } } = {}) {
    return createAdminPricingHandler({ database: {}, session: { async me() { return { user }; } },
        projection, environment: { APP_BASE_URL: origin }, sink });
}
const request = (handle, params = qs(), init) => handle(new Request(`${origin}/api/admin/pricing?${params}`, init));

test('定价查询要求单一 modelId，拒绝非规范参数与不同模型游标', () => {
    assert.deepEqual(parseQuery(qs()), { modelId, limit: 20, cursor: null });
    assert.deepEqual(parseQuery(qs({ limit: '50', cursor: cursor() })), { modelId, limit: 50, cursor: { modelPk, beforeUs: effective } });
    for (const bad of ['', 'modelId=', 'modelId=Aa', 'modelId=a', 'modelId=ab%0a', 'modelId=ab&modelId=ab',
        `modelId=${modelId}&extra=x`, ...['0', '01', '51', '', '1e1'].map(limit => qs({ limit }).toString()),
        qs({ modelId: 'other-model', cursor: cursor() }).toString(), ...['', cursor() + '=', cursor({ v: 2 }),
            cursor({ modelPk: 'not-uuid' }), cursor({ beforeUs: 10 }), cursor({ beforeUs: '1000001' }),
            cursor({ beforeUs: '253402300800000000' }), cursor({ extra: true })].map(value => qs({ cursor: value }).toString())]) {
        assert.throws(() => parseQuery(new URLSearchParams(bad)), { message: 'INVALID_ADMIN_PRICING_QUERY' }, bad);
    }
});

test('投影只调用固定 SQL；保留精确微秒，探测行不返回，末行游标可续页', async () => {
    const first = setup(raw(row(2, effective), row(3, prior, 'superseded')));
    const page = await first.projection.read(qs({ limit: '1' }));
    assert.equal(first.statements.length, 2);
    assert.match(first.statements[0].sql, /statement_timeout = '5s'/);
    assert.match(first.statements[1].sql, /SELECT public\.admin_pricing_versions_read\(\$1::text,\s*\$2::uuid, \$3::numeric, \$4::integer\) AS page/);
    assert.deepEqual(first.statements[1].params, [modelId, null, null, 1]);
    assert.deepEqual(page.versions.map(entry => entry.versionId), [id(2)]);
    assert.equal(page.nextCursor, cursor());
    assert.equal(page.asOfUs, asOfUs);
    const next = setup(raw(row(3, prior, 'superseded')));
    const nextPage = await next.projection.read(qs({ limit: '1', cursor: page.nextCursor }));
    assert.deepEqual(next.statements[1].params, [modelId, modelPk, effective, 1]);
    assert.deepEqual(nextPage.head, page.head);
    assert.equal(nextPage.nextCursor, null);
});

test('拒绝坏探测行、非降序、重复版本、边界重叠与不一致状态', async () => {
    const current = row(2, effective);
    const old = row(3, prior, 'superseded');
    for (const page of [raw(current, { ...old, tierSummary: { resolutionKeys: ['1x1', '1x1'], maxOutputCount: 1 } }),
        raw(old, current), raw(current, { ...old, versionId: current.versionId }), raw(current, old, old),
        raw(current, { ...old, status: 'effective' }), raw({ ...current, status: 'scheduled' }),
        { ...raw(current), asOfUs: Number(asOfUs) }, { ...raw(current), head: null }]) {
        await assert.rejects(setup(page).projection.read(qs({ limit: '1' })), /ADMIN_PRICING_DATA_INVALID/);
    }
    await assert.rejects(setup(raw(current)).projection.read(qs({ cursor: cursor() })), /ADMIN_PRICING_DATA_INVALID/);
});

test('只允许同源管理员 MFA 会话 GET，拒绝请求均不读投影', async () => {
    let reads = 0;
    const projection = { async read() { reads++; } };
    const handle = handler(projection);
    for (const method of ['HEAD', 'OPTIONS', 'POST', 'PUT', 'PATCH', 'DELETE']) {
        const response = await request(handle, '', { method });
        assert.equal(response.status, 405);
        assert.equal(response.headers.get('allow'), 'GET');
    }
    for (const [target, init, status, code] of [
        [handle, { headers: { origin: 'https://other.example' } }, 403, 'ORIGIN_REJECTED'],
        [handler(projection, { user: null }), undefined, 401, 'UNAUTHENTICATED'],
        [handler(projection, { user: { role: 'user', authLevel: 'mfa' } }), undefined, 403, 'FORBIDDEN'],
        [handler(projection, { user: { role: 'admin', authLevel: 'password' } }), undefined, 403, 'MFA_REQUIRED'],
        [handle, undefined, 400, 'INVALID_ADMIN_PRICING_QUERY'],
    ]) {
        const response = await request(target, '', init);
        assert.equal(response.status, status);
        assert.equal((await response.json()).error.code, code);
        assert.equal(response.headers.get('cache-control'), 'no-store');
    }
    assert.equal(reads, 0);
});

test('响应重建字段和嵌套摘要白名单，保留 UTC 时间、头状态与请求 ID', async () => {
    const video = { ...row(2, effective), template: 'video_duration_fps',
        tierSummary: { minDurationMs: 2000, maxDurationMs: 8000, fps: [24, 60], rate: 'private-value' } };
    const unknown = { ...row(3, prior, 'superseded'), template: null, tierSummary: null };
    const response = await request(handler({ async read() { return { ...raw(video, unknown), nextCursor: null }; } }), qs(),
        { headers: { 'x-request-id': id(10) } });
    assert.equal(response.status, 200);
    assert.equal(response.headers.get('cache-control'), 'no-store');
    assert.equal(response.headers.get('vary'), 'Cookie');
    assert.equal(response.headers.get('referrer-policy'), 'no-referrer');
    const text = await response.text();
    assert.doesNotMatch(text, /private-value|configHash|creditTenths/);
    const body = JSON.parse(text);
    assert.equal(body.meta.timeZone, 'UTC');
    assert.equal(body.meta.writesAvailable, false);
    assert.equal(body.meta.requestId, body.requestId);
    assert.equal(body.requestId, id(10));
    assert.equal(body.data.modelId, modelId);
    assert.equal(body.data.asOfUs, asOfUs);
    assert.deepEqual(body.data.head, { versionId: id(2), state: 'current' });
    assert.deepEqual(body.data.versions[0].tierSummary, { minDurationMs: 2000, maxDurationMs: 8000, fps: [24, 60] });
    assert.equal(body.data.versions[1].tierSummary, null);
});

test('按张图片版本的摘要只暴露单价与上限，非法单价一律拒绝', async () => {
    const unit = { ...row(2, effective), template: 'image_unit_quantity',
        tierSummary: { maxOutputCount: 1, unitPriceTenths: '12', secret: 'private-value' } };
    const response = await request(handler({ async read() { return { ...raw(unit), nextCursor: null }; } }), qs());
    assert.equal(response.status, 200);
    const text = await response.text();
    assert.doesNotMatch(text, /private-value/);
    assert.deepEqual(JSON.parse(text).data.versions[0].tierSummary, { maxOutputCount: 1, unitPriceTenths: '12' });
    // 与 lib/adminPricingData.js 的 assertTenths 同规则：小数、负数、前导零、超长与缺失都要拒。
    for (const bad of [{ maxOutputCount: 1, unitPriceTenths: '1.5' }, { maxOutputCount: 1, unitPriceTenths: '-1' },
        { maxOutputCount: 1, unitPriceTenths: '01' }, { maxOutputCount: 1 },
        { maxOutputCount: 1, unitPriceTenths: '99999999999999999' }, { maxOutputCount: 0, unitPriceTenths: '1' }]) {
        const broken = { ...row(2, effective), template: 'image_unit_quantity', tierSummary: bad };
        await assert.rejects(setup(raw(broken)).projection.read(qs()), /ADMIN_PRICING_DATA_INVALID/);
    }
});

test('HTTP 分页保留被撤销的候选头，不把旧价升级为当前价', async () => {
    const blocked = { ...head, state: 'revoked' };
    const first = setup({ ...raw(row(2, effective, 'revoked'), row(3, prior, 'superseded')), head: blocked });
    const result = await request(handler(first.projection), qs({ limit: '1' }));
    assert.equal(result.status, 200);
    const { data: page } = await result.json();
    assert.equal(page.nextCursor, cursor());
    assert.equal(page.head.state, 'revoked');
    assert.equal(page.versions[0].status, 'revoked');
    assert.deepEqual(page.versions[0].tierSummary, { resolutionKeys: ['1024x1024', '768x512'], maxOutputCount: 4 });
    const next = setup({ ...raw(row(3, prior, 'superseded')), head: blocked });
    const continuation = await request(handler(next.projection), qs({ limit: '1', cursor: page.nextCursor }));
    assert.equal(continuation.status, 200);
    const { data } = await continuation.json();
    assert.deepEqual(data.head, page.head);
    assert.equal(data.versions[0].status, 'superseded');
    assert.equal(data.nextCursor, null);
});

test('区分空时间线、缺失模型、跨模型 UUID 与脱敏读取故障', async () => {
    const logs = [];
    const sink = { warn: line => logs.push(line), error: line => logs.push(line) };
    const empty = await request(handler(setup({ ...raw(), head: null }).projection));
    assert.equal(empty.status, 200);
    assert.deepEqual((await empty.json()).data.versions, []);
    for (const [projection, params, status, code] of [
        [setup(null).projection, qs(), 404, 'ADMIN_PRICING_MODEL_NOT_FOUND'],
        [setup(null, { cause: { code: '22023', message: 'ADMIN_PRICING_INVALID_PAGE' } }).projection, qs({ cursor: cursor() }), 400, 'INVALID_ADMIN_PRICING_QUERY'],
        [setup(null, Object.assign(new Error('private-value'), { code: '42501' })).projection, qs(), 503, 'ADMIN_PRICING_UNAVAILABLE'],
        [{ async read() { return { ...raw(), nextCursor: 'private-value' }; } }, qs(), 503, 'ADMIN_PRICING_UNAVAILABLE'],
    ]) {
        const response = await request(handler(projection, { sink }), params);
        assert.equal(response.status, status);
        const body = await response.text();
        assert.equal(JSON.parse(body).error.code, code);
        assert.doesNotMatch(body, /private-value|42501/);
    }
    assert.doesNotMatch(logs.join('\n'), /private-value|42501/);
});

test('独立 Next 路由使用 Node 动态模式并统一处理显式列出的方法', () => {
    const source = fs.readFileSync(path.join(__dirname, '../app/api/admin/pricing/route.js'), 'utf8');
    assert.match(source, /runtime = 'nodejs'/);
    assert.match(source, /dynamic = 'force-dynamic'/);
    for (const method of ['GET', 'HEAD', 'OPTIONS', 'POST', 'PUT', 'PATCH', 'DELETE']) {
        assert.match(source, new RegExp(`export const ${method} = handler;`));
    }
});
