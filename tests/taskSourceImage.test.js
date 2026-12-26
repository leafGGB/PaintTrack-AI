'use strict';

// 参考图字节的取用路径：不连真实数据库，但查的 SQL、参数与失败分级都是真的。
// 这一层是「任务说要参考图」到「适配器真的拿到字节」之间唯一的一段胶水，
// 它错的方式有两种：读错归属（读到别人的图）与错判失败（把临时故障记成终态）。
const test = require('node:test');
const assert = require('node:assert/strict');
const queue = require('../lib/server/worker/taskQueue');
const ledger = require('../lib/server/providers/providerCallLedger');
const { createProviderError } = require('../lib/server/providers/mockProvider');
const { executeTask, loadSourceImage } = require('../lib/server/worker/taskExecutor');
const { MAX_SOURCE_IMAGE_BYTES } = require('../lib/server/tasks/taskInputAssets');

const TASK_ID = '11111111-1111-4111-8111-111111111111';
const OWNER_ID = '22222222-2222-4222-8222-222222222222';
const ASSET_ID = '33333333-3333-4333-8333-333333333333';

function referenceRow(overrides = {}) {
    return {
        asset_id: ASSET_ID,
        input_role: 'source_image',
        contract_version: 1,
        media_type: 'image',
        mime_type: 'image/png',
        size_bytes: 16,
        storage_key: 'assets/2026/12/reference.png',
        ...overrides,
    };
}

// 默认只搭一条 SQL：引用查询。需要覆盖派发顺序的执行器用例再显式打开事务桩，
// 任何未声明的 SQL 都直接炸掉而不是静默返回空。
function poolWithRow(row, { allowTransaction = false } = {}) {
    const calls = [];
    return {
        calls,
        async query(text, params) {
            calls.push({ text, params });
            if (!text.includes('FROM task_input_assets AS r')) {
                throw new Error(`unexpected SQL: ${text}`);
            }
            return { rows: row ? [row] : [], rowCount: row ? 1 : 0 };
        },
        async connect() {
            if (!allowTransaction) throw new Error('unexpected transaction');
            return {
                async query(text, params) {
                    calls.push({ text, params });
                    if (!/^(BEGIN|COMMIT|ROLLBACK)$/.test(text)) {
                        throw new Error(`unexpected transaction SQL: ${text}`);
                    }
                    return { rows: [], rowCount: 0 };
                },
                release() {},
            };
        },
    };
}

function objectStoreReturning(body) {
    const keys = [];
    return {
        keys,
        async getObject({ key }) {
            keys.push(key);
            return body === undefined ? null : { key, body, sizeBytes: body.length };
        },
        // 执行器会用同一个对象存储构造结果归档器；本用例不产出结果，只要接口形状成立。
        async putObject() { throw new Error('unexpected archive write'); },
        async deleteObject() { return true; },
    };
}

function ctxFor(objectStore) {
    return { objectStore, retryDelaySeconds: 30 };
}

test('按任务与 owner 反查引用行，字节来自对象存储而不是 payload', async () => {
    const body = Buffer.from('real-reference-bytes', 'utf8');
    const pool = poolWithRow(referenceRow());
    const store = objectStoreReturning(body);
    const loaded = await loadSourceImage(pool, {
        id: TASK_ID,
        owner_id: OWNER_ID,
        // payload 里写的是另一个 id：执行期一个字段都不采信，必须命中引用表
        payload: { imageAssetId: '44444444-4444-4444-8444-444444444444' },
    }, ctxFor(store));

    assert.deepEqual(loaded, { bytes: body, mimeType: 'image/png' });
    assert.deepEqual(pool.calls[0].params, [TASK_ID, OWNER_ID, 'source_image']);
    // 三条过滤缺一不可：未释放、素材 ready、未软删——不然会读到已终结任务的旧引用。
    assert.match(pool.calls[0].text, /released_at IS NULL/);
    assert.match(pool.calls[0].text, /a\.status = 'ready'/);
    assert.match(pool.calls[0].text, /a\.deleted_at IS NULL/);
    assert.deepEqual(store.keys, ['assets/2026/12/reference.png']);
});

test('没有对象存储、引用行缺失、对象不存在都是终态失败', async () => {
    const task = { id: TASK_ID, owner_id: OWNER_ID };
    const cases = [
        ['未配置对象存储', null, poolWithRow(referenceRow()), /No object store/],
        ['引用行不存在', objectStoreReturning(Buffer.from('x')), poolWithRow(null), /missing, released/],
        ['对象不存在', objectStoreReturning(undefined), poolWithRow(referenceRow()), /object is missing/],
        ['owner 缺失', objectStoreReturning(Buffer.from('x')), poolWithRow(referenceRow()), /owner is missing/],
    ];
    for (const [label, store, pool, pattern] of cases) {
        const subject = label === 'owner 缺失' ? { id: TASK_ID } : task;
        await assert.rejects(loadSourceImage(pool, subject, ctxFor(store)), (error) => {
            assert.equal(error.code, 'INPUT_ASSET_UNAVAILABLE', label);
            assert.match(error.message, pattern, label);
            // 终态：重试一万次也不会让一份被删掉的素材重新出现。
            assert.equal(error.taskFailure.terminal, true, label);
            return true;
        });
    }
});

test('存储读抛出是可重试失败，不能记成任务终态', async () => {
    const store = {
        async getObject() {
            throw Object.assign(new Error('EACCES'), { code: 'EACCES' });
        },
    };
    await assert.rejects(loadSourceImage(poolWithRow(referenceRow()), { id: TASK_ID, owner_id: OWNER_ID }, ctxFor(store)),
        (error) => {
            assert.equal(error.code, 'INPUT_ASSET_READ_FAILED');
            assert.equal(error.taskFailure.terminal, false);
            assert.equal(error.taskFailure.retryDelaySeconds, 30);
            // 原始错误挂在 cause 上但不出现在 message 里：诊断要走日志，不能把路径泄给用户。
            assert.doesNotMatch(error.message, /EACCES/);
            return true;
        });
});

test('字节超限在派发前拦下，按真实长度而不是元数据', async () => {
    const oversized = Buffer.alloc(MAX_SOURCE_IMAGE_BYTES + 1);
    await assert.rejects(loadSourceImage(poolWithRow(referenceRow({ size_bytes: 16 })), { id: TASK_ID, owner_id: OWNER_ID },
        ctxFor(objectStoreReturning(oversized))), (error) => {
        assert.equal(error.code, 'INPUT_ASSET_TOO_LARGE');
        assert.equal(error.taskFailure.terminal, true);
        return true;
    });
});

test('执行器在新建派发意图之前读参考图：读不到就不创建供应商调用', async () => {
    const originalIsCancellationRequested = queue.isCancellationRequested;
    const originalClaim = ledger.claimProviderCallForRecovery;
    const originalFindActive = ledger.findActiveProviderCall;
    const originalBeginInTransaction = ledger.beginProviderCallInTransaction;
    let beganCall = false;
    queue.isCancellationRequested = async () => false;
    ledger.claimProviderCallForRecovery = async () => null;
    ledger.findActiveProviderCall = async () => null;
    // 真正的实现会在读图之后才进入这里；若顺序错了，这条断言会立刻红。
    ledger.beginProviderCallInTransaction = async () => { beganCall = true; throw new Error('should not begin a call'); };
    try {
        const provider = {
            name: 'myvigna-image',
            async submit() { throw new Error('provider must not be called'); },
            async query() { return null; },
        };
        await assert.rejects(executeTask(poolWithRow(null), {
            id: TASK_ID,
            owner_id: OWNER_ID,
            lease_token: 'task-lease-token',
            attempts: 1,
            task_type: 'image.edit',
            payload: { imageAssetId: ASSET_ID },
        }, {
            pool: poolWithRow(null),
            provider,
            workerId: 'worker-test',
            objectStore: objectStoreReturning(Buffer.from('x')),
        }), (error) => error.code === 'INPUT_ASSET_UNAVAILABLE');
        assert.equal(beganCall, false);
    } finally {
        queue.isCancellationRequested = originalIsCancellationRequested;
        ledger.claimProviderCallForRecovery = originalClaim;
        ledger.findActiveProviderCall = originalFindActive;
        ledger.beginProviderCallInTransaction = originalBeginInTransaction;
    }
});

test('执行器把读到的字节交给适配器，且只在图生图时带上', async () => {
    const body = Buffer.from('wired-reference', 'utf8');
    const originalIsCancellationRequested = queue.isCancellationRequested;
    const originalLockClaimedTask = queue.lockClaimedTask;
    const originalClaim = ledger.claimProviderCallForRecovery;
    const originalFindActive = ledger.findActiveProviderCall;
    const originalBeginInTransaction = ledger.beginProviderCallInTransaction;
    const originalTerminal = ledger.markProviderCallTerminal;
    let seen = null;
    queue.isCancellationRequested = async () => false;
    queue.lockClaimedTask = async () => ({ id: TASK_ID, status: 'running', cancel_requested: false });
    ledger.claimProviderCallForRecovery = async () => null;
    ledger.findActiveProviderCall = async () => null;
    ledger.beginProviderCallInTransaction = async (_client, args) => ({
        id: 'call-1', task_id: args.taskId, attempt_no: args.attemptNo, idempotency_key: args.idempotencyKey,
        status: 'submitting', provider_job_id: null, lease_token: 'call-lease-1',
    });
    ledger.markProviderCallTerminal = async () => ({});
    try {
        const provider = {
            name: 'myvigna-image',
            async submit(request) {
                seen = request;
                // 用"确定失败"收尾，避免真去轮询：这里验的是请求装配，不是结果获取。
                throw createProviderError('INVALID_REQUEST', { message: 'synthetic rejection' });
            },
            async query() { return null; },
        };
        await assert.rejects(executeTask(poolWithRow(referenceRow(), { allowTransaction: true }), {
            id: TASK_ID,
            owner_id: OWNER_ID,
            lease_token: 'task-lease-token',
            attempts: 1,
            task_type: 'image.edit',
            payload: { logicalModelId: 'gpt-image-2', imageAssetId: ASSET_ID },
        }, {
            pool: poolWithRow(referenceRow()),
            provider,
            workerId: 'worker-test',
            objectStore: objectStoreReturning(body),
        }), (error) => error.code === 'INVALID_REQUEST');
        assert.equal(seen.taskType, 'image.edit');
        assert.deepEqual(seen.sourceImage, { bytes: body, mimeType: 'image/png' });
    } finally {
        queue.isCancellationRequested = originalIsCancellationRequested;
        queue.lockClaimedTask = originalLockClaimedTask;
        ledger.claimProviderCallForRecovery = originalClaim;
        ledger.beginProviderCallInTransaction = originalBeginInTransaction;
        ledger.findActiveProviderCall = originalFindActive;
        ledger.markProviderCallTerminal = originalTerminal;
    }
});
