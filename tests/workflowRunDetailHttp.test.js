const test = require('node:test');
const assert = require('node:assert/strict');
const { randomBytes } = require('node:crypto');
const { readFileSync } = require('node:fs');
const { join } = require('node:path');
const { createWorkflowRunDetailHandler } = require('../lib/server/workflowRunDetailHttp');

const ORIGIN = 'https://workflow.example';
const USER_ID = '00000000-0000-4000-8000-0000000000a1';
const RUN_ID = '00000000-0000-4000-8000-0000000000b1';
const TOKEN = randomBytes(32).toString('base64url');
const REQUEST_ID = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa';

function sink() {
    return { records: [], info(value) { this.records.push(value); }, warn(value) { this.records.push(value); }, error(value) { this.records.push(value); } };
}

function database({ authenticated = true, role = 'user', authLevel = 'password', pool = {} } = {}) {
    return {
        $client: pool,
        async execute() {
            return { rows: authenticated ? [{ id: USER_ID, role, auth_level: authLevel,
                email_verified_at: new Date(), created_at: new Date(),
                mfa_verified_at: authLevel === 'mfa' ? new Date() : null, step_up_verified_at: null }] : [] };
        },
    };
}

function request({ method = 'GET', cookie = `painttrack_session=${TOKEN}`, origin = null } = {}) {
    const headers = { 'x-request-id': REQUEST_ID };
    if (cookie) headers.cookie = cookie;
    if (origin) headers.origin = origin;
    return new Request(`${ORIGIN}/api/workflows/runs/${RUN_ID}`, { method, headers });
}

function fixture({ authenticated = true, role = 'user', authLevel = 'password', detail = {
    run: { id: RUN_ID, templateId: 'builtin.image.basic', templateVersion: 1, taskId: 'task-1', createdAt: '2026-12-23T05:00:00.000Z' },
    task: { id: 'task-1', taskType: 'image.generate', status: 'queued', errorCode: null },
    result: { status: 'pending', reason: null, assetId: null, contentUrl: null },
}, queryError = null } = {}) {
    const calls = [];
    const logSink = sink();
    const pool = {};
    const handler = createWorkflowRunDetailHandler({
        database: database({ authenticated, role, authLevel, pool }),
        environment: { APP_BASE_URL: ORIGIN, NODE_ENV: 'production' },
        sink: logSink,
        queryFactory: ({ pool: receivedPool }) => {
            assert.equal(receivedPool, pool);
            return { async get(input) {
                calls.push(input);
                if (queryError) throw queryError;
                return detail;
            } };
        },
    });
    return { handler, calls, logs: logSink.records };
}

test('工作流详情正式路由仅导出动态 Node GET', () => {
    const source = readFileSync(join(__dirname, '../app/api/workflows/runs/[runId]/route.js'), 'utf8');
    assert.match(source, /GET = createWorkflowRunDetailHandler\(\)/);
    assert.match(source, /runtime = 'nodejs'/);
    assert.match(source, /dynamic = 'force-dynamic'/);
    assert.doesNotMatch(source, /\b(POST|PUT|PATCH|DELETE)\b/);
});

test('GET 只使用会话 owner，返回 no-store 的公开 workflow/task/result DTO', async () => {
    const fixtureData = fixture();
    const response = await fixtureData.handler(request(), { params: { runId: RUN_ID } });
    assert.equal(response.status, 200);
    assert.equal(response.headers.get('cache-control'), 'private, no-store');
    assert.equal(response.headers.get('vary'), 'Cookie');
    assert.equal(response.headers.get('x-request-id'), REQUEST_ID);
    assert.deepEqual(fixtureData.calls, [{ ownerId: USER_ID, runId: RUN_ID }]);
    assert.deepEqual(await response.json(), {
        run: { id: RUN_ID, templateId: 'builtin.image.basic', templateVersion: 1, taskId: 'task-1', createdAt: '2026-12-23T05:00:00.000Z' },
        task: { id: 'task-1', taskType: 'image.generate', status: 'queued', errorCode: null },
        result: { status: 'pending', reason: null, assetId: null, contentUrl: null },
    });
    assert.match(fixtureData.logs.join(''), /workflow\.run\.read/);
});

test('未登录、跨源、非 GET 和未通过 MFA 的管理员在查询前被拒绝', async () => {
    const cases = [
        [fixture({ authenticated: false }), request({ cookie: null }), 401, 'UNAUTHENTICATED'],
        [fixture(), request({ origin: 'https://other.example' }), 403, 'ORIGIN_REJECTED'],
        [fixture(), request({ method: 'POST' }), 405, 'METHOD_NOT_ALLOWED'],
        [fixture({ role: 'admin' }), request(), 403, 'MFA_REQUIRED'],
    ];
    for (const [subject, req, expectedStatus, expectedCode] of cases) {
        const response = await subject.handler(req);
        assert.equal(response.status, expectedStatus);
        assert.equal((await response.json()).error.code, expectedCode);
        assert.equal(subject.calls.length, 0);
    }
});

test('未知 run 与跨 owner run 使用相同 404，admin MFA 不跳过 owner 过滤', async () => {
    const missing = fixture({ detail: null });
    let response = await missing.handler(request());
    assert.equal(response.status, 404);
    assert.equal((await response.json()).error.code, 'WORKFLOW_RUN_NOT_FOUND');

    const admin = fixture({ role: 'admin', authLevel: 'mfa', detail: null });
    response = await admin.handler(request());
    assert.equal(response.status, 404);
    assert.equal((await response.json()).error.code, 'WORKFLOW_RUN_NOT_FOUND');
});

test('底层查询故障映射为固定 503，不泄漏 SQL、错误或路径细节', async () => {
    const failed = fixture({ queryError: new Error('secret SQL and provider URL https://private.example') });
    const response = await failed.handler(request());
    assert.equal(response.status, 503);
    const body = await response.text();
    assert.equal(JSON.parse(body).error.code, 'WORKFLOW_RUN_QUERY_UNAVAILABLE');
    assert.doesNotMatch(body, /secret SQL|private\.example/);
    assert.doesNotMatch(failed.logs.join(''), /secret SQL|private\.example/);
    assert.equal(response.headers.get('cache-control'), 'no-store');
});
