'use strict';

const modelPattern = /^[a-z0-9][a-z0-9._-]{1,127}$/;
const versionPattern = /^[A-Za-z0-9][A-Za-z0-9._:/-]{0,127}$/;
const uuid = /^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/;
const cursorPattern = /^[A-Za-z0-9_-]{1,512}$/;
const rowStates = ['cancelled', 'revoked', 'scheduled', 'effective', 'superseded'];
const headStates = ['revoked', 'disabled', 'model_version_mismatch', 'unsupported_template', 'invalid_config', 'current'];
const match = (value, pattern) => typeof value === 'string' && pattern.test(value);
const positive = value => Number.isSafeInteger(value) && value > 0;
// 与 lib/adminPricingData.js 的 assertTenths 同一规则：非负整数 tenths，最多 16 位，且不超过安全上限。
const tenths = value => match(value, /^(0|[1-9][0-9]{0,15})$/) && BigInt(value) <= 9007199254740991n;
const invalid = () => { throw new Error('ADMIN_PRICING_DATA_INVALID'); };

function validMicros(value) {
  return match(value, /^(0|[1-9][0-9]{0,17})$/) && BigInt(value) <= 253402300799999999n;
}

function formatPricingMicrosUtc(value) {
  if (!validMicros(value)) return '—';
  const us = BigInt(value);
  return new Date(Number(us / 1000000n) * 1000).toISOString()
    .replace('.000Z', `.${String(us % 1000000n).padStart(6, '0')}Z`);
}

function list(values, validate) {
  if (!Array.isArray(values) || !values.length || values.length > 50) invalid();
  return Array.from(values, (value, index) => {
    if (!validate(value) || (index > 0 && !(values[index - 1] < value))) invalid();
    return value;
  });
}

function projectRow(row) {
  if (!match(row?.versionId, uuid) || !match(row.version, versionPattern) || !rowStates.includes(row.status)
      || !validMicros(row.effectiveFromUs) || BigInt(row.effectiveFromUs) % 1000000n !== 0n) invalid();
  const { versionId, version, template, status, effectiveFromUs, tierSummary: tiers } = row;
  let tierSummary = null;
  if (template === 'image_unit_quantity' && positive(tiers?.maxOutputCount) && tiers.maxOutputCount < Number.MAX_SAFE_INTEGER) {
    if (!tenths(tiers.unitPriceTenths)) invalid();
    tierSummary = { maxOutputCount: tiers.maxOutputCount, unitPriceTenths: tiers.unitPriceTenths };
  } else if (template === 'image_resolution_quantity' && positive(tiers?.maxOutputCount) && tiers.maxOutputCount < Number.MAX_SAFE_INTEGER) {
    tierSummary = { resolutionKeys: list(tiers.resolutionKeys, value => match(value, /^[1-9][0-9]{0,7}x[1-9][0-9]{0,7}$/)), maxOutputCount: tiers.maxOutputCount };
  } else if (template === 'video_duration_fps' && positive(tiers?.minDurationMs) && positive(tiers.maxDurationMs)
      && tiers.maxDurationMs < Number.MAX_SAFE_INTEGER && tiers.maxDurationMs >= tiers.minDurationMs) {
    tierSummary = { minDurationMs: tiers.minDurationMs, maxDurationMs: tiers.maxDurationMs, fps: list(tiers.fps, positive) };
  } else if (template !== null || tiers !== null) invalid();
  return { versionId, version, template, status, effectiveFromUs, tierSummary };
}

async function readAdminPricingApi({ modelId, limit = 20, cursor = null } = {}, { signal, fetcher = globalThis.fetch } = {}) {
  if (!match(modelId, modelPattern) || !positive(limit) || limit > 50 || (cursor !== null && !match(cursor, cursorPattern))) invalid();
  const query = new URLSearchParams({ modelId, limit: String(limit) });
  if (cursor !== null) query.set('cursor', cursor);
  const response = await fetcher(`/api/admin/pricing?${query}`, { method: 'GET', credentials: 'same-origin', cache: 'no-store', redirect: 'error', signal });
  if (!response.ok) {
    const error = new Error('ADMIN_PRICING_UNAVAILABLE');
    error.status = response.status;
    throw error;
  }
  const body = await response.json();
  const { meta, data } = body ?? {};
  if (body?.ok !== true || body.error !== null || meta?.source !== 'api' || meta.mock !== false || meta.writesAvailable !== false
      || meta.contractVersion !== 'admin_pricing_read_v1' || meta.scope !== 'admin_pricing_version_summary' || meta.timeZone !== 'UTC'
      || !match(body.requestId, uuid) || meta.requestId !== body.requestId
      || !Array.isArray(meta.orderBy) || meta.orderBy.length !== 1 || meta.orderBy[0] !== 'effectiveFromUs:desc'
      || data?.modelId !== modelId || !match(data.modelPk, uuid) || !validMicros(data.asOfUs)
      || !Array.isArray(data.versions) || data.versions.length > limit
      || (data.nextCursor !== null && (!match(data.nextCursor, cursorPattern) || data.nextCursor === cursor || data.versions.length !== limit))) invalid();
  const head = data.head;
  if (head !== null && (!match(head?.versionId, uuid) || !headStates.includes(head.state))) invalid();
  const versions = Array.from(data.versions, projectRow);
  const seen = new Set();
  const asOf = BigInt(data.asOfUs);
  let previous = null;
  for (const row of versions) {
    const point = BigInt(row.effectiveFromUs);
    const isHead = row.versionId === head?.versionId;
    if (seen.has(row.versionId) || (previous !== null && previous <= point)
        || (row.status === 'scheduled' && point <= asOf)
        || (['effective', 'superseded'].includes(row.status) && point > asOf)
        || (row.status === 'effective' && !isHead)
        || (isHead && (point > asOf || row.status !== (head.state === 'revoked' ? 'revoked' : 'effective')))) invalid();
    seen.add(row.versionId);
    previous = point;
  }
  return { modelId, modelPk: data.modelPk, asOfUs: data.asOfUs, head: head && { versionId: head.versionId, state: head.state },
    versions, nextCursor: data.nextCursor, source: 'api', mock: false, writesAvailable: false, requestId: body.requestId };
}

module.exports = { readAdminPricingApi, formatPricingMicrosUtc };
