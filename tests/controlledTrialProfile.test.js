const test = require('node:test');
const assert = require('node:assert/strict');
const {
    OPERATION_SWITCH,
    SUPPORTED_IMAGE_OPERATIONS,
    controlledTaskTypeFor,
    resolveControlledProfile,
} = require('../lib/server/tasks/controlledTrialProfile');

const imageProfile = Object.freeze({ mode: 'synthetic' });

test('图片档的 operation 由 PAINTTRACK_TRIAL_OPERATION 决定，缺省仍是文生图', () => {
    assert.equal(controlledTaskTypeFor(imageProfile, {}), 'image.generate');
    assert.equal(controlledTaskTypeFor(imageProfile, { PAINTTRACK_TRIAL_OPERATION: '' }), 'image.generate');
    assert.equal(controlledTaskTypeFor(imageProfile, { PAINTTRACK_TRIAL_OPERATION: '  ' }), 'image.generate');
    assert.equal(controlledTaskTypeFor(imageProfile, { PAINTTRACK_TRIAL_OPERATION: 'image.generate' }), 'image.generate');
    assert.equal(controlledTaskTypeFor(imageProfile, { PAINTTRACK_TRIAL_OPERATION: 'image.edit' }), 'image.edit');
    assert.deepEqual([...SUPPORTED_IMAGE_OPERATIONS], ['image.generate', 'image.edit']);
    assert.equal(OPERATION_SWITCH, 'PAINTTRACK_TRIAL_OPERATION');
});

// 写错一个字符时回退成文生图是最坏的形态：用户以为在测图生图，钱花在文生图上，
// 任务还会显示成功。所以未识别的值必须当场拒绝。
test('未识别的 operation 直接拒绝，不回退成文生图', () => {
    for (const value of ['image-edit', 'IMAGE.EDIT', 'edit', 'video.generate']) {
        assert.throws(() => controlledTaskTypeFor(imageProfile, { PAINTTRACK_TRIAL_OPERATION: value }),
            { name: 'TypeError', message: 'CONTROLLED_TRIAL_OPERATION_INVALID' });
    }
});

test('视频档忽略图片 operation 开关', () => {
    const videoProfile = Object.freeze({ mode: 'video' });
    assert.equal(controlledTaskTypeFor(videoProfile, {}), 'video.generate');
    // 视频档就算父终端残留了 image.edit 也不该被切成图片任务：档位由档决定，不由变量覆盖。
    assert.equal(controlledTaskTypeFor(videoProfile, { PAINTTRACK_TRIAL_OPERATION: 'image.edit' }), 'video.generate');
});

test('两个真实档开关互斥，缺省回到合成档', () => {
    assert.equal(resolveControlledProfile({}).mode, 'synthetic');
    assert.throws(() => resolveControlledProfile({
        PAINTTRACK_LOCAL_REAL_TRIAL: '1',
        PAINTTRACK_LOCAL_REAL_VIDEO: '1',
    }), { message: 'CONTROLLED_TRIAL_PROFILE_AMBIGUOUS' });
});
