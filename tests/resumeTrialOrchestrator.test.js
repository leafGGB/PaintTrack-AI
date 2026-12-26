'use strict';

const assert = require('node:assert/strict');
const path = require('node:path');
const test = require('node:test');
const { parseArgs, adminTarget, targetDatabaseUrl, run } = require('../scripts/resume-trial');

const taskId = 'e624e9fa-1111-4111-8111-111111111111';
const adminUrl = 'postgresql://postgres:secret@127.0.0.1:5433/postgres';
const databaseUrl = 'postgresql://pt_local_worker_ci_123456789abc:pw@127.0.0.1:5433/pt_local_auth_ci_123456789abc';
const commonArgs = [
    '--task', taskId,
    '--admin-url', adminUrl,
    '--database-url', databaseUrl,
    '--permit', 'trial-test-1',
    '--queries', '25',
    '--reclaim-content',
    '--model', 'minimax-h3-f',
    '--resolution', '480p',
    '--aspect-ratio', '16:9',
];

test('默认预演不要求凭据文件，也不启动恢复 Worker', async () => {
    const calls = [];
    const code = await run(commonArgs, {
        runScript: (script, args) => {
            calls.push({ script, args });
            return { status: 0 };
        },
    });
    assert.equal(code, 0);
    assert.equal(calls.length, 1);
    assert.equal(path.basename(calls[0].script), 'resume-trial-task.js');
    assert.ok(calls[0].args.includes('--reclaim-content'));
    assert.ok(!calls[0].args.includes('--apply'));
});

test('显式 apply 先提交恢复状态，再以零提交/零下载启动 Worker', async () => {
    const calls = [];
    const code = await run([...commonArgs, '--apply', '--credential-file', 'C:\\Users\\test\\.painttrack\\video.credential'], {
        runScript: (script, args, options) => {
            calls.push({ script, args, options });
            return { status: 0 };
        },
    });
    assert.equal(code, 0);
    assert.equal(calls.length, 2);
    assert.equal(path.basename(calls[0].script), 'resume-trial-task.js');
    assert.ok(calls[0].args.includes('--apply'));
    assert.equal(path.basename(calls[1].script), 'resume-trial-worker.js');
    assert.equal(calls[1].args[calls[1].args.indexOf('--submissions') + 1], '0');
    assert.equal(calls[1].args[calls[1].args.indexOf('--downloads') + 1], '0');
    assert.equal(calls[1].args[calls[1].args.indexOf('--aspect-ratio') + 1], '16:9');
});

test('预演参数拒绝提交许可、下载额度和未知状态重开', () => {
    assert.throws(() => parseArgs([...commonArgs, '--submissions', '1']), /未知参数/);
    assert.throws(() => parseArgs([...commonArgs, '--downloads', '1']), /downloads 0/);
    assert.throws(() => parseArgs([...commonArgs, '--reopen-provider-unknown']), /需要配合 --apply/);
    assert.throws(() => parseArgs([...commonArgs, '--apply']), /credential-file/);
});

test('管理员目标与显式隔离库连接串均受限于本机 5433', () => {
    assert.throws(() => adminTarget('postgresql://postgres@db.example.com:5433/postgres'));
    assert.throws(() => adminTarget('postgresql://postgres@127.0.0.1:5432/postgres'));
    assert.ok(targetDatabaseUrl(adminUrl, 'pt_local_auth_ci_123456789abc').includes('/pt_local_auth_ci_123456789abc'));
});

test('子脚本失败时停止编排且不继续启动 Worker', async () => {
    const calls = [];
    const code = await run([...commonArgs, '--apply', '--credential-file', 'C:\\Users\\test\\.painttrack\\video.credential'], {
        runScript: (script, args) => {
            calls.push(path.basename(script));
            return { status: 1 };
        },
    });
    assert.equal(code, 1);
    assert.deepEqual(calls, ['resume-trial-task.js']);
});
