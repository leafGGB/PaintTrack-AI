const test = require('node:test');
const assert = require('node:assert/strict');
const { createModelRouteResolver } = require('../lib/server/tasks/modelRouteResolver');
const { createTaskSubmissionService } = require('../lib/server/tasks/taskService');
const model = () => ({ id: '00000000-0000-4000-8000-000000000011', logicalModelId: 'image-alpha', catalogVersion: 1, enabled: true, mediaType: 'image', supportedOperations: ['image.generate'], bindings: [{ id: 'binding-a', enabled: true, isPrimary: true, bindingVersion: 1, providerInstance: { id: 'provider-a', enabled: true, configVersion: 1, credentialVersion: 1, adapterType: 'synthetic', secret: 'must-not-copy', baseUrl: 'https://example.test' }, providerModel: { id: 'model-a', enabled: true, validationState: 'verified', mediaType: 'image', capabilities: { operations: ['image.generate'], qualityTiers: ['1k'] }, upstreamModelName: 'upstream-a', adapterVersion: '1', operationProfile: 'image.generate', requestMappingVersion: 1, responseMappingVersion: 1 } }] });
const request = { taskType: 'image.generate', payload: { logicalModelId: 'image-alpha', prompt: 'synthetic', aspectRatio: '1:1', qualityTier: '1k', size: '1024x1024', outputCount: 1 } };
test('snapshot copies only approved identity fields, freezes deeply and hashes deterministically', async () => {
    const entry = model();
    const resolver = createModelRouteResolver({ catalog: { async getLogicalModel() { return entry; } } });
    const first = await resolver.resolve(request);
    assert.deepEqual(await resolver.resolve(request), first);
    assert.ok(Object.isFrozen(first.routeSnapshot.capabilitySnapshot));
    assert.match(first.routeSnapshotHash, /^[a-f0-9]{64}$/);
    assert.ok(!JSON.stringify(first).includes('must-not-copy'));
    assert.ok(!JSON.stringify(first).includes('https://'));
    entry.bindings[0].providerInstance.configVersion++;
    const next = await resolver.resolve(request);
    assert.notEqual(next.routeSnapshotHash, first.routeSnapshotHash);
    assert.equal(first.routeSnapshot.providerConfigVersion, 1);
});
test('disabled, unverified, wrong identity and ambiguous routes fail closed', async () => {
    for (const mutate of [e => { e.enabled = false; }, e => { e.bindings[0].providerInstance.enabled = false; }, e => { e.bindings[0].providerModel.validationState = 'pending'; }, e => { e.logicalModelId = 'wrong-model'; }, e => { e.bindings.push(structuredClone(e.bindings[0])); }]) {
        const entry = model(); mutate(entry);
        const resolver = createModelRouteResolver({ catalog: { async getLogicalModel() { return entry; } } });
        await assert.rejects(resolver.resolve(request));
    }
});
function videoModel() {
    const entry = model();
    entry.logicalModelId = 'video-synthetic';
    entry.mediaType = 'video';
    entry.supportedOperations = ['video.generate'];
    entry.parameterSchemaVersion = 1;
    // 合成参数域只服务于契约测试，不代表真实模型档位。
    const parameters = { durationMs: { type: 'integer', minimum: 1000, maximum: 4000, multipleOf: 1000 }, fps: { type: 'integer', enum: [1, 2] } };
    entry.parameterSchema = { type: 'object', required: ['durationMs', 'fps'], properties: structuredClone(parameters) };
    entry.bindings[0].providerInstance.adapterType = 'mock';
    Object.assign(entry.bindings[0].providerModel, { mediaType: 'video', operationProfile: 'video.generate',
        capabilities: { operations: ['video.generate'], parameters: structuredClone(parameters) } });
    return entry;
}
const videoRequest = { taskType: 'video.generate', payload: { logicalModelId: 'video-synthetic', prompt: 'synthetic', durationMs: 1000, fps: 1 } };

function resolverFor(entry) {
    return createModelRouteResolver({ catalog: { async getLogicalModel() { return entry; } } });
}

test('计价参数结构错误在读取可信目录之前拒绝', async () => {
    let reads = 0;
    const resolver = createModelRouteResolver({ catalog: { async getLogicalModel() { reads++; assert.fail('不得读取目录'); } } });
    for (const outputCount of [undefined, 0, 2, Number.MAX_SAFE_INTEGER + 1]) {
        await assert.rejects(resolver.resolve({ ...request, payload: { ...request.payload, outputCount } }), { code: 'MODEL_PARAMETERS_UNSUPPORTED' });
    }
    for (const key of ['durationMs', 'fps']) {
        for (const value of [undefined, 0, -1, 1.5, '1', Number.MAX_SAFE_INTEGER + 1]) {
            await assert.rejects(resolver.resolve({ ...videoRequest, payload: { ...videoRequest.payload, [key]: value } }), { code: 'MODEL_PARAMETERS_UNSUPPORTED' });
        }
    }
    await assert.rejects(resolver.resolve({ taskType: 'image.generate', payload: { outputCount: 1 } }), { code: 'LOGICAL_MODEL_REQUIRED' });
    assert.equal(reads, 0);
});

test('图片不能以模型声明绕过单结果限制，已有 schema 必须显式支持单张', async () => {
    const entry = model();
    entry.parameterSchemaVersion = 1;
    entry.parameterSchema = { type: 'object', properties: { outputCount: { type: 'integer', enum: [1, 2] } } };
    await resolverFor(entry).resolve(request);
    await assert.rejects(resolverFor(entry).resolve({ ...request, payload: { ...request.payload, outputCount: 2 } }), { code: 'MODEL_PARAMETERS_UNSUPPORTED' });
    for (const schema of [{ type: 'integer', enum: [2] }, { type: 'integer' }, { type: 'integer', enum: [1], not: { const: 1 } }]) {
        entry.parameterSchema.properties.outputCount = schema;
        await assert.rejects(resolverFor(entry).resolve(request), { code: 'MODEL_PARAMETERS_UNSUPPORTED' });
    }
});

test('视频取模型 schema 与已验证路由参数交集，帧率精确匹配且时长不取整', async () => {
    const entry = videoModel();
    entry.bindings[0].providerModel.capabilities.parameters.durationMs.maximum = 2000;
    entry.bindings[0].providerModel.capabilities.parameters.fps.enum = [1];
    await resolverFor(entry).resolve(videoRequest);
    await resolverFor(entry).resolve({ ...videoRequest, payload: { ...videoRequest.payload, durationMs: 2000 } });
    for (const change of [{ durationMs: 999 }, { durationMs: 1001 }, { durationMs: 3000 }, { fps: 2 }, { fps: 3 }]) {
        await assert.rejects(resolverFor(entry).resolve({ ...videoRequest, payload: { ...videoRequest.payload, ...change } }), { code: 'MODEL_PARAMETERS_UNSUPPORTED' });
    }
});

test('视频缺能力、未知 schema 约束一律 fail closed', async () => {
    const mutations = [
        e => { delete e.parameterSchema; },
        e => { delete e.parameterSchemaVersion; },
        e => { e.parameterSchemaVersion = 0; },
        e => { delete e.bindings[0].providerModel.capabilities.parameters; },
        e => { delete e.bindings[0].providerModel.capabilities.parameters.fps; },
        e => { e.parameterSchema.required = []; },
        e => { e.parameterSchema.required.push('missing'); },
        e => { e.parameterSchema.oneOf = []; },
        e => { e.parameterSchema.additionalProperties = false; },
        e => { e.parameterSchema.properties.fps = { type: 'integer', minimum: 1, maximum: 2 }; },
        e => { e.parameterSchema.properties.fps.enum = [1, 1.5]; },
        e => { e.parameterSchema.properties.durationMs.minimum = 2000; },
        e => { e.parameterSchema.properties.durationMs.maximum = 500; },
        e => { e.parameterSchema.properties.durationMs.multipleOf = 0; },
        e => { e.parameterSchema.properties.durationMs.exclusiveMaximum = 2000; },
        e => { e.bindings[0].providerModel.capabilities.parameters.durationMs.type = 'number'; },
    ];
    for (const mutate of mutations) {
        const entry = videoModel();
        mutate(entry);
        await assert.rejects(resolverFor(entry).resolve(videoRequest), { code: 'MODEL_PARAMETERS_UNSUPPORTED' });
    }
});

test('真实视频适配器不再按 adapterType 拒绝，但必须双方声明参数', async () => {
    // 策略变更（2026-11-24）：安全边界从"只放行 mock 适配器"改为"目录 schema 与适配器能力双方声明"。
    // adapterType 是部署分类，不是参数事实；真实适配器同样要证明它接受这个 payload。
    const entry = videoModel();
    entry.bindings[0].providerInstance.adapterType = 'myvigna-video';
    await resolverFor(entry).resolve(videoRequest);
    // 同一真实适配器缺 capabilities.parameters 时仍然拒绝。
    const stripped = videoModel();
    stripped.bindings[0].providerInstance.adapterType = 'myvigna-video';
    delete stripped.bindings[0].providerModel.capabilities.parameters;
    await assert.rejects(resolverFor(stripped).resolve(videoRequest), { code: 'MODEL_PARAMETERS_UNSUPPORTED' });
    // 时长超出适配器区间时也拒绝，不因 adapterType 放开而放松取值校验。
    const bounded = videoModel();
    bounded.bindings[0].providerInstance.adapterType = 'myvigna-video';
    bounded.bindings[0].providerModel.capabilities.parameters.durationMs.maximum = 500;
    await assert.rejects(resolverFor(bounded).resolve(videoRequest), { code: 'MODEL_PARAMETERS_UNSUPPORTED' });
    // fps 不是上游必填字段（帧率由模型决定）：schema.required 只要求 durationMs 是合法形态。
    const noFpsRequired = videoModel();
    noFpsRequired.bindings[0].providerInstance.adapterType = 'myvigna-video';
    noFpsRequired.parameterSchema.required = ['durationMs'];
    await resolverFor(noFpsRequired).resolve(videoRequest);
    // 不带 fps 的 payload 同样可解析，不会被要求补一个上游并不接收的字段。
    await resolverFor(noFpsRequired).resolve({ ...videoRequest,
        payload: { logicalModelId: 'video-synthetic', prompt: 'synthetic', durationMs: 1000 } });
});

test('视频幂等重放保留原路由，时长或帧率改变必须冲突', async () => {
    let row;
    let reads = 0;
    const entry = videoModel();
    const resolver = createModelRouteResolver({ catalog: { async getLogicalModel() { reads++; return entry.enabled ? entry : null; } } });
    const pool = { async connect() { return { release() {}, async query(sql, args) {
        if (/SELECT/.test(sql)) return { rowCount: row ? 1 : 0, rows: row ? [row] : [] };
        if (/INSERT/.test(sql)) {
            row = { id: '00000000-0000-4000-8000-000000000012', task_type: args[3], payload: args[4], status: 'queued', request_fingerprint: args[2], route_snapshot_hash: args[10] };
            return { rowCount: 1, rows: [row] };
        }
        return { rowCount: 0, rows: [] };
    } }; } };
    const service = createTaskSubmissionService({ pool, routeResolver: resolver });
    const input = { ...videoRequest, ownerId: '00000000-0000-4000-8000-000000000013', idempotencyKey: 'video-route-test' };
    await service.submit(input);
    const originalHash = row.route_snapshot_hash;
    entry.enabled = false;
    assert.equal((await service.submit(input)).replayed, true);
    for (const change of [{ durationMs: 2000 }, { fps: 2 }]) {
        await assert.rejects(service.submit({ ...input, payload: { ...input.payload, ...change } }), { code: 'IDEMPOTENCY_KEY_REUSED' });
    }
    assert.equal(reads, 1);
    assert.equal(row.route_snapshot_hash, originalHash);
});

test('injected resolver persists snapshot; replay after route removal does not resolve or replace original', async () => {
    let row; let resolves = 0; let inserts = 0;
    const entry = model();
    const resolver = createModelRouteResolver({ catalog: { async getLogicalModel() { resolves++; return entry.enabled ? entry : null; } } });
    const pool = { async connect() { return { release() {}, async query(sql, args) {
        if (/SELECT/.test(sql)) return { rowCount: row ? 1 : 0, rows: row ? [row] : [] };
        if (/INSERT/.test(sql)) { inserts++; row = { id: '00000000-0000-4000-8000-000000000012', task_type: args[3], payload: args[4], status: 'queued', request_fingerprint: args[2], route_snapshot: JSON.parse(args[8]), route_snapshot_hash: args[10] }; return { rowCount: 1, rows: [row] }; }
        return { rows: [], rowCount: 0 };
    } }; } };
    const service = createTaskSubmissionService({ pool, routeResolver: resolver });
    const input = { ...request, ownerId: '00000000-0000-4000-8000-000000000013', idempotencyKey: 'route-test-key' };
    await service.submit(input);
    const original = row.route_snapshot_hash;
    entry.enabled = false;
    assert.equal((await service.submit(input)).replayed, true);
    assert.equal(row.route_snapshot_hash, original);
    assert.equal(resolves, 1); assert.equal(inserts, 1);
    await assert.rejects(service.submit({ ...input, payload: { ...input.payload, prompt: 'changed' } }), { code: 'IDEMPOTENCY_KEY_REUSED' });
});

// ---- 图生图（image.edit）路由契约 ----

function editModel({ inputAssets } = {}) {
    const entry = model();
    entry.supportedOperations = ['image.generate', 'image.edit'];
    entry.parameterSchemaVersion = 1;
    entry.parameterSchema = {
        type: 'object',
        required: ['outputCount'],
        properties: { outputCount: { type: 'integer', minimum: 1, maximum: 1 } },
    };
    Object.assign(entry.bindings[0].providerModel, {
        operationProfile: 'image.edit',
        capabilities: {
            operations: ['image.generate', 'image.edit'],
            qualityTiers: ['1k'],
            ...(inputAssets ? { inputAssets } : {}),
        },
    });
    return entry;
}

const editRequest = {
    taskType: 'image.edit',
    payload: {
        logicalModelId: 'image-alpha', prompt: 'edit', aspectRatio: '1:1',
        qualityTier: '1k', size: '1024x1024', outputCount: 1,
        imageAssetId: '33333333-3333-4333-8333-333333333333',
    },
};

test('图生图要求适配器显式声明接受参考图，缺失时失败关闭', async () => {
    // 只声明 operations 里有 image.edit 不够：适配器仍可能忽略素材、按文生图发出去，
    // 结果是「任务成功、图片却和输入图无关」。必须由 inputAssets 声明位拦住。
    await assert.rejects(
        resolverFor(editModel()).resolve(editRequest),
        (error) => error.code === 'MODEL_PARAMETERS_UNSUPPORTED',
    );

    const declared = editModel({ inputAssets: ['source_image'] });
    const route = await resolverFor(declared).resolve(editRequest);
    assert.equal(route.routeSnapshot.capabilitySnapshot.operation, 'image.edit');
    assert.match(route.routeSnapshotHash, /^[a-f0-9]{64}$/);
});

test('图生图仍限制单结果，且不接受把 video 输入能力冒充成图片能力', async () => {
    const entry = editModel({ inputAssets: ['source_image'] });
    await assert.rejects(
        resolverFor(entry).resolve({ ...editRequest, payload: { ...editRequest.payload, outputCount: 2 } }),
        (error) => error.code === 'MODEL_PARAMETERS_UNSUPPORTED',
    );
    // 声明里只有 source_video 时不能当作图片参考图能力使用。
    await assert.rejects(
        resolverFor(editModel({ inputAssets: ['source_video'] })).resolve(editRequest),
        (error) => error.code === 'MODEL_PARAMETERS_UNSUPPORTED',
    );
});

// ---- 清晰度档必须由绑定声明（qualityTiers） ----

test('未声明 qualityTiers 的绑定一律拒绝，不使用默认档兜底', async () => {
    // 缺声明就放行等于把「这个模型能出 2K」当成默认事实：上游要么 400，
    // 要么静默降档，而额度已经按用户选的档扣掉。声明位是唯一能拦住它的地方。
    for (const strip of [
        (entry) => { delete entry.bindings[0].providerModel.capabilities.qualityTiers; },
        (entry) => { entry.bindings[0].providerModel.capabilities.qualityTiers = []; },
        (entry) => { entry.bindings[0].providerModel.capabilities.qualityTiers = '1k'; },
    ]) {
        const entry = model();
        strip(entry);
        await assert.rejects(
            resolverFor(entry).resolve(request),
            (error) => error.code === 'MODEL_PARAMETERS_UNSUPPORTED',
        );
    }
    // 图生图同一条规则：不能因为多了参考图就放宽输出档位。
    const edit = editModel({ inputAssets: ['source_image'] });
    delete edit.bindings[0].providerModel.capabilities.qualityTiers;
    await assert.rejects(
        resolverFor(edit).resolve(editRequest),
        (error) => error.code === 'MODEL_PARAMETERS_UNSUPPORTED',
    );
});

test('声明之外的档位被拒绝，声明之内的档位放行', async () => {
    // `-flare` 这类模型只出 1K：选 2K 必须在路由阶段就被拒，
    // 而不是把 2048×2048 发出去等上游报错。
    const oneK = model();
    await assert.rejects(
        resolverFor(oneK).resolve({ ...request, payload: { ...request.payload, qualityTier: '2k', size: '2048x2048' } }),
        (error) => error.code === 'MODEL_PARAMETERS_UNSUPPORTED',
    );

    const both = model();
    both.bindings[0].providerModel.capabilities.qualityTiers = ['1k', '2k'];
    const route = await resolverFor(both).resolve({
        ...request, payload: { ...request.payload, qualityTier: '2k', size: '2048x2048' },
    });
    assert.equal(route.routeSnapshot.capabilitySnapshot.operation, 'image.generate');
});

test('声明值本身必须是契约内的档位，写错即整条路由失效', async () => {
    // 目录里写一个上游不认识的 `8k`，不能变成「永远命中不了的死配置」——
    // 那会让运营以为已开放 8K，而每次提交都撞 MODEL_PARAMETERS_UNSUPPORTED。
    for (const bogus of [['8k'], ['1k', '8k'], [1], [null]]) {
        const entry = model();
        entry.bindings[0].providerModel.capabilities.qualityTiers = bogus;
        await assert.rejects(
            resolverFor(entry).resolve(request),
            (error) => error.code === 'MODEL_PARAMETERS_UNSUPPORTED',
        );
    }
});
