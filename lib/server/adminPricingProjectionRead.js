'use strict';

const { sql } = require('drizzle-orm');
const { getDatabase } = require('./db');

const CONTRACT_VERSION = 'admin_pricing_read_v1';
const MODEL = /^[a-z0-9][a-z0-9._-]{1,127}$/;
const UUID = /^[0-9a-f]{8}-(?:[0-9a-f]{4}-){3}[0-9a-f]{12}$/;
const VERSION = /^[A-Za-z0-9][A-Za-z0-9._:/-]{0,127}$/;
const RESOLUTION = /^[1-9][0-9]{0,7}x[1-9][0-9]{0,7}$/;
const TENTHS = /^(0|[1-9][0-9]{0,15})$/;
const MAX_US = 253402300799999999n;
const rowStates = new Set(['cancelled', 'revoked', 'scheduled', 'effective', 'superseded']);
const headStates = new Set(['revoked', 'disabled', 'model_version_mismatch', 'unsupported_template', 'invalid_config', 'current']);

class PricingQueryError extends Error {
    constructor() { super('INVALID_ADMIN_PRICING_QUERY'); }
}
function invalidData() { throw new Error('ADMIN_PRICING_DATA_INVALID'); }
function matches(value, pattern) { return typeof value === 'string' && pattern.test(value); }
function micros(value, aligned = false) {
    if (!matches(value, /^(0|[1-9][0-9]{0,17})$/)) return false;
    const n = BigInt(value);
    return n <= MAX_US && (!aligned || n % 1000000n === 0n);
}
function encodeCursor(modelId, modelPk, beforeUs) {
    return Buffer.from(JSON.stringify({ v: 1, modelId, modelPk, beforeUs })).toString('base64url');
}
function parseQuery(params) {
    if (!(params instanceof URLSearchParams)) throw new PricingQueryError();
    const allowed = new Set(['modelId', 'limit', 'cursor']);
    for (const key of params.keys()) {
        if (!allowed.has(key) || params.getAll(key).length !== 1) throw new PricingQueryError();
    }
    const modelId = params.get('modelId');
    const limit = params.get('limit') ?? '20';
    if (!matches(modelId, MODEL) || !/^(?:[1-9]|[1-4][0-9]|50)$/.test(limit)) throw new PricingQueryError();
    const encoded = params.get('cursor');
    let cursor = null;
    if (encoded !== null) {
        if (encoded.length > 512 || !/^[A-Za-z0-9_-]+$/.test(encoded)) throw new PricingQueryError();
        try {
            const parsed = JSON.parse(Buffer.from(encoded, 'base64url').toString('utf8'));
            if (parsed?.v !== 1 || parsed.modelId !== modelId || !matches(parsed.modelPk, UUID)
                || !micros(parsed.beforeUs, true) || encoded !== encodeCursor(modelId, parsed.modelPk, parsed.beforeUs)) {
                throw new PricingQueryError();
            }
            cursor = { modelPk: parsed.modelPk, beforeUs: parsed.beforeUs };
        } catch { throw new PricingQueryError(); }
    }
    return { modelId, limit: Number(limit), cursor };
}

function positive(value, max = Number.MAX_SAFE_INTEGER) {
    return Number.isSafeInteger(value) && value > 0 && value <= max;
}
function sortedList(values, valid) {
    if (!Array.isArray(values) || values.length < 1 || values.length > 50) invalidData();
    return Array.from(values, (item, index) => {
        if (!valid(item) || (index > 0 && !(values[index - 1] < item))) invalidData();
        return item;
    });
}
function projectTiers(template, tiers) {
    if (template === null && tiers === null) return null;
    if (template === 'image_unit_quantity' && positive(tiers?.maxOutputCount, Number.MAX_SAFE_INTEGER - 1)) {
        if (!matches(tiers.unitPriceTenths, TENTHS) || BigInt(tiers.unitPriceTenths) > 9007199254740991n) invalidData();
        return { maxOutputCount: tiers.maxOutputCount, unitPriceTenths: tiers.unitPriceTenths };
    }
    if (template === 'image_resolution_quantity' && positive(tiers?.maxOutputCount, Number.MAX_SAFE_INTEGER - 1)) {
        return { resolutionKeys: sortedList(tiers.resolutionKeys, value => matches(value, RESOLUTION)), maxOutputCount: tiers.maxOutputCount };
    }
    if (template === 'video_duration_fps' && positive(tiers?.minDurationMs) && positive(tiers.maxDurationMs, Number.MAX_SAFE_INTEGER - 1)
        && tiers.minDurationMs <= tiers.maxDurationMs) {
        return { minDurationMs: tiers.minDurationMs, maxDurationMs: tiers.maxDurationMs, fps: sortedList(tiers.fps, value => positive(value)) };
    }
    return invalidData();
}

function projectPage(raw, query, maxRows) {
    if (!matches(raw?.modelPk, UUID) || (query.cursor && query.cursor.modelPk !== raw.modelPk)
        || !micros(raw.asOfUs) || !Array.isArray(raw.versions) || raw.versions.length > maxRows) invalidData();
    let head = null;
    if (raw.head !== null) {
        if (!matches(raw.head?.versionId, UUID) || !headStates.has(raw.head.state)) invalidData();
        head = { versionId: raw.head.versionId, state: raw.head.state };
    }
    const ids = new Set();
    let previous = query.cursor ? BigInt(query.cursor.beforeUs) : null;
    const asOf = BigInt(raw.asOfUs);
    const versions = Array.from(raw.versions, row => {
        if (!matches(row?.versionId, UUID) || ids.has(row.versionId) || !matches(row.version, VERSION)
            || !micros(row.effectiveFromUs, true) || !rowStates.has(row.status)) invalidData();
        const effective = BigInt(row.effectiveFromUs);
        const isHead = row.versionId === head?.versionId;
        if ((previous !== null && effective >= previous)
            || (row.status === 'scheduled' && effective <= asOf)
            || (['effective', 'superseded'].includes(row.status) && effective > asOf)
            || (row.status === 'effective' && !isHead)
            || (isHead && (effective > asOf || row.status !== (head.state === 'revoked' ? 'revoked' : 'effective')))) invalidData();
        ids.add(row.versionId);
        previous = effective;
        const tierSummary = projectTiers(row.template, row.tierSummary);
        if (isHead && ((head.state === 'current' && tierSummary === null)
            || (head.state === 'unsupported_template' && tierSummary !== null))) invalidData();
        return { versionId: row.versionId, version: row.version, template: row.template, effectiveFromUs: row.effectiveFromUs, status: row.status, tierSummary };
    });
    return { modelPk: raw.modelPk, asOfUs: raw.asOfUs, head, versions };
}

function pricingPageEnvelope(data, query, requestId) {
    const { modelPk, asOfUs, head, versions } = projectPage(data, query, query.limit);
    const nextCursor = data.nextCursor;
    if (nextCursor !== null && (versions.length !== query.limit
        || nextCursor !== encodeCursor(query.modelId, modelPk, versions.at(-1).effectiveFromUs))) invalidData();
    return { ok: true, data: { modelId: query.modelId, modelPk, asOfUs, head, versions, nextCursor }, error: null,
        meta: { source: 'api', mock: false, writesAvailable: false, contractVersion: CONTRACT_VERSION,
            requestId, timeZone: 'UTC', orderBy: ['effectiveFromUs:desc'], scope: 'admin_pricing_version_summary' } };
}

function createAdminPricingProjectionRead({ database = getDatabase } = {}) {
    return Object.freeze({ async read(params) {
        const query = parseQuery(params);
        const db = typeof database === 'function' ? database() : database;
        return db.transaction(async tx => {
            await tx.execute(sql`SET LOCAL statement_timeout = '5s'`);
            let result;
            try {
                result = await tx.execute(sql`SELECT public.admin_pricing_versions_read(${query.modelId}::text,
                    ${query.cursor?.modelPk ?? null}::uuid, ${query.cursor?.beforeUs ?? null}::numeric, ${query.limit}::integer) AS page`);
            } catch (error) {
                if (query.cursor && [error, error?.cause].some(cause => cause?.code === '22023'
                    && cause.message === 'ADMIN_PRICING_INVALID_PAGE')) throw new PricingQueryError();
                throw error;
            }
            if (!Array.isArray(result?.rows) || result.rows.length !== 1) invalidData();
            if (result.rows[0]?.page === null) return null;
            const page = projectPage(result.rows[0]?.page, query, query.limit + 1);
            const versions = page.versions.slice(0, query.limit);
            const nextCursor = page.versions.length > query.limit
                ? encodeCursor(query.modelId, page.modelPk, versions.at(-1).effectiveFromUs) : null;
            return { ...page, versions, nextCursor };
        }, { isolationLevel: 'repeatable read', accessMode: 'read only' });
    } });
}

module.exports = { PricingQueryError, parseQuery, pricingPageEnvelope, createAdminPricingProjectionRead };
