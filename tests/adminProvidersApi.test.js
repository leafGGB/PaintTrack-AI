'use strict';

const assert = require('node:assert/strict');
const test = require('node:test');
const { PgDialect } = require('drizzle-orm/pg-core');
const { createAdminProvidersProjectionRead, parseQuery } = require('../lib/server/adminProvidersProjectionRead');
const { createAdminProvidersHandler } = require('../lib/server/adminProvidersHttp');
const { loadAdminProviderInstances } = require('../lib/adminProvidersData');

const asOf = '2026-11-27T12:00:00.000000Z';
const admin = { id: 'test-admin', role: 'admin', authLevel: 'mfa' };
const origin = 'https://painttrack.example';
const path = '/api/admin/providers';
const params = query => new URLSearchParams(query);
const encode = value => Buffer.from(JSON.stringify(value)).toString('base64url');
const row = (slug, id, enabled = true) => ({
    provider_instance_id: `11111111-1111-4111-8111-${String(id).padStart(12, '0')}`,
    slug, display_name: slug, enabled, config_version: 1, base_url: 'private-value',
});

function setup(rows) {
    const statements = [];
    const dialect = new PgDialect();
    const database = {
        async transaction(run, options) {
            assert.deepEqual(options, { isolationLevel: 'repeatable read', accessMode: 'read only' });
            return run({ async execute(statement) {
                const query = dialect.sqlToQuery(statement);
                statements.push(query);
                if (query.sql.includes('clock_timestamp')) return { rows: [{ as_of: asOf }] };
                return { rows };
            } });
        },
    };
    return { statements, projection: createAdminProvidersProjectionRead({ database }) };
}

function handler({ user = admin, projection, sink = { warn() {}, error() {} } } = {}) {
    return createAdminProvidersHandler({ database: {}, session: { async me() { return { user }; } },
        projection, environment: { APP_BASE_URL: origin }, sink });
}

async function request(handle, suffix = '', init) {
    return handle(new Request(`${origin}${path}${suffix}`, init));
}

test('Provider query validates explicit filters, limits, cursor version and filter binding', () => {
    assert.deepEqual(parseQuery(), { enabled: 'all', limit: 20, cursor: null });
    const valid = encode({ v: 1, slug: 'alpha', enabled: 'false' });
    assert.equal(parseQuery(params({ enabled: 'false', limit: '50', cursor: valid })).cursor.slug, 'alpha');
    for (const input of ['enabled=', 'enabled=TRUE', 'enabled=all&enabled=true', 'limit=', 'limit=0', 'limit=51',
        'limit=1e1', 'other=1', 'cursor=', `cursor=${valid}`, `cursor=${valid}%3D`,
        `cursor=${encode({ v: 1, slug: ['alpha'], enabled: 'all' })}`,
        `cursor=${encode({ v: 2, slug: 'alpha', enabled: 'all' })}`,
        `cursor=${encode({ v: 1, slug: 'alpha', enabled: 'all', extra: true })}`]) {
        assert.throws(() => parseQuery(params(input)), { code: 'INVALID_ADMIN_PROVIDER_QUERY' }, input);
    }
});

test('Provider projection calls the fixed function with typed parameters and emits a forward cursor', async () => {
    const first = setup([row('alpha', 1, false), row('beta', 2, false)]);
    const page = await first.projection.read(params('enabled=false&limit=1'));
    assert.match(first.statements[0].sql, /statement_timeout = '5s'/);
    assert.match(first.statements[2].sql, /public\.admin_provider_instances_read\(\$1::boolean, \$2::text, \$3::integer\)/);
    assert.deepEqual(first.statements[2].params, [false, null, 1]);
    assert.deepEqual(page.data.providers, [{ providerInstanceId: row('alpha', 1).provider_instance_id,
        slug: 'alpha', displayName: 'alpha', enabled: false, configVersion: 1 }]);
    const next = setup([row('beta', 2, false)]);
    const finalPage = await next.projection.read(params({ enabled: 'false', limit: '1', cursor: page.data.nextCursor }));
    assert.deepEqual(next.statements[2].params, [false, 'alpha', 1]);
    assert.equal(finalPage.data.providers[0].slug, 'beta');
    assert.equal(finalPage.data.nextCursor, null);
    assert.equal(finalPage.meta.asOf, asOf);
});

test('Provider projection rejects malformed overflow rows, incorrect order, duplicate IDs and excess rows', async () => {
    for (const rows of [null, [row('alpha', 1), { ...row('beta', 2), config_version: '1' }],
        [row('alpha', 1), row('beta', 2, false)], [row('beta', 1), row('alpha', 2)],
        [row('alpha', 1), row('beta', 1)], [row('alpha', 1), row('beta', 2), row('gamma', 3)]]) {
        await assert.rejects(setup(rows).projection.read(params('limit=1&enabled=true')), { code: 'ADMIN_PROVIDERS_DATA_INVALID' });
    }
});

test('Provider HTTP rejects disallowed methods, origin, session, role, MFA and query before projection', async () => {
    let reads = 0;
    const projection = { async read() { reads++; } };
    const allowed = handler({ projection });
    for (const method of ['HEAD', 'OPTIONS', 'POST', 'PUT', 'PATCH', 'DELETE']) {
        const response = await request(allowed, '', { method });
        assert.equal(response.status, 405);
        assert.equal(response.headers.get('allow'), 'GET');
    }
    const cases = [
        [allowed, '?enabled=', { headers: { origin: 'https://other.example' } }, 403, 'ORIGIN_REJECTED'],
        [handler({ projection, user: null }), '?enabled=', undefined, 401, 'UNAUTHENTICATED'],
        [handler({ projection, user: { role: 'user', authLevel: 'mfa' } }), '', undefined, 403, 'FORBIDDEN'],
        [handler({ projection, user: { role: 'admin', authLevel: 'password' } }), '', undefined, 403, 'MFA_REQUIRED'],
        [allowed, '?enabled=', undefined, 400, 'INVALID_ADMIN_PROVIDER_QUERY'],
    ];
    for (const [handle, suffix, init, status, code] of cases) {
        const response = await request(handle, suffix, init);
        assert.equal(response.status, status);
        assert.equal((await response.json()).error.code, code);
    }
    assert.equal(reads, 0);
});

test('Provider HTTP reconstructs the success whitelist and propagates safe headers and request ID', async () => {
    const { projection } = setup([row('alpha', 1)]);
    const handle = handler({ projection: { async read(query) {
        const page = await projection.read(query);
        page.internal = page.data.internal = page.data.providers[0].internal = page.meta.internal = 'private-value';
        page.meta.capabilities.credentialsRead = true;
        return page;
    } } });
    const response = await request(handle);
    assert.equal(response.status, 200);
    assert.equal(response.headers.get('cache-control'), 'no-store');
    assert.equal(response.headers.get('vary'), 'Cookie');
    assert.equal(response.headers.get('referrer-policy'), 'no-referrer');
    const text = await response.text();
    assert.doesNotMatch(text, /private-value|internal/);
    const page = JSON.parse(text);
    assert.equal(page.requestId, response.headers.get('x-request-id'));
    assert.equal(page.meta.requestId, page.requestId);
    assert.equal(page.meta.capabilities.credentialsRead, false);
});

test('Provider HTTP maps projection errors and malformed success payloads to redacted 503', async () => {
    const events = [];
    const sink = { error(...entry) { events.push(entry); } };
    for (const projection of [{ async read() { throw Object.assign(new Error('private-value'), { code: '42501' }); } },
        { async read() { return { ok: true, error: null, data: { providers: [], nextCursor: 'private-value' }, meta: { asOf } }; } }]) {
        const response = await request(handler({ projection, sink }));
        assert.equal(response.status, 503);
        const text = await response.text();
        assert.equal(JSON.parse(text).error.code, 'ADMIN_PROVIDERS_UNAVAILABLE');
        assert.doesNotMatch(text, /private-value|42501/);
    }
    assert.equal(events.length, 2);
    assert.doesNotMatch(JSON.stringify(events), /private-value|42501/);
});

test('Provider client reads the actual envelope over same-origin GET and propagates failures', async () => {
    const { projection } = setup([]);
    const handle = handler({ projection });
    const signal = new AbortController().signal;
    const page = await loadAdminProviderInstances({ enabled: 'false', limit: 5, signal, async fetcher(url, init) {
        assert.equal(url, `${path}?enabled=false&limit=5`);
        assert.equal(init.method, 'GET');
        assert.equal(init.credentials, 'same-origin');
        assert.equal(init.cache, 'no-store');
        assert.equal(init.signal, signal);
        return handle(new Request(origin + url, init));
    } });
    assert.equal(page.source, 'api');
    assert.deepEqual(page.providers, []);
    assert.equal(page.nextCursor, null);
    await assert.rejects(loadAdminProviderInstances({ fetcher: async () => new Response(null, { status: 503 }) }), /HTTP 503/);
    await assert.rejects(loadAdminProviderInstances({ fetcher: async () => Response.json({ ok: true }) }), /响应结构无效/);
    await assert.rejects(loadAdminProviderInstances({ fetcher: async () => new Response('bad json') }), SyntaxError);
    await assert.rejects(loadAdminProviderInstances({ fetcher: async () => { throw new Error('offline'); } }), /offline/);
});
