'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const { PgDialect } = require('drizzle-orm/pg-core');
const { AdminModelToggleError, createAdminModelToggle, parseToggleBody } = require('../lib/server/adminModelToggle');

const modelPk = '11111111-1111-4111-8111-111111111111';
const actorId = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa';
const key = 'abcdefghijklmnopqrstuv';
const dialect = new PgDialect();

test('DTO 规范化理由并拒绝未知字段、无效版本和幂等键', () => {
    assert.deepEqual(parseToggleBody({ modelPk: modelPk.toUpperCase(), enabled: false, expectedVersion: 3, reason: '  维护  ' }), {
        modelPk, enabled: false, expectedVersion: 3, reason: '维护',
    });
    for (const body of [null, [], { modelPk, enabled: false, expectedVersion: 0, reason: 'x' },
        { modelPk, enabled: false, expectedVersion: 1, reason: ' ' }, { modelPk, enabled: false, expectedVersion: 1, reason: 'x', extra: true }]) {
        assert.throws(() => parseToggleBody(body), AdminModelToggleError);
    }
});

test('preview 走固定投影函数，只读返回目录版本与路由可用性', async () => {
    const statements = [];
    const database = { async execute(statement) {
        statements.push(dialect.sqlToQuery(statement));
        return { rows: [{ result: { modelPk, logicalModelId: 'image-model', displayName: 'Image', mediaType: 'image',
            enabled: true, catalogVersion: 4, availabilityVersion: 7, routeAvailable: true } }] };
    } };
    const result = await createAdminModelToggle({ database }).preview(modelPk);
    assert.equal(result.catalogVersion, 4);
    assert.equal(result.availabilityVersion, 7);
    assert.equal(result.nextEnabled, false);
    assert.equal(result.canEnable, true);
    assert.equal(result.existingTaskSnapshotsChanged, false);
    // Web 角色不再直接读 provider/绑定表，只 EXECUTE 固定投影函数。
    assert.match(statements[0].sql, /public\.admin_model_toggle_preview\(/);
    assert.doesNotMatch(statements[0].sql, /model_provider_bindings|provider_models|provider_instances/);
    assert.doesNotMatch(statements[0].sql, /UPDATE|INSERT|DELETE/i);
});

test('preview 拒绝形状异常的投影结果，不把可疑数据当可提交依据', async () => {
    for (const result of [{ modelPk, logicalModelId: '', displayName: 'x', enabled: false, catalogVersion: 1, availabilityVersion: 1, routeAvailable: false },
        { modelPk, logicalModelId: 'a', displayName: 'x', enabled: false, catalogVersion: 1, availabilityVersion: 0, routeAvailable: false },
        { modelPk, logicalModelId: 'a', displayName: '   ', enabled: false, catalogVersion: 1, routeAvailable: false },
        { modelPk, logicalModelId: 'a', displayName: 'x', enabled: 'false', catalogVersion: 1, routeAvailable: false },
        { modelPk, logicalModelId: 'a', displayName: 'x', enabled: false, catalogVersion: 0, routeAvailable: false },
        { modelPk, logicalModelId: 'a', displayName: 'x', enabled: false, catalogVersion: 1, routeAvailable: 'yes' }]) {
        const service = createAdminModelToggle({ database: { async execute() { return { rows: [{ result }] }; } } });
        await assert.rejects(service.preview(modelPk), error => error.code === 'ADMIN_MODEL_TOGGLE_UNAVAILABLE' && error.status === 503);
    }
});

test('提交固定命令函数并对规范请求计算指纹', async () => {
    let call;
    const database = { async execute(statement) {
        call = dialect.sqlToQuery(statement);
        return { rows: [{ result: { modelId: modelPk, enabled: false, catalogVersion: 4, availabilityVersion: 5, auditEventId: modelPk, requestId: 'req-1' } }] };
    } };
    const result = await createAdminModelToggle({ database }).execute({ actorId, requestId: 'req-1', idempotencyKey: key,
        body: { modelPk, enabled: false, expectedVersion: 7, reason: 'maintenance' } });
    assert.match(call.sql, /public\.admin_model_toggle\(/);
    assert.equal(call.params[0], actorId);
    assert.equal(call.params[1], modelPk);
    assert.match(call.params[6], /^[0-9a-f]{64}$/);
    assert.equal(result.replayed, false);
});

test('数据库冲突按安全 HTTP 错误映射且未知故障 fail closed', async () => {
    for (const [error, code, status] of [
        [Object.assign(new Error('ADMIN_MODEL_VERSION_CONFLICT'), { code: '40001' }), 'ADMIN_MODEL_VERSION_CONFLICT', 409],
        [Object.assign(new Error('ADMIN_MODEL_PRIMARY_ROUTE_UNAVAILABLE'), { code: '23514' }), 'ADMIN_MODEL_PRIMARY_ROUTE_REQUIRED', 409],
        [Object.assign(new Error('secret'), { code: '42501' }), 'ADMIN_MODEL_TOGGLE_UNAVAILABLE', 503],
    ]) {
        const service = createAdminModelToggle({ database: { async execute() { throw error; } } });
        await assert.rejects(service.execute({ actorId, requestId: 'req-1', idempotencyKey: key,
            body: { modelPk, enabled: true, expectedVersion: 4, reason: 'maintenance' } }), err => err.code === code && err.status === status);
    }
});

// 回归守护：drizzle 的 db.execute 把驱动异常包成 DrizzleQueryError，业务 SQLSTATE 只在 cause 链上。
// 不做链式解析时，所有冲突都会被压成 503，用户在界面上只能看到"启停未能完成"。
test('沿 drizzle cause 链解析业务错误，不把冲突降级成通用 503', async () => {
    const { DrizzleQueryError } = require('drizzle-orm/errors');
    const wrapped = (message, code) => new DrizzleQueryError(
        'SELECT public.admin_model_toggle($1::uuid, $2::uuid)', ['a'], Object.assign(new Error(message), { code }));
    const cases = [
        [wrapped('ADMIN_MODEL_NOT_FOUND', 'P0002'), 'ADMIN_MODEL_NOT_FOUND', 404],
        [wrapped('ADMIN_MODEL_VERSION_CONFLICT', '40001'), 'ADMIN_MODEL_VERSION_CONFLICT', 409],
        [wrapped('ADMIN_MODEL_TOGGLE_IDEMPOTENCY_CONFLICT', '23505'), 'IDEMPOTENCY_KEY_REUSED', 409],
        [wrapped('ADMIN_MODEL_TOGGLE_NO_CHANGE', '22023'), 'ADMIN_MODEL_STATE_UNCHANGED', 409],
        [wrapped('ADMIN_MODEL_PRIMARY_ROUTE_UNAVAILABLE', '23514'), 'ADMIN_MODEL_PRIMARY_ROUTE_REQUIRED', 409],
        [wrapped('ADMIN_MODEL_TOGGLE_INVALID', '22023'), 'INVALID_ADMIN_MODEL_TOGGLE', 400],
        [wrapped('permission denied for table model_provider_bindings', '42501'), 'ADMIN_MODEL_TOGGLE_UNAVAILABLE', 503],
    ];
    for (const [error, code, status] of cases) {
        const service = createAdminModelToggle({ database: { async execute() { throw error; } } });
        await assert.rejects(service.execute({ actorId, requestId: 'req-1', idempotencyKey: key,
            body: { modelPk, enabled: true, expectedVersion: 4, reason: 'maintenance' } }), err => err.code === code && err.status === status);
    }
    // 预览同样不得把包装后的 42501 当成可提交依据。
    const preview = createAdminModelToggle({ database: { async execute() {
        throw wrapped('permission denied for table model_provider_bindings', '42501');
    } } });
    await assert.rejects(preview.preview(modelPk), error => error.code === 'ADMIN_MODEL_TOGGLE_UNAVAILABLE' && error.status === 503);
    const missing = createAdminModelToggle({ database: { async execute() { throw wrapped('ADMIN_MODEL_NOT_FOUND', 'P0002'); } } });
    await assert.rejects(missing.preview(modelPk), error => error.code === 'ADMIN_MODEL_NOT_FOUND' && error.status === 404);
});
