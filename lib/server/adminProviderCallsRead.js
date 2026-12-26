'use strict';

// 后台「任务运营 · 上游调用明细」只读投影读取层。
//
// 权限前提（已实测）：runtime 角色对 provider_calls 的 SELECT 为 false，所以这里**不能**直接查表，
// 必须经 0041 的 SECURITY DEFINER 函数 admin_provider_calls_read(task_id, limit)。
//
// 为什么强制 taskId：明细的用途是复述"某个任务试过哪几次上游调用"。允许无 taskId 查询等于
// 把全站上游调用（含 provider_job_id）开成可枚举列表，超出任务运营的用途，也让分页失去意义。
// 函数边界同样会拒绝 NULL，不依赖调用方自觉。
//
// 字段最小化：idempotency_key（去重凭据）、lease_token（租约能力凭证）、worker_id（宿主机身份）
// 一律不出库；provider_instance_id / provider_model_id / binding_id / route_snapshot_hash 也不返回，
// 配置身份用"版本号 + 适配器类型 + 上游模型名"表达。所有字段逐项校验，越界即整包拒绝。

const { sql } = require('drizzle-orm');
const { getDatabase } = require('./db');

const CONTRACT_VERSION = 'admin_provider_calls_read_v1';
const UUID = /^[0-9a-f]{8}-(?:[0-9a-f]{4}-){3}[0-9a-f]{12}$/;
const STATUSES = new Set(['submitting', 'unknown', 'accepted', 'succeeded', 'failed', 'cancelled']);
const ERROR_CODE = /^[A-Z][A-Z0-9_]{0,63}$/;
const ADAPTER_TYPE = /^[a-z][a-z0-9-]{2,63}$/;
const ADAPTER_VERSION = /^[a-zA-Z0-9][a-zA-Z0-9._-]{0,63}$/;
const MODEL_ID = /^[a-z0-9][a-z0-9._-]{1,127}$/;
const OPERATION_PROFILE = /^[a-z0-9][a-z0-9._-]{0,63}$/;
const PROVIDER_NAME = /^[a-z0-9][a-z0-9._-]{0,63}$/;
const MAX_LIMIT = 50;

class ProviderCallsQueryError extends Error {
    constructor() {
        super('INVALID_ADMIN_PROVIDER_CALLS_QUERY');
        this.name = 'ProviderCallsQueryError';
        // 稳定错误码必须挂在实例上：HTTP 层直接用它构造响应。
        this.code = 'INVALID_ADMIN_PROVIDER_CALLS_QUERY';
    }
}
function invalidData() { throw new Error('ADMIN_PROVIDER_CALLS_DATA_INVALID'); }
function matches(value, pattern) { return typeof value === 'string' && pattern.test(value); }

function parseQuery(params) {
    if (!(params instanceof URLSearchParams)) throw new ProviderCallsQueryError();
    const allowed = new Set(['taskId', 'limit']);
    for (const key of params.keys()) {
        if (!allowed.has(key) || params.getAll(key).length !== 1) throw new ProviderCallsQueryError();
    }
    const taskId = params.get('taskId');
    const limit = params.get('limit') ?? '20';
    // taskId 必填：不接受"全部任务的上游调用"这种查询。
    if (!matches(taskId, UUID)) throw new ProviderCallsQueryError();
    if (!/^(?:[1-9]|[1-4][0-9]|50)$/.test(limit)) throw new ProviderCallsQueryError();
    return { taskId, limit: Number(limit) };
}

function iso(value, nullable = true) {
    if (value === null || value === undefined) {
        if (nullable) return null;
        invalidData();
    }
    const date = value instanceof Date ? value : new Date(value);
    if (!Number.isFinite(date.getTime())) invalidData();
    return date.toISOString();
}
function nullableString(value, pattern, max) {
    if (value === null || value === undefined) return null;
    if (typeof value !== 'string' || (pattern && !pattern.test(value)) || (max && value.length > max)) invalidData();
    return value;
}
function optionalInt(value, min, max = 2147483647) {
    if (value === null || value === undefined) return null;
    if (!Number.isSafeInteger(value) || value < min || value > max) invalidData();
    return value;
}
function positiveInt(value, max = 1000000) {
    if (!Number.isSafeInteger(value) || value < 1 || value > max) invalidData();
    return value;
}

function projectRow(row) {
    if (!matches(row?.id, UUID) || !matches(row.task_id, UUID) || !matches(row.provider_name, PROVIDER_NAME)
        || !STATUSES.has(row.status)) invalidData();
    return {
        callId: row.id,
        taskId: row.task_id,
        // attempt_no 有 CHECK (attempt_no > 0)：0 或负数说明行已损坏，不能当作"第一次"渲染。
        attemptNo: positiveInt(row.attempt_no),
        providerName: row.provider_name,
        providerJobId: nullableString(row.provider_job_id, null, 256),
        status: row.status,
        recoveryAttempts: optionalInt(row.recovery_attempts, 0, 1000000) ?? 0,
        lastErrorCode: nullableString(row.last_error_code, ERROR_CODE, 64),
        adapterType: nullableString(row.adapter_type, ADAPTER_TYPE, 64),
        adapterVersion: nullableString(row.adapter_version, ADAPTER_VERSION, 64),
        upstreamModelName: nullableString(row.upstream_model_name, null, 128),
        operationProfile: nullableString(row.operation_profile, OPERATION_PROFILE, 64),
        logicalModelId: nullableString(row.logical_model_id, MODEL_ID, 128),
        // 版本号的取值下界与表上的 CHECK 一致：binding/provider_config 从 1 起，credential_ref 可为 0。
        bindingVersion: optionalInt(row.binding_version, 1),
        credentialRefVersion: optionalInt(row.credential_ref_version, 0),
        providerConfigVersion: optionalInt(row.provider_config_version, 1),
        leaseExpiresAt: iso(row.lease_expires_at),
        availableAt: iso(row.available_at, false),
        createdAt: iso(row.created_at, false),
        updatedAt: iso(row.updated_at, false),
    };
}

function providerCallsEnvelope(page, requestId, asOf, query) {
    if (!Array.isArray(page.items) || typeof page.truncated !== 'boolean') invalidData();
    return {
        ok: true,
        data: { taskId: query.taskId, items: page.items, truncated: page.truncated },
        error: null,
        meta: {
            source: 'api', mock: false, writesAvailable: false, contractVersion: CONTRACT_VERSION,
            requestId, timeZone: 'UTC', asOf,
            orderBy: ['attemptNo:asc'],
            capabilities: { providerCallsRead: true, taskActions: false },
            fieldBoundary: {
                maxAttemptsPerPage: MAX_LIMIT,
                excluded: ['idempotencyKey', 'leaseToken', 'workerId', 'routeSnapshotHash',
                    'providerInstanceId', 'providerModelId', 'bindingId'],
            },
        },
    };
}

function createAdminProviderCallsRead({ database = getDatabase } = {}) {
    return Object.freeze({
        async read(params) {
            const query = parseQuery(params);
            const db = typeof database === 'function' ? database() : database;
            const rows = await db.transaction(async tx => {
                await tx.execute(sql`SET LOCAL statement_timeout = '5s'`);
                // 多取一行判断是否被截断：任务的上游调用次数受 max_attempts 约束，通常个位数，
                // 不为它引入游标机制；真被截断时用 truncated 明说，而不是静默少给几行。
                const result = await tx.execute(sql`
                    SELECT * FROM public.admin_provider_calls_read(${query.taskId}::uuid, ${query.limit + 1}::integer)
                `);
                return Array.isArray(result?.rows) ? result.rows : [];
            }, { isolationLevel: 'repeatable read', accessMode: 'read only' });

            const truncated = rows.length > query.limit;
            const items = (truncated ? rows.slice(0, query.limit) : rows).map(projectRow);
            return providerCallsEnvelope({ items, truncated }, null, new Date().toISOString(), query);
        },
    });
}

module.exports = {
    MAX_LIMIT, CONTRACT_VERSION, ProviderCallsQueryError, parseQuery, projectRow, providerCallsEnvelope,
    createAdminProviderCallsRead,
};
