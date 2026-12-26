'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const { createTask } = require('../lib/server/worker/taskQueue');
const {
    CONTRACT_VERSION,
    TASK_TYPE_INPUT_ROLES,
    assertTaskTypeInputs,
    attachInputAssets,
    loadTaskInputAsset,
    lockInputAssets,
    normalizeInputAssets,
    releaseInputAssets,
} = require('../lib/server/tasks/taskInputAssets');

const OWNER = '11111111-1111-4111-8111-111111111111';
const TASK = '22222222-2222-4222-8222-222222222222';
const IMAGE_A = '33333333-3333-4333-8333-333333333333';
const VIDEO_B = '55555555-5555-4555-8555-555555555555';

function scripted(...results) {
    const calls = [];
    return {
        calls,
        async query(text, values) {
            calls.push({ text, values });
            const next = results[calls.length - 1];
            if (next instanceof Error) throw next;
            return next ?? { rowCount: 0, rows: [] };
        },
    };
}

test('输入素材在进入 SQL 之前规范化：按 assetId 排序并拒绝重复角色', () => {
    const ordered = normalizeInputAssets([
        { role: 'source_video', assetId: VIDEO_B },
        { role: 'source_image', assetId: IMAGE_A },
    ]);
    // 排序是加锁顺序的前提：两个任务交叉引用同一批素材时才不会互相等待。
    assert.deepEqual(ordered.map((entry) => entry.role), ['source_image', 'source_video']);
    assert.deepEqual(ordered.map((entry) => entry.assetId), [IMAGE_A, VIDEO_B]);

    assert.deepEqual(normalizeInputAssets(undefined), []);
    assert.deepEqual(normalizeInputAssets(null), []);

    const invalid = [
        'not-an-array',
        [{ role: 'source_image', assetId: IMAGE_A }, { role: 'source_image', assetId: VIDEO_B }],
        [{ role: 'reference_audio', assetId: IMAGE_A }],
        [{ role: 'source_image', assetId: 'not-a-uuid' }],
        [{ role: 'source_image' }],
        [{ role: 'source_image', assetId: IMAGE_A, url: 'https://example.test/a.png' }],
        [null],
    ];
    for (const value of invalid) {
        assert.throws(() => normalizeInputAssets(value), TypeError);
    }
});

test('任务类型未声明输入能力时，带素材在提交前被拒绝', () => {
    // 只有 image.edit 声明了 source_image；I2V/V2V 仍未声明，任何引用都必须失败关闭。
    // 注意这只是「契约声明」，开放与否由 SUPPORTED_TASK_TYPES 决定（见 imageEditPayload.test.js）。
    assert.deepEqual(Object.keys(TASK_TYPE_INPUT_ROLES), ['image.edit']);
    assert.deepEqual(assertTaskTypeInputs('video.generate', undefined), []);

    for (const taskType of ['video.generate', 'video.generate_from_image', 'video.edit', 'image.generate']) {
        assert.throws(
            () => assertTaskTypeInputs(taskType, [{ role: 'source_image', assetId: IMAGE_A }]),
            (error) => error.code === 'TASK_INPUTS_UNSUPPORTED' && error.status === 409,
        );
    }
});

test('锁定素材按 assetId 顺序执行 FOR SHARE，并折叠「不属于本人 / 已删除 / 未就绪」', async () => {
    const client = scripted({
        rows: [
            { id: IMAGE_A, media_type: 'image', status: 'ready', deleted_at: null },
            { id: VIDEO_B, media_type: 'video', status: 'ready', deleted_at: null },
        ],
    });
    const ordered = await lockInputAssets(client, {
        ownerId: OWNER,
        inputAssets: [{ role: 'source_video', assetId: VIDEO_B }, { role: 'source_image', assetId: IMAGE_A }],
    });
    assert.equal(ordered.length, 2);
    assert.match(client.calls[0].text, /ORDER BY id\s+FOR SHARE/s);
    // 归属在 WHERE 里：别人的素材在这一步就表现为「不存在」，不会区分 403 与 404。
    assert.match(client.calls[0].text, /WHERE owner_id = \$1::uuid AND id = ANY\(\$2::uuid\[\]\)/);
    assert.deepEqual(client.calls[0].values, [OWNER, [IMAGE_A, VIDEO_B]]);

    const cases = [
        [{ rows: [] }, 'INPUT_ASSET_UNAVAILABLE'],
        [{ rows: [{ id: IMAGE_A, media_type: 'image', status: 'deleted', deleted_at: new Date() }] }, 'INPUT_ASSET_UNAVAILABLE'],
        [{ rows: [{ id: IMAGE_A, media_type: 'image', status: 'pending', deleted_at: null }] }, 'INPUT_ASSET_UNAVAILABLE'],
        [{ rows: [{ id: IMAGE_A, media_type: 'image', status: 'ready', deleted_at: new Date() }] }, 'INPUT_ASSET_UNAVAILABLE'],
        [{ rows: [{ id: IMAGE_A, media_type: 'video', status: 'ready', deleted_at: null }] }, 'INPUT_ASSET_MEDIA_MISMATCH'],
    ];
    for (const [result, code] of cases) {
        await assert.rejects(
            lockInputAssets(scripted(result), { ownerId: OWNER, inputAssets: [{ role: 'source_image', assetId: IMAGE_A }] }),
            (error) => error.code === code,
        );
    }
});

test('引用写入每条素材一行，版本固定且不返回行', async () => {
    const client = scripted();
    const count = await attachInputAssets(client, {
        taskId: TASK,
        ownerId: OWNER,
        inputAssets: [{ role: 'source_image', assetId: IMAGE_A }, { role: 'source_video', assetId: VIDEO_B }],
    });
    assert.equal(count, 2);
    assert.equal(client.calls.length, 2);
    assert.match(client.calls[0].text, /INSERT INTO task_input_assets/);
    assert.doesNotMatch(client.calls[0].text, /RETURNING/);
    assert.deepEqual(client.calls[0].values, [TASK, OWNER, IMAGE_A, 'source_image', CONTRACT_VERSION]);
    assert.deepEqual(client.calls[1].values, [TASK, OWNER, VIDEO_B, 'source_video', CONTRACT_VERSION]);
});

test('释放只写时间与固定原因，重复释放不报错', async () => {
    const client = scripted({ rowCount: 2, rows: [] }, { rowCount: 0, rows: [] });
    assert.equal(await releaseInputAssets(client, { taskId: TASK, ownerId: OWNER, reason: 'succeeded' }), 2);
    assert.equal(await releaseInputAssets(client, { taskId: TASK, ownerId: OWNER, reason: 'cancelled' }), 0);
    assert.match(client.calls[0].text, /SET released_at = now\(\), release_reason = \$3/);
    assert.match(client.calls[0].text, /released_at IS NULL/);
    assert.deepEqual(client.calls[0].values, [TASK, OWNER, 'succeeded']);

    // 原因受数据库 CHECK 约束限制，应用层先拒绝，避免把 23514 当业务错误暴露出去。
    await assert.rejects(
        releaseInputAssets(scripted(), { taskId: TASK, ownerId: OWNER, reason: 'expired' }),
        TypeError,
    );
});

test('Worker 读取同时要求引用未释放、素材 ready 且未删除', async () => {
    const client = scripted({ rows: [{ asset_id: IMAGE_A, input_role: 'source_image', storage_key: 'users/x/assets/a.png' }] });
    const asset = await loadTaskInputAsset(client, { taskId: TASK, ownerId: OWNER, inputRole: 'source_image' });
    assert.equal(asset.storage_key, 'users/x/assets/a.png');
    const sql = client.calls[0].text;
    assert.match(sql, /JOIN generation_tasks AS t\s+ON t\.id = r\.task_id AND t\.owner_id = r\.owner_id/);
    assert.match(sql, /r\.released_at IS NULL/);
    assert.match(sql, /a\.status = 'ready' AND a\.deleted_at IS NULL/);

    const missing = await loadTaskInputAsset(scripted({ rows: [] }), {
        taskId: TASK, ownerId: OWNER, inputRole: 'source_video',
    });
    assert.equal(missing, null);
});

test('建任务时在同一事务里先建任务、再锁素材、最后写引用', async () => {
    const pool = {
        calls: [],
        async connect() {
            return {
                async query(text, values) {
                    pool.calls.push({ text, values });
                    if (/^(BEGIN|COMMIT|ROLLBACK)$/.test(text)) return { rowCount: 0, rows: [] };
                    if (text.startsWith('INSERT INTO generation_tasks')) {
                        return { rowCount: 1, rows: [{ id: TASK, owner_id: OWNER, status: 'queued' }] };
                    }
                    if (text.startsWith('SELECT id, media_type')) {
                        return { rowCount: 1, rows: [{ id: IMAGE_A, media_type: 'image', status: 'ready', deleted_at: null }] };
                    }
                    return { rowCount: 1, rows: [] };
                },
                release() {},
            };
        },
    };

    const result = await createTask(pool, {
        ownerId: OWNER,
        idempotencyKey: 'input-asset-test-key',
        requestFingerprint: 'a'.repeat(64),
        taskType: 'video.generate',
        payload: { logicalModelId: 'logical-model', prompt: 'x', durationMs: 4000 },
        inputAssets: [{ role: 'source_image', assetId: IMAGE_A }],
    });
    assert.equal(result.inserted, true);

    const statements = pool.calls.map((call) => call.text);
    const taskInsert = statements.findIndex((text) => text.startsWith('INSERT INTO generation_tasks'));
    const assetLock = statements.findIndex((text) => text.startsWith('SELECT id, media_type'));
    const referenceInsert = statements.findIndex((text) => text.startsWith('INSERT INTO task_input_assets'));
    // 锁必须夹在「任务已建」与「引用已写」之间：任务插入本身不暴露输入，
    // 而引用一旦落库，软删除就会被 0043 触发器挡住。
    assert.ok(taskInsert >= 0 && assetLock > taskInsert && referenceInsert > assetLock);
    assert.ok(statements.indexOf('COMMIT') > referenceInsert);
});

test('幂等重放不再校验素材：调用方事后删掉那张图也不影响返回原任务', async () => {
    const pool = {
        calls: [],
        async connect() {
            return {
                async query(text, values) {
                    pool.calls.push({ text, values });
                    if (/^(BEGIN|COMMIT|ROLLBACK)$/.test(text)) return { rowCount: 0, rows: [] };
                    if (text.startsWith('INSERT INTO generation_tasks')) return { rowCount: 0, rows: [] };
                    if (text.startsWith('SELECT * FROM generation_tasks')) {
                        return { rowCount: 1, rows: [{ id: TASK, owner_id: OWNER, status: 'queued' }] };
                    }
                    return { rowCount: 0, rows: [] };
                },
                release() {},
            };
        },
    };

    const result = await createTask(pool, {
        ownerId: OWNER,
        idempotencyKey: 'input-asset-replay-key',
        requestFingerprint: 'b'.repeat(64),
        taskType: 'video.generate',
        payload: { logicalModelId: 'logical-model', prompt: 'x', durationMs: 4000 },
        inputAssets: [{ role: 'source_image', assetId: IMAGE_A }],
    });
    assert.equal(result.inserted, false);
    const statements = pool.calls.map((call) => call.text);
    assert.ok(!statements.some((text) => text.startsWith('SELECT id, media_type')));
    assert.ok(!statements.some((text) => text.startsWith('INSERT INTO task_input_assets')));
});
