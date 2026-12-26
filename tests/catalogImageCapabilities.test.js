'use strict';

/**
 * 目录能力位（operation / inputAssets / qualityTiers）与档位推导的契约。
 *
 * 这一层的意义是让「开放图生图」只剩两道闸门（提交白名单、Worker approvedTaskType），
 * 而不是每次开放都要连目录、能力声明、档位推导一起改。
 */

const test = require('node:test');
const assert = require('node:assert/strict');

const { qualityTiersForModelName } = require('../lib/server/tasks/modelQualityTiers');
const { createModelRouteResolver } = require('../lib/server/tasks/modelRouteResolver');
const { buildRealProfile, DEFAULT_TRIAL_MODEL } = require('../lib/server/tasks/localImageTrialProfile');
const synthetic = require('../lib/server/tasks/controlledImageDevelopment');

const ASSET_ID = '44444444-4444-4444-8444-444444444444';

function editPayload(overrides = {}) {
    return {
        logicalModelId: DEFAULT_TRIAL_MODEL,
        prompt: '把背景改成纯白',
        aspectRatio: '1:1',
        qualityTier: '1k',
        size: '1024x1024',
        outputCount: 1,
        imageAssetId: ASSET_ID,
        ...overrides,
    };
}

test('档位由模型名推导：无名/无标记一律只给 1K', () => {
    // `-flare` / `-sunburst` / 无后缀的 gpt-image-2.5 都只出 1K（guide §10）。
    assert.deepEqual(qualityTiersForModelName('gpt-image-2.6-flare'), ['1k']);
    assert.deepEqual(qualityTiersForModelName('gpt-image-2.5-sunburst'), ['1k']);
    assert.deepEqual(qualityTiersForModelName('gpt-image-2.5'), ['1k']);
    // 空值/非字符串不是「支持全部」，而是「什么都别声明」。
    assert.deepEqual(qualityTiersForModelName(''), ['1k']);
    assert.deepEqual(qualityTiersForModelName('   '), ['1k']);
    assert.deepEqual(qualityTiersForModelName(null), ['1k']);
    assert.deepEqual(qualityTiersForModelName(undefined), ['1k']);
});

test('带 4k / 稳定 / 原生 标记才声明超分档', () => {
    for (const name of ['gpt-image-2.5-4k', 'gpt-image-2.5（4k）', 'gpt-image-2.5(4k)',
        'gpt-image-2.5-stable', 'gpt-image-2.5（稳定）', 'gpt-image-2.5（原生）']) {
        assert.deepEqual(qualityTiersForModelName(name), ['1k', '2k', '4k'], name);
    }
    // 只标 2k 的模型不能顺手声明 4k：多声明会把上游不支持的尺寸发出去。
    assert.deepEqual(qualityTiersForModelName('gpt-image-2.5-2k'), ['1k', '2k']);
    // 名字里的数字不能被误当成档位标记。
    assert.deepEqual(qualityTiersForModelName('midjourney-6.1'), ['1k']);
    assert.deepEqual(qualityTiersForModelName('sd-2.0'), ['1k']);
});

test('真实试跑档声明 image.edit + source_image + 档位，且默认模型只到 1K', async () => {
    const profile = buildRealProfile({});
    const entry = await profile.catalog.getLogicalModel(profile.logicalModelId);
    assert.deepEqual(entry.supportedOperations, ['image.generate', 'image.edit']);
    assert.deepEqual(entry.bindings[0].providerModel.capabilities.operations, ['image.generate', 'image.edit']);
    assert.deepEqual(entry.bindings[0].providerModel.capabilities.inputAssets, ['source_image']);
    assert.deepEqual(entry.bindings[0].providerModel.capabilities.qualityTiers, ['1k']);

    const resolver = createModelRouteResolver({ catalog: profile.catalog });
    const route = await resolver.resolve({ taskType: 'image.edit', payload: editPayload() });
    assert.equal(route.routeSnapshot.capabilitySnapshot.operation, 'image.edit');
    // 声明只到 1K 时选 2K 必须在路由阶段拒绝，而不是把 2048×2048 发出去等上游报错。
    await assert.rejects(
        resolver.resolve({ taskType: 'image.edit', payload: editPayload({ qualityTier: '2k', size: '2048x2048' }) }),
        (error) => error.code === 'MODEL_PARAMETERS_UNSUPPORTED',
    );
});

test('换成声明了 4K 的模型名后，同一份代码即可放行 2K/4K', async () => {
    // 这条用例锁住「档位跟着模型名走」：改环境变量就能换档，不需要改代码或改声明表。
    const profile = buildRealProfile({ PAINTTRACK_TRIAL_MODEL: 'gpt-image-2.5-4k' });
    const resolver = createModelRouteResolver({ catalog: profile.catalog });
    const route = await resolver.resolve({
        taskType: 'image.edit',
        payload: editPayload({ logicalModelId: 'gpt-image-2.5-4k', qualityTier: '4k', size: '4096x4096' }),
    });
    assert.equal(route.routeSnapshot.upstreamModelName, 'gpt-image-2.5-4k');
    // 全角写法过不了 MODEL_NAME_PATTERN，试跑档会直接拒绝它——记录这个边界，
    // 免得有人以为「按文档抄全角名字」就能用。
    assert.throws(() => buildRealProfile({ PAINTTRACK_TRIAL_MODEL: 'gpt-image-2.5（4k）' }),
        /PAINTTRACK_TRIAL_MODEL_INVALID/);
});

test('合成档同样声明图生图能力，且其适配器不伪装成真实上游', async () => {
    const resolver = createModelRouteResolver({ catalog: synthetic.catalog });
    const route = await resolver.resolve({
        taskType: 'image.edit',
        payload: { logicalModelId: synthetic.logicalModelId, prompt: 'edit', aspectRatio: '1:1',
            qualityTier: '1k', size: '1024x1024', outputCount: 1, imageAssetId: ASSET_ID },
    });
    assert.equal(route.routeSnapshot.capabilitySnapshot.operation, 'image.edit');
    assert.ok(synthetic.publicModel.operations.includes('image.edit'));
    // 合成宿主仍只接受指定 owner 与指定 taskType，声明能力不等于放宽授权。
    assert.throws(() => synthetic.assertControlledImageSubmission(
        { user: { id: 'other' }, input: { taskType: 'image.edit', payload: { logicalModelId: synthetic.logicalModelId } } },
        '55555555-5555-4555-8555-555555555555',
    ), { code: 'FORBIDDEN' });
});

test('目录 DTO 的 qualityTiers 与绑定能力位同源，面板才能只给声明过的档位', async () => {
    // 只往绑定里声明、不给目录 DTO，前端就没有可选项（只能保守按 1K 走）；
    // 反过来只给 DTO 不声明绑定，面板会给出路由必然拒绝的档位。两边同源才成立。
    for (const environment of [{}, { PAINTTRACK_TRIAL_MODEL: 'gpt-image-2.5-4k' }]) {
        const profile = buildRealProfile(environment);
        const entry = await profile.catalog.getLogicalModel(profile.logicalModelId);
        assert.deepEqual(profile.publicModel.qualityTiers, entry.bindings[0].providerModel.capabilities.qualityTiers);
    }
    assert.deepEqual(buildRealProfile({ PAINTTRACK_TRIAL_MODEL: 'gpt-image-2.5-4k' }).publicModel.qualityTiers, ['1k', '2k', '4k']);
    assert.deepEqual(synthetic.publicModel.qualityTiers, ['1k']);
});
