'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const { createHash } = require('node:crypto');
const {
    CANONICAL_JSON_VERSION,
    CanonicalJsonError,
    canonicalJson,
    sha256CanonicalJson,
    sha256Utf8,
} = require('../lib/server/jsonCanonicalization');
const { stableStringify: taskStableStringify } = require('../lib/server/tasks/taskSubmission');
const { stableStringify: routeStableStringify } = require('../lib/server/tasks/modelRouteResolver');

function legacyStableStringify(value) {
    if (Array.isArray(value)) return `[${value.map(legacyStableStringify).join(',')}]`;
    if (value && typeof value === 'object') {
        return `{${Object.keys(value).sort()
            .map((key) => `${JSON.stringify(key)}:${legacyStableStringify(value[key])}`)
            .join(',')}}`;
    }
    return JSON.stringify(value);
}

test('canonical JSON v1 keeps historical bytes for valid task and route payloads', () => {
    assert.equal(CANONICAL_JSON_VERSION, 1);
    const values = [
        null,
        true,
        false,
        0,
        -0,
        1.25,
        'PaintTrack / 图片',
        [],
        [1, 'two', null, { z: 1, a: 2 }],
        { taskType: 'image.generate', payload: { logicalModelId: 'test-image', prompt: 'a cat', outputCount: 1 } },
        { snapshotVersion: 1, capabilitySnapshot: { operation: 'image.generate', mediaType: 'image' } },
    ];

    for (const value of values) {
        assert.equal(canonicalJson(value), legacyStableStringify(value));
        assert.equal(taskStableStringify(value), canonicalJson(value));
        assert.equal(routeStableStringify(value), canonicalJson(value));
    }
});

test('canonical JSON sorts nested keys and preserves array order', () => {
    const first = { z: [{ b: 2, a: 1 }, 3], a: { y: true, x: false } };
    const reordered = { a: { x: false, y: true }, z: [{ a: 1, b: 2 }, 3] };
    assert.equal(canonicalJson(first), '{"a":{"x":false,"y":true},"z":[{"a":1,"b":2},3]}');
    assert.equal(canonicalJson(first), canonicalJson(reordered));
    assert.notEqual(canonicalJson([1, 2]), canonicalJson([2, 1]));
});

test('canonical hashes are lowercase SHA-256 over exact UTF-8 canonical bytes', () => {
    const value = { b: '图片', a: 1 };
    const canonical = '{"a":1,"b":"图片"}';
    const expected = createHash('sha256').update(canonical, 'utf8').digest('hex');
    assert.equal(sha256CanonicalJson(value), expected);
    assert.match(sha256CanonicalJson(value), /^[0-9a-f]{64}$/);
    assert.equal(sha256Utf8(canonical), expected);
    assert.equal(sha256CanonicalJson(value), sha256CanonicalJson({ a: 1, b: '图片' }));
    assert.throws(() => sha256Utf8(Buffer.from(canonical)), TypeError);
});

test('canonical JSON rejects lossy, executable, cyclic and non-plain values', () => {
    const cycle = {};
    cycle.self = cycle;
    const accessor = {};
    Object.defineProperty(accessor, 'value', { enumerable: true, get() { throw new Error('must not execute'); } });
    const symbolKey = { [Symbol('hidden')]: 1 };
    const sparse = new Array(1);
    const extraArrayProperty = [1];
    extraArrayProperty.extra = true;

    for (const value of [
        undefined,
        () => 1,
        Symbol('value'),
        1n,
        NaN,
        Infinity,
        new Date(0),
        Buffer.from('x'),
        Object.create({ inherited: true }),
        cycle,
        accessor,
        symbolKey,
        sparse,
        extraArrayProperty,
    ]) {
        assert.throws(() => canonicalJson(value), CanonicalJsonError);
    }
});

test('canonical JSON rejects cycles in arrays and bounds excessive depth and node count', () => {
    const cycle = [];
    cycle.push(cycle);
    assert.throws(() => canonicalJson(cycle), CanonicalJsonError);

    let deep = null;
    for (let index = 0; index < 130; index += 1) deep = { nested: deep };
    assert.throws(() => canonicalJson(deep), CanonicalJsonError);
    assert.throws(() => canonicalJson(Array.from({ length: 100001 }, () => null)), CanonicalJsonError);
});
