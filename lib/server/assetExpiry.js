'use strict';

/**
 * 资产到期软删（保留期第一段）。
 *
 * 语义：`assets.status='ready'` 且 `expires_at <= now()` 且**没有活跃任务引用**的行，
 * 置为 `deleted` 并写 `deleted_at`。对象本身不在这里删——交给 `assetPurge.purgeDeletedAssets`
 * 的第二段（`expiredOnly: true`）立刻回收，两段职责分开，任何一段中断都不丢线索。
 *
 * 为什么写操作走 SECURITY DEFINER 函数而不是直接 UPDATE：
 * `grantCleanupRuntimePermissions` 刻意只给清理进度列，且有真实权限负例
 * （`tests/fixtures/asset-purge-postgres.cjs`：`UPDATE assets SET status='ready'` 必须 42501）。
 * 「清理只删二进制、不改状态机」是被测过的边界。把「选到期行 + 软删」封进
 * `public.expire_ready_assets(integer)`，cleanup 只拿 EXECUTE，边界不动。
 *
 * 为什么 dryRun 走自己的 SELECT：
 * 函数一旦被调用就真写。预览必须是只读查询，且只能用它本来就有的列
 * （`assets` 的 id/status/expires_at + `task_input_assets` 的 asset_id/released_at）。
 */

const MAX_BATCH_SIZE = 500;
const UUID_PATTERN = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

// 与迁移 0045 里的函数体保持一致：没有活跃引用的才认领。
// 这里再写一次不是「第二套真相」——dryRun 必须能在没有写权限的情况下给出同样的候选集。
const ACTIVE_REFERENCE_GUARD = `NOT EXISTS (
        SELECT 1 FROM task_input_assets AS r
         WHERE r.asset_id = assets.id AND r.released_at IS NULL
    )`;

function assertPool(pool) {
    if (!pool || typeof pool.query !== 'function') throw new TypeError('pool is required');
}

async function expireAssets({ pool, batchSize = 50, dryRun = false, now = () => new Date() } = {}) {
    assertPool(pool);
    if (!Number.isSafeInteger(batchSize) || batchSize < 1 || batchSize > MAX_BATCH_SIZE) {
        throw new TypeError(`batchSize must be an integer between 1 and ${MAX_BATCH_SIZE}`);
    }
    if (typeof dryRun !== 'boolean') throw new TypeError('dryRun must be a boolean');
    if (typeof now !== 'function') throw new TypeError('now must be a function');
    const startedAt = now();
    if (!(startedAt instanceof Date) || Number.isNaN(startedAt.getTime())) {
        throw new TypeError('now must return a valid Date');
    }

    if (dryRun) {
        const preview = await pool.query(
            `SELECT id FROM assets
              WHERE status = 'ready'
                AND expires_at IS NOT NULL
                AND expires_at <= $1::timestamptz
                AND ${ACTIVE_REFERENCE_GUARD}
              ORDER BY expires_at ASC, id ASC
              LIMIT $2`,
            [startedAt.toISOString(), batchSize],
        );
        const ids = preview.rows.map((row) => row.id).filter((id) => UUID_PATTERN.test(id));
        return Object.freeze({ dryRun: true, cutoff: startedAt.toISOString(), claimed: ids.length, expired: Object.freeze(ids) });
    }

    const result = await pool.query('SELECT asset_id FROM public.expire_ready_assets($1::integer)', [batchSize]);
    const ids = result.rows.map((row) => row.asset_id);
    return Object.freeze({ dryRun: false, cutoff: startedAt.toISOString(), claimed: ids.length, expired: Object.freeze(ids) });
}

module.exports = { MAX_BATCH_SIZE, expireAssets };
