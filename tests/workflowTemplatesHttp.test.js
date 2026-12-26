const test = require('node:test');
const assert = require('node:assert/strict');
const { randomBytes, randomUUID } = require('node:crypto');
const { readFileSync } = require('node:fs');
const { join } = require('node:path');
const { createWorkflowTemplatesHandler } = require('../lib/server/workflowTemplatesHttp');
const { createBuiltinImageBasicV1 } = require('../lib/server/tasks/workflowTemplateV1');

const template = createBuiltinImageBasicV1();
const row = {
    template_id: template.templateId, template_version: template.templateVersion, contract_version: template.contractVersion,
    display_name: '已发布的图片模板', public_schema: template.publicSchema, definition_hash: template.definitionHash,
    catalog_policy_version: template.catalogPolicyVersion, pricing_policy_version: template.pricingPolicyVersion,
    published_at: new Date(), definition: { secret: 'private-test-field' }, route_snapshot: 'private-test-field',
};

function fixture({ rows = [row], role = 'user', authLevel = 'password', fail = false } = {}) {
    const queries = [], logs = [];
    const environment = { APP_BASE_URL: 'https://studio.example' };
    const token = randomBytes(32).toString('base64url');
    const user = { id: randomUUID(), role, auth_level: authLevel, email: 'user@example.test', created_at: new Date(),
        email_verified_at: new Date(), mfa_verified_at: authLevel === 'mfa' ? new Date() : null, step_up_verified_at: null };
    const database = {
        execute: async () => ({ rows: [user] }),
        $client: { async query(sql) {
            queries.push(sql);
            if (fail) throw new Error('private-test-field');
            return { rows };
        } },
    };
    const log = line => logs.push(line);
    const handler = createWorkflowTemplatesHandler({ database, environment, sink: { info: log, warn: log, error: log } });
    const request = ({ method = 'GET', query = '', headers = {} } = {}) => handler(new Request(
        `${environment.APP_BASE_URL}/api/workflows/templates${query}`,
        { method, headers: { cookie: `painttrack_session=${token}`, ...headers } },
    ));
    return { request, queries, logs };
}

test('工作流列表正式入口仅导出动态 Node GET，实际 handler 只查已发布投影并按字段输出', async () => {
    const source = readFileSync(join(__dirname, '../app/api/workflows/templates/route.js'), 'utf8');
    assert.match(source, /GET = createWorkflowTemplatesHandler\(\)/);
    assert.match(source, /dynamic = 'force-dynamic'/);
    assert.doesNotMatch(source, /\b(POST|DELETE|PUT|PATCH)\b/);
    const { request, queries, logs } = fixture();
    const response = await request();
    assert.equal(response.status, 200);
    assert.equal(response.headers.get('cache-control'), 'private, no-store');
    assert.equal(response.headers.get('vary'), 'Cookie');
    assert.deepEqual(queries, ['SELECT * FROM public.workflow_templates_public_read()']);
    assert.deepEqual(await response.json(), { templates: [{ templateId: row.template_id, templateVersion: 1,
        displayName: row.display_name, publicSchema: row.public_schema }] });
    assert.match(logs.join(''), /workflow.templates.read/);
    assert.doesNotMatch(logs.join(''), /private-test-field|painttrack_session|已发布的图片模板/);
});

test('模板：未登录、跨源、写请求、查询注入和未通过 MFA 的管理员均不能查询投影', async () => {
    const { request, queries } = fixture();
    for (const [options, expected] of [[{ headers: { cookie: '' } }, 401], [{ headers: { origin: 'https://other.example' } }, 403],
        [{ method: 'POST' }, 405], [{ query: '?ownerId=any' }, 400]]) {
        const response = await request(options);
        assert.equal(response.status, expected);
        assert.match(response.headers.get('cache-control'), /no-store/);
    }
    assert.equal(queries.length, 0);
    const denied = fixture({ role: 'admin' });
    assert.equal((await denied.request()).status, 403);
    assert.equal(denied.queries.length, 0);
    assert.equal((await fixture({ role: 'admin', authLevel: 'mfa' }).request()).status, 200);
});

test('模板：没有已发布 V1 时返回空列表，不用静态模板兜底或误展示未来版本', async () => {
    for (const rows of [[], [{ ...row, template_version: 2 }]]) {
        const response = await fixture({ rows }).request();
        assert.equal(response.status, 200);
        assert.deepEqual(await response.json(), { templates: [] });
    }
});

test('模板：投影错误、未知 schema 字段、版本漂移或数据库异常均为脱敏 503，不伪装成空目录', async () => {
    for (const options of [{ fail: true }, { rows: [row, row] }, { rows: [{ ...row, display_name: ' ' }] },
        { rows: [{ ...row, definition_hash: '0'.repeat(64) }] }, { rows: [{ ...row, catalog_policy_version: 2 }] },
        { rows: [{ ...row, public_schema: { ...row.public_schema, extra: 'private-test-field' } }] }]) {
        const { request, logs } = fixture(options);
        const response = await request();
        assert.equal(response.status, 503);
        const body = await response.json();
        assert.equal(body.error.code, 'WORKFLOW_TEMPLATES_UNAVAILABLE');
        assert.equal(body.error.requestId, response.headers.get('x-request-id'));
        assert.doesNotMatch(JSON.stringify({ logs, body }), /private-test-field|definition_hash|painttrack_session/);
    }
});
