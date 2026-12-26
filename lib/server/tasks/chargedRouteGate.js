'use strict';

// 收费 + 数据库目录的开关组合判定（#124 S2）。
//
// 两个开关取「与」关系，而不是复用单个收费开关：
// - 只开 `PAINTTRACK_CHARGED_SUBMISSION`（历史上的固定/合成目录档）不该顺带把
//   真实数据库目录接上，否则任何环境一打开收费就同时换了目录来源；
// - 「收费已开但没有目录授权」必须与「没开收费」用不同固定码，否则排查时
//   会把「开关没开」和「目录通道没授权」混成一件事。
//
// 这个判定放在纯函数里，是因为 `app/api/tasks/route.js` 是 Next 的 ESM 路由模块，
// 本仓库的 node:test 根本 require 不进来；判据留在路由文件里就只能靠真库验收兜底。
const CHARGED_SUBMISSION_FLAG = 'PAINTTRACK_CHARGED_SUBMISSION';
const CHARGED_DB_CATALOG_FLAG = 'PAINTTRACK_CHARGED_DB_CATALOG';
const CHARGED_DB_CATALOG_DISABLED = 'CHARGED_DB_CATALOG_DISABLED';

// 只认字符串 '1'：与既有启动器/路由的判据逐字一致，避免 `'true'`/`'0'` 被当成开启。
function isOn(environment, name) {
    return environment?.[name] === '1';
}

function resolveChargedRouteGate(environment = {}) {
    const charged = isOn(environment, CHARGED_SUBMISSION_FLAG);
    // 目录开关单独打开不构成收费入口：它只是「允许收费走真实目录」的附加授权。
    const databaseCatalog = charged && isOn(environment, CHARGED_DB_CATALOG_FLAG);
    return Object.freeze({
        charged,
        databaseCatalog,
        errorCode: charged && !databaseCatalog ? CHARGED_DB_CATALOG_DISABLED : null,
    });
}

module.exports = {
    CHARGED_DB_CATALOG_DISABLED,
    CHARGED_DB_CATALOG_FLAG,
    CHARGED_SUBMISSION_FLAG,
    resolveChargedRouteGate,
};
