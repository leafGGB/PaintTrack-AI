'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const { randomUUID } = require('node:crypto');
const { MAX_BATCH_SIZE, expireAssets } = require('../lib/server/assetExpiry');

function scriptedPool(rows) {
    const calls = [];
    return {
        calls,
        async query(text, values = []) {
            calls.push({ text, values });
            return { rowCount: rows.length, rows };
        },
    };
}

const NOW = new Date('2026-12-04T08:00:00.000Z');

test('dryRun 只读：不调用软删函数，用调用方提供的时钟做截止', async () => {
    const ids = [randomUUID(), randomUUID()];
    const pool = scriptedPool(ids.map((id) => ({ id })));
    const summary = await expireAssets({ pool, batchSize: 10, dryRun: true, now: () => NOW });

    assert.equal(pool.calls.length, 1);
    const [call] = pool.calls;
    assert.doesNotMatch(call.text, /expire_ready_assets/);
    assert.match(call.text, /status = 'ready'/);
    assert.match(call.text, /expires_at <= \$1::timestamptz/);
    assert.match(call.text, /r\.released_at IS NULL/, '有活跃引用的行不能被过期段选中');
    assert.deepEqual(call.values, [NOW.toISOString(), 10]);
    assert.deepEqual(summary.expired, ids);
    assert.equal(summary.claimed, 2);
    assert.equal(summary.dryRun, true);
});

test('真实执行走 SECURITY DEFINER 函数：cleanup 角色没有 status 写权限', async () => {
    const ids = [randomUUID()];
    const pool = scriptedPool(ids.map((asset_id) => ({ asset_id })));
    const summary = await expireAssets({ pool, batchSize: 25 });

    assert.equal(pool.calls.length, 1);
    const [call] = pool.calls;
    // 这条断言是边界的守卫：一旦有人把它改成 UPDATE assets，cleanup 的权限负例就会失效。
    assert.match(call.text, /SELECT asset_id FROM public\.expire_ready_assets\(\$1::integer\)/);
    assert.deepEqual(call.values, [25]);
    assert.deepEqual(summary.expired, ids);
    assert.equal(summary.dryRun, false);
});

test('参数校验：批量上限与时钟形态在入口挡住', async () => {
    const pool = scriptedPool([]);
    await assert.rejects(expireAssets({ pool, batchSize: 0 }), /batchSize must be an integer/);
    await assert.rejects(expireAssets({ pool, batchSize: MAX_BATCH_SIZE + 1 }), /batchSize must be an integer/);
    await assert.rejects(expireAssets({ pool, dryRun: 'yes' }), /dryRun must be a boolean/);
    await assert.rejects(expireAssets({ pool, now: () => new Date('nope') }), /now must return a valid Date/);
    await assert.rejects(expireAssets({}), /pool is required/);
    assert.equal(pool.calls.length, 0);
});

test('dryRun 丢弃非 uuid 结果，不让坏行进入报告', async () => {
    const good = randomUUID();
    const pool = scriptedPool([{ id: good }, { id: 'not-a-uuid' }]);
    const summary = await expireAssets({ pool, dryRun: true, now: () => NOW });
    assert.deepEqual(summary.expired, [good]);
    assert.equal(summary.claimed, 1);
});
