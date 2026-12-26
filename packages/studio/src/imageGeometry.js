// 图片尺寸与清晰度档的**客户端**副本。
//
// 为什么要有第二份实现：服务端 `lib/server/tasks/imagePayload.js` 是 CommonJS，
// 被 Next 的 Node 运行时加载；`packages/studio` 是 Vite 打包的 ESM 包，不能直接
// import 它。两边各写一份几何规则必然有漂移风险，因此：
//   1. 规则本身只放在这里和服务端那一份，两边都不再各自内联；
//   2. `tests/imagePayload.test.js` 里有一致性用例，逐个比对 5 个比例 × 3 个档位
//      以及自定义尺寸边界——漂移会让门禁变红，而不是等上游 400。
//
// 规则：**长边定档**，短边按比例折算并对齐 16。详见服务端注释。

export const IMAGE_QUALITY_TIERS = Object.freeze(["1k", "2k", "4k"]);

export const IMAGE_ASPECT_RATIO_PRESETS = Object.freeze(["1:1", "16:9", "9:16", "4:3", "3:4"]);

// `auto` 交给上游决定尺寸，`custom` 由调用方给具体宽高；两者都不是「比例」。
export const IMAGE_ASPECT_RATIOS = Object.freeze(["auto", ...IMAGE_ASPECT_RATIO_PRESETS, "custom"]);

export const IMAGE_DEFAULT_ASPECT_RATIO = "1:1";
export const IMAGE_AUTO_SIZE = "1024x1024";
export const IMAGE_SIZE_ALIGNMENT = 16;
export const IMAGE_SIZE_MIN_DIMENSION = 256;
export const IMAGE_SIZE_MAX_DIMENSION = 4096;
export const IMAGE_SIZE_MAX_PIXELS = IMAGE_SIZE_MAX_DIMENSION * IMAGE_SIZE_MAX_DIMENSION;

const LONG_EDGE_BY_TIER = Object.freeze({ "1k": 1024, "2k": 2048, "4k": 4096 });

const ASPECT_RATIO_FACTORS = Object.freeze({
  "1:1": Object.freeze([1, 1]),
  "16:9": Object.freeze([16, 9]),
  "9:16": Object.freeze([9, 16]),
  "4:3": Object.freeze([4, 3]),
  "3:4": Object.freeze([3, 4]),
});

const SIZE_PATTERN = /^([1-9][0-9]{1,3})x([1-9][0-9]{1,3})$/;

function alignShortEdge(value) {
  const aligned = Math.round(value / IMAGE_SIZE_ALIGNMENT) * IMAGE_SIZE_ALIGNMENT;
  return Math.max(IMAGE_SIZE_MIN_DIMENSION, aligned);
}

/**
 * 比例 + 清晰度 → 请求尺寸。与服务端 `sizeForPreset` 逐值一致。
 *
 * 抛 TypeError 而不是返回 null：调用方应在发请求前用它，走到非法值说明上游
 * 校验漏了，必须暴露成缺陷而不是静默降级成 1K。
 */
export function sizeForPreset(aspectRatio, qualityTier) {
  if (!IMAGE_ASPECT_RATIO_PRESETS.includes(aspectRatio)) {
    throw new TypeError("aspectRatio is not a preset");
  }
  if (!IMAGE_QUALITY_TIERS.includes(qualityTier)) {
    throw new TypeError("qualityTier is unsupported");
  }
  const [widthFactor, heightFactor] = ASPECT_RATIO_FACTORS[aspectRatio];
  const longEdge = LONG_EDGE_BY_TIER[qualityTier];
  if (widthFactor === heightFactor) return `${longEdge}x${longEdge}`;
  if (widthFactor > heightFactor) {
    return `${longEdge}x${alignShortEdge((longEdge * heightFactor) / widthFactor)}`;
  }
  return `${alignShortEdge((longEdge * widthFactor) / heightFactor)}x${longEdge}`;
}

/**
 * 自定义尺寸的边界校验。返回 null 表示不接受。
 *
 * 只校验整数与上下限，不强制 16 对齐：对齐是排版习惯，不是接口约束。
 */
export function parseCustomSize(size) {
  if (typeof size !== "string") return null;
  const matched = SIZE_PATTERN.exec(size);
  if (!matched) return null;
  const width = Number(matched[1]);
  const height = Number(matched[2]);
  if (width < IMAGE_SIZE_MIN_DIMENSION || height < IMAGE_SIZE_MIN_DIMENSION) return null;
  if (width > IMAGE_SIZE_MAX_DIMENSION || height > IMAGE_SIZE_MAX_DIMENSION) return null;
  if (width * height > IMAGE_SIZE_MAX_PIXELS) return null;
  return Object.freeze({ width, height });
}

/**
 * 目录声明的档位 → 可用于面板的档位。
 *
 * 保守优先：字段缺失、非数组、空数组、含契约外值，一律只给 1K。
 * 「多给」比「少给」危险——少给只是能力没暴露，多给会让用户选到一个
 * 路由必然拒绝、或上游静默降档后照价收费的档位。
 *
 * 不在这里排序：声明顺序即产品顺序，擅自排序会掩盖目录里写错顺序的问题。
 */
export function normalizeQualityTiers(declared) {
  if (!Array.isArray(declared) || declared.length === 0) return Object.freeze([IMAGE_QUALITY_TIERS[0]]);
  const tiers = [];
  for (const tier of declared) {
    if (!IMAGE_QUALITY_TIERS.includes(tier)) return Object.freeze([IMAGE_QUALITY_TIERS[0]]);
    if (!tiers.includes(tier)) tiers.push(tier);
  }
  return Object.freeze(tiers);
}

/** 面板显示用：`1k` → `1K`。只是大小写，不改变契约值。 */
export function qualityTierLabel(tier) {
  return typeof tier === "string" ? tier.toUpperCase() : "";
}
