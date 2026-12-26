'use strict';

/**
 * 图生图（image.edit）的服务端契约门禁。
 *
 * 这些用例全部离线运行：不建任务、不连数据库、不调用 Provider。它们钉住的是
 * 「契约声明 ≠ 能力开放」这条边界——参数形状与引用角色已经就位，但 task type
 * 仍在白名单之外，所以经 HTTP 提交必须继续被 UNSUPPORTED_TASK_TYPE 拒绝。
 */

const test = require('node:test');
const assert = require('node:assert/strict');
const {
    SUPPORTED_TASK_TYPES,
    TaskApiError,
    validateCreateTaskRequest,
    validatePayload,
} = require('../lib/server/tasks/taskSubmission');
const {
    MAX_SOURCE_IMAGE_BYTES,
    TASK_TYPE_INPUT_ROLES,
    assertSourceImageBytes,
    assertTaskTypeInputs,
    inputAssetsFromPayload,
    lockInputAssets,
} = require('../lib/server/tasks/taskInputAssets');

const OWNER = '11111111-1111-4111-8111-111111111111';
const IMAGE_A = '33333333-3333-4333-8333-333333333333';
const VIDEO_B = '55555555-5555-4555-8555-555555555555';

const editPayload = Object.freeze({
    logicalModelId: 'test-image',
    prompt: '把杯子改成蓝色',
    aspectRatio: '1:1',
    qualityTier: '1k',
    size: '1024x1024',
    outputCount: 1,
    imageAssetId: IMAGE_A,
});

function rejectsValidation(payload, taskType = 'image.edit', code = 'INVALID_TASK_PAYLOAD') {
    assert.throws(
        () => validatePayload(payload, taskType),
        (error) => error instanceof TaskApiError && error.code === code && error.status >= 400,
    );
}

test('合法的图生图 payload 通过校验，且不修改调用方对象', () => {
    const input = { ...editPayload };
    const result = validatePayload(input, 'image.edit');
    assert.equal(result.imageAssetId, IMAGE_A);
    // 校验器返回原对象而不是副本；这里断言它没被就地改写，避免调用方指纹漂移。
    assert.deepEqual(input, editPayload);
});

test('图生图 payload 字段集合封闭：多一个键就拒绝', () => {
    // payload 会整体入库并参与幂等指纹，多收的字段既没计价依据也没上游映射。
    rejectsValidation({ ...editPayload, referenceImageUrl: 'https://example.test/a.png' });
    rejectsValidation({ ...editPayload, durationMs: 4000 });
    rejectsValidation({ ...editPayload, fps: 24 });
    rejectsValidation({ ...editPayload, quality: 'high' });
});

test('图生图必须且只能带一个私有 assetId', () => {
    const { imageAssetId, ...withoutAsset } = editPayload;
    void imageAssetId;
    rejectsValidation(withoutAsset);
    rejectsValidation({ ...editPayload, imageAssetId: 'not-a-uuid' });
    // 外部地址、data URL、storage key 都不能冒充资产引用。
    rejectsValidation({ ...editPayload, imageAssetId: 'https://example.test/a.png' });
    rejectsValidation({ ...editPayload, imageAssetId: 'data:image/png;base64,AAAA' });
    rejectsValidation({ ...editPayload, imageAssetId: 'users/x/assets/y' });
    // I2V/V2V 的素材字段不能串到图生图里。
    rejectsValidation({ ...editPayload, videoAssetId: VIDEO_B });
});

test('图生图沿用与文生图一致的输出参数规则', () => {
    rejectsValidation({ ...editPayload, prompt: '   ' });
    rejectsValidation({ ...editPayload, prompt: 'x'.repeat(20001) });
    rejectsValidation({ ...editPayload, aspectRatio: '5:7' });
    // size 必须与 aspectRatio 对应的固定值一致，不能各传各的。
    rejectsValidation({ ...editPayload, aspectRatio: '16:9', size: '1024x1024' });
    rejectsValidation({ ...editPayload, outputCount: 0 });
    rejectsValidation({ ...editPayload, outputCount: 2 }, 'image.edit', 'UNSUPPORTED_OUTPUT_COUNT');
});

test('能力闸门：image.edit 有契约但不在提交白名单，HTTP 路径仍拒绝', () => {
    // 这两件事必须分开断言。谁只加 TASK_TYPE_INPUT_ROLES 忘了计价与适配器，
    // 一旦把 image.edit 塞进白名单，这里会同时红掉。
    assert.equal(SUPPORTED_TASK_TYPES.includes('image.edit'), false);
    assert.deepEqual(TASK_TYPE_INPUT_ROLES['image.edit'], ['source_image']);
    assert.throws(
        () => validateCreateTaskRequest({ taskType: 'image.edit', payload: { ...editPayload } }),
        (error) => error.code === 'UNSUPPORTED_TASK_TYPE' && error.status === 400,
    );
});

test('引用从 payload 派生，不接受第二份数据源', () => {
    assert.deepEqual(inputAssetsFromPayload('image.edit', { ...editPayload }), [
        { role: 'source_image', assetId: IMAGE_A },
    ]);
    // 没有声明输入能力的类型不会有引用，即便 payload 里塞了素材字段
    // （那种 payload 本身也会被 validatePayload 拒掉，这里是双保险）。
    assert.deepEqual(inputAssetsFromPayload('image.generate', { imageAssetId: IMAGE_A }), []);
    assert.deepEqual(inputAssetsFromPayload('video.generate', { ...editPayload }), []);
});

test('image.edit 只接受 source_image 角色，source_video 必须被拒', () => {
    assert.deepEqual(assertTaskTypeInputs('image.edit', [{ role: 'source_image', assetId: IMAGE_A }]), [
        { role: 'source_image', assetId: IMAGE_A },
    ]);
    assert.throws(
        () => assertTaskTypeInputs('image.edit', [{ role: 'source_video', assetId: VIDEO_B }]),
        (error) => error.code === 'TASK_INPUT_ROLE_UNSUPPORTED' && error.status === 400,
    );
});

function scripted(rows) {
    const calls = [];
    return {
        calls,
        async query(text, values) {
            calls.push({ text, values });
            return { rowCount: rows.length, rows };
        },
    };
}

test('参考图超过 1.4 MB 在提交时就拒绝，不等上游 413', async () => {
    const oversized = scripted([{
        id: IMAGE_A, media_type: 'image', status: 'ready', deleted_at: null,
        size_bytes: MAX_SOURCE_IMAGE_BYTES + 1,
    }]);
    await assert.rejects(
        lockInputAssets(oversized, { ownerId: OWNER, inputAssets: [{ role: 'source_image', assetId: IMAGE_A }] }),
        (error) => error.code === 'INPUT_ASSET_TOO_LARGE' && error.status === 413,
    );

    // 恰好等于上限应当放行：边界值不能因为 > 和 >= 的差别把合法请求挡掉。
    const exact = scripted([{
        id: IMAGE_A, media_type: 'image', status: 'ready', deleted_at: null,
        size_bytes: MAX_SOURCE_IMAGE_BYTES,
    }]);
    const ordered = await lockInputAssets(exact, {
        ownerId: OWNER, inputAssets: [{ role: 'source_image', assetId: IMAGE_A }],
    });
    assert.equal(ordered.length, 1);
});

test('size_bytes 为 null 时不误拒，权威校验留给 Worker 读字节', async () => {
    const unknownSize = scripted([{
        id: IMAGE_A, media_type: 'image', status: 'ready', deleted_at: null, size_bytes: null,
    }]);
    const ordered = await lockInputAssets(unknownSize, {
        ownerId: OWNER, inputAssets: [{ role: 'source_image', assetId: IMAGE_A }],
    });
    assert.equal(ordered.length, 1);
});

test('Worker 侧按真实字节长度复核参考图', () => {
    assert.equal(assertSourceImageBytes(Buffer.alloc(1024)), 1024);
    assert.throws(
        () => assertSourceImageBytes(Buffer.alloc(0)),
        (error) => error.code === 'INPUT_ASSET_UNREADABLE' && error.status === 409,
    );
    assert.throws(
        () => assertSourceImageBytes(Buffer.alloc(MAX_SOURCE_IMAGE_BYTES + 1)),
        (error) => error.code === 'INPUT_ASSET_TOO_LARGE' && error.status === 413,
    );
    assert.throws(() => assertSourceImageBytes(new Uint8Array(8)), TypeError);
});
