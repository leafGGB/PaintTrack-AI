'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs/promises');
const path = require('node:path');
const { createFileObjectStore } = require('../lib/server/storage/fileObjectStore');
const { probeLocalObjectStore } = require('../lib/server/storage/probeLocalObjectStore');

async function fileFixture(t) {
    const root = await fs.mkdtemp(path.join(__dirname, '.workflow-probe-'));
    t.after(() => fs.rm(root, { recursive: true, force: true }));
    return { root, store: createFileObjectStore({ rootDirectory: root }) };
}

test('本地探针私有写入、读回、删除并确认不存在；并发使用不同的键且不碰归档对象', async (t) => {
    const { root, store } = await fileFixture(t);
    const assetKey = 'users/owner/assets/existing';
    const assetBytes = Buffer.from([0, 255, 7]);
    await store.putObject({ key: assetKey, body: assetBytes, acl: 'private' });
    const operations = new Map();
    const writes = [];
    const traced = {
        async putObject(input) {
            writes.push(input);
            operations.set(input.key, ['put']);
            return store.putObject(input);
        },
        async getObject(input) {
            operations.get(input.key).push('get');
            return store.getObject(input);
        },
        async deleteObject(input) {
            operations.get(input.key).push('delete');
            return store.deleteObject(input);
        },
    };
    assert.deepEqual(await Promise.all([probeLocalObjectStore(traced), probeLocalObjectStore(traced)]), [true, true]);
    assert.equal(operations.size, 2);
    assert.equal(writes.length, 2);
    for (const { key, body, acl } of writes) {
        assert.match(key, /^internal\/workflow-readiness\/[0-9a-f-]{36}$/);
        assert.equal(acl, 'private');
        assert.equal(body.length, 16);
        assert.deepEqual(operations.get(key), ['put', 'get', 'delete', 'get']);
        assert.equal(await store.getObject({ key }), null);
    }
    assert.deepEqual(await fs.readdir(path.join(root, 'internal', 'workflow-readiness')), []);
    assert.deepEqual((await store.getObject({ key: assetKey })).body, assetBytes);
});

const injectedFailure = () => { throw new Error('test-only filesystem failure'); };
const cases = [
    ['写入后报错仍清理', ['put', 'delete'], false, { put: async result => { await result(); injectedFailure(); } }],
    ['读不到对象', ['put', 'get', 'delete'], false, { get: async () => null }],
    ['同长度的错误字节', ['put', 'get', 'delete'], false, { get: async result => {
        const record = await result();
        record.body[0] ^= 0xff;
        return record;
    } }],
    ['读取抛错', ['put', 'get', 'delete'], false, { get: injectedFailure }],
    ['删除返回非 true', ['put', 'get', 'delete', 'delete'], false, { delete: (result, attempt) => attempt === 1 ? 1 : result() }],
    ['删除声称成功但对象还在', ['put', 'get', 'delete', 'get', 'delete'], false, { delete: (result, attempt) => attempt === 1 ? true : result() }],
    ['删除与补清理均失败仍返回失败', ['put', 'get', 'delete', 'delete'], true, { delete: injectedFailure }],
];

for (const [label, expectedCalls, remains, overrides] of cases) {
    test(`本地存储探针失败关闭：${label}`, async (t) => {
        const { store } = await fileFixture(t);
        const calls = [];
        const keys = new Set();
        let deletes = 0;
        function run(action, input, perform, attempt) {
            calls.push(action);
            keys.add(input.key);
            return overrides[action] ? overrides[action](perform, attempt) : perform();
        }
        const faulted = {
            putObject(input) { return run('put', input, () => store.putObject(input)); },
            getObject(input) { return run('get', input, () => store.getObject(input)); },
            deleteObject(input) { return run('delete', input, () => store.deleteObject(input), ++deletes); },
        };
        assert.equal(await probeLocalObjectStore(faulted), false);
        assert.deepEqual(calls, expectedCalls);
        assert.equal(keys.size, 1);
        const [key] = keys;
        assert.equal((await store.getObject({ key })) !== null, remains);
    });
}
