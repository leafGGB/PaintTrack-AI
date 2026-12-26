'use strict';

const assert = require('node:assert/strict');
const { randomBytes, randomUUID } = require('node:crypto');
const { once } = require('node:events');
const { createServer } = require('node:http');
const { Readable } = require('node:stream');
const { drizzle } = require('drizzle-orm/node-postgres');
const { hashPassword } = require('../../lib/server/registration');
const { COOKIE_NAME } = require('../../lib/server/session');
const { createSessionHandler } = require('../../lib/server/sessionHttp');
const { createAssetsHandler } = require('../../lib/server/assetsHttp');
const { createAssetUploadHandler } = require('../../lib/server/assetUploadHttp');
const { createAuthorizationHandler } = require('../../lib/server/authorizationHttp');
const { createFileObjectStore } = require('../../lib/server/storage/fileObjectStore');
const { mkdtempSync, rmSync } = require('node:fs');
const { tmpdir } = require('node:os');
const { join } = require('node:path');

async function withAssetsHttp(database, run, mount) {
    // 上传要真的落盘：用临时目录，测完删掉，绝不写仓库内的 .local-assets。
    const storageRoot = mkdtempSync(join(tmpdir(), 'pt-asset-upload-'));
    const environment = { NODE_ENV: 'development', AUTH_ALLOW_LOCAL_HTTP: '1', PAINTTRACK_ASSET_STORAGE_ROOT: storageRoot };
    const sink = { info() {}, warn() {}, error() {} };
    const objectStore = createFileObjectStore({ rootDirectory: storageRoot });
    const login = createSessionHandler('login', { database, environment, sink });
    const list = createAssetsHandler({ database, environment, sink });
    const upload = createAssetUploadHandler({ database, environment, sink, objectStore });
    const content = createAuthorizationHandler('asset.content', { database, environment, sink, objectStore });
    let origin;
    let extra;
    const server = createServer(async (incoming, outgoing) => {
        try {
            const url = new URL(origin + incoming.url);
            const contentPath = /^\/api\/assets\/([0-9a-f-]{36})\/content$/.exec(url.pathname);
            const handler = url.pathname === '/api/auth/login' ? login
                : url.pathname === '/api/assets' ? (incoming.method === 'POST' ? upload : list)
                    : contentPath ? (extra || content) : extra;
            if (!handler) { outgoing.writeHead(404).end(); return; }
            const request = new Request(url, {
                method: incoming.method, headers: incoming.headers,
                ...(['GET', 'HEAD'].includes(incoming.method) ? {} : { body: Readable.toWeb(incoming), duplex: 'half' }),
            });
            const response = await handler(request, contentPath ? { params: Promise.resolve({ id: contentPath[1] }) } : undefined);
            outgoing.writeHead(response.status, Object.fromEntries(response.headers));
            outgoing.end(Buffer.from(await response.arrayBuffer()));
        } catch {
            if (!outgoing.headersSent) outgoing.writeHead(500).end();
            else outgoing.destroy();
        }
    });
    server.listen(0, '127.0.0.1');
    await once(server, 'listening');
    origin = `http://127.0.0.1:${server.address().port}`;
    environment.APP_BASE_URL = origin;
    try {
        if (mount) extra = await mount({ database, environment, sink, objectStore });
        return await run((path, options) => fetch(origin + path, {
            ...options, headers: { origin, ...options?.headers }, redirect: 'error', signal: AbortSignal.timeout(10000),
        }));
    } finally {
        await new Promise((resolve, reject) => {
            server.close((error) => error ? reject(error) : resolve());
            server.closeAllConnections();
        });
        rmSync(storageRoot, { recursive: true, force: true });
    }
}

async function checkAssetsSessions(admin, webPool, { database, runtimeRole }, record) {
    assert.ok(/^pt_acceptance_[a-z0-9]+_[a-f0-9]{6}$/.test(database), 'fresh acceptance database required');
    assert.equal(runtimeRole, database.replace(/^pt_acceptance_/, 'pt_runtime_'));
    assert.equal((await admin.query('SELECT current_database() AS db')).rows[0].db, database);
    assert.deepEqual((await webPool.query('SELECT current_database() AS db, current_user AS role')).rows[0], { db: database, role: runtimeRole });
    const password = `Synthetic-${randomBytes(18).toString('hex')}`;
    const hash = await hashPassword(password);
    const [a, b] = ['a', 'b'].map((label) => ({ id: randomUUID(), email: `assets-http-${label}-${randomUUID()}@example.test` }));
    for (const account of [a, b]) {
        await admin.query("INSERT INTO users (id,email,password_hash,email_verified_at,role) VALUES ($1,$2,$3,clock_timestamp(),'user')", [account.id, account.email, hash]);
    }
    const [aNew, aOld, bNew, bOld] = Array.from({ length: 4 }, () => randomUUID());
    await admin.query(`INSERT INTO assets (id,owner_id,media_type,mime_type,size_bytes,storage_key,status,created_at)
        SELECT id, owner_id, 'image', 'image/png', 42, 'fixture-assets-http/' || id::text, 'ready',
               CURRENT_TIMESTAMP - age_seconds * interval '1 second'
        FROM (VALUES ($1::uuid,$5::uuid,1), ($2::uuid,$5::uuid,2), ($3::uuid,$6::uuid,0), ($4::uuid,$6::uuid,3))
             AS seed(id, owner_id, age_seconds)`, [aNew, aOld, bNew, bOld, a.id, b.id]);
    await withAssetsHttp(drizzle(webPool), async (request) => {
        const path = '/api/assets?media=all&limit=1';
        function assertPrivate(response) {
            assert.equal(response.headers.get('cache-control'), 'no-store');
            assert.ok(response.headers.get('vary')?.toLowerCase().split(/,\s*/).includes('cookie'), 'asset response must vary by Cookie');
        }
        const anonymous = await request(path);
        assert.equal(anonymous.status, 401, 'anonymous asset status');
        assertPrivate(anonymous);
        const denial = await anonymous.json();
        assert.ok(denial.error?.code === 'UNAUTHENTICATED' && !('items' in denial) && !('accountId' in denial), 'anonymous response must not project assets');
        record('资产 HTTP：匿名请求返回 401 且不返回资产', 'passed');
        async function signIn(account, label) {
            const response = await request('/api/auth/login', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ email: account.email, password }) });
            assert.equal(response.status, 200, `account ${label} login status`);
            const body = await response.json();
            assert.ok(body.user?.id === account.id && body.user?.role === 'user', `account ${label} login identity`);
            const cookie = response.headers.get('set-cookie')?.split(';', 1)[0];
            assert.ok(cookie?.startsWith(`${COOKIE_NAME}=`) && /^[A-Za-z0-9_-]{43}$/.test(cookie.slice(COOKIE_NAME.length + 1)), `account ${label} session cookie missing or malformed`);
            return cookie;
        }
        const cookieA = await signIn(a, 'A');
        const cookieB = await signIn(b, 'B');
        assert.ok(cookieA !== cookieB, 'each login must issue a distinct session');
        async function page(cookie, account, expectedId, label, cursor) {
            const response = await request(cursor ? `${path}&cursor=${encodeURIComponent(cursor)}` : path, { headers: { cookie } });
            assert.equal(response.status, 200, `${label}: asset status`);
            assertPrivate(response);
            const body = await response.json();
            assert.ok(body.accountId === account.id, `${label}: wrong accountId`);
            assert.ok(Array.isArray(body.items) && body.items.length === 1 && body.items[0].id === expectedId, `${label}: wrong asset membership`);
            return body.nextCursor;
        }
        const cursorA = await page(cookieA, a, aNew, 'A first page');
        const cursorB = await page(cookieB, b, bNew, 'B first page');
        assert.ok(typeof cursorA === 'string' && cursorA && typeof cursorB === 'string' && cursorB, 'both accounts need a second page');
        assert.ok(await page(cookieA, a, aOld, 'A second page', cursorA) === null, 'A pagination must end');
        assert.ok(await page(cookieB, b, bOld, 'B second page', cursorB) === null, 'B pagination must end');
        record('资产 HTTP：两个真实登录会话仅返回本人资产及本人分页', 'passed');
        // A 的页边界之后同时存在 A 与 B 的资产，不带归属条件会先返回 A 的旧资产。
        assert.ok(await page(cookieB, b, bOld, 'B using A cursor', cursorA) === null, 'foreign cursor must not extend B pagination');
        record('资产 HTTP：B 使用 A 的游标仍仅返回 B 的资产', 'passed');

        // ── 参考图上传（#100）：真实运行角色 + 真实 HTTP + 真实磁盘 ──────────────
        const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;
        const referenceBytes = Buffer.concat([Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]), randomBytes(24)]);
        const referenceForm = (bytes = referenceBytes, type = 'image/png') => {
            const form = new FormData();
            form.set('file', new Blob([bytes], { type }), 'reference.png');
            return form;
        };
        assert.equal((await request('/api/assets', { method: 'POST', body: referenceForm() })).status, 401, '匿名上传必须被拒绝');
        assert.equal((await request('/api/assets', { method: 'POST', body: referenceForm(), headers: { origin: 'https://evil.test' } })).status, 403, '跨源上传必须被拒绝');
        // 类型只看魔数：客户端把它标成 image/png 也一样要拦住。
        const disguised = await request('/api/assets', { method: 'POST', body: referenceForm(Buffer.from('<svg xmlns="http://www.w3.org/2000/svg"/>'), 'image/png'), headers: { cookie: cookieA } });
        assert.equal(disguised.status, 415, '伪装成 png 的 SVG 必须 415');
        record('参考图上传 HTTP：匿名 401 / 跨源 403 / 伪装 png 的 SVG 415', 'passed');

        const created = await request('/api/assets', { method: 'POST', body: referenceForm(), headers: { cookie: cookieA } });
        assert.equal(created.status, 201, 'runtime 角色必须能完成归档（这是 #100 的权限正例）');
        const createdBody = await created.json();
        assert.ok(UUID_RE.test(createdBody.assetId), '上传必须返回资产 id');
        assert.equal(createdBody.contentUrl, `/api/assets/${createdBody.assetId}/content`);
        assert.equal(createdBody.sizeBytes, referenceBytes.length);
        assert.equal('storageKey' in createdBody, false, '存储键不得回传');
        assert.equal('checksumSha256' in createdBody, false, '校验和不得回传');
        const row = (await admin.query('SELECT owner_id,status,storage_key,size_bytes,expires_at,deleted_at FROM assets WHERE id=$1', [createdBody.assetId])).rows[0];
        assert.equal(row.owner_id, a.id, '上传必须归属于会话账号');
        assert.equal(row.status, 'ready');
        assert.equal(row.storage_key, `users/${a.id}/assets/${createdBody.assetId}`, '对象键必须按 (owner, id) 推导');
        assert.equal(Number(row.size_bytes), referenceBytes.length);
        // 上传行不登记保留期：7 天保留只给任务产出，#101 的「用后即删」发生在任务终态释放时。
        assert.equal(row.expires_at, null, '上传行不得自带保留期');
        assert.equal(row.deleted_at, null);
        record('参考图上传 HTTP：runtime 写入 ready 行、键按约定推导、owner 取自会话、上传行不登记保留期', 'passed');

        const content = await request(createdBody.contentUrl, { headers: { cookie: cookieA } });
        assert.equal(content.status, 200);
        assert.equal(content.headers.get('content-type'), 'image/png');
        assert.deepEqual(Buffer.from(await content.arrayBuffer()), referenceBytes, '读回的字节必须与上传一致');
        assert.equal((await request(createdBody.contentUrl, { headers: { cookie: cookieB } })).status, 404, '他人读不到这份上传');
        record('参考图上传 HTTP：本人读回原始字节，他人 404', 'passed');
    });
}

module.exports = { checkAssetsSessions, withAssetsHttp };
