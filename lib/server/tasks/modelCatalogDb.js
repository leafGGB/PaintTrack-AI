'use strict';

/**
 * 数据库驱动的可信目录读取器（设计：`docs/records/PHASE9_DB_CATALOG_ROUTING_DESIGN.md` §5.1）。
 *
 * 存在理由：#119 实测证明 `model_catalog_public` 只驱动了 UI——提交链仍走
 * `createTasksHandler()`，`route_snapshot IS NULL`。要做到「提交时锁路由」，
 * 必须有一个能从 `logical_models` + 主绑定组装出**解析器认识的形状**的目录。
 *
 * 形状必须与 `localMockCatalog` 返回的一致：解析器（`modelRouteResolver`）已按那个形状写死，
 * 形状不一致不会报错，只会静默落成 `MODEL_ROUTE_INVALID` 或更糟的错误路由。
 *
 * 本模块**不碰权限**：能读到哪些列由 `runtimePermissions` 决定。缺列就是 42501，
 * 不在这里做降级——降级会让「权限没配」伪装成「目录里没这个模型」。
 */

const { ModelRouteError } = require('./modelRouteResolver');

/**
 * 每个投影列都必须显式别名。
 *
 * 这不是风格问题：四张表有大量同名列传（`id`、`enabled`、`media_type`），
 * PostgreSQL 的 row 对象按**列名**合并，同名后者覆盖前者，`lm.enabled` 会被
 * `pi.enabled` 顶掉，`lm.media_type` 会被 `pm.media_type` 顶掉。缺别名时不会报错，
 * 只会静默读错一列——#120 实测中它表现为「`model_catalog_public` 有行、提交却 409
 * `MODEL_UNAVAILABLE`」，因为条目被判成 `enabled=false`。
 * `tests/modelCatalogDb.test.js` 里有一条结构性断言专门守这件事。
 */
const REQUIRED_COLUMNS = Object.freeze(`
    lm.id AS logical_model_pk, lm.logical_model_id, lm.display_name, lm.media_type AS logical_media_type,
    lm.supported_operations, lm.parameter_schema, lm.parameter_schema_version, lm.enabled AS logical_enabled,
    lm.catalog_version, lm.sort_order,
    b.id AS binding_id, b.priority AS binding_priority, b.is_primary, b.enabled AS binding_enabled, b.binding_version,
    pm.id AS provider_model_pk, pm.upstream_model_name, pm.media_type AS provider_media_type, pm.operation_profile,
    pm.capabilities, pm.request_mapping_version, pm.response_mapping_version, pm.validation_state,
    pm.enabled AS provider_model_enabled,
    pi.id AS provider_instance_pk, pi.adapter_type, pi.config_version, pi.credential_version,
    pi.enabled AS provider_instance_enabled
`);

// LEFT JOIN：一个还没有任何绑定的逻辑模型也要能读出来（`bindings: []`），
// 这样解析器给的是「没有可用主绑定」而不是「模型不存在」——两者的排查方向完全不同。
const QUERY = `
    SELECT ${REQUIRED_COLUMNS}
    FROM logical_models AS lm
    LEFT JOIN model_provider_bindings AS b ON b.logical_model_pk = lm.id
    LEFT JOIN provider_models AS pm ON pm.id = b.provider_model_id
    LEFT JOIN provider_instances AS pi ON pi.id = pm.provider_instance_id
    WHERE lm.logical_model_id = $1
    ORDER BY b.priority ASC, b.id ASC`;

/**
 * `provider_models` 表没有 `adapter_version` 列，而路由快照要求它是非空 opaque 值。
 * 硬编码 `'1'` 会让快照里的「适配器版本」变成一句谎话，所以只认显式声明；
 * 缺失就返回 null，由解析器抛 `MODEL_ROUTE_INVALID`(503)——宁可提交时失败，
 * 也不写一条假版本进快照（设计 D3）。
 */
function adapterVersionFrom(capabilities) {
    if (!capabilities || typeof capabilities !== 'object' || Array.isArray(capabilities)) return null;
    const value = capabilities.adapterVersion;
    if (typeof value !== 'string') return null;
    const trimmed = value.trim();
    return trimmed === '' ? null : trimmed;
}

function bindingFromRow(row) {
    return {
        id: row.binding_id,
        enabled: row.binding_enabled === true,
        isPrimary: row.is_primary === true,
        bindingVersion: row.binding_version,
        providerInstance: {
            id: row.provider_instance_pk,
            enabled: row.provider_instance_enabled === true,
            configVersion: row.config_version,
            credentialVersion: row.credential_version,
            adapterType: row.adapter_type,
        },
        providerModel: {
            id: row.provider_model_pk,
            enabled: row.provider_model_enabled === true,
            validationState: row.validation_state,
            mediaType: row.provider_media_type,
            capabilities: row.capabilities,
            upstreamModelName: row.upstream_model_name,
            adapterVersion: adapterVersionFrom(row.capabilities),
            operationProfile: row.operation_profile,
            requestMappingVersion: row.request_mapping_version,
            responseMappingVersion: row.response_mapping_version,
        },
    };
}

function entryFromRows(rows) {
    const first = rows[0];
    const entry = {
        id: first.logical_model_pk,
        logicalModelId: first.logical_model_id,
        displayName: first.display_name,
        mediaType: first.logical_media_type,
        // 禁用模型照样返回、照样带 `enabled=false`：解析器据此抛 MODEL_UNAVAILABLE(409)。
        // 这里若直接返回 null，用户看到的是「模型不存在」，会去找错方向。
        enabled: first.logical_enabled === true,
        catalogVersion: first.catalog_version,
        sortOrder: first.sort_order,
        supportedOperations: Array.isArray(first.supported_operations) ? first.supported_operations : [],
        bindings: rows.filter((row) => row.binding_id !== null && row.binding_id !== undefined)
            .map(bindingFromRow),
    };
    // 解析器只在 `parameterSchema != null` 时校验参数 schema；没有就别下发一个空壳。
    if (first.parameter_schema !== null && first.parameter_schema !== undefined) {
        entry.parameterSchema = first.parameter_schema;
        entry.parameterSchemaVersion = first.parameter_schema_version;
    }
    return entry;
}

function createDbModelCatalog({ pool } = {}) {
    if (!pool || typeof pool.query !== 'function') throw new TypeError('PostgreSQL pool is required');

    return Object.freeze({
        async getLogicalModel(logicalModelId) {
            if (typeof logicalModelId !== 'string' || logicalModelId === '') throw new TypeError('logicalModelId is required');
            let result;
            try {
                result = await pool.query(QUERY, [logicalModelId]);
            } catch (error) {
                // 「目录查不动」和「目录里没这个模型」必须分开：前者是 503 `CATALOG_UNAVAILABLE`
                // （连接断了、缺列 42501、视图没建），后者是解析器的 409 `MODEL_UNAVAILABLE`。
                // 混成一类会让排查方向从「权限/连接」偏到「模型配置」。
                // 原始错误挂到 `cause`：对外只公开固定码，排障仍要能拿到 SQLSTATE。
                const wrapped = new ModelRouteError('CATALOG_UNAVAILABLE', 'Catalog query failed', 503);
                wrapped.cause = error;
                throw wrapped;
            }
            const rows = Array.isArray(result?.rows) ? result.rows : [];
            if (rows.length === 0) return null;
            // 调用方（解析器之后还有提交层）不该能改到池里的对象。
            return structuredClone(entryFromRows(rows));
        },
    });
}

module.exports = { createDbModelCatalog, adapterVersionFrom, REQUIRED_COLUMNS };
