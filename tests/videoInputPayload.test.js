const test = require('node:test');
const assert = require('node:assert/strict');
const {
    SUPPORTED_TASK_TYPES,
    TaskApiError,
    VIDEO_INPUT_OPERATIONS,
    validateCreateTaskRequest,
    validatePayload,
} = require('../lib/server/tasks/taskSubmission');
const { INPUT_ROLE_MEDIA_TYPE } = require('../lib/server/tasks/taskInputAssets');
const { assertGenerationParameters } = require('../lib/server/tasks/modelRouteResolver');

const IMAGE_ASSET = '11111111-1111-4111-8111-111111111111';
const VIDEO_ASSET = '22222222-2222-4222-8222-222222222222';

const i2v = { logicalModelId: 'test-video', prompt: '镜头缓慢推进', durationMs: 4000, imageAssetId: IMAGE_ASSET };
const v2v = { logicalModelId: 'test-video', prompt: '把色调改成黄昏', durationMs: 4000, videoAssetId: VIDEO_ASSET };

const rejects = (payload, taskType) => assert.throws(
    () => validatePayload(payload, taskType),
    (error) => error instanceof TaskApiError && error.code === 'INVALID_TASK_PAYLOAD' && error.status === 400,
);

test('I2V/V2V 合法 payload 通过校验', () => {
    assert.deepEqual(validatePayload({ ...i2v }, 'video.generate_from_image'), i2v);
    assert.deepEqual(validatePayload({ ...v2v }, 'video.edit'), v2v);
});

test('I2V/V2V 字段集合封闭：多一个键就拒绝', () => {
    // 这些字段都是「先收下、以后可能用得上」的典型代表，收下去就变成没有计价与
    // Provider 映射的黑盒数据，因此必须在契约层挡住。
    for (const extra of [
        { url: 'https://example.com/a.png' },
        { storageKey: 'assets/x/y' },
        { providerModelId: 'm' },
        { fps: 24 },
        { outputCount: 1 },
    ]) {
        rejects({ ...i2v, ...extra }, 'video.generate_from_image');
        rejects({ ...v2v, ...extra }, 'video.edit');
    }
    // 少一个键同样拒绝（imageAssetId 是 I2V 的必需项，缺失不是「可选」）。
    const { imageAssetId, ...withoutAsset } = i2v;
    rejects(withoutAsset, 'video.generate_from_image');
});

test('I2V 与 V2V 的素材字段不能互换', () => {
    // 角色错位必须在提交侧拒绝，而不是等到 lockInputAssets 的媒体类型比对。
    rejects({ logicalModelId: 'test-video', prompt: 'x', durationMs: 4000, videoAssetId: VIDEO_ASSET }, 'video.generate_from_image');
    rejects({ logicalModelId: 'test-video', prompt: 'x', durationMs: 4000, imageAssetId: IMAGE_ASSET }, 'video.edit');
});

test('I2V/V2V 素材 ID 必须是 UUID 形态', () => {
    for (const bad of ['', 'not-a-uuid', '11111111-1111-4111-8111', 42, null, `${IMAGE_ASSET}x`]) {
        rejects({ ...i2v, imageAssetId: bad }, 'video.generate_from_image');
        rejects({ ...v2v, videoAssetId: bad }, 'video.edit');
    }
});

test('I2V/V2V prompt 必填且不能是空白', () => {
    for (const prompt of ['', '   ', '\n\t', null, 7, 'x'.repeat(20001)]) {
        rejects({ ...i2v, prompt }, 'video.generate_from_image');
        rejects({ ...v2v, prompt }, 'video.edit');
    }
});

test('I2V/V2V 时长必须是整秒正整数', () => {
    // 上游 seconds 是整数，7.5 秒会被四舍五入成 8 秒——静默改变请求也会改变价格。
    for (const durationMs of [0, -1000, 1500, 4000.5, '4000', Number.MAX_SAFE_INTEGER + 1]) {
        rejects({ ...i2v, durationMs }, 'video.generate_from_image');
        rejects({ ...v2v, durationMs }, 'video.edit');
    }
});

test('能力闸门仍然关闭：合法 payload 也进不了提交白名单', () => {
    // 这条是本次切片的核心断言。参数契约写好了，但任务类型没开——
    // 一旦有人只把 taskType 加进白名单而忘了计价与 Provider 映射，这里会红。
    assert.equal(SUPPORTED_TASK_TYPES.includes('video.generate_from_image'), false);
    assert.equal(SUPPORTED_TASK_TYPES.includes('video.edit'), false);
    for (const [taskType, payload] of [['video.generate_from_image', { ...i2v }], ['video.edit', { ...v2v }]]) {
        assert.throws(
            () => validateCreateTaskRequest({ taskType, payload }),
            (error) => error instanceof TaskApiError && error.code === 'UNSUPPORTED_TASK_TYPE' && error.status === 400,
        );
    }
});

test('输入契约与引用表的角色定义一致', () => {
    // VIDEO_INPUT_OPERATIONS 与 TASK_TYPE_INPUT_ROLES 是两处独立定义（避免循环依赖），
    // 因此必须有门禁盯住漂移：角色名写错会在启用当天才暴露成 400。
    for (const spec of Object.values(VIDEO_INPUT_OPERATIONS)) {
        assert.equal(Object.hasOwn(INPUT_ROLE_MEDIA_TYPE, spec.inputRole), true, `${spec.inputRole} 未登记媒体类型`);
    }
    assert.deepEqual(Object.keys(VIDEO_INPUT_OPERATIONS).sort(), ['video.edit', 'video.generate_from_image']);
    assert.equal(VIDEO_INPUT_OPERATIONS['video.generate_from_image'].assetKey, 'imageAssetId');
    assert.equal(VIDEO_INPUT_OPERATIONS['video.edit'].assetKey, 'videoAssetId');
});

test('路由参数校验对未实现的 operation 失败关闭', () => {
    // 这条钉的是一个真实缺陷：原实现 `if (operation !== 'video.generate') return;`
    // 会对 image.edit / I2V / V2V 静默放行，等于一次参数校验都不做。
    for (const operation of ['image.edit', 'video.generate_from_image', 'video.edit']) {
        assert.throws(
            () => assertGenerationParameters(undefined, undefined, operation, {}),
            (error) => error.code === 'MODEL_PARAMETERS_UNSUPPORTED',
            `${operation} 必须被拒绝而不是放行`,
        );
    }
});
