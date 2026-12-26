const test = require('node:test');
const assert = require('node:assert/strict');

const {
    startWorker,
    executeTimeoutFromEnv,
    DEFAULT_EXECUTE_TIMEOUT_MS,
    DEFAULT_STATEMENT_TIMEOUT_MS,
    DEFAULT_LOCK_TIMEOUT_MS,
} = require('../lib/server/worker');

const DATABASE_URL = 'postgres://worker@127.0.0.1:5433/pt_local_auth_ci_test';

// 只关心构造参数：startWorker 建池后并不立刻发查询。
class RecordingPool {
    constructor(config) {
        this.config = config;
        RecordingPool.created.push(config);
    }

    async end() {}

    async query() {
        return { rowCount: 0, rows: [] };
    }
}
RecordingPool.created = [];

function withEnv(vars, fn) {
    const saved = {};
    for (const [key, value] of Object.entries(vars)) {
        saved[key] = process.env[key];
        if (value === undefined) delete process.env[key];
        else process.env[key] = value;
    }
    try {
        return fn();
    } finally {
        for (const [key, value] of Object.entries(saved)) {
            if (value === undefined) delete process.env[key];
            else process.env[key] = value;
        }
    }
}

async function startWithPool(vars) {
    RecordingPool.created = [];
    return withEnv(vars, async () => {
        const started = await startWorker({
            databaseUrl: DATABASE_URL,
            workerId: 'worker-timeout-test',
            PoolClass: RecordingPool,
            processTask: async () => ({ status: 'succeeded', result: { kind: 'unspecified' } }),
        });
        return started;
    });
}

test('Worker 连接池默认带语句超时与锁超时', async () => {
    const started = await startWithPool({
        PAINTTRACK_WORKER_STATEMENT_TIMEOUT_MS: undefined,
        PAINTTRACK_WORKER_LOCK_TIMEOUT_MS: undefined,
    });
    const config = RecordingPool.created[0];
    assert.equal(config.statement_timeout, DEFAULT_STATEMENT_TIMEOUT_MS);
    assert.equal(config.lock_timeout, DEFAULT_LOCK_TIMEOUT_MS);
    // 锁超时必须比语句超时更短，否则等锁会先被 statement_timeout 吃掉，
    // 报 57014（看起来像查询慢）而不是 55P03（等锁），诊断价值差一档。
    assert.ok(config.lock_timeout < config.statement_timeout);
    await started.pool.end();
});

test('两个超时都可以用环境变量改写', async () => {
    const started = await startWithPool({
        PAINTTRACK_WORKER_STATEMENT_TIMEOUT_MS: '30000',
        PAINTTRACK_WORKER_LOCK_TIMEOUT_MS: '2500',
    });
    const config = RecordingPool.created[0];
    assert.equal(config.statement_timeout, 30000);
    assert.equal(config.lock_timeout, 2500);
    await started.pool.end();
});

test('超时配置写错时拒绝启动而不是静默回退', async () => {
    for (const bad of ['0', '-1', 'abc', '1.5']) {
        await assert.rejects(
            startWithPool({ PAINTTRACK_WORKER_STATEMENT_TIMEOUT_MS: bad }),
            (error) => error instanceof TypeError && /PAINTTRACK_WORKER_STATEMENT_TIMEOUT_MS/.test(error.message),
            `值 ${bad} 必须被拒绝`,
        );
    }
});

test('执行墙钟默认值来自有依据的常量，且与任何一次故障观测无关', () => {
    // 上一轮空转是 170 秒；把 170/180 写死会把"下一次的 3 秒或 900 秒"判错。
    assert.equal(executeTimeoutFromEnv({}, undefined), DEFAULT_EXECUTE_TIMEOUT_MS);
    assert.ok(DEFAULT_EXECUTE_TIMEOUT_MS >= 300_000, '默认值要覆盖最慢的合法作业，而不是兜某次事故的时长');
    assert.notEqual(DEFAULT_EXECUTE_TIMEOUT_MS, 170_000);
    assert.notEqual(DEFAULT_EXECUTE_TIMEOUT_MS, 180_000);
});

test('执行墙钟的覆盖顺序：显式参数 > 环境变量 > 默认值', () => {
    assert.equal(executeTimeoutFromEnv({ PAINTTRACK_WORKER_EXECUTE_TIMEOUT_MS: '120000' }, undefined), 120_000);
    assert.equal(executeTimeoutFromEnv({ PAINTTRACK_WORKER_EXECUTE_TIMEOUT_MS: '120000' }, 45_000), 45_000);
    // 0 是合法的"关闭"语义，只有 createWorker 认它；这里原样透传，避免把"关闭"改成"默认"。
    assert.equal(executeTimeoutFromEnv({}, 0), 0);
    assert.throws(() => executeTimeoutFromEnv({ PAINTTRACK_WORKER_EXECUTE_TIMEOUT_MS: 'x' }, undefined), TypeError);
});
