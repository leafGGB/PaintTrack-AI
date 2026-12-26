'use strict';

/**
 * 模型名 → 该模型实际能出的清晰度档。
 *
 * 依据是 `docs/ImplementationPlan/myvigna-api-guide.md` §10 的档位表：
 *   1. `-flare` / `-sunburst` / 无后缀的 `gpt-image-2.5`：**只出 1K，没有超分**；
 *   2. 带 `（4k）` 后缀：1K/2K/4K 全档；
 *   3. 带 `（稳定）` / `（原生…）` 后缀：有超分能力。
 *
 * 为什么由名字算、不让人手填：手填必然出现「名字是 -flare、档位填了 4k」这种自相矛盾的
 * 绑定，而它不会报错，只会在用户选 4K 时变成一次上游失败。档位既然是模型名的函数，
 * 就让它真的由名字算出来。
 *
 * **保守优先**：认不出的一律只给 1K。多声明比少声明危险——少声明只会让用户在路由阶段
 * 收到「该模型不支持此清晰度」的明确拒绝；多声明会把上游不支持的尺寸发出去，结果要么
 * 400，要么静默降档后照价收费。
 *
 * 全角与半角都认：文档里写作 `（4k）`，但 `MODEL_NAME_PATTERN`（适配器入口）只接受
 * `[A-Za-z0-9._:-]`，全角名字**进不了**试跑档。所以实际能用的是同一模型的 ASCII 写法
 * （如 `-4k` / `-2k` / `-stable`），这里把两种写法都识别，避免「名字合规但档位算不出来」。
 */
const { QUALITY_TIERS } = require('./imagePayload');

const FULL_RESOLUTION_MARKERS = [/（4k）/i, /\(4k\)/i, /(^|[-_.:])4k($|[-_.:])/i];
const MID_RESOLUTION_MARKERS = [/（2k）/i, /\(2k\)/i, /(^|[-_.:])2k($|[-_.:])/i];
// 「稳定」「原生」在档位表里意味着有超分能力，但没指明上限，按最高档声明。
const UPSCALE_MARKERS = [/（稳定）/, /\(稳定\)/, /(^|[-_.:])(stable|native)($|[-_.:])/i, /（原生/, /\(原生/];

function matchesAny(markers, value) {
    return markers.some(marker => marker.test(value));
}

/**
 * @param {string} modelName 上游模型名（同时也是逻辑模型 ID）
 * @returns {ReadonlyArray<string>} 该模型可用的清晰度档，至少含 `1k`
 */
function qualityTiersForModelName(modelName) {
    const name = typeof modelName === 'string' ? modelName.trim() : '';
    if (name === '') return Object.freeze(['1k']);
    if (matchesAny(FULL_RESOLUTION_MARKERS, name) || matchesAny(UPSCALE_MARKERS, name)) {
        return Object.freeze([...QUALITY_TIERS]);
    }
    if (matchesAny(MID_RESOLUTION_MARKERS, name)) return Object.freeze(['1k', '2k']);
    return Object.freeze(['1k']);
}

module.exports = {
    FULL_RESOLUTION_MARKERS,
    MID_RESOLUTION_MARKERS,
    UPSCALE_MARKERS,
    qualityTiersForModelName,
};
