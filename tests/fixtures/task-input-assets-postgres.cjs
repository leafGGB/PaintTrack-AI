'use strict';

/**
 * 0043 的隔离 PostgreSQL 验收。
 *
 * 替身测试只能证明「代码按顺序调用了这些语句」，证明不了：
 *   - `FOR SHARE` 真的让软删除阻塞到提交之后；
 *   - 触发器在**运行角色**身份下真的拒绝删除（SECURITY DEFINER 是否有效）；
 *   - worker 的列级授权刚好够 `loadTaskInputAsset` 用（少一列就是 42501）；
 *   - cleanup 的活跃引用子查询在真实权限下能跑（多 join 一列就 42501）。
 *
 * 这些恰好是「测试全绿但生产第一次运行就炸」的高发区，所以必须落到真实库。
 */

const assert = require('node:assert/strict');
const { randomUUID } = require('node:crypto');
const { drizzle } = require('drizzle-orm/node-postgres');
const { createTask } = require('../../lib/server/worker/taskQueue');
const {
    attachInputAssets,
    loadTaskInputAsset,
    lockInputAssets,
    releaseInputAssets,
} = require('../../lib/server/tasks/taskInputAssets');
const { softDeleteOwnedAsset } = require('../../lib/server/authorization');
const { purgeDeletedAssets } = require('../../lib/server/assetPurge');
const { MemoryObjectStore } = require('../../lib/server/storage/memoryObjectStore');

const HOUR = 60 * 60 * 1000;

async function seedReadyAsset(owner, { ownerId, mediaType }) {
    const id = randomUUID();
    const storageKey = `users/${ownerId}/assets/${id}`;
    const mimeType = mediaType === 'image' ? 'image/png' : 'video/mp4';
    await owner.query(
        `INSERT INTO assets(id,owner_id,media_type,mime_type,size_bytes,storage_key,status)
         VALUES($1::uuid,$2::uuid,$3,$4,$5,$6,'ready')`,
        [id, ownerId, mediaType, mimeType, 1024, storageKey],
    );
    return { id, storageKey };
}

async function seedTask(owner, { ownerId, taskType = 'video.generate_from_image', idempotencyKey = `accept-${randomUUID()}`, payload = {} } = {}) {
    const id = randomUUID();
    await owner.query(
        `INSERT INTO generation_tasks(id,owner_id,idempotency_key,request_fingerprint,task_type,payload)
         VALUES($1::uuid,$2::uuid,$3,$4,$5,$6::jsonb)`,
        [id, ownerId, idempotencyKey, 'a'.repeat(64), taskType, JSON.stringify(payload)],
    );
    return id;
}

/**
 * 让一个「已删除但仍有活跃引用」的行存在。
 *
 * 正常路径造不出来（触发器会挡住），只能用表属主先删再补引用——这正是要防的场景：
 * 触发器上线前删掉的历史行、或运维手工改成 deleted 的行，清理器绝不能把对象删掉。
 */
async function seedLegacyDeletedWithActiveReference(owner, { ownerId, assetId }) {
    await owner.query(
        "UPDATE assets SET status='deleted',deleted_at=clock_timestamp()-interval '2 hours' WHERE id=$1::uuid",
        [assetId],
    );
    const taskId = await seedTask(owner, { ownerId, taskType: 'video.generate_from_image' });
    await owner.query(
        `INSERT INTO task_input_assets(task_id,owner_id,asset_id,input_role)
         VALUES($1::uuid,$2::uuid,$3::uuid,'source_image')`,
        [taskId, ownerId, assetId],
    );
}

async function checkTaskInputAssets({ runtimePool, workerPool, cleanupPool, owner, record }) {
    assert.ok(owner && typeof owner.query === 'function', 'owner client is required');
    const ownerId = randomUUID();
    const strangerId = randomUUID();
    const runtime = drizzle(runtimePool);

    // ---------- 1) 提交事务：锁素材 -> 写引用，都在同一事务内 ----------
    const image = await seedReadyAsset(owner, { ownerId, mediaType: 'image' });
    const strangerImage = await seedReadyAsset(owner, { ownerId: strangerId, mediaType: 'image' });

    // 别人的素材表现为「不存在」，不区分 404/403；媒体类型不符单独给码。
    // 两次校验都必须用**同一个连接**开事务：pool.query('BEGIN') 与随后的
    // lockInputAssets(pool) 会落到不同连接上，看起来在测事务，其实什么都没测。
    const lockOnFreshConnection = async (inputAssets) => {
        const client = await runtimePool.connect();
        try {
            await client.query('BEGIN');
            await lockInputAssets(client, { ownerId, inputAssets });
        } finally {
            await client.query('ROLLBACK').catch(() => {});
            client.release();
        }
    };

    await assert.rejects(
        lockOnFreshConnection([{ role: 'source_image', assetId: strangerImage.id }]),
        (error) => error.code === 'INPUT_ASSET_UNAVAILABLE',
    );
    await assert.rejects(
        lockOnFreshConnection([{ role: 'source_video', assetId: image.id }]),
        (error) => error.code === 'INPUT_ASSET_MEDIA_MISMATCH',
    );
    record('真实PG提交侧：跨账号素材折叠为不可用、媒体类型不符返回专用码', 'passed');

    const idempotencyKey = `accept-input-${randomUUID()}`;
    const fingerprint = 'b'.repeat(64);
    const createArgs = {
        ownerId,
        idempotencyKey,
        requestFingerprint: fingerprint,
        taskType: 'video.generate_from_image',
        payload: { prompt: 'acceptance probe', imageAssetId: image.id, durationMs: 4000 },
        inputAssets: [{ role: 'source_image', assetId: image.id }],
    };
    const created = await createTask(runtimePool, createArgs);
    assert.equal(created.inserted, true);
    const referenceRows = await owner.query(
        'SELECT task_id,owner_id,asset_id,input_role,contract_version,released_at FROM task_input_assets WHERE task_id=$1::uuid',
        [created.task.id],
    );
    assert.equal(referenceRows.rows.length, 1);
    assert.equal(referenceRows.rows[0].asset_id, image.id);
    assert.equal(referenceRows.rows[0].input_role, 'source_image');
    assert.equal(referenceRows.rows[0].contract_version, 1);
    assert.equal(referenceRows.rows[0].released_at, null);
    record('真实PG提交：任务与引用在同一事务落库，contract_version=1、引用未释放', 'passed');

    // ---------- 2) 幂等重放：不重复建引用，也不重新校验素材 ----------
    const replay = await createTask(runtimePool, createArgs);
    assert.equal(replay.inserted, false);
    assert.equal(replay.task.id, created.task.id);
    const afterReplay = await owner.query(
        'SELECT count(*)::int AS count FROM task_input_assets WHERE task_id=$1::uuid',
        [created.task.id],
    );
    assert.equal(afterReplay.rows[0].count, 1);

    // 关键分支：先释放引用并让素材变成不可用，再用同一幂等键重放。
    // 正确语义是「返回原任务」，而不是 INPUT_ASSET_UNAVAILABLE——重放不该重新做能力校验。
    assert.equal(
        await releaseInputAssets(workerPool, { taskId: created.task.id, ownerId, reason: 'failed' }),
        1,
    );
    await owner.query("UPDATE assets SET status='deleted',deleted_at=now() WHERE id=$1::uuid", [image.id]);
    const replayAfterDelete = await createTask(runtimePool, createArgs);
    assert.equal(replayAfterDelete.inserted, false);
    assert.equal(replayAfterDelete.task.id, created.task.id);
    record('真实PG幂等重放：不重复建引用，且素材已删除仍返回原任务（不重新校验）', 'passed');

    // ---------- 3) 软删除的错误翻译：P0001 -> ASSET_IN_USE ----------
    const guarded = await seedReadyAsset(owner, { ownerId, mediaType: 'image' });
    const guardedTaskId = await seedTask(owner, { ownerId });
    await owner.query(
        `INSERT INTO task_input_assets(task_id,owner_id,asset_id,input_role)
         VALUES($1::uuid,$2::uuid,$3::uuid,'source_image')`,
        [guardedTaskId, ownerId, guarded.id],
    );
    await assert.rejects(
        softDeleteOwnedAsset(runtime, { id: ownerId, role: 'user' }, guarded.id),
        (error) => error.code === 'ASSET_IN_USE',
    );
    const stillReady = await owner.query('SELECT status,deleted_at FROM assets WHERE id=$1::uuid', [guarded.id]);
    assert.equal(stillReady.rows[0].status, 'ready');
    assert.equal(stillReady.rows[0].deleted_at, null);
    record('真实PG软删除：活跃引用触发 P0001 并被翻译为 ASSET_IN_USE，素材保持 ready', 'passed');

    // ---------- 4) 行锁：提交事务未提交时，软删除必须阻塞 ----------
    // 用生产函数（lockInputAssets/attachInputAssets）而不是手抄 SQL，
    // 否则测的是「我抄的语句」，不是「代码实际执行的语句」。
    const concurrent = await seedReadyAsset(owner, { ownerId, mediaType: 'image' });
    const writer = await runtimePool.connect();
    const deleter = await runtimePool.connect();
    try {
        await writer.query('BEGIN');
        // 不显式写 id：运行角色没有被授予 id 列的 INSERT 权限（id 走列默认值），
        // 手写 id 会得到 42501——看起来像"授权漏了"，其实是不该由调用方决定主键。
        const insertedTask = await writer.query(
            `INSERT INTO generation_tasks(owner_id,idempotency_key,request_fingerprint,task_type,payload)
             VALUES($1::uuid,$2,$3,'video.generate_from_image','{}'::jsonb)
             RETURNING id`,
            [ownerId, `accept-lock-${randomUUID()}`, 'c'.repeat(64)],
        );
        const concurrentTaskId = insertedTask.rows[0].id;
        await lockInputAssets(writer, { ownerId, inputAssets: [{ role: 'source_image', assetId: concurrent.id }] });
        await attachInputAssets(writer, { taskId: concurrentTaskId, ownerId, inputAssets: [{ role: 'source_image', assetId: concurrent.id }] });

        const deleteOutcome = softDeleteOwnedAsset(drizzle(deleter), { id: ownerId, role: 'user' }, concurrent.id)
            .then(() => ({ ok: true }), (error) => ({ ok: false, code: error.code }));
        const raced = await Promise.race([
            deleteOutcome,
            new Promise((resolve) => setTimeout(() => resolve('still-blocked'), 400)),
        ]);
        assert.equal(raced, 'still-blocked', '写入事务持有 FOR SHARE 时，软删除必须阻塞而不是抢先成功');

        await writer.query('COMMIT');
        const outcome = await deleteOutcome;
        assert.equal(outcome.ok, false, '提交后软删除必须被活跃引用拒绝');
        assert.equal(outcome.code, 'ASSET_IN_USE');
    } finally {
        await writer.query('ROLLBACK').catch(() => {});
        writer.release();
        deleter.release();
    }
    record('真实PG并发：提交事务持锁期间软删除阻塞；提交后软删除被拒绝，只有一方成功', 'passed');

    // ---------- 5) 释放后软删除恢复可用 ----------
    const releasable = await seedReadyAsset(owner, { ownerId, mediaType: 'image' });
    const releasableTaskId = await seedTask(owner, { ownerId });
    await owner.query(
        `INSERT INTO task_input_assets(task_id,owner_id,asset_id,input_role)
         VALUES($1::uuid,$2::uuid,$3::uuid,'source_image')`,
        [releasableTaskId, ownerId, releasable.id],
    );
    assert.equal(await releaseInputAssets(workerPool, { taskId: releasableTaskId, ownerId, reason: 'succeeded' }), 1);
    // 重复释放幂等：命中 0 行而不是报错。
    assert.equal(await releaseInputAssets(workerPool, { taskId: releasableTaskId, ownerId, reason: 'succeeded' }), 0);
    const deleted = await softDeleteOwnedAsset(runtime, { id: ownerId, role: 'user' }, releasable.id);
    assert.equal(deleted.status, 'deleted');
    record('真实PG释放：Worker 可写释放列且重复释放幂等；释放后软删除恢复可用', 'passed');

    // ---------- 6) Worker 读取：列级授权刚好够用 ----------
    const workerImage = await seedReadyAsset(owner, { ownerId, mediaType: 'image' });
    const workerTaskId = await seedTask(owner, { ownerId });
    await owner.query(
        `INSERT INTO task_input_assets(task_id,owner_id,asset_id,input_role)
         VALUES($1::uuid,$2::uuid,$3::uuid,'source_image')`,
        [workerTaskId, ownerId, workerImage.id],
    );
    const loaded = await loadTaskInputAsset(workerPool, { taskId: workerTaskId, ownerId, inputRole: 'source_image' });
    assert.ok(loaded, 'Worker 必须能读到引用与对象定位列');
    assert.equal(loaded.asset_id, workerImage.id);
    assert.equal(loaded.contract_version, 1);
    assert.equal(loaded.storage_key, workerImage.storageKey);
    assert.equal(loaded.media_type, 'image');
    // 跨 owner 读取被双重复核挡住。
    assert.equal(await loadTaskInputAsset(workerPool, { taskId: workerTaskId, ownerId: strangerId, inputRole: 'source_image' }), null);
    record('真实PG Worker读取：能拿到 asset_id/contract_version/storage_key，跨账号返回 null', 'passed');

    // Web 角色没有引用表的 SELECT：这正是「assetId 必须进 payload」的原因——
    // 提交时无法回读已有引用，去重只能依赖幂等指纹。
    await assert.rejects(
        runtimePool.query('SELECT count(*) FROM task_input_assets'),
        (error) => error.code === '42501',
    );
    record('真实PG Web角色：无法读回引用表，幂等指纹必须覆盖 assetId', 'passed');

    // ---------- 7) 清理：活跃引用挡住物理删除 ----------
    const store = new MemoryObjectStore();
    const free = await seedReadyAsset(owner, { ownerId, mediaType: 'image' });
    const legacy = await seedReadyAsset(owner, { ownerId, mediaType: 'image' });
    await store.putObject({ key: free.storageKey, body: Buffer.from('free'), acl: 'private' });
    await store.putObject({ key: legacy.storageKey, body: Buffer.from('legacy'), acl: 'private' });
    await owner.query(
        "UPDATE assets SET status='deleted',deleted_at=clock_timestamp()-interval '2 hours' WHERE id=$1::uuid",
        [free.id],
    );
    await seedLegacyDeletedWithActiveReference(owner, { ownerId, assetId: legacy.id });

    const purge = await purgeDeletedAssets({ pool: cleanupPool, objectStore: store, retentionMs: 30 * 60 * 1000 });
    assert.ok(purge.purged.some((item) => item.id === free.id), '无引用的已删除资产应被清理');
    assert.equal(purge.purged.some((item) => item.id === legacy.id), false, '仍有活跃引用的行不得被认领');
    assert.equal(await store.hasObject({ key: legacy.storageKey }), true, '对象一旦删除无法恢复，必须还在');
    assert.equal(await store.hasObject({ key: free.storageKey }), false);
    const legacyRow = await owner.query('SELECT purged_at FROM assets WHERE id=$1::uuid', [legacy.id]);
    assert.equal(legacyRow.rows[0].purged_at, null);
    record('真实PG清理：cleanup 角色可用活跃引用子查询，被引用对象不被物理删除', 'passed');

    // ---------- 8) 数据库不变量：跨账号引用与非法释放原因 ----------
    const otherOwnerTaskId = await seedTask(owner, { ownerId: strangerId });
    await assert.rejects(
        owner.query(
            `INSERT INTO task_input_assets(task_id,owner_id,asset_id,input_role)
             VALUES($1::uuid,$2::uuid,$3::uuid,'source_image')`,
            [otherOwnerTaskId, ownerId, image.id],
        ),
        (error) => error.code === '23503',
        '任务与素材必须属于同一 owner（复合外键）',
    );
    await assert.rejects(
        owner.query(
            `UPDATE task_input_assets SET released_at=now(),release_reason='whatever'
              WHERE task_id=$1::uuid`,
            [workerTaskId],
        ),
        (error) => error.code === '23514',
        '释放原因受 CHECK 约束',
    );
    record('真实PG不变量：跨账号引用被复合外键拒绝，释放原因受 CHECK 约束', 'passed');
}

module.exports = { checkTaskInputAssets };
