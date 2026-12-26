'use strict';

const assert = require('node:assert/strict');
const { randomUUID, randomBytes } = require('node:crypto');
const { createTaskQueryService } = require('../../lib/server/tasks/taskQuery');
const { expireAssets } = require('../../lib/server/assetExpiry');

const fingerprint = () => randomBytes(32).toString('hex');

/**
 * 在真实隔离 PostgreSQL 上验证 #111 的「历史保留占位」判据。
 *
 * 这条用例必须走真实库，原因是判据全部落在 SQL 里：
 *   · `asset_available` 是投影列，替身数据库只会回放我写死的 true/false；
 *   · 保留条件是 `expires_at <= deleted_at`，只有真实 `expire_ready_assets()`
 *     才会产生「先到期、后被软删」的时序，手写 deleted_at 等于自证；
 *   · 该 SQL 依赖 0045 的 `assets.expires_at`，以及 runtime 角色对 assets 的读取权限。
 *
 * 因此用 runtime 连接（真实 Web 角色）执行查询，用 cleanup 连接触发真实到期软删。
 * 断言全部按 ownerId 过滤，不假设整库只有本夹具的数据。
 */
async function checkStudioHistoryVisibility({ runtimePool, cleanupPool, owner, record } = {}) {
    assert.ok(owner && typeof owner.query === 'function', 'owner client is required');
    assert.ok(runtimePool && typeof runtimePool.query === 'function', 'runtime pool is required');
    assert.ok(cleanupPool && typeof cleanupPool.query === 'function', 'cleanup pool is required');
    assert.equal(typeof record, 'function', 'record is required');

    const ownerId = randomUUID();
    const expiredOwnerAsset = randomUUID();
    const userDeletedAsset = randomUUID();
    const referencedAsset = randomUUID();
    const liveAsset = randomUUID();

    // 三个成功任务按 created_at 递减排布，方便断言顺序；分钟数用库内时钟计算，避免宿主与容器时钟偏差。
    const taskIds = { liveTask: randomUUID(), expiredTask: randomUUID(), deletedTask: randomUUID() };
    const referenceTaskId = randomUUID();

    const keyFor = (assetId) => `users/${ownerId}/assets/${assetId}`;

    // 1) 素材：可用 / 已到期（待真实软删）/ 用户主动删除 / 已到期但仍被活跃任务引用。
    await owner.query(
        `INSERT INTO assets(id,owner_id,media_type,mime_type,size_bytes,storage_key,status,expires_at)
         VALUES
            ($1::uuid,$5::uuid,'image','image/png',10,$6,'ready',clock_timestamp()+interval '7 days'),
            ($2::uuid,$5::uuid,'image','image/png',10,$7,'ready',clock_timestamp()-interval '1 hour'),
            ($3::uuid,$5::uuid,'image','image/png',10,$8,'ready',clock_timestamp()+interval '7 days'),
            ($4::uuid,$5::uuid,'image','image/png',10,$9,'ready',clock_timestamp()-interval '1 hour')`,
        [liveAsset, expiredOwnerAsset, userDeletedAsset, referencedAsset, ownerId,
            keyFor(liveAsset), keyFor(expiredOwnerAsset), keyFor(userDeletedAsset), keyFor(referencedAsset)],
    );

    // 2) 用户主动删除：deleted_at 早于 expires_at，删除意图不该回显成墓碑。
    await owner.query(
        "UPDATE assets SET status='deleted',deleted_at=clock_timestamp() WHERE id=$1::uuid",
        [userDeletedAsset],
    );

    // 3) 三个成功任务：resultUrl 必须与资产内容地址一致，否则查询会把它排除。
    const insertTask = async (taskId, assetId, prompt, minutesAgo) => {
        await owner.query(
            `INSERT INTO generation_tasks(id,owner_id,idempotency_key,request_fingerprint,task_type,payload,
                                          status,result,created_at,updated_at,completed_at)
             VALUES($1::uuid,$2::uuid,$3,$4,'image.generate',$5::jsonb,'succeeded',$6::jsonb,
                    clock_timestamp()-make_interval(mins => $7::int),
                    clock_timestamp()-make_interval(mins => $7::int),
                    clock_timestamp()-make_interval(mins => $7::int))`,
            [taskId, ownerId, `accept-history-${taskId}`, fingerprint(),
                JSON.stringify({ prompt, logicalModelId: 'fixture-image' }),
                JSON.stringify({ archive: 'ready', assetId, resultUrl: `/api/assets/${assetId}/content` }),
                minutesAgo],
        );
    };
    await insertTask(taskIds.liveTask, liveAsset, '可用提示词', 4);
    await insertTask(taskIds.expiredTask, expiredOwnerAsset, '过期提示词', 3);
    await insertTask(taskIds.deletedTask, userDeletedAsset, '主动删除提示词', 2);

    // 4) 活跃输入引用：让 referencedAsset 在到期后仍被任务占用。
    await owner.query(
        `INSERT INTO generation_tasks(id,owner_id,idempotency_key,request_fingerprint,task_type,payload)
         VALUES($1::uuid,$2::uuid,$3,$4,'image.edit','{}'::jsonb)`,
        [referenceTaskId, ownerId, `accept-history-ref-${referenceTaskId}`, fingerprint()],
    );
    await owner.query(
        `INSERT INTO task_input_assets(task_id,owner_id,asset_id,input_role)
         VALUES($1::uuid,$2::uuid,$3::uuid,'source_image')`,
        [referenceTaskId, ownerId, referencedAsset],
    );
    record('历史占位验收：已写入可用、已过期、主动删除、仍被引用的四类合成素材', 'passed');

    // 5) 查询前的基线：主动删除的条目已从历史消失，其余两条照常可用。
    const service = createTaskQueryService({ pool: runtimePool });
    const before = await service.listStudioHistory({ ownerId, media: 'image', limit: '10' });
    assert.deepEqual(before.items.map((item) => item.id), [taskIds.expiredTask, taskIds.liveTask],
        '查询前：主动删除的任务不应出现在历史里，其余两条按时间倒序');
    assert.equal(before.items.every((item) => item.assetAvailable === true), true);
    record('历史占位验收：runtime 角色可执行历史查询，用户主动删除的条目已消失', 'passed');

    // 6) 真实到期软删：只有「已到期且无活跃引用」的那一个资产会被处理，仍被引用的那个保持 ready。
    const expired = await expireAssets({ pool: cleanupPool, batchSize: 50 });
    assert.ok(expired.expired.includes(expiredOwnerAsset), '已到期且无引用的资产应被软删');
    assert.equal(expired.expired.includes(referencedAsset), false, '仍被活跃任务引用的资产不得被软删');
    assert.equal(expired.expired.includes(liveAsset), false, '未到期资产不得被软删');

    const softDeleted = (await owner.query(
        'SELECT status,expires_at,deleted_at FROM assets WHERE id=$1::uuid', [expiredOwnerAsset],
    )).rows[0];
    assert.equal(softDeleted.status, 'deleted');
    // 判据的核心：真实软删路径必须产生 expires_at <= deleted_at，否则历史里留不下墓碑。
    assert.ok(softDeleted.expires_at <= softDeleted.deleted_at,
        '到期软删应保证 expires_at <= deleted_at，判据才成立');
    assert.equal((await owner.query('SELECT status FROM assets WHERE id=$1::uuid', [referencedAsset])).rows[0].status, 'ready');
    record('真实PG到期软删：过期且无引用的资产被软删，仍被引用与未到期的保持不变', 'passed');

    // 7) 软删之后：过期条目留在历史里但标记不可用；主动删除的仍不出现；仍被引用的继续可用。
    const after = await service.listStudioHistory({ ownerId, media: 'image', limit: '10' });
    assert.deepEqual(after.items.map((item) => item.id),
        [taskIds.expiredTask, taskIds.liveTask], '过期条目应保留为占位，按时间倒序排在可用条目之前');
    const expiredItem = after.items.find((item) => item.id === taskIds.expiredTask);
    const liveItem = after.items.find((item) => item.id === taskIds.liveTask);
    assert.equal(expiredItem.assetAvailable, false, '过期条目必须标记 assetAvailable=false');
    assert.equal(expiredItem.prompt, '过期提示词', '占位必须保留提示词，用户才能确认当时生成了什么');
    assert.equal(expiredItem.assetId, expiredOwnerAsset);
    assert.equal(liveItem.assetAvailable, true);

    // 8) 媒体过滤不会把图片任务漏进视频历史。
    const videoHistory = await service.listStudioHistory({ ownerId, media: 'video', limit: '10' });
    assert.deepEqual(videoHistory.items, []);
    record('真实PG历史投影：过期条目保留占位并标记不可用，用户删除不出墓碑，视频过滤不串味', 'passed');
}

module.exports = { checkStudioHistoryVisibility };
