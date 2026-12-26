'use strict';

const fs = require('node:fs');
const path = require('node:path');
const { parseDatabaseTarget } = require('../lib/server/db/testIsolation');
const { MODE, validateWorkerProviderBinding } = require('../lib/server/providers/providerRegistry');

const FLAG = 'PAINTTRACK_LOCAL_WORKFLOW_WORKER';
const DATABASE_ENV = 'PAINTTRACK_WORKER_DATABASE_URL';
const STORAGE_ENV = 'PAINTTRACK_ASSET_STORAGE_ROOT';
const CONFIG_ENV = 'PAINTTRACK_WORKFLOW_WORKER_CONFIG_PATH';
const SYSTEM_KEYS = Object.freeze(['PATH', 'SystemRoot', 'WINDIR', 'TEMP', 'TMP', 'TMPDIR']);
const WORKER_KEYS = new Set(['NODE_ENV', FLAG, DATABASE_ENV, STORAGE_ENV, CONFIG_ENV]);
const INVALID = 'LOCAL_WORKFLOW_WORKER_CONFIG_INVALID';
const IPC_REQUIRED = 'LOCAL_WORKFLOW_WORKER_IPC_REQUIRED';
const HOST_NOT_WIRED = 'LOCAL_WORKFLOW_WORKER_HOST_NOT_WIRED';
const MAX_CONFIG_BYTES = 16 * 1024;
const DEPLOYMENT_KEYS = ['logicalModelId', 'workerInstanceVersion', 'descriptor', 'approvedBindings', 'expectedWorkflowRoute'];
const controlChars = /[\u0000-\u001f\u007f]/;

function fail(code = INVALID) {
    throw Object.assign(new Error(code), { code });
}

function explicitString(value) {
    return typeof value === 'string' && value !== '' && value === value.trim() && !controlChars.test(value);
}

function validateWorkerUrl(value) {
    if (!explicitString(value)) fail();
    try {
        const url = new URL(value);
        const { database, username } = parseDatabaseTarget(value);
        const suffix = /^pt_local_auth_([a-f0-9]{12})$/.exec(database)?.[1];
        if (!['127.0.0.1', '[::1]'].includes(url.hostname) || url.port !== '5433'
            || !url.password || !suffix || suffix === '000000000000'
            || username !== `pt_local_worker_${suffix}`) fail();
        return url.href;
    } catch {
        // Never attach the parser exception: it may embed the input URL.
        fail();
    }
}

function localAbsolutePath(value, platform) {
    if (!explicitString(value)) fail();
    if (platform === 'win32') {
        // Reject drive-relative, root-relative, UNC and device paths.
        if (!/^[A-Za-z]:[\\/]/.test(value)) fail();
        return path.win32.normalize(value);
    }
    if (!path.posix.isAbsolute(value)) fail();
    return path.posix.normalize(value);
}

function validateConfig(config, platform) {
    if (!config || typeof config !== 'object') fail();
    const ownValue = key => Object.hasOwn(config, key) ? config[key] : undefined;
    return Object.freeze({
        databaseUrl: validateWorkerUrl(ownValue('databaseUrl')),
        assetStorageRoot: localAbsolutePath(ownValue('assetStorageRoot'), platform),
        configPath: localAbsolutePath(ownValue('configPath'), platform),
    });
}

function systemKey(key, platform) {
    return SYSTEM_KEYS.find(name => key === name || (platform === 'win32' && key.toLowerCase() === name.toLowerCase()));
}

/** Only explicit settings cross this boundary; source supplies a few OS variables, never Worker settings. */
function createWorkflowWorkerEnvironment(config = {}, source = {}, platform = process.platform) {
    const validated = validateConfig(config, platform);
    const env = {};
    for (const key of Object.keys(source)) {
        const name = systemKey(key, platform);
        if (!name || (Object.hasOwn(env, name) && key !== name)) continue;
        const value = source[key];
        if (typeof value === 'string' && !value.includes('\u0000')) env[name] = value;
    }
    return {
        ...env,
        NODE_ENV: 'development',
        [FLAG]: '1',
        [DATABASE_ENV]: validated.databaseUrl,
        [STORAGE_ENV]: validated.assetStorageRoot,
        [CONFIG_ENV]: validated.configPath,
    };
}

function readWorkflowWorkerLaunchConfig(childProcess, platform = process.platform) {
    if (childProcess?.connected !== true || typeof childProcess.send !== 'function') fail(IPC_REQUIRED);
    const env = childProcess.env;
    if (!env || !Object.hasOwn(env, FLAG) || env[FLAG] !== '1'
        || !Object.hasOwn(env, 'NODE_ENV') || env.NODE_ENV !== 'development'
        || Object.keys(env).some(key => !WORKER_KEYS.has(key) && !systemKey(key, platform))) fail();
    const ownValue = key => Object.hasOwn(env, key) ? env[key] : undefined;
    return validateConfig({
        databaseUrl: ownValue(DATABASE_ENV),
        assetStorageRoot: ownValue(STORAGE_ENV),
        configPath: ownValue(CONFIG_ENV),
    }, platform);
}

function readBoundedConfig(file) {
    const before = fs.lstatSync(file);
    if (!before.isFile() || before.size === 0 || before.size > MAX_CONFIG_BYTES) fail();
    const fd = fs.openSync(file, fs.constants.O_RDONLY | (fs.constants.O_NOFOLLOW ?? 0) | (fs.constants.O_NONBLOCK ?? 0));
    try {
        const opened = fs.fstatSync(fd);
        if (!opened.isFile() || opened.dev !== before.dev || opened.ino !== before.ino
            || opened.size === 0 || opened.size > MAX_CONFIG_BYTES) fail();
        const bytes = Buffer.alloc(MAX_CONFIG_BYTES + 1);
        let count = 0;
        while (count < bytes.length) {
            const read = fs.readSync(fd, bytes, count, bytes.length - count, null);
            if (read === 0) break;
            count += read;
        }
        if (count !== opened.size) fail();
        return new TextDecoder('utf-8', { fatal: true, ignoreBOM: true }).decode(bytes.subarray(0, count));
    } finally {
        fs.closeSync(fd);
    }
}

function parseConfigJson(text) {
    const value = JSON.parse(text);
    // JSON.parse has checked syntax, but would silently keep the last duplicate key.
    // Track keys per object, decoding escapes so equivalent keys also conflict.
    const containers = [];
    for (const [token, string, colon] of text.matchAll(/("(?:[^"\\]|\\.)*")(\s*:)?|[{}\[\]]/gs)) {
        if (colon) {
            const keys = containers.at(-1);
            const key = JSON.parse(string);
            if (keys.has(key)) fail();
            keys.add(key);
        } else if (token === '{') containers.push(new Set());
        else if (token === '[') containers.push(null);
        else if (token === '}' || token === ']') containers.pop();
    }
    return value;
}

function exactKeys(value, keys) {
    return value !== null && typeof value === 'object' && !Array.isArray(value)
        && Object.keys(value).length === keys.length && keys.every(key => Object.hasOwn(value, key));
}

function readWorkflowWorkerDeploymentConfig(configPath, platform = process.platform) {
    try {
        const file = localAbsolutePath(configPath, platform);
        if (platform === 'win32' && file.slice(2).includes(':')) fail();
        const config = parseConfigJson(readBoundedConfig(file));
        if (!exactKeys(config, DEPLOYMENT_KEYS)) fail();
        const { logicalModelId, workerInstanceVersion, descriptor, approvedBindings, expectedWorkflowRoute } = config;
        if (!explicitString(logicalModelId) || !/^[a-z0-9][a-z0-9._-]{1,127}$/.test(logicalModelId)
            || !explicitString(workerInstanceVersion) || !/^[A-Za-z0-9][A-Za-z0-9._:-]{0,127}$/.test(workerInstanceVersion)
            || !exactKeys(expectedWorkflowRoute, ['version', 'hash'])
            || !Number.isSafeInteger(expectedWorkflowRoute.version) || expectedWorkflowRoute.version < 1
            || !explicitString(expectedWorkflowRoute.hash) || !/^[0-9a-f]{64}$/.test(expectedWorkflowRoute.hash)
            || descriptor?.adapterType !== MODE.MYVIGNA_IMAGE
            || !explicitString(descriptor.baseUrl) || !/^https:\/\/[^\s/?#@\\]+\/v1$/.test(descriptor.baseUrl)
            || !Array.isArray(approvedBindings) || approvedBindings.length !== 1) fail();
        const binding = validateWorkerProviderBinding(descriptor, approvedBindings);
        return Object.freeze({ logicalModelId, workerInstanceVersion, descriptor: binding,
            approvedBindings: Object.freeze([Object.freeze(approvedBindings[0])]),
            expectedWorkflowRoute: Object.freeze(expectedWorkflowRoute) });
    } catch {
        // Never attach paths, filesystem errors, JSON excerpts or binding details.
        fail();
    }
}

function runLocalWorkflowWorkerEntry(childProcess) {
    const { configPath } = readWorkflowWorkerLaunchConfig(childProcess);
    readWorkflowWorkerDeploymentConfig(configPath);
    // A valid deployment file is not proof of catalog access or Worker readiness.
    fail(HOST_NOT_WIRED);
}

if (require.main === module) {
    try {
        runLocalWorkflowWorkerEntry(process);
    } catch (error) {
        const code = [INVALID, IPC_REQUIRED, HOST_NOT_WIRED].includes(error?.code) ? error.code : INVALID;
        process.stderr.write(`${code}\n`);
        process.exitCode = 1;
        if (process.connected) process.disconnect();
    }
}

module.exports = { createWorkflowWorkerEnvironment, readWorkflowWorkerLaunchConfig, readWorkflowWorkerDeploymentConfig,
    runLocalWorkflowWorkerEntry };
