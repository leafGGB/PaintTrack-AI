const test = require('node:test');
const assert = require('node:assert/strict');
const {
    TaskApiError,
    parseIdempotencyKey,
    requestFingerprint,
    validateCreateTaskRequest,
    validatePayload,
} = require('../lib/server/tasks/taskSubmission');
const { createTaskSubmissionService } = require('../lib/server/tasks/taskService');

const imagePayload = { logicalModelId: 'test-image', prompt: 'a cat', aspectRatio: '1:1', qualityTier: '1k', size: '1024x1024', outputCount: 1 };

function scriptedPool(results) {
    const calls = [];
    return {
        calls,
        async connect() {
            return {
                async query(text, values) {
                    calls.push({ text, values });
                    if (/^(BEGIN|COMMIT|ROLLBACK)$/.test(text)) return { rowCount: 0, rows: [] };
                    const next = results.shift();
                    if (next instanceof Error) throw next;
                    return next || { rowCount: 0, rows: [] };
                },
                release() {},
            };
        },
    };
}

const baseTask = {
    id: '00000000-0000-4000-8000-000000000001',
    owner_id: '00000000-0000-4000-8000-000000000002',
    idempotency_key: 'request-key-0001',
    request_fingerprint: 'a'.repeat(64),
    task_type: 'image.generate',
    status: 'queued',
    created_at: new Date('2026-11-09T02:00:00Z'),
    updated_at: new Date('2026-11-09T02:00:00Z'),
};

test('idempotency keys are required and restricted to a canonical character set', () => {
    assert.equal(parseIdempotencyKey('request-key-0001'), 'request-key-0001');
    for (const value of [null, undefined, '', 'short', 'has space', 'x'.repeat(129), '中文键值']) {
        assert.throws(() => parseIdempotencyKey(value), (error) => error instanceof TaskApiError && error.status === 400);
    }
});

test('task request rejects unknown fields, unsupported types and unsafe payloads', () => {
    const valid = validateCreateTaskRequest({
        taskType: 'image.generate', payload: { ...imagePayload, width: 512 },
    });
    assert.equal(valid.taskType, 'image.generate');

    const rejected = [
        [{ taskType: 'image.generate', payload: { prompt: 'x' }, extra: true }, 'INVALID_TASK_REQUEST'],
        [{ taskType: 'image.generate', payload: { prompt: 'x' }, ownerId: '00000000-0000-4000-8000-000000000002' }, 'INVALID_TASK_REQUEST'],
        [{ taskType: 'image.generate' }, 'INVALID_TASK_REQUEST'],
        [{ taskType: 'image.unknown', payload: { prompt: 'x' } }, 'UNSUPPORTED_TASK_TYPE'],
        [{ taskType: 'video.generate_from_image', payload: { logicalModelId: 'test-video', prompt: 'x', imageAssetId: '11111111-1111-4111-8111-111111111111', durationMs: 1000 } }, 'UNSUPPORTED_TASK_TYPE'],
        [{ taskType: 'video.edit', payload: { logicalModelId: 'test-video', prompt: 'x', videoAssetId: '22222222-2222-4222-8222-222222222222', durationMs: 1000 } }, 'UNSUPPORTED_TASK_TYPE'],
        [{ taskType: 'image.generate', payload: {} }, 'INVALID_TASK_PAYLOAD'],
        [{ taskType: 'image.generate', payload: [] }, 'INVALID_TASK_PAYLOAD'],
        [{ taskType: 'image.generate', payload: { prompt: 'x'.repeat(5000) } }, 'INVALID_TASK_PAYLOAD'],
        [{ taskType: 'image.generate', payload: { ...imagePayload, _workflow: { ownerId: 'spoofed' } } }, 'INVALID_TASK_PAYLOAD'],
        [{ taskType: 'image.generate', payload: { ...imagePayload, metadata: { _workflow: { ownerId: 'spoofed' } } } }, 'INVALID_TASK_PAYLOAD'],
        [JSON.parse('{"taskType":"image.generate","payload":{"__proto__":{"admin":true}}}'), 'INVALID_TASK_PAYLOAD'],
    ];
    for (const [body, code] of rejected) {
        assert.throws(() => validateCreateTaskRequest(body), (error) => error instanceof TaskApiError && error.code === code);
    }
});

test('task request enforces depth and total payload size limits', () => {
    let deep = { value: 1 };
    for (let index = 0; index < 10; index += 1) deep = { nested: deep };
    assert.throws(() => validateCreateTaskRequest({ taskType: 'image.generate', payload: deep }),
        (error) => error.code === 'INVALID_TASK_PAYLOAD');

    const large = { logicalModelId: 'test-video', prompt: 'x'.repeat(2000), durationMs: 1000, fps: 1 };
    for (let index = 0; index < 20; index += 1) large[`part${index}`] = 'y'.repeat(2000);
    assert.throws(() => validateCreateTaskRequest({ taskType: 'video.generate', payload: large }),
        (error) => error.code === 'TASK_PAYLOAD_TOO_LARGE' && error.status === 413);
});

test('request fingerprint is stable across object key order and sensitive to payload changes', () => {
    const first = requestFingerprint({ taskType: 'image.generate', payload: { ...imagePayload, a: 1, b: { c: 2, d: 3 } } });
    const reordered = requestFingerprint({ taskType: 'image.generate', payload: { b: { d: 3, c: 2 }, a: 1, ...imagePayload } });
    const changed = requestFingerprint({ taskType: 'image.generate', payload: { ...imagePayload, a: 1, b: { c: 2, d: 4 } } });
    assert.match(first, /^[0-9a-f]{64}$/);
    assert.equal(first, reordered);
    assert.notEqual(first, changed);
});

test('service creates a task owned by the authenticated user', async () => {
    const pool = scriptedPool([{ rowCount: 1, rows: [baseTask] }]);
    const service = createTaskSubmissionService({ pool });
    const result = await service.submit({
        ownerId: baseTask.owner_id,
        idempotencyKey: baseTask.idempotency_key,
        taskType: 'image.generate',
        payload: { ...imagePayload },
    });
    assert.equal(result.replayed, false);
    assert.deepEqual(result.task, {
        id: baseTask.id,
        taskType: 'image.generate',
        status: 'queued',
        createdAt: baseTask.created_at,
        updatedAt: baseTask.updated_at,
        completedAt: null,
        cancelRequestedAt: null,
        result: null,
        errorCode: null,
    });
    assert.equal('owner_id' in result.task, false);
    assert.equal('request_fingerprint' in result.task, false);
    const insert = pool.calls.find((call) => /INSERT INTO generation_tasks/.test(call.text));
    assert.equal(insert.values[0], baseTask.owner_id);
    assert.equal(insert.values[1], baseTask.idempotency_key);
    assert.match(insert.text, /ON CONFLICT \(owner_id, idempotency_key\) DO NOTHING/);
});

test('same key with the same request replays the existing task', async () => {
    const pool = scriptedPool([
        { rowCount: 0, rows: [] },
        {
            rowCount: 1,
            rows: [{
                ...baseTask,
                request_fingerprint: requestFingerprint({
                    taskType: 'image.generate', payload: { ...imagePayload },
                }),
            }],
        },
    ]);
    const service = createTaskSubmissionService({ pool });
    const result = await service.submit({
        ownerId: baseTask.owner_id,
        idempotencyKey: baseTask.idempotency_key,
        taskType: 'image.generate',
        payload: { ...imagePayload },
    });
    assert.equal(result.replayed, true);
    assert.equal(result.task.id, baseTask.id);
});

test('same key with a different request is rejected instead of returning the old task', async () => {
    const pool = scriptedPool([
        { rowCount: 0, rows: [] },
        { rowCount: 1, rows: [{ ...baseTask, request_fingerprint: 'b'.repeat(64) }] },
    ]);
    const service = createTaskSubmissionService({ pool });
    await assert.rejects(service.submit({
        ownerId: baseTask.owner_id,
        idempotencyKey: baseTask.idempotency_key,
        taskType: 'image.generate',
        payload: { ...imagePayload, prompt: 'a different cat' },
    }), (error) => error instanceof TaskApiError && error.code === 'IDEMPOTENCY_KEY_REUSED' && error.status === 409);
});

test('新提交必须显式提供模型和正安全整数计价参数，图片仅支持单张', () => {
    const videoPayload = { logicalModelId: 'test-video', prompt: 'synthetic', durationMs: 1000, fps: 1 };
    const invalidIntegers = [undefined, null, 0, -1, 1.5, '1', true, NaN, Infinity, Number.MAX_SAFE_INTEGER + 1];
    for (const [taskType, payload, keys] of [
        ['image.generate', imagePayload, ['outputCount']],
        ['video.generate', videoPayload, ['durationMs']],
    ]) {
        assert.deepEqual(validateCreateTaskRequest({ taskType, payload }).payload, payload);
        const { logicalModelId, ...withoutModel } = payload;
        assert.throws(() => validateCreateTaskRequest({ taskType, payload: withoutModel }), { code: 'LOGICAL_MODEL_REQUIRED' });
        for (const key of keys) {
            const missing = { ...payload };
            delete missing[key];
            assert.throws(() => validateCreateTaskRequest({ taskType, payload: missing }), { code: 'INVALID_TASK_PAYLOAD' });
            for (const value of invalidIntegers) {
                assert.throws(() => validateCreateTaskRequest({ taskType, payload: { ...payload, [key]: value } }), { code: 'INVALID_TASK_PAYLOAD' });
            }
        }
    }
    // fps 不是上游字段：不带可以提交；显式带了非法值仍然拒绝，不静默忽略。
    const videoWithoutFps = { ...videoPayload };
    delete videoWithoutFps.fps;
    assert.deepEqual(validateCreateTaskRequest({ taskType: 'video.generate', payload: videoWithoutFps }).payload, videoWithoutFps);
    for (const value of invalidIntegers) {
        assert.throws(() => validateCreateTaskRequest({ taskType: 'video.generate', payload: { ...videoPayload, fps: value } }),
            { code: 'INVALID_TASK_PAYLOAD' });
    }
    for (const outputCount of [2, Number.MAX_SAFE_INTEGER]) {
        assert.throws(() => validateCreateTaskRequest({ taskType: 'image.generate', payload: { ...imagePayload, outputCount } }),
            { code: 'UNSUPPORTED_OUTPUT_COUNT', status: 409 });
    }
    assert.equal(validateCreateTaskRequest({ taskType: 'video.generate', payload: { ...videoPayload, durationMs: Number.MAX_SAFE_INTEGER, fps: Number.MAX_SAFE_INTEGER } }).payload.durationMs, Number.MAX_SAFE_INTEGER);
});

test('视频指纹覆盖精确毫秒与帧率，键顺序不影响指纹', () => {
    const payload = { logicalModelId: 'test-video', prompt: 'synthetic', durationMs: 1000, fps: 1 };
    const fingerprint = requestFingerprint({ taskType: 'video.generate', payload });
    assert.equal(fingerprint, requestFingerprint({ taskType: 'video.generate', payload: { fps: 1, durationMs: 1000, prompt: 'synthetic', logicalModelId: 'test-video' } }));
    for (const change of [{ durationMs: 1001 }, { fps: 2 }, { logicalModelId: 'other-video' }]) {
        assert.notEqual(fingerprint, requestFingerprint({ taskType: 'video.generate', payload: { ...payload, ...change } }));
    }
});

test('提交服务拒绝非法参数和无可信路由的视频，且不连接数据库', async () => {
    let connects = 0;
    const service = createTaskSubmissionService({ pool: { async connect() { connects++; assert.fail('不得访问数据库'); } } });
    for (const payload of [{ prompt: 'legacy mock' }, { ...imagePayload, outputCount: 0 }, { ...imagePayload, outputCount: 2 }]) {
        await assert.rejects(service.submit({ ownerId: baseTask.owner_id, idempotencyKey: baseTask.idempotency_key, taskType: 'image.generate', payload }), TaskApiError);
    }
    await assert.rejects(service.submit({ ownerId: baseTask.owner_id, idempotencyKey: baseTask.idempotency_key,
        taskType: 'video.generate', payload: { logicalModelId: 'test-video', prompt: 'synthetic', durationMs: 1000, fps: 1 } }),
    { code: 'MODEL_PARAMETERS_UNSUPPORTED', status: 409 });
    assert.equal(connects, 0);
});

test('service refuses to run without a PostgreSQL pool', () => {
    assert.throws(() => createTaskSubmissionService({}), /pool is required/);
    assert.throws(() => createTaskSubmissionService({ pool: { query() {} } }), /pool is required/);
});

const rejects400 = (payload) => assert.throws(
    () => validatePayload(payload, 'image.generate'),
    (error) => error instanceof TaskApiError && error.status === 400,
);

test('尺寸模式三选一：preset 必须自洽，auto 固定，custom 只校验边界', () => {
    // preset：size 必须是「比例 × 清晰度档」算出来的那个值，不能各传各的。
    assert.equal(validatePayload({ ...imagePayload, aspectRatio: '16:9', qualityTier: '2k', size: '2048x1152' }, 'image.generate').size, '2048x1152');
    rejects400({ ...imagePayload, aspectRatio: '16:9', qualityTier: '2k', size: '2048x2048' });
    rejects400({ ...imagePayload, aspectRatio: '16:9', qualityTier: '1k', size: '2048x1152' });

    // auto：尺寸交给上游，size 只能是固定值，改大改小都拒绝。
    assert.equal(validatePayload({ ...imagePayload, aspectRatio: 'auto', size: '1024x1024' }, 'image.generate').aspectRatio, 'auto');
    rejects400({ ...imagePayload, aspectRatio: 'auto', size: '2048x2048' });

    // custom：任意合法宽高，包括跨比例的组合（如上游 4:3 + 1K 的 1152×864）。
    for (const size of ['1152x864', '1000x1000', '4096x2304']) {
        assert.equal(validatePayload({ ...imagePayload, aspectRatio: 'custom', size }, 'image.generate').size, size);
    }
    for (const size of ['255x1024', '1024x255', '4097x1024', '1024', 'auto', '1024X1024']) {
        rejects400({ ...imagePayload, aspectRatio: 'custom', size });
    }
});

test('qualityTier 必填且只接受已知档位', () => {
    // 缺档位不能默默按 1K 处理：档位进幂等指纹，也决定计价。
    const { qualityTier, ...withoutTier } = imagePayload;
    void qualityTier;
    rejects400(withoutTier);
    for (const bad of ['5k', '1K', '', null, 1]) rejects400({ ...imagePayload, qualityTier: bad });
});

test('尺寸进入幂等指纹：同一键换尺寸或档位必须是另一个请求', () => {
    const base = requestFingerprint({ taskType: 'image.generate', payload: imagePayload });
    const variants = [
        { ...imagePayload, size: '2048x2048', qualityTier: '2k' },
        { ...imagePayload, aspectRatio: '16:9', size: '1024x576' },
        { ...imagePayload, aspectRatio: 'custom', size: '1152x864' },
    ];
    for (const payload of variants) {
        assert.notEqual(base, requestFingerprint({ taskType: 'image.generate', payload }));
    }
});

// 图生图是「按宿主开放」的能力，不是「全局开放」的能力：默认白名单必须保持不变，
// 否则生产免费提交路径也会建出 image.edit 任务——它们永远不会被带可信路由的 Worker 领取，
// 用户看到的是排着队、没有进度、额度也没扣的僵尸任务。
test('image.edit 默认被拒，只有宿主显式注入才接受', () => {
    const { allowedTaskTypesFrom } = require('../lib/server/tasks/taskSubmission');
    const editBody = {
        taskType: 'image.edit',
        payload: { ...imagePayload, imageAssetId: '3f2b1c9e-8a41-4d7e-9b52-6c0d8e1f2a34' },
    };

    assert.throws(() => validateCreateTaskRequest(editBody), { code: 'UNSUPPORTED_TASK_TYPE' });
    assert.deepEqual([...allowedTaskTypesFrom()], ['image.generate', 'video.generate']);
    assert.deepEqual([...allowedTaskTypesFrom([])], ['image.generate', 'video.generate']);

    const allowed = allowedTaskTypesFrom(['image.edit']);
    assert.deepEqual([...allowed].sort(), ['image.edit', 'image.generate', 'video.generate']);
    assert.equal(validateCreateTaskRequest(editBody, { allowedTaskTypes: allowed }).taskType, 'image.edit');

    // 重复与空白不该改变语义：调用方多写一项不等于多开一个能力。
    assert.deepEqual([...allowedTaskTypesFrom(['image.edit', 'image.edit', ' image.edit '])].sort(),
        ['image.edit', 'image.generate', 'video.generate']);
    for (const invalid of ['image.edit', {}, 1, null]) {
        if (invalid === null) continue;
        assert.throws(() => allowedTaskTypesFrom(invalid), TypeError);
    }
    assert.throws(() => allowedTaskTypesFrom(['']), TypeError);
});
