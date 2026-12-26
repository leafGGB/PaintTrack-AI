'use strict';

// 受控试跑档位的统一入口：生图档与视频档互斥，不允许两个开关同时打开。
//
// 这里只做"选哪一档、跑哪个 operation"的分派，不做任何配置校验——各档自己的
// 配置校验仍在 `localImageTrialProfile` / `localVideoTrialProfile` 里，错误码也保持各自的。

const { resolveProfile } = require('./localImageTrialProfile');
const { resolveVideoProfile } = require('./localVideoTrialProfile');

const VIDEO_SWITCH = 'PAINTTRACK_LOCAL_REAL_VIDEO';
const IMAGE_SWITCH = 'PAINTTRACK_LOCAL_REAL_TRIAL';
// 图片档内再分「文生图 / 图生图」：Next 侧目录、提交侧白名单与 Worker 探测必须读同一个变量，
// 否则会出现「路由说支持 image.edit、Worker 只领 image.generate」，任务永远排队。
const OPERATION_SWITCH = 'PAINTTRACK_TRIAL_OPERATION';
const SUPPORTED_IMAGE_OPERATIONS = Object.freeze(['image.generate', 'image.edit']);

function resolveControlledProfile(environment = process.env) {
    const wantsVideo = Boolean(environment) && environment[VIDEO_SWITCH] === '1';
    const wantsImage = Boolean(environment) && environment[IMAGE_SWITCH] === '1';
    if (wantsVideo && wantsImage) throw new TypeError('CONTROLLED_TRIAL_PROFILE_AMBIGUOUS');
    if (wantsVideo) return resolveVideoProfile(environment);
    return resolveProfile(environment);
}

/**
 * 该档位期望的提交任务类型。
 *
 * 视频档只接受 `video.generate`；其余按图片档处理，operation 由 `PAINTTRACK_TRIAL_OPERATION`
 * 决定，缺省仍是 `image.generate`（旧行为逐字不变）。
 *
 * 未识别的值**直接拒绝**而不是回退成生图：回退会让「我传了 image.edit、实际发的是文生图」
 * 变成一次静默降级——用户以为在测图生图，钱花在文生图上，任务还会显示成功。
 */
function controlledTaskTypeFor(profile, environment = process.env) {
    if (profile?.mode === 'video') return 'video.generate';
    const raw = environment && typeof environment[OPERATION_SWITCH] === 'string'
        ? environment[OPERATION_SWITCH].trim()
        : '';
    if (raw === '' || raw === 'image.generate') return 'image.generate';
    if (raw === 'image.edit') return 'image.edit';
    throw new TypeError('CONTROLLED_TRIAL_OPERATION_INVALID');
}

module.exports = {
    IMAGE_SWITCH,
    OPERATION_SWITCH,
    SUPPORTED_IMAGE_OPERATIONS,
    VIDEO_SWITCH,
    controlledTaskTypeFor,
    resolveControlledProfile,
};
