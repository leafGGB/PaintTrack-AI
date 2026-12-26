'use strict';

/**
 * 图片输出尺寸：比例 × 清晰度档 → 请求宽高。
 *
 * 上游（myvigna）的图片接口接受任意 `宽x高`，UI 上的「按比例 + 清晰度」只是把
 * 两个维度折算成一个具体尺寸的便捷入口。因此这里不是枚举 15 个固定值，而是
 * 用一条可解释的规则算出尺寸，并额外允许调用方直接给自定义宽高。
 *
 * 规则：**长边定档**，短边按比例折算并对齐 16。
 *   16:9 + 2K → 2048×1152（与上游 UI 的实测值一致，是本规则的锚点）
 *   1:1  + 1K → 1024×1024
 *   9:16 + 1K → 576×1024
 *   4:3  + 1K → 1024×768
 *
 * 注意 4:3 / 3:4：上游 UI 对 4:3 + 1K 显示的是 1152×864，与长边定档算出的
 * 1024×768 不同。差异来自上游按「短边基准」取整，我们不复制那套隐式规则——
 * 它既不是接口约束（上游收任意宽高），也无法用有限数据点反推出全部档位。
 * 需要上游那个具体值时，用自定义尺寸传 `1152x864` 即可。
 */
const ASPECT_RATIO_PRESETS = Object.freeze(['1:1', '16:9', '9:16', '4:3', '3:4']);
const QUALITY_TIERS = Object.freeze(['1k', '2k', '4k']);
// auto 交给上游自己决定，custom 由调用方直接给尺寸；两者都不是「比例」。
const ASPECT_RATIOS = Object.freeze(['auto', ...ASPECT_RATIO_PRESETS, 'custom']);

const LONG_EDGE_BY_TIER = Object.freeze({ '1k': 1024, '2k': 2048, '4k': 4096 });
const ASPECT_RATIO_FACTORS = Object.freeze({
    '1:1': Object.freeze([1, 1]),
    '16:9': Object.freeze([16, 9]),
    '9:16': Object.freeze([9, 16]),
    '4:3': Object.freeze([4, 3]),
    '3:4': Object.freeze([3, 4]),
});

const AUTO_SIZE = '1024x1024';
const SIZE_ALIGNMENT = 16;
const IMAGE_SIZE_MIN_DIMENSION = 256;
const IMAGE_SIZE_MAX_DIMENSION = 4096;
const IMAGE_SIZE_MAX_PIXELS = IMAGE_SIZE_MAX_DIMENSION * IMAGE_SIZE_MAX_DIMENSION;
const SIZE_PATTERN = /^([1-9][0-9]{1,3})x([1-9][0-9]{1,3})$/;

function alignShortEdge(value) {
    const aligned = Math.round(value / SIZE_ALIGNMENT) * SIZE_ALIGNMENT;
    return Math.max(IMAGE_SIZE_MIN_DIMENSION, aligned);
}

/**
 * 比例 + 清晰度 → 请求尺寸。只接受 preset 比例；auto / custom 由调用方另行处理。
 *
 * 抛 TypeError 而不是返回 null：这条路径只应在服务端校验已经通过后调用，
 * 走到这里说明代码自身把非法值放行了，必须暴露成缺陷而不是变成一次静默降级。
 */
function sizeForPreset(aspectRatio, qualityTier) {
    if (!ASPECT_RATIO_PRESETS.includes(aspectRatio)) {
        throw new TypeError('aspectRatio is not a preset');
    }
    if (!QUALITY_TIERS.includes(qualityTier)) {
        throw new TypeError('qualityTier is unsupported');
    }
    const [widthFactor, heightFactor] = ASPECT_RATIO_FACTORS[aspectRatio];
    const longEdge = LONG_EDGE_BY_TIER[qualityTier];
    if (widthFactor === heightFactor) return `${longEdge}x${longEdge}`;
    if (widthFactor > heightFactor) {
        return `${longEdge}x${alignShortEdge(longEdge * heightFactor / widthFactor)}`;
    }
    return `${alignShortEdge(longEdge * widthFactor / heightFactor)}x${longEdge}`;
}

/**
 * 兼容旧调用点：只给比例时按 1K 档算。
 *
 * 上游 1K 档在 16:9 上的旧写死值是 1536×864，新版按长边 1024 算成 1024×576。
 * 这个变化是有意的：旧版没有清晰度维度，只能把「16:9 的唯一尺寸」定在 1536；
 * 现在 1536 宽更接近 2K 档的短边，继续留着会让档位语义重叠。
 */
function sizeForAspectRatio(aspectRatio) {
    if (aspectRatio === 'auto') return AUTO_SIZE;
    if (!ASPECT_RATIO_PRESETS.includes(aspectRatio)) {
        throw new TypeError('aspectRatio is unsupported');
    }
    return sizeForPreset(aspectRatio, '1k');
}

/**
 * 自定义尺寸的边界校验。返回 null 表示不接受，由调用方转成 400。
 *
 * 只校验「整数 + 上下限」，不强制 16 对齐：对齐是上游 UI 的排版习惯，
 * 不是接口约束，强制它会把 1000×1000 这类合法请求误拒。
 */
function parseCustomSize(size) {
    if (typeof size !== 'string') return null;
    const matched = SIZE_PATTERN.exec(size);
    if (!matched) return null;
    const width = Number(matched[1]);
    const height = Number(matched[2]);
    if (width < IMAGE_SIZE_MIN_DIMENSION || height < IMAGE_SIZE_MIN_DIMENSION) return null;
    if (width > IMAGE_SIZE_MAX_DIMENSION || height > IMAGE_SIZE_MAX_DIMENSION) return null;
    if (width * height > IMAGE_SIZE_MAX_PIXELS) return null;
    return Object.freeze({ width, height });
}

module.exports = {
    ASPECT_RATIOS,
    ASPECT_RATIO_PRESETS,
    AUTO_SIZE,
    IMAGE_SIZE_MAX_DIMENSION,
    IMAGE_SIZE_MAX_PIXELS,
    IMAGE_SIZE_MIN_DIMENSION,
    QUALITY_TIERS,
    SIZE_ALIGNMENT,
    parseCustomSize,
    sizeForAspectRatio,
    sizeForPreset,
};
