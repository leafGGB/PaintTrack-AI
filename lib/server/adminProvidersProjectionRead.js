'use strict';

const { sql } = require('drizzle-orm');
const { getDatabase } = require('./db');

const CONTRACT_VERSION = 'admin_providers_read_v1';
const DEFAULT_LIMIT = 20;
const MAX_LIMIT = 50;
const SLUG_PATTERN = /^[a-z0-9][a-z0-9-]{1,62}$/;
const UUID_PATTERN = /^[0-9a-f]{8}-(?:[0-9a-f]{4}-){3}[0-9a-f]{12}$/i;
const UTC_PATTERN = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{6}Z$/;
const FILTERS = ['all', 'true', 'false'];

function fail(code) {
    const error = new Error(code);
    error.code = code;
    throw error;
}

function parseLimit(value) {
    if (value === null) return DEFAULT_LIMIT;
    if (!/^\d+$/.test(value) || Number(value) < 1 || Number(value) > MAX_LIMIT) fail('INVALID_ADMIN_PROVIDER_QUERY');
    return Number(value);
}

function decodeCursor(value) {
    if (value === null) return null;
    if (typeof value !== 'string' || value.length > 1024 || !/^[A-Za-z0-9_-]+$/.test(value)) fail('INVALID_ADMIN_PROVIDER_QUERY');
    let parsed;
    try {
        const bytes = Buffer.from(value, 'base64url');
        if (bytes.toString('base64url') !== value) fail('INVALID_ADMIN_PROVIDER_QUERY');
        parsed = JSON.parse(bytes.toString('utf8'));
    } catch { fail('INVALID_ADMIN_PROVIDER_QUERY'); }
    if (!parsed || Object.keys(parsed).length !== 3 || parsed.v !== 1
        || typeof parsed.slug !== 'string' || !SLUG_PATTERN.test(parsed.slug)
        || !FILTERS.includes(parsed.enabled)) fail('INVALID_ADMIN_PROVIDER_QUERY');
    return { v: 1, slug: parsed.slug, enabled: parsed.enabled };
}

function parseQuery(params = new URLSearchParams()) {
    if (!(params instanceof URLSearchParams)) fail('INVALID_ADMIN_PROVIDER_QUERY');
    const allowed = new Set(['enabled', 'limit', 'cursor']);
    for (const key of params.keys()) {
        if (!allowed.has(key) || params.getAll(key).length !== 1) fail('INVALID_ADMIN_PROVIDER_QUERY');
    }
    const enabled = params.get('enabled') ?? 'all';
    if (!FILTERS.includes(enabled)) fail('INVALID_ADMIN_PROVIDER_QUERY');
    const cursor = decodeCursor(params.get('cursor'));
    if (cursor && cursor.enabled !== enabled) fail('INVALID_ADMIN_PROVIDER_QUERY');
    return { enabled, limit: parseLimit(params.get('limit')), cursor };
}

function encodeCursor(row, query) {
    return Buffer.from(JSON.stringify({ v: 1, slug: row.slug, enabled: query.enabled }), 'utf8').toString('base64url');
}

function projectProvider(row) {
    if (typeof row?.providerInstanceId !== 'string' || !UUID_PATTERN.test(row.providerInstanceId)
        || typeof row.slug !== 'string' || !SLUG_PATTERN.test(row.slug) || typeof row.displayName !== 'string'
        || typeof row.enabled !== 'boolean' || !Number.isInteger(row.configVersion)
        || row.configVersion < 1 || row.configVersion > 2147483647) fail('ADMIN_PROVIDERS_DATA_INVALID');
    const { providerInstanceId, slug, displayName, enabled, configVersion } = row;
    return { providerInstanceId, slug, displayName, enabled, configVersion };
}

function projectRows(rows, query, maxLength) {
    if (!Array.isArray(rows) || rows.length > maxLength) fail('ADMIN_PROVIDERS_DATA_INVALID');
    let previous = query.cursor?.slug ?? '';
    const ids = new Set();
    return Array.from(rows, row => {
        const provider = projectProvider(row);
        const id = provider.providerInstanceId.toLowerCase();
        if (provider.slug <= previous || ids.has(id)
            || (query.enabled !== 'all' && String(provider.enabled) !== query.enabled)) fail('ADMIN_PROVIDERS_DATA_INVALID');
        previous = provider.slug;
        ids.add(id);
        return provider;
    });
}

function providerPageEnvelope(data, asOf, query, requestId = null) {
    if (typeof asOf !== 'string' || !UTC_PATTERN.test(asOf) || !Number.isFinite(Date.parse(asOf))) fail('ADMIN_PROVIDERS_DATA_INVALID');
    const providers = projectRows(data?.providers, query, query.limit);
    const nextCursor = data.nextCursor;
    if (nextCursor !== null && (providers.length !== query.limit
        || nextCursor !== encodeCursor(providers.at(-1), query))) fail('ADMIN_PROVIDERS_DATA_INVALID');
    return {
        ok: true,
        data: { providers, nextCursor },
        error: null,
        meta: {
            source: 'api', mock: false, writesAvailable: false, contractVersion: CONTRACT_VERSION,
            requestId, asOf, timeZone: 'UTC', scope: 'current_admin_provider_catalog',
            capabilities: { providerInstancesRead: true, routesRead: false, healthRead: false, credentialsRead: false },
            orderBy: ['slug:C:asc'],
        },
    };
}

async function databaseClock(tx) {
    const result = await tx.execute(sql`SELECT to_char(pg_catalog.clock_timestamp() AT TIME ZONE 'UTC',
        'YYYY-MM-DD"T"HH24:MI:SS.US"Z"') AS as_of`);
    return result.rows[0]?.as_of;
}

function createAdminProvidersProjectionRead({ database = getDatabase, clock = databaseClock } = {}) {
    if (typeof clock !== 'function') throw new TypeError('Provider 投影时钟依赖必须是函数');
    return Object.freeze({
        async read(params = new URLSearchParams()) {
            const query = parseQuery(params);
            const db = typeof database === 'function' ? database() : database;
            return db.transaction(async tx => {
                await tx.execute(sql`SET LOCAL statement_timeout = '5s'`);
                const asOf = await clock(tx);
                const enabled = query.enabled === 'all' ? null : query.enabled === 'true';
                const result = await tx.execute(sql`SELECT provider_instance_id, slug, display_name, enabled, config_version
                    FROM public.admin_provider_instances_read(${enabled}::boolean, ${query.cursor?.slug ?? null}::text, ${query.limit}::integer)
                    ORDER BY slug COLLATE "C"`);
                if (!Array.isArray(result?.rows) || result.rows.length > query.limit + 1) fail('ADMIN_PROVIDERS_DATA_INVALID');
                const rows = projectRows(Array.from(result.rows, row => ({
                    providerInstanceId: row?.provider_instance_id,
                    slug: row?.slug,
                    displayName: row?.display_name,
                    enabled: row?.enabled,
                    configVersion: row?.config_version,
                })), query, query.limit + 1);
                const providers = rows.slice(0, query.limit);
                const nextCursor = rows.length > query.limit ? encodeCursor(providers.at(-1), query) : null;
                return providerPageEnvelope({ providers, nextCursor }, asOf, query);
            }, { isolationLevel: 'repeatable read', accessMode: 'read only' });
        },
    });
}

module.exports = { CONTRACT_VERSION, DEFAULT_LIMIT, MAX_LIMIT, parseQuery, decodeCursor, providerPageEnvelope, createAdminProvidersProjectionRead };
