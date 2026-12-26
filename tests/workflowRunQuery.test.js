const test = require('node:test');
const assert = require('node:assert/strict');
const { createWorkflowRunQueryService } = require('../lib/server/workflowRunQuery');

const OWNER = '00000000-0000-4000-8000-0000000000a1';
const OTHER_OWNER = '00000000-0000-4000-8000-0000000000a2';
const RUN_ID = '00000000-0000-4000-8000-0000000000b1';
const TASK_ID = '00000000-0000-4000-8000-0000000000c1';
const ASSET_ID = '00000000-0000-4000-8000-0000000000d1';

function scriptedPool(results) {
    const calls = [];
    return {
        calls,
        async query(text, values) {
            calls.push({ text, values });
            const next = results.shift();
            if (next instanceof Error) throw next;
            return next || { rowCount: 0, rows: [] };
        },
    };
}

function runRow(overrides = {}) {
    return {
        run_id: RUN_ID,
        template_id: 'builtin.image.basic',
        template_version: 1,
        task_id: TASK_ID,
        output_asset_id: ASSET_ID,
        created_at: new Date('2026-12-23T05:00:00Z'),
        ...overrides,
    };
}

function taskRow(overrides = {}) {
    return {
        id: TASK_ID,
        task_type: 'image.generate',
        status: 'succeeded',
        created_at: new Date('2026-12-23T05:00:00Z'),
        updated_at: new Date('2026-12-23T05:01:00Z'),
        completed_at: new Date('2026-12-23T05:01:00Z'),
        cancel_requested_at: null,
        result: {
            kind: 'asset',
            mediaType: 'image',
            archive: 'ready',
            assetId: ASSET_ID,
            resultUrl: `/api/assets/${ASSET_ID}/content`,
            provider: 'secret-provider-name',
            upstreamUrl: 'https://private.example/result',
        },
        last_error: null,
        owner_id: OTHER_OWNER,
        payload: { prompt: 'private prompt' },
        route_snapshot: { upstreamModelName: 'private-model' },
        ...overrides,
    };
}

function rowResult(row) {
    return { rowCount: row ? 1 : 0, rows: row ? [row] : [] };
}

test('工作流详情按 session owner 读取 run/task/asset，返回固定公开投影与本地内容地址', async () => {
    const pool = scriptedPool([
        rowResult(runRow()),
        rowResult(taskRow()),
        rowResult({ id: ASSET_ID }),
    ]);
    const detail = await createWorkflowRunQueryService({ pool }).get({ ownerId: OWNER, runId: RUN_ID });

    assert.deepEqual(detail, {
        run: {
            id: RUN_ID,
            templateId: 'builtin.image.basic',
            templateVersion: 1,
            taskId: TASK_ID,
            createdAt: new Date('2026-12-23T05:00:00Z'),
        },
        task: {
            id: TASK_ID,
            taskType: 'image.generate',
            status: 'succeeded',
            createdAt: new Date('2026-12-23T05:00:00Z'),
            updatedAt: new Date('2026-12-23T05:01:00Z'),
            completedAt: new Date('2026-12-23T05:01:00Z'),
            cancelRequestedAt: null,
            errorCode: null,
        },
        result: { status: 'available', reason: null, assetId: ASSET_ID, contentUrl: `/api/assets/${ASSET_ID}/content` },
    });
    assert.deepEqual(pool.calls.map((call) => call.values), [[OWNER, RUN_ID], [TASK_ID, OWNER], [ASSET_ID, OWNER]]);
    assert.match(pool.calls[0].text, /workflow_runs_read\(\$1::uuid, \$2::uuid/);
    assert.match(pool.calls[1].text, /WHERE id = \$1::uuid AND owner_id = \$2::uuid/);
    assert.match(pool.calls[2].text, /id = \$1::uuid AND owner_id = \$2::uuid/);
    assert.match(pool.calls[2].text, /status = 'ready' AND deleted_at IS NULL/);
    assert.match(pool.calls[2].text, /media_type = 'image'/);
    assert.doesNotMatch(pool.calls.map((call) => call.text).join(' '), /\bJOIN\b|storage_key\s*,|route_snapshot|payload/);
    assert.doesNotMatch(JSON.stringify(detail), /secret-provider-name|private\.example|private prompt|upstreamModelName|storage_key/);
});

test('queued/running 与失败/取消依 task 状态投影，unknown 只作为固定错误码', async () => {
    for (const status of ['queued', 'running']) {
        const pool = scriptedPool([rowResult(runRow()), rowResult(taskRow({ status, result: null,
            last_error: status === 'running' ? 'PROVIDER_SUBMISSION_UNKNOWN: upstream detail' : null }))]);
        const detail = await createWorkflowRunQueryService({ pool }).get({ ownerId: OWNER, runId: RUN_ID });
        assert.equal(detail.task.status, status);
        assert.equal(detail.task.errorCode, status === 'running' ? 'PROVIDER_SUBMISSION_UNKNOWN' : null);
        assert.deepEqual(detail.result, { status: 'pending', reason: null, assetId: null, contentUrl: null });
        assert.equal(pool.calls.length, 2, '未完成任务不得读取资产');
    }

    for (const status of ['failed', 'cancelled']) {
        const pool = scriptedPool([rowResult(runRow()), rowResult(taskRow({ status, result: null, last_error: 'private database exception' }))]);
        const detail = await createWorkflowRunQueryService({ pool }).get({ ownerId: OWNER, runId: RUN_ID });
        assert.equal(detail.task.errorCode, status === 'failed' ? 'TASK_FAILED' : 'TASK_CANCELLED');
        assert.deepEqual(detail.result, { status: 'not_produced', reason: 'TASK_NOT_SUCCEEDED', assetId: null, contentUrl: null });
        assert.equal(pool.calls.length, 2, '失败或取消任务不得读取资产');
    }
});

test('成功任务只有 output id、task result 和当前 ready 私有资产一致才标为 available', async () => {
    const mismatch = scriptedPool([rowResult(runRow()), rowResult(taskRow({ result: { assetId: ASSET_ID, resultUrl: 'https://upstream.example/out' } }))]);
    const mismatchDetail = await createWorkflowRunQueryService({ pool: mismatch }).get({ ownerId: OWNER, runId: RUN_ID });
    assert.deepEqual(mismatchDetail.result, { status: 'unavailable', reason: 'OUTPUT_UNAVAILABLE', assetId: null, contentUrl: null });
    assert.equal(mismatch.calls.length, 2);

    const noAsset = scriptedPool([rowResult(runRow()), rowResult(taskRow()), rowResult(null)]);
    const noAssetDetail = await createWorkflowRunQueryService({ pool: noAsset }).get({ ownerId: OWNER, runId: RUN_ID });
    assert.deepEqual(noAssetDetail.result, { status: 'unavailable', reason: 'OUTPUT_UNAVAILABLE', assetId: null, contentUrl: null });
    assert.equal(noAsset.calls.length, 3);

    const noOutput = scriptedPool([rowResult(runRow({ output_asset_id: null })), rowResult(taskRow())]);
    const noOutputDetail = await createWorkflowRunQueryService({ pool: noOutput }).get({ ownerId: OWNER, runId: RUN_ID });
    assert.deepEqual(noOutputDetail.result, { status: 'unavailable', reason: 'OUTPUT_UNAVAILABLE', assetId: null, contentUrl: null });
    assert.equal(noOutput.calls.length, 2);
});

test('未知或跨 owner run 统一返回 null，非法 UUID 不查询数据库', async () => {
    const pool = scriptedPool([rowResult(null)]);
    const service = createWorkflowRunQueryService({ pool });
    assert.equal(await service.get({ ownerId: OWNER, runId: RUN_ID }), null);
    assert.deepEqual(pool.calls[0].values, [OWNER, RUN_ID]);
    assert.equal(await service.get({ ownerId: OWNER, runId: 'not-a-uuid' }), null);
    assert.equal(pool.calls.length, 1);
    await assert.rejects(service.get({ ownerId: 'not-a-uuid', runId: RUN_ID }), /ownerId must be a UUID/);
});

test('投影查询异常向 HTTP 层抛出，查询全程只包含 SELECT', async () => {
    const pool = scriptedPool([new Error('private SQL connection detail')]);
    await assert.rejects(createWorkflowRunQueryService({ pool }).get({ ownerId: OWNER, runId: RUN_ID }), /private SQL connection detail/);
    assert.match(pool.calls[0].text.trim(), /^SELECT/);
    assert.throws(() => createWorkflowRunQueryService({}), /pool is required/);
});
