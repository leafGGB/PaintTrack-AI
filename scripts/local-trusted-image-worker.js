'use strict';

const { FLAG, assertTrustedImageTarget, createTrustedImageExecution } = require('../lib/server/tasks/localTrustedImage');
const { createMockProvider } = require('../lib/server/providers/mockProvider');
const { createTaskProcessor } = require('../lib/server/worker/taskExecutor');
const { startWorker } = require('../lib/server/worker');

async function run() {
    if (typeof process.send !== 'function' || !process.connected) throw new Error('LOCAL_TRUSTED_IMAGE_IPC_REQUIRED');
    const env = process.env;
    if (env[FLAG] !== '1') throw new Error('LOCAL_TRUSTED_IMAGE_MODE_REQUIRED');
    const databaseUrl = env.PAINTTRACK_WORKER_DATABASE_URL;
    assertTrustedImageTarget(env, databaseUrl, 'worker');
    const { taskType, approvedRoutes, providerSelector } = await createTrustedImageExecution(
        createMockProvider({ providerName: 'local-trusted-synthetic-image', providerVersion: '1' }),
    );
    const { pool, worker, closeAbandonPool } = await startWorker({
        databaseUrl,
        taskType,
        approvedRoutes,
        createProcessor: ({ pool: workerPool, workerId }) => createTaskProcessor({
            pool: workerPool, workerId, providerSelector, requireTrustedRoute: true,
        }),
    });
    let stopping = false;
    const stop = () => { stopping = true; worker.stop(); };
    const onMessage = (message) => { if (message === 'local-trusted-image-stop') stop(); };
    process.on('message', onMessage);
    process.once('disconnect', stop);
    process.once('SIGINT', stop);
    process.once('SIGTERM', stop);
    try {
        // startWorker() only constructs the pool. Prove the dedicated Worker role can reach
        // its target database before the launcher receives the readiness capability.
        await pool.query({ text: 'SELECT 1', query_timeout: 3000 });
        if (stopping || !process.connected) stop();
        else process.send('local-trusted-image-ready', error => { if (error) stop(); });
        const result = await worker.run();
        process.stdout.write(`${JSON.stringify(result)}\n`);
        if (result.status === 'failed') process.exitCode = 1;
    } finally {
        process.removeListener('message', onMessage);
        process.removeListener('SIGINT', stop);
        process.removeListener('SIGTERM', stop);
        await pool.end();
        await closeAbandonPool();
        if (process.connected) process.disconnect();
    }
}

run().catch(() => {
    process.stderr.write('LOCAL_TRUSTED_IMAGE_WORKER_FAILED\n');
    process.exitCode = 1;
    if (process.connected) process.disconnect();
});
