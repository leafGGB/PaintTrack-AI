'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const { adaptAdminSettings, loadAdminSettings } = require('../lib/adminSettingsData');

const REQUEST_ID = 'req-settings-1';

function check(overrides = {}) {
    return {
        key: 'projection.models', kind: 'projection', label: '模型绑定只读投影',
        signature: 'public.admin_model_bindings_read(uuid[])', expected: 'granted',
        present: true, granted: true, matchesExpectation: true,
        ...overrides,
    };
}

function rolesPayload(overrides = {}) {
    return {
        objects: [
            { key: 'providerCalls', label: '上游调用明细表', kind: 'table', ident: 'public.provider_calls', present: true },
            { key: 'projectionCalls', label: '上游调用明细投影', kind: 'function', ident: 'public.admin_provider_calls_read(uuid,integer)', present: true },
        ],
        roles: [
            {
                name: 'pt_local_runtime_000000000000', family: 'runtime', familyLabel: 'Web 运行身份',
                grants: [
                    { key: 'providerCalls', label: '上游调用明细表', kind: 'table', privileges: ['SELECT'] },
                    { key: 'projectionCalls', label: '上游调用明细投影', kind: 'function', privileges: ['EXECUTE'] },
                ],
            },
        ],
        flags: [{ code: 'PUBLIC_GRANT', severity: 'danger', message: 'PUBLIC 持有权限' }],
        runtimeWrites: [],
        scope: { objectCount: 2, roleCount: 1, checkedBy: 'acl' },
        ...overrides,
    };
}

function envelope(overrides = {}) {
    const data = {
        session: { role: 'admin', authLevel: 'mfa', mfaVerifiedAt: '2026-12-01T01:00:00.000Z', stepUpVerifiedAt: null, stepUpEnforced: false },
        runtime: {
            roleName: 'pt_local_runtime_000000000000', databaseName: 'pt_local_auth_000000000000', serverVersion: '16.3',
            checks: [
                check(),
                check({ key: 'direct.providerCalls', kind: 'direct', label: '上游调用明细表直读', signature: undefined, object: 'public.provider_calls', expected: 'denied', granted: false, matchesExpectation: true }),
            ],
        },
        switches: [{ key: 'PAINTTRACK_CHARGED_SUBMISSION', label: '收费提交入口', hint: '开启后经报价与冻结链路', enabled: false }],
        configurations: [{ key: 'workerDatabase', label: 'Worker 数据库连接', configured: true }],
        roles: rolesPayload(),
        environment: { nodeEnv: 'development' },
        ...overrides.data,
    };
    const body = {
        ok: true, data, error: null,
        meta: {
            source: 'api', mock: false, writesAvailable: false, contractVersion: 'admin_settings_read_v1',
            timeZone: 'UTC', asOf: '2026-12-01T01:05:00.000Z',
            capabilities: { settingsRead: true, environmentValuesRead: false, settingsWrite: false },
            requestId: REQUEST_ID,
        },
        requestId: REQUEST_ID,
        ...overrides.body,
    };
    return body;
}

test('合法响应被收敛为只读 DTO，保留权限自检结果', () => {
    const adapted = adaptAdminSettings(envelope());
    assert.equal(adapted.source, 'api');
    assert.equal(adapted.mock, false);
    assert.equal(adapted.writesAvailable, false);
    assert.equal(adapted.nodeEnv, 'development');
    assert.equal(adapted.runtime.checks.length, 2);
    assert.equal(adapted.runtime.checks[0].object, 'public.admin_model_bindings_read(uuid[])');
    assert.equal(adapted.runtime.checks[1].object, 'public.provider_calls');
    assert.equal(adapted.session.stepUpEnforced, false);
});

test('能力位被放宽（声称可读环境变量取值或可写）时整包拒绝', () => {
    for (const capabilities of [
        { settingsRead: true, environmentValuesRead: true, settingsWrite: false },
        { settingsRead: true, environmentValuesRead: false, settingsWrite: true },
        { settingsRead: false, environmentValuesRead: false, settingsWrite: false },
    ]) {
        const body = envelope();
        body.meta.capabilities = capabilities;
        assert.throws(() => adaptAdminSettings(body), /响应结构无效/);
    }
});

test('契约版本、requestId 不一致与 stepUpEnforced 被改成 true 均拒绝', () => {
    const wrongContract = envelope();
    wrongContract.meta.contractVersion = 'admin_settings_read_v2';
    assert.throws(() => adaptAdminSettings(wrongContract), /响应结构无效/);

    const mismatch = envelope();
    mismatch.requestId = 'req-other';
    assert.throws(() => adaptAdminSettings(mismatch), /响应结构无效/);

    const stepUp = envelope();
    stepUp.data.session.stepUpEnforced = true;
    assert.throws(() => adaptAdminSettings(stepUp), /响应结构无效/);
});

test('自检项结构不合法或 key 重复时拒绝', () => {
    const duplicate = envelope();
    duplicate.data.runtime.checks = [check(), check()];
    assert.throws(() => adaptAdminSettings(duplicate), /响应结构无效/);

    const badKind = envelope();
    badKind.data.runtime.checks = [check({ kind: 'guess' })];
    assert.throws(() => adaptAdminSettings(badKind), /响应结构无效/);

    const noObject = envelope();
    noObject.data.runtime.checks = [check({ signature: '' })];
    assert.throws(() => adaptAdminSettings(noObject), /响应结构无效/);
});

test('偏离预期但结构合法时必须通过校验——漂移要展示，不是报错', () => {
    const drifted = envelope();
    drifted.data.runtime.checks = [check({ key: 'direct.providerCalls', kind: 'direct', label: '上游调用明细表直读', signature: undefined, object: 'public.provider_calls', expected: 'denied', granted: true, matchesExpectation: false })];
    const adapted = adaptAdminSettings(drifted);
    assert.equal(adapted.runtime.checks[0].granted, true);
    assert.equal(adapted.runtime.checks[0].matchesExpectation, false);
});

test('开关只接受布尔，非布尔值视为结构无效', () => {
    const body = envelope();
    body.data.switches = [{ key: 'PAINTTRACK_CHARGED_SUBMISSION', label: '收费提交入口', hint: 'x', enabled: '1' }];
    assert.throws(() => adaptAdminSettings(body), /响应结构无效/);
});

test('非 2xx 时抛错且不解析响应体', async () => {
    await assert.rejects(() => loadAdminSettings({
        fetcher: async () => ({ ok: false, status: 503, json: async () => { throw new Error('不应解析'); } }),
    }), /HTTP 503/);
});

test('角色权限矩阵只收敛形状：越权与缺失必须放行，让页面如实展示', () => {
    const adapted = adaptAdminSettings(envelope());
    assert.equal(adapted.roles.objects.length, 2);
    assert.equal(adapted.roles.roles[0].family, 'runtime');
    assert.deepEqual(adapted.roles.roles[0].grants[0].privileges, ['SELECT']);
    assert.equal(adapted.roles.flags[0].code, 'PUBLIC_GRANT');
    // 红灯不阻断响应：这正是页面的价值。
    assert.equal(adapted.roles.flags[0].severity, 'danger');
});

test('矩阵结构不合法（缺 scope、权限为空、引用未登记对象、角色重名）一律拒绝', () => {
    const cases = [
        rolesPayload({ scope: { objectCount: 2, roleCount: 1, checkedBy: 'guess' } }),
        rolesPayload({ roles: [{ ...rolesPayload().roles[0], grants: [] }] }),
        rolesPayload({ roles: [{ ...rolesPayload().roles[0], grants: [{ key: 'ghost', label: 'x', kind: 'table', privileges: ['SELECT'] }] }] }),
        rolesPayload({ roles: [rolesPayload().roles[0], rolesPayload().roles[0]] }),
        rolesPayload({ roles: [{ ...rolesPayload().roles[0], family: 'superuser' }] }),
        rolesPayload({ flags: [{ code: 'lower_code', severity: 'danger', message: 'x' }] }),
        rolesPayload({ objects: [{ key: 'x', label: 'x', kind: 'table', ident: 'other.table', present: true }] }),
    ];
    for (const roles of cases) {
        const body = envelope();
        body.data.roles = roles;
        assert.throws(() => adaptAdminSettings(body), /响应结构无效/);
    }
});

test('旧服务端（响应里没有 roles）整包拒绝，避免页面静默少一块', () => {
    const body = envelope();
    delete body.data.roles;
    assert.throws(() => adaptAdminSettings(body), /响应结构无效/);
});
