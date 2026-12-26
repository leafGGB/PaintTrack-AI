'use strict';

const { randomBytes, randomUUID } = require('node:crypto');

// Probe the very same local store used for archiving, not a separate scratch store.
// This does not certify production storage or the permissions of another process.
async function probeLocalObjectStore(objectStore) {
    if (typeof objectStore?.putObject !== 'function' || typeof objectStore?.getObject !== 'function'
        || typeof objectStore?.deleteObject !== 'function') return false;

    const key = `internal/workflow-readiness/${randomUUID()}`;
    const expected = randomBytes(16);
    let passed = false;
    try {
        await objectStore.putObject({ key, body: Buffer.from(expected), acl: 'private' });
        const stored = await objectStore.getObject({ key });
        if (stored?.key !== key || !(stored.body instanceof Uint8Array) || !expected.equals(stored.body)) return false;
        if (await objectStore.deleteObject({ key }) !== true) return false;
        passed = await objectStore.getObject({ key }) === null;
        return passed;
    } catch {
        // Do not leak local paths or adapter errors into startup diagnostics.
        return false;
    } finally {
        // A write may have taken effect before reporting failure. Clean up only
        // our own key; even successful cleanup cannot upgrade a failed probe.
        if (!passed) {
            try {
                await objectStore.deleteObject({ key });
            } catch {
                // Best effort: an unavailable store may leave the synthetic object behind.
            }
        }
    }
}

module.exports = { probeLocalObjectStore };
