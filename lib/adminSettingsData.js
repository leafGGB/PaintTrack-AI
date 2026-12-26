'use strict';

// 后台「系统设置」只读 transport。
// 这个页面展示的是运行身份的真实权限与本地开关状态，因此校验只保证"结构可信"，
// **不**因为某项权限偏离预期就拒绝整包——偏离预期正是它要让运营看见的东西。
// 唯一例外是能力位：服务端若声称能读环境变量取值，说明投影被放宽了，直接拒绝。

const CONTRACT_VERSION = 'admin_settings_read_v1';
const IDENTIFIER = /^[A-Za-z0-9_.-]{1,64}$/;
const VERSION_TEXT = /^[0-9][0-9A-Za-z.\-+ ]{0,63}$/;
const ISO = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{3}Z$/;
const CHECK_KINDS = new Set(['projection', 'direct']);
const EXPECTATIONS = new Set(['granted', 'denied']);
const NODE_ENVS = new Set(['development', 'production', 'test', 'unknown']);
const OBJECT_KINDS = new Set(['table', 'function']);
const FAMILIES = new Set(['public', 'runtime', 'worker', 'cleanup', 'migrate', 'ledger', 'owner', 'other']);
const SEVERITIES = new Set(['warn', 'danger']);
const PRIVILEGES = new Set(['SELECT', 'INSERT', 'UPDATE', 'DELETE', 'TRUNCATE', 'REFERENCES', 'TRIGGER', 'EXECUTE', 'USAGE']);
const ROLE_NAME = /^[A-Za-z0-9_$][A-Za-z0-9_$ .-]{0,63}$/;
const FLAG_CODE = /^[A-Z][A-Z0-9_]{2,39}$/;

function invalid() { throw new Error('后台系统设置响应结构无效'); }
function isoOrNull(value) {
    if (value === null) return null;
    if (typeof value !== 'string' || !ISO.test(value) || !Number.isFinite(Date.parse(value))) invalid();
    return value;
}
function requiredIso(value) {
    const result = isoOrNull(value);
    if (result === null) invalid();
    return result;
}

function adaptCheck(row) {
    if (!row || typeof row !== 'object'
        || typeof row.key !== 'string' || !IDENTIFIER.test(row.key)
        || !CHECK_KINDS.has(row.kind)
        || typeof row.label !== 'string' || !row.label || row.label.length > 120
        || !EXPECTATIONS.has(row.expected)
        || typeof row.present !== 'boolean' || typeof row.granted !== 'boolean'
        || typeof row.matchesExpectation !== 'boolean') invalid();
    if (row.kind === 'projection' && (typeof row.signature !== 'string' || !row.signature)) invalid();
    if (row.kind === 'direct' && (typeof row.object !== 'string' || !row.object)) invalid();
    return {
        key: row.key, kind: row.kind, label: row.label,
        object: row.kind === 'projection' ? row.signature : row.object,
        expected: row.expected, present: row.present, granted: row.granted,
        matchesExpectation: row.matchesExpectation,
    };
}

// switches 带一个可选说明文本 + enabled 布尔；configurations 只有 configured 布尔。
// 说明文本与布尔必须分开取，否则会把字符串当成开关状态。
function adaptToggle(row, { textKey, flagKey } = {}) {
    if (!row || typeof row !== 'object'
        || typeof row.key !== 'string' || !IDENTIFIER.test(row.key)
        || typeof row.label !== 'string' || !row.label || row.label.length > 120) invalid();
    const text = textKey ? row[textKey] : undefined;
    if (textKey && (typeof text !== 'string' || text.length > 160)) invalid();
    const flag = row[flagKey];
    if (typeof flag !== 'boolean') invalid();
    const base = { key: row.key, label: row.label };
    return textKey ? { ...base, hint: text, enabled: flag } : { ...base, configured: flag };
}

// 角色权限矩阵：结构必须严格（否则页面会渲染出不存在的事实），但**内容取舍不拒绝**——
// 越权与缺失正是要展示的东西，只校验形状与交叉一致性。
function adaptGrantEntry(row, objectKeys) {
    if (!row || typeof row !== 'object'
        || typeof row.key !== 'string' || !objectKeys.has(row.key)
        || typeof row.label !== 'string' || !row.label || row.label.length > 120
        || !OBJECT_KINDS.has(row.kind)
        || !Array.isArray(row.privileges) || row.privileges.length === 0 || row.privileges.length > PRIVILEGES.size) invalid();
    if (new Set(row.privileges).size !== row.privileges.length) invalid();
    if (!row.privileges.every(privilege => PRIVILEGES.has(privilege))) invalid();
    return { key: row.key, label: row.label, kind: row.kind, privileges: [...row.privileges] };
}

function adaptRoles(roles) {
    if (!roles || typeof roles !== 'object'
        || !Array.isArray(roles.objects) || roles.objects.length === 0 || roles.objects.length > 64
        || !Array.isArray(roles.roles) || roles.roles.length > 32
        || !Array.isArray(roles.flags) || roles.flags.length > 16
        || !Array.isArray(roles.runtimeWrites) || roles.runtimeWrites.length > 64) invalid();
    if (roles.scope?.checkedBy !== 'acl' || typeof roles.scope?.objectCount !== 'number' || typeof roles.scope?.roleCount !== 'number') invalid();

    const objects = roles.objects.map(object => {
        if (!object || typeof object !== 'object'
            || typeof object.key !== 'string' || !IDENTIFIER.test(object.key)
            || typeof object.label !== 'string' || !object.label || object.label.length > 120
            || !OBJECT_KINDS.has(object.kind)
            || typeof object.ident !== 'string' || !object.ident.startsWith('public.') || object.ident.length > 200
            || typeof object.present !== 'boolean') invalid();
        return { key: object.key, label: object.label, kind: object.kind, ident: object.ident, present: object.present };
    });
    const objectKeys = new Set(objects.map(object => object.key));
    if (objectKeys.size !== objects.length) invalid();

    const seen = new Set();
    const adaptedRoles = roles.roles.map(role => {
        if (!role || typeof role !== 'object'
            || typeof role.name !== 'string' || !ROLE_NAME.test(role.name)
            || !FAMILIES.has(role.family)
            || typeof role.familyLabel !== 'string' || !role.familyLabel || role.familyLabel.length > 40
            || !Array.isArray(role.grants) || role.grants.length === 0) invalid();
        if (seen.has(role.name)) invalid();
        seen.add(role.name);
        return {
            name: role.name, family: role.family, familyLabel: role.familyLabel,
            grants: role.grants.map(grant => adaptGrantEntry(grant, objectKeys)),
        };
    });

    const flags = roles.flags.map(flag => {
        if (!flag || typeof flag !== 'object'
            || typeof flag.code !== 'string' || !FLAG_CODE.test(flag.code)
            || !SEVERITIES.has(flag.severity)
            || typeof flag.message !== 'string' || !flag.message || flag.message.length > 300) invalid();
        if (flag.role !== undefined && (typeof flag.role !== 'string' || !ROLE_NAME.test(flag.role))) invalid();
        return flag.role === undefined
            ? { code: flag.code, severity: flag.severity, message: flag.message }
            : { code: flag.code, severity: flag.severity, message: flag.message, role: flag.role };
    });

    const runtimeWrites = roles.runtimeWrites.map(write => adaptGrantEntry(write, objectKeys));
    return {
        objects, roles: adaptedRoles, flags, runtimeWrites,
        scope: { objectCount: roles.scope.objectCount, roleCount: roles.scope.roleCount, checkedBy: 'acl' },
    };
}

function adaptAdminSettings(payload) {
    const { data, meta } = payload || {};
    if (payload?.ok !== true || payload.error !== null || !data || !meta
        || meta.contractVersion !== CONTRACT_VERSION || meta.source !== 'api' || meta.mock !== false
        || meta.writesAvailable !== false || meta.timeZone !== 'UTC'
        || meta.capabilities?.settingsRead !== true || meta.capabilities?.environmentValuesRead !== false
        || meta.capabilities?.settingsWrite !== false
        || typeof meta.requestId !== 'string' || !meta.requestId || payload.requestId !== meta.requestId) {
        invalid();
    }
    const asOf = requiredIso(meta.asOf);

    const session = data.session;
    if (!session || typeof session !== 'object' || session.role !== 'admin'
        || !['mfa', 'password'].includes(session.authLevel) || session.stepUpEnforced !== false) invalid();

    const runtime = data.runtime;
    if (!runtime || typeof runtime !== 'object'
        || typeof runtime.roleName !== 'string' || !IDENTIFIER.test(runtime.roleName)
        || typeof runtime.databaseName !== 'string' || !IDENTIFIER.test(runtime.databaseName)
        || typeof runtime.serverVersion !== 'string' || !VERSION_TEXT.test(runtime.serverVersion)
        || !Array.isArray(runtime.checks) || runtime.checks.length === 0 || runtime.checks.length > 64) invalid();
    const checks = runtime.checks.map(adaptCheck);
    if (new Set(checks.map(check => check.key)).size !== checks.length) invalid();

    if (!Array.isArray(data.switches) || data.switches.length > 32
        || !Array.isArray(data.configurations) || data.configurations.length > 16) invalid();
    if (typeof data.environment?.nodeEnv !== 'string' || !NODE_ENVS.has(data.environment.nodeEnv)) invalid();

    const switches = data.switches.map(row => adaptToggle(row, { textKey: 'hint', flagKey: 'enabled' }));
    const configurations = data.configurations.map(row => adaptToggle(row, { flagKey: 'configured' }));

    return {
        source: 'api', mock: false, writesAvailable: false,
        session: {
            role: session.role, authLevel: session.authLevel,
            mfaVerifiedAt: isoOrNull(session.mfaVerifiedAt),
            stepUpVerifiedAt: isoOrNull(session.stepUpVerifiedAt),
            stepUpEnforced: false,
        },
        runtime: {
            roleName: runtime.roleName, databaseName: runtime.databaseName,
            serverVersion: runtime.serverVersion, checks,
        },
        roles: adaptRoles(data.roles),
        switches, configurations,
        nodeEnv: data.environment.nodeEnv,
        asOf, requestId: meta.requestId,
    };
}

async function loadAdminSettings({ signal, fetcher = globalThis.fetch } = {}) {
    const response = await fetcher('/api/admin/settings', {
        method: 'GET', credentials: 'same-origin', cache: 'no-store', headers: { Accept: 'application/json' }, signal,
    });
    if (!response.ok) throw new Error(`系统设置读取失败（HTTP ${response.status}）`);
    return adaptAdminSettings(await response.json());
}

module.exports = { adaptAdminSettings, adaptCheck, adaptRoles, loadAdminSettings };
