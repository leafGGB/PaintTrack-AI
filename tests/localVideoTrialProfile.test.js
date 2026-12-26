'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');

const {
    ENV,
    VideoTrialProfileError,
    buildVideoProfile,
    resolveVideoProfile,
} = require('../lib/server/tasks/localVideoTrialProfile');
const { createModelRouteResolver } = require('../lib/server/tasks/modelRouteResolver');

function baseEnv(overrides = {}) {
    return {
        [ENV.MODEL]: 'video-synthetic',
        [ENV.DURATION_MS]: '5000',
        [ENV.RESOLUTION]: '480p',
        [ENV.ASPECT_RATIO]: '16:9',
        ...overrides,
    };
}

function codeOf(environment) {
    try {
        buildVideoProfile(environment);
        return null;
    } catch (error) {
        assert.ok(error instanceof VideoTrialProfileError);
        return error.code;
    }
}

test('视频档缺模型名直接拒绝，不设默认值', () => {
    assert.equal(codeOf({}), 'VIDEO_TRIAL_MODEL_REQUIRED');
    assert.equal(codeOf({ [ENV.MODEL]: '   ' }), 'VIDEO_TRIAL_MODEL_REQUIRED');
    assert.equal(codeOf(undefined), 'VIDEO_TRIAL_MODEL_REQUIRED');
});

test('视频档模型名、清晰度、比例按形态校验', () => {
    assert.equal(codeOf(baseEnv({ [ENV.MODEL]: 'Bad Model/Name' })), 'VIDEO_TRIAL_MODEL_INVALID');
    assert.equal(codeOf(baseEnv({ [ENV.RESOLUTION]: '1920*1080' })), 'VIDEO_TRIAL_RESOLUTION_INVALID');
    assert.equal(codeOf(baseEnv({ [ENV.RESOLUTION]: '' })), 'VIDEO_TRIAL_RESOLUTION_REQUIRED');
    assert.equal(codeOf(baseEnv({ [ENV.ASPECT_RATIO]: 'sixteen-nine' })), 'VIDEO_TRIAL_ASPECT_RATIO_INVALID');
    assert.equal(codeOf(baseEnv({ [ENV.ASPECT_RATIO]: '' })), 'VIDEO_TRIAL_ASPECT_RATIO_REQUIRED');
});

test('视频时长必须整秒且不超过上限', () => {
    for (const value of ['0', '-1000', '1500', '7.5', 'abc', '61000']) {
        assert.equal(codeOf(baseEnv({ [ENV.DURATION_MS]: value })), 'VIDEO_TRIAL_DURATION_INVALID', `duration ${value}`);
    }
    // 空串与缺失同义：都是"没给"，报 REQUIRED 而不是 INVALID，便于区分漏配与配错。
    assert.equal(codeOf(baseEnv({ [ENV.DURATION_MS]: '' })), 'VIDEO_TRIAL_DURATION_REQUIRED');
    assert.equal(codeOf(baseEnv({ [ENV.DURATION_MS]: undefined })), 'VIDEO_TRIAL_DURATION_REQUIRED');
});

test('视频档目录条目与能力声明一致，且能通过可信路由', async () => {
    const profile = buildVideoProfile(baseEnv({ [ENV.MODEL]: 'minimax-m3.1-flash' }));
    assert.equal(profile.logicalModelId, 'minimax-m3.1-flash');
    assert.equal(profile.durationMs, 5000);
    assert.equal(profile.publicModel.mediaType, 'video');
    assert.deepEqual([...profile.publicModel.studioModeIds], ['t2v']);
    const entry = await profile.catalog.getLogicalModel('minimax-m3.1-flash');
    assert.equal(entry.mediaType, 'video');
    assert.deepEqual([...entry.supportedOperations], ['video.generate']);
    // schema 与适配器能力必须同时收窄到许可里的那一个时长。
    assert.deepEqual(entry.parameterSchema.properties.durationMs.enum, [5000]);
    assert.deepEqual(entry.bindings[0].providerModel.capabilities.parameters.durationMs.enum, [5000]);
    // 适配器区间与目录一致，避免"目录放行、适配器拒绝"的分叉。
    assert.equal(profile.descriptor.video.minSeconds, 5);
    assert.equal(profile.descriptor.video.maxSeconds, 5);
    assert.equal(profile.descriptor.video.size, '480p');
    assert.equal(profile.descriptor.upstreamModel, 'minimax-m3.1-flash');
    await assert.doesNotReject(createModelRouteResolver({ catalog: profile.catalog }).resolve({
        taskType: 'video.generate',
        payload: { logicalModelId: 'minimax-m3.1-flash', prompt: 'synthetic', durationMs: 5000 },
    }));
});

test('视频档不接受许可外的时长，也不接受别的模型', async () => {
    const profile = buildVideoProfile(baseEnv());
    const resolver = createModelRouteResolver({ catalog: profile.catalog });
    for (const durationMs of [4000, 5001, 6000]) {
        await assert.rejects(resolver.resolve({ taskType: 'video.generate',
            payload: { logicalModelId: 'video-synthetic', prompt: 'synthetic', durationMs } }),
        { code: 'MODEL_PARAMETERS_UNSUPPORTED' });
    }
    await assert.rejects(resolver.resolve({ taskType: 'video.generate',
        payload: { logicalModelId: 'other-model', prompt: 'synthetic', durationMs: 5000 } }),
    { code: 'MODEL_UNAVAILABLE' });
});

test('视频档只在显式开关下生效', () => {
    assert.equal(resolveVideoProfile(baseEnv()), null);
    const profile = resolveVideoProfile({ ...baseEnv(), PAINTTRACK_LOCAL_REAL_VIDEO: '1' });
    assert.equal(profile?.mode, 'video');
});

test('清晰度允许 h3 枚举与 sd 像素两种写法', () => {
    for (const resolution of ['480p', '768p', '1080p', '2k', '1280x720']) {
        const profile = buildVideoProfile(baseEnv({ [ENV.RESOLUTION]: resolution }));
        assert.equal(profile.resolution, resolution);
    }
});

// Studio 视频面板每次提交都会带 fps（默认 24，表单不允许留空），路由口径是
// "带了就必须由目录 schema 与适配器能力双方声明"，所以试跑档必须声明它，
// 否则提交会在本地被 MODEL_PARAMETERS_UNSUPPORTED 拒掉。
test('视频档声明 fps，缺省取 Studio 面板初始值且收窄成单点', async () => {
    const profile = buildVideoProfile(baseEnv());
    assert.equal(profile.fps, 24);
    const entry = await profile.catalog.getLogicalModel('video-synthetic');
    assert.deepEqual(entry.parameterSchema.properties.fps.enum, [24]);
    assert.deepEqual(entry.bindings[0].providerModel.capabilities.parameters.fps.enum, [24]);
    // 前端实际提交的形状：durationMs + fps 同时在场。
    await assert.doesNotReject(createModelRouteResolver({ catalog: profile.catalog }).resolve({
        taskType: 'video.generate',
        payload: { logicalModelId: 'video-synthetic', prompt: 'synthetic', durationMs: 5000, fps: 24 },
    }));
});

test('视频档不接受许可外的 fps，也不再拒绝"未带 fps"的旧客户端', async () => {
    const profile = buildVideoProfile(baseEnv());
    const resolver = createModelRouteResolver({ catalog: profile.catalog });
    for (const fps of [1, 25, 30, 60]) {
        await assert.rejects(resolver.resolve({ taskType: 'video.generate',
            payload: { logicalModelId: 'video-synthetic', prompt: 'synthetic', durationMs: 5000, fps } }),
        { code: 'MODEL_PARAMETERS_UNSUPPORTED' }, `fps ${fps}`);
    }
    // fps 仍是可选：fps 由上游模型决定，缺省不是错误。
    await assert.doesNotReject(resolver.resolve({ taskType: 'video.generate',
        payload: { logicalModelId: 'video-synthetic', prompt: 'synthetic', durationMs: 5000 } }));
});

test('视频档 fps 可显式覆盖，非法值给出自己的错误码', () => {
    assert.equal(buildVideoProfile(baseEnv({ [ENV.FPS]: '30' })).fps, 30);
    assert.equal(buildVideoProfile(baseEnv({ [ENV.FPS]: '  ' })).fps, 24);
    for (const value of ['0', '-24', '24.5', 'abc', '241']) {
        assert.equal(codeOf(baseEnv({ [ENV.FPS]: value })), 'VIDEO_TRIAL_FPS_INVALID', `fps ${value}`);
    }
});
