const test = require('node:test');
const assert = require('node:assert/strict');
const {
    ASPECT_RATIOS,
    ASPECT_RATIO_PRESETS,
    AUTO_SIZE,
    IMAGE_SIZE_MAX_DIMENSION,
    IMAGE_SIZE_MIN_DIMENSION,
    QUALITY_TIERS,
    parseCustomSize,
    sizeForAspectRatio,
    sizeForPreset,
} = require('../lib/server/tasks/imagePayload');

test('16:9 + 2K 必须算出 2048×1152：这是整条尺寸规则的上游锚点', () => {
    // 上游 UI 在「16:9 + 2K」下显示请求尺寸 2048×1152。规则若被改动到偏离这个值，
    // 就等于我们自作主张改了用户看到的档位，必须以测试拦住。
    assert.equal(sizeForPreset('16:9', '2k'), '2048x1152');
});

test('尺寸矩阵完整：每个比例 × 每个清晰度档都有确定结果', () => {
    const matrix = {
        '1:1': { '1k': '1024x1024', '2k': '2048x2048', '4k': '4096x4096' },
        '16:9': { '1k': '1024x576', '2k': '2048x1152', '4k': '4096x2304' },
        '9:16': { '1k': '576x1024', '2k': '1152x2048', '4k': '2304x4096' },
        '4:3': { '1k': '1024x768', '2k': '2048x1536', '4k': '4096x3072' },
        '3:4': { '1k': '768x1024', '2k': '1536x2048', '4k': '3072x4096' },
    };
    assert.deepEqual([...ASPECT_RATIO_PRESETS].sort(), Object.keys(matrix).sort());
    for (const [aspectRatio, byTier] of Object.entries(matrix)) {
        for (const tier of QUALITY_TIERS) {
            assert.equal(sizeForPreset(aspectRatio, tier), byTier[tier], `${aspectRatio} ${tier}`);
        }
    }
});

test('矩阵里每个尺寸都在自定义尺寸允许的边界内，且不超出边长上限', () => {
    // preset 与 custom 共用同一组边界：否则会出现「档位能算出来、但自传同值被拒」的割裂。
    for (const aspectRatio of ASPECT_RATIO_PRESETS) {
        for (const tier of QUALITY_TIERS) {
            const size = sizeForPreset(aspectRatio, tier);
            assert.ok(parseCustomSize(size), `${size} 不在自定义尺寸允许范围内`);
            const [width, height] = size.split('x').map(Number);
            assert.ok(Math.max(width, height) <= IMAGE_SIZE_MAX_DIMENSION);
            assert.ok(Math.min(width, height) >= IMAGE_SIZE_MIN_DIMENSION);
        }
    }
});

test('auto 只回固定尺寸，且不依赖清晰度档', () => {
    assert.equal(AUTO_SIZE, '1024x1024');
    assert.equal(sizeForAspectRatio('auto'), AUTO_SIZE);
});

test('sizeForPreset 拒绝非 preset 比例与非档位值', () => {
    // auto / custom 不是「比例」，不能混进这条计算路径。
    for (const bad of ['auto', 'custom', '5:7', '', null, undefined]) {
        assert.throws(() => sizeForPreset(bad, '1k'), TypeError);
    }
    for (const bad of ['3k', '5k', '', null]) {
        assert.throws(() => sizeForPreset('1:1', bad), TypeError);
    }
});

test('自定义尺寸只校验整数与边界，不强制 16 对齐', () => {
    // 1000×1000 这类不是 32/16 倍数的值必须放行：对齐是上游 UI 的排版习惯，
    // 不是接口约束，强制它会把合法请求误拒。
    assert.deepEqual(parseCustomSize('1000x1000'), { width: 1000, height: 1000 });
    assert.deepEqual(parseCustomSize('1152x864'), { width: 1152, height: 864 });
    assert.deepEqual(parseCustomSize(`${IMAGE_SIZE_MIN_DIMENSION}x${IMAGE_SIZE_MIN_DIMENSION}`),
        { width: 256, height: 256 });
    assert.deepEqual(parseCustomSize(`${IMAGE_SIZE_MAX_DIMENSION}x${IMAGE_SIZE_MAX_DIMENSION}`),
        { width: 4096, height: 4096 });
});

test('自定义尺寸拒绝越界、非整数与畸形字符串', () => {
    const rejected = [
        '255x1024', '1024x255', '4097x1024', '1024x4097',
        '1024', '1024x', 'x1024', '1024x1024x', '1024X1024',
        '1024.5x1024', '-1024x1024', '0x1024', '01024x1024',
        ' 1024x1024', '1024x1024 ', '', 'abc', 'auto',
    ];
    for (const value of rejected) assert.equal(parseCustomSize(value), null, `${value} 应被拒绝`);
    for (const value of [null, undefined, 1024, {}, ['1024x1024']]) {
        assert.equal(parseCustomSize(value), null);
    }
});

test('解析结果冻结：调用方改不动已校验的尺寸', () => {
    const parsed = parseCustomSize('1024x1024');
    assert.ok(Object.isFrozen(parsed));
});

// 前端不能直接 import 服务端这份 CommonJS（studio 是 Vite 打包的 ESM 包），
// 所以 `packages/studio/src/imageGeometry.js` 是同一套规则的第二份实现。
// 这条用例是两份实现的结算点：任何一侧改了长边表、对齐步长或边界，都会在这里变红，
// 而不是等到上游以 400 的形式告诉我们「前端发的尺寸不对」。
test('前端 imageGeometry 与服务端 imagePayload 逐值一致', async () => {
    const studio = await import('../packages/studio/src/imageGeometry.js');
    assert.deepEqual([...studio.IMAGE_QUALITY_TIERS], [...QUALITY_TIERS]);
    assert.deepEqual([...studio.IMAGE_ASPECT_RATIO_PRESETS], [...ASPECT_RATIO_PRESETS]);
    assert.deepEqual([...studio.IMAGE_ASPECT_RATIOS], [...ASPECT_RATIOS]);
    assert.equal(studio.IMAGE_AUTO_SIZE, AUTO_SIZE);
    assert.equal(studio.IMAGE_SIZE_MIN_DIMENSION, IMAGE_SIZE_MIN_DIMENSION);
    assert.equal(studio.IMAGE_SIZE_MAX_DIMENSION, IMAGE_SIZE_MAX_DIMENSION);
    for (const aspectRatio of ASPECT_RATIO_PRESETS) {
        for (const tier of QUALITY_TIERS) {
            assert.equal(studio.sizeForPreset(aspectRatio, tier), sizeForPreset(aspectRatio, tier), `${aspectRatio} ${tier}`);
        }
    }
    const samples = ['256x256', '1024x1024', '4096x4096', '4097x1024', '255x1024', '1000x1000', '1024X1024', ' 1024x1024', 'custom', '', undefined, null, 1024];
    for (const value of samples) {
        assert.equal(
            studio.parseCustomSize(value) === null,
            parseCustomSize(value) === null,
            `parseCustomSize 判定不一致：${String(value)}`,
        );
    }
});
