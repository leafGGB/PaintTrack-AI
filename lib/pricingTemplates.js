'use strict';

// 计价模板与媒体类型的唯一对应表。
//
// 这个枚举曾被抄在七个消费点（发布校验、数据库复算、后台投影函数、三个后台适配器、
// 列表展示）。#98 只改了报价侧一处，结果按张模板一发版就 `TEMPLATE_MISMATCH`、
// 数据库复算直接 `CREDIT_CHARGE_INVALID`——两处都只在「第一次发布」时才暴露，
// 而在此之前所有测试都是绿的。新增模板请只改这里。
const IMAGE_TEMPLATES = Object.freeze(['image_resolution_quantity', 'image_unit_quantity']);
const VIDEO_TEMPLATES = Object.freeze(['video_duration_fps']);

/** @returns {'image'|'video'|null} 未知模板返回 null，由调用方按各自契约拒绝。 */
function templateMedia(templateType) {
    if (IMAGE_TEMPLATES.includes(templateType)) return 'image';
    if (VIDEO_TEMPLATES.includes(templateType)) return 'video';
    return null;
}

module.exports = { IMAGE_TEMPLATES, VIDEO_TEMPLATES, templateMedia };
