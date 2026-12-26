'use strict';

/**
 * 按任务行的 `route_snapshot.adapterType` 选适配器（设计 D6）。
 *
 * 存在理由：S3 之后每次免费提交都会写路由快照，而 Worker 过去只在
 * `PAINTTRACK_LOCAL_MOCK_ROUTING=1` 时才注入 `createLocalMockProviderSelector`。
 * 那个选择器的判据是「与本地合成目录重算出的快照逐字段相等」——目录换成数据库后，
 * 合成快照与真实快照的 id/版本必然不同，于是**能提交、跑不了**。
 *
 * 这里改判据：**快照自身**是唯一依据。
 *   - 完整性：`route_snapshot_hash` 必须能由 `route_snapshot` 重算出来（防止行被改坏/拼接错）。
 *   - 一致性：快照版本、`logical_model_pk`、`logicalModelId`、`capabilitySnapshot.operation`
 *     必须与任务行/载荷自洽。这类不一致只可能是代码缺陷或人工改库，必须拒。
 *   - 适配器：`mock` → 仓库内 mock provider；其它 → 失败关闭。
 *
 * **不重算「批准范围」**：目录解析发生在提交时（D1），Worker 重新解析等于放弃锁值；
 * 也不在这里复校 `qualityTier`——`route_snapshot.capabilitySnapshot` 只带 operation/mediaType，
 * 档位声明留在提交侧校验。宁可校验点少一个，也不在这里偷偷读一遍会变的目录。
 *
 * 不新增适配器注册表：只有 mock 一个真实可用的分支，多余抽象等于提前撒谎。
 */

const { createHash } = require('node:crypto');
const { SNAPSHOT_VERSION, stableStringify } = require('../tasks/modelRouteResolver');

const MOCK_ADAPTER_TYPE = 'mock';
const MOCK_PROVIDER_NAME = 'mock-provider';

function isPlainObject(value) {
    if (!value || typeof value !== 'object' || Array.isArray(value)) return false;
    const prototype = Object.getPrototypeOf(value);
    return prototype === Object.prototype || prototype === null;
}

function createSnapshotProviderSelector({ provider } = {}) {
    if (!provider || typeof provider.submit !== 'function' || typeof provider.query !== 'function') {
        throw new Error('WORKER_PROVIDER_REQUIRED');
    }

    return Object.freeze({
        async select(task) {
            const snapshot = task?.route_snapshot;
            if (!isPlainObject(snapshot)) throw new Error('WORKER_ROUTE_SNAPSHOT_REQUIRED');

            const expectedHash = createHash('sha256').update(stableStringify(snapshot)).digest('hex');
            if (task.route_snapshot_hash !== expectedHash) throw new Error('WORKER_ROUTE_HASH_MISMATCH');

            if (snapshot.snapshotVersion !== SNAPSHOT_VERSION
                || task.route_snapshot_version !== snapshot.snapshotVersion) {
                throw new Error('WORKER_ROUTE_VERSION_MISMATCH');
            }
            if (typeof task.logical_model_pk !== 'string' || task.logical_model_pk === '') {
                throw new Error('WORKER_ROUTE_MODEL_MISSING');
            }
            if (typeof task.task_type !== 'string'
                || !isPlainObject(snapshot.capabilitySnapshot)
                || snapshot.capabilitySnapshot.operation !== task.task_type) {
                throw new Error('WORKER_ROUTE_OPERATION_MISMATCH');
            }
            if (!isPlainObject(task.payload) || snapshot.logicalModelId !== task.payload.logicalModelId) {
                throw new Error('WORKER_ROUTE_MODEL_MISMATCH');
            }

            if (snapshot.adapterType === MOCK_ADAPTER_TYPE) {
                // 反向也要校验：快照说是 mock，宿主却接了个真 provider，等于把假任务打到真实上游。
                if (provider.name !== MOCK_PROVIDER_NAME) throw new Error('WORKER_ADAPTER_PROVIDER_MISMATCH');
                return provider;
            }
            // 失败关闭：宁可让任务在领取后立刻被拒，也不静默回落到「当前唯一在跑的适配器」。
            throw new Error(`WORKER_ADAPTER_UNSUPPORTED:${String(snapshot.adapterType)}`);
        },
    });
}

module.exports = { createSnapshotProviderSelector, MOCK_ADAPTER_TYPE, MOCK_PROVIDER_NAME };
