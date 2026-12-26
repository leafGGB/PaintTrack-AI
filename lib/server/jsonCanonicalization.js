'use strict';

const { createHash } = require('node:crypto');

const CANONICAL_JSON_VERSION = 1;
const MAX_CANONICAL_JSON_DEPTH = 128;
const MAX_CANONICAL_JSON_NODES = 100000;

class CanonicalJsonError extends TypeError {
    constructor(message = 'Value is not supported canonical JSON') {
        super(message);
        this.name = 'CanonicalJsonError';
        this.code = 'CANONICAL_JSON_INVALID';
    }
}

function isPlainObject(value) {
    if (value === null || typeof value !== 'object' || Array.isArray(value)) return false;
    const prototype = Object.getPrototypeOf(value);
    return prototype === Object.prototype || prototype === null;
}

function invalid() {
    throw new CanonicalJsonError();
}

function serialize(value, state, depth) {
    state.nodes += 1;
    if (depth > MAX_CANONICAL_JSON_DEPTH || state.nodes > MAX_CANONICAL_JSON_NODES) invalid();

    if (value === null) return 'null';
    if (typeof value === 'string' || typeof value === 'boolean') return JSON.stringify(value);
    if (typeof value === 'number') {
        if (!Number.isFinite(value)) invalid();
        return JSON.stringify(value);
    }
    if (typeof value !== 'object') invalid();

    if (state.active.has(value)) invalid();
    state.active.add(value);
    try {
        if (Array.isArray(value)) {
            if (value.length > MAX_CANONICAL_JSON_NODES) invalid();
            const keys = Reflect.ownKeys(value);
            if (keys.some((key) => typeof key === 'symbol'
                || (key !== 'length' && (!/^(0|[1-9][0-9]*)$/.test(key)
                    || !Number.isSafeInteger(Number(key)) || Number(key) >= value.length)))) invalid();

            const entries = [];
            for (let index = 0; index < value.length; index += 1) {
                const descriptor = Object.getOwnPropertyDescriptor(value, String(index));
                if (!descriptor || !descriptor.enumerable || !Object.hasOwn(descriptor, 'value')) invalid();
                entries.push(serialize(descriptor.value, state, depth + 1));
            }
            return `[${entries.join(',')}]`;
        }

        if (!isPlainObject(value)) invalid();
        const keys = Reflect.ownKeys(value);
        if (keys.some((key) => typeof key === 'symbol')) invalid();
        keys.sort();

        const entries = keys.map((key) => {
            const descriptor = Object.getOwnPropertyDescriptor(value, key);
            if (!descriptor || !descriptor.enumerable || !Object.hasOwn(descriptor, 'value')) invalid();
            return `${JSON.stringify(key)}:${serialize(descriptor.value, state, depth + 1)}`;
        });
        return `{${entries.join(',')}}`;
    } finally {
        state.active.delete(value);
    }
}

/**
 * Project canonical JSON v1: JSON-compatible primitives/arrays/plain objects,
 * recursively sorted object keys, and no lossy coercions or executable accessors.
 */
function canonicalJson(value) {
    return serialize(value, { active: new Set(), nodes: 0 }, 0);
}

function sha256Utf8(value) {
    if (typeof value !== 'string') throw new TypeError('value must be a string');
    return createHash('sha256').update(value, 'utf8').digest('hex');
}

function sha256CanonicalJson(value) {
    return sha256Utf8(canonicalJson(value));
}

module.exports = {
    CANONICAL_JSON_VERSION,
    CanonicalJsonError,
    canonicalJson,
    sha256CanonicalJson,
    sha256Utf8,
};
