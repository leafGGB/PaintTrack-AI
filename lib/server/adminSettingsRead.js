'use strict';

/**
 * 系统设置的只读自检投影。
 *
 * 这一页刻意不做「配置编辑器」，也不回显任何环境变量取值、连接串或凭据。
 * 它只回答三个运维真正会问的问题，且每个答案都取自运行进程本身：
 *   1. 我这次会话的门禁等级是什么（管理员 + MFA，step-up 当前无端点强制）；
 *   2. 当前运行身份到底被授了什么（投影函数 EXECUTE 是否齐、敏感表是否仍然读不到）；
 *   3. 哪些本地开关是开着的（只给布尔，不给值）。
 *
 * 第 2 点是这个页面最有价值的部分：前面几轮踩过 42501 的坑，一旦运行角色少授
 * 一个 EXECUTE，页面只会静默 503；这里把它变成一眼可见的红灯。
 */

const { sql } = require('drizzle-orm');
const { getDatabase } = require('./db');

const CONTRACT_VERSION = 'admin_settings_read_v1';
const IDENTIFIER = /^[A-Za-z0-9_.-]{1,64}$/;
const VERSION_TEXT = /^[0-9][0-9A-Za-z.\-+ ]{0,63}$/;

class SettingsReadError extends Error {
    constructor(code) {
        super(code);
        this.name = 'SettingsReadError';
        this.code = code;
    }
}

function invalidData() {
    throw new SettingsReadError('ADMIN_SETTINGS_INVALID_DATA');
}

// 只读投影函数：期望运行身份**有** EXECUTE。签名写死在这里（与迁移一致），
// 用 to_regprocedure 判存在性，避免迁移未落库时整条查询 42883 失败。
const PROJECTIONS = Object.freeze([
    { key: 'models', label: '模型绑定只读投影', signature: 'public.admin_model_bindings_read(uuid[])' },
    { key: 'providers', label: 'Provider 实例只读投影', signature: 'public.admin_provider_instances_read(boolean,text,integer)' },
    { key: 'pricing', label: '定价版本只读投影', signature: 'public.admin_pricing_versions_read(text,uuid,numeric,integer)' },
    { key: 'audit', label: '审计只读投影', signature: 'public.admin_audit_events_read(text,text,text,timestamptz,uuid,integer)' },
    { key: 'modelToggle', label: '模型启停受控写函数', signature: 'public.admin_model_toggle(uuid,uuid,boolean,integer,text,text,text,text)' },
]);

// 表/列级直读：前三条是后台只读页真实依赖的权限（缺了就 42501），
// 后四条是**必须仍然拒绝**的负例——它们是这一页最该盯住的东西。
const DIRECT_READS = Object.freeze([
    { key: 'generationTasks', label: '任务表直读（任务运营页依赖）', rel: 'public.generation_tasks', column: null, expected: 'granted' },
    { key: 'users', label: '用户表直读（总览与用户页依赖）', rel: 'public.users', column: null, expected: 'granted' },
    { key: 'ledgerCreditTenths', label: '账本金额列直读（账务页依赖）', rel: 'public.credit_ledger_events', column: 'credit_tenths', expected: 'granted' },
    { key: 'auditEvents', label: '审计原始表直读', rel: 'public.provider_config_audit_events', column: null, expected: 'denied' },
    { key: 'providerCalls', label: '上游调用明细表直读', rel: 'public.provider_calls', column: null, expected: 'denied' },
    { key: 'migrationLedger', label: '迁移账本直读（public.__drizzle_migrations）', rel: 'public.__drizzle_migrations', column: null, expected: 'denied' },
]);

// 角色权限矩阵的被检对象：只挑「出事会静默」的那几张表与几个函数。
// 每一项都在本库真实存在性可判（迁移没落库时会显示为缺失，而不是让整页 42883）。
const GRANT_OBJECTS = Object.freeze([
    { key: 'generationTasks', label: '任务表', kind: 'table', ident: 'public.generation_tasks' },
    { key: 'users', label: '用户表', kind: 'table', ident: 'public.users' },
    { key: 'authSessions', label: '会话表', kind: 'table', ident: 'public.auth_sessions' },
    { key: 'providerCalls', label: '上游调用明细表', kind: 'table', ident: 'public.provider_calls' },
    { key: 'auditEvents', label: '审计原始表', kind: 'table', ident: 'public.provider_config_audit_events' },
    { key: 'creditAccounts', label: '积分账户表', kind: 'table', ident: 'public.credit_accounts' },
    { key: 'creditLedger', label: '账本事件表', kind: 'table', ident: 'public.credit_ledger_events' },
    { key: 'projectionModels', label: '模型绑定投影', kind: 'function', ident: 'public.admin_model_bindings_read(uuid[])' },
    { key: 'projectionProviders', label: 'Provider 实例投影', kind: 'function', ident: 'public.admin_provider_instances_read(boolean,text,integer)' },
    { key: 'projectionPricing', label: '定价版本投影', kind: 'function', ident: 'public.admin_pricing_versions_read(text,uuid,numeric,integer)' },
    { key: 'projectionAudit', label: '审计投影', kind: 'function', ident: 'public.admin_audit_events_read(text,text,text,timestamptz,uuid,integer)' },
    { key: 'projectionCalls', label: '上游调用明细投影', kind: 'function', ident: 'public.admin_provider_calls_read(uuid,integer)' },
    { key: 'modelToggle', label: '模型启停受控写函数', kind: 'function', ident: 'public.admin_model_toggle(uuid,uuid,boolean,integer,text,text,text,text)' },
]);

// 账本只经受控函数写入：除属主家族外任何角色持有写权限都值得红灯。
const LEDGER_WRITE_PRIVILEGES = Object.freeze(['INSERT', 'UPDATE', 'DELETE', 'TRUNCATE']);
// 这两张表只能经 SECURITY DEFINER 投影访问（运行身份直读即最小权限被放大）。
const PROJECTION_ONLY_READS = Object.freeze(['providerCalls', 'auditEvents']);
const OWNER_FAMILIES = new Set(['owner', 'ledger', 'migrate']);
const FAMILY_ORDER = Object.freeze(['public', 'runtime', 'worker', 'cleanup', 'migrate', 'ledger', 'owner', 'other']);
const FAMILY_LABELS = Object.freeze({
    public: 'PUBLIC（所有角色）', runtime: 'Web 运行身份', worker: 'Worker', cleanup: '清理进程',
    migrate: '迁移角色', ledger: '账本属主', owner: '后台投影属主', other: '其它角色',
});
// 展示用的固定顺序，避免 ACL 返回顺序影响渲染（也避免测试因顺序抖动）。
const PRIVILEGE_ORDER = Object.freeze([
    'SELECT', 'INSERT', 'UPDATE', 'DELETE', 'TRUNCATE', 'REFERENCES', 'TRIGGER', 'EXECUTE', 'USAGE',
]);
const PRIVILEGES = new Set(PRIVILEGE_ORDER);
// 角色名只接受启动器/迁移生成的那类标识（含随机后缀）。放宽到任意可打印字符会把
// 脏数据当成合法角色名渲染到页面上，收窄到白名单字符集更安全。
const ROLE_TEXT = /^[A-Za-z0-9_$][A-Za-z0-9_$ .-]{0,63}$/;
const MAX_ACL_ROWS = 512;
const MAX_ROLES = 32;
const MAX_FLAGS = 16;

// 开关白名单：值只转成布尔，绝不回传字符串。未列出的环境变量一律不出现在响应里。
const SWITCHES = Object.freeze([
    { key: 'PAINTTRACK_CHARGED_SUBMISSION', label: '收费提交入口', hint: '开启后任务提交经报价与冻结链路' },
    { key: 'PAINTTRACK_LOCAL_SETTLEMENT', label: '本机结算演练', hint: '仅在本机环境显式开启' },
    { key: 'PAINTTRACK_LOCAL_MOCK_ROUTING', label: '本机 mock 路由', hint: '使用本机合成目录，不调用上游' },
    { key: 'PAINTTRACK_LOCAL_WORKER', label: '本机 Worker', hint: '与 Web 进程同机运行' },
    { key: 'PAINTTRACK_LOCAL_DIAGNOSTICS', label: '本机诊断日志', hint: '生产环境强制关闭' },
    { key: 'PAINTTRACK_LOCAL_MAILBOX', label: '本机开发信箱', hint: '仅开发环境生效' },
    { key: 'PAINTTRACK_LOCAL_ASSET_CLEANUP', label: '本机资产清理', hint: '独立清理进程专用开关' },
]);

// 「是否已配置」而不是「值是什么」：连接串与存储路径永远不出响应。
const CONFIGURATIONS = Object.freeze([
    { key: 'workerDatabase', label: 'Worker 数据库连接', variable: 'PAINTTRACK_WORKER_DATABASE_URL' },
    { key: 'assetStorage', label: '资产存储根目录', variable: 'PAINTTRACK_ASSET_STORAGE_ROOT' },
]);

function rawExpression(statement) {
    // 语句片段全部由上面的常量拼出，不含任何请求输入。
    return sql.raw(statement);
}

function checkStatement() {
    const parts = PROJECTIONS.map(entry => `CASE WHEN to_regprocedure('${entry.signature}') IS NULL THEN NULL `
        + `ELSE has_function_privilege(current_user, to_regprocedure('${entry.signature}'), 'EXECUTE') END AS "${entry.key}"`);
    for (const entry of DIRECT_READS) {
        const check = entry.column
            ? `has_column_privilege(current_user, '${entry.rel}', '${entry.column}', 'SELECT')`
            : `has_table_privilege(current_user, '${entry.rel}', 'SELECT')`;
        parts.push(`CASE WHEN to_regclass('${entry.rel}') IS NULL THEN NULL ELSE ${check} END AS "${entry.key}"`);
    }
    for (const entry of GRANT_OBJECTS) {
        // 存在性单独成列：缺对象时只让矩阵显示「缺失」，不让整条查询 42883。
        const register = entry.kind === 'table' ? `to_regclass('${entry.ident}')` : `to_regprocedure('${entry.ident}')`;
        parts.push(`${register} IS NOT NULL AS "obj_${entry.key}"`);
    }
    return `SELECT current_user AS role_name, current_database() AS database_name, `
        + `current_setting('server_version') AS server_version, ${parts.join(', ')}`;
}

// 本库 ACL 矩阵：从 pg_class.relacl / pg_proc.proacl 直接展开，**不**用
// information_schema.role_table_grants（那个视图只显示"当前用户是授权人或被授权人"的记录，
// 正好会漏掉最该看的越权）。relacl 为 NULL 时按 acldefault 展开，等价于「只有属主有权限」。
function grantStatement() {
    const grantee = `CASE WHEN a.grantee = 0 THEN 'PUBLIC' ELSE coalesce(r.rolname, 'unknown') END`;
    const tables = GRANT_OBJECTS.filter(entry => entry.kind === 'table').map(entry => `to_regclass('${entry.ident}')::oid`);
    const functions = GRANT_OBJECTS.filter(entry => entry.kind === 'function').map(entry => `to_regprocedure('${entry.ident}')::oid`);
    const branches = [];
    if (tables.length) {
        branches.push(`SELECT 'table' AS kind, c.relname AS name, ${grantee} AS grantee, a.privilege_type AS privilege
            FROM pg_class c
            CROSS JOIN LATERAL aclexplode(coalesce(c.relacl, acldefault('r', c.relowner))) a
            LEFT JOIN pg_roles r ON r.oid = a.grantee
            WHERE c.oid = ANY (ARRAY[${tables.join(', ')}])`);
    }
    if (functions.length) {
        branches.push(`SELECT 'function', p.proname, ${grantee}, a.privilege_type
            FROM pg_proc p
            CROSS JOIN LATERAL aclexplode(coalesce(p.proacl, acldefault('f', p.proowner))) a
            LEFT JOIN pg_roles r ON r.oid = a.grantee
            WHERE p.oid = ANY (ARRAY[${functions.join(', ')}])`);
    }
    return `${branches.join('\nUNION ALL\n')}\nORDER BY 1, 2, 3, 4`;
}

function projectChecks(row) {
    const checks = [];
    for (const entry of PROJECTIONS) {
        const value = row[entry.key];
        if (value !== null && typeof value !== 'boolean') invalidData();
        checks.push({
            key: `projection.${entry.key}`, kind: 'projection', label: entry.label, signature: entry.signature,
            expected: 'granted', present: value !== null, granted: value === true,
        });
    }
    for (const entry of DIRECT_READS) {
        const value = row[entry.key];
        if (value !== null && typeof value !== 'boolean') invalidData();
        checks.push({
            key: `direct.${entry.key}`, kind: 'direct', label: entry.label,
            object: entry.column ? `${entry.rel}(${entry.column})` : entry.rel,
            expected: entry.expected, present: value !== null, granted: value === true,
        });
    }
    return checks.map(check => ({ ...check, matchesExpectation: check.present && check.granted === (check.expected === 'granted') }));
}

// 角色名 → 家族。刻意只做「名字里带哪个词」的形态判断，不维护角色清单：
// 清单会随 launcher/验收脚本的随机后缀失效，而名字里的 family 词是稳定的。
function familyOf(role) {
    if (role === 'PUBLIC') return 'public';
    const name = role.toLowerCase();
    if (/(^|_)runtime(_|$)/.test(name)) return 'runtime';
    if (/(^|_)worker(_|$)/.test(name)) return 'worker';
    if (/(^|_)cleanup(_|$)/.test(name)) return 'cleanup';
    if (/(^|_)migrate(_|$)/.test(name)) return 'migrate';
    if (/(^|_)ledger(_|$)/.test(name)) return 'ledger';
    if (/(^|_)owner(_|$)/.test(name)) return 'owner';
    return 'other';
}

function sortPrivileges(list) {
    return [...new Set(list)].sort((left, right) => PRIVILEGE_ORDER.indexOf(left) - PRIVILEGE_ORDER.indexOf(right));
}

// 把 ACL 行折成「角色 → 对象 → 权限」矩阵，再判四类漂移。
// 这里的判定全部来自刚查出来的事实，不做任何猜测；宁可少报也不编造策略。
function buildGrantMatrix(row, aclRows) {
    const objects = GRANT_OBJECTS.map(entry => {
        const present = row[`obj_${entry.key}`];
        if (typeof present !== 'boolean') invalidData();
        return { key: entry.key, label: entry.label, kind: entry.kind, ident: entry.ident, present };
    });
    const byObject = new Map(objects.map(object => [`${object.kind}:${object.ident.replace(/^public\./, '').replace(/\(.*$/, '')}`, object]));

    if (!Array.isArray(aclRows) || aclRows.length > MAX_ACL_ROWS) invalidData();
    // 当前连接身份无论叫什么名字都算「运行身份」：生产环境的角色名不一定带 runtime 字样，
    // 只靠命名推导会让最关键的那条红灯（运行身份直读投影专属表）失效。
    const currentRole = row.role_name;
    const roles = new Map();
    for (const raw of aclRows) {
        if (!raw || typeof raw !== 'object') invalidData();
        if (raw.kind !== 'table' && raw.kind !== 'function') invalidData();
        const name = text(raw.name, IDENTIFIER);
        const grantee = text(raw.grantee, ROLE_TEXT);
        const privilege = text(raw.privilege, IDENTIFIER);
        if (!PRIVILEGES.has(privilege)) invalidData();
        const object = byObject.get(`${raw.kind}:${name}`);
        // 查询是白名单驱动的，出现未登记对象说明 SQL 与常量脱节：静默丢弃会隐藏 bug，直接判无效数据。
        if (!object) invalidData();
        const role = roles.get(grantee) ?? {
            name: grantee,
            family: grantee === currentRole ? 'runtime' : familyOf(grantee),
            grants: new Map(),
        };
        const key = object.key;
        role.grants.set(key, [...(role.grants.get(key) ?? []), privilege]);
        roles.set(grantee, role);
    }

    const list = [...roles.values()]
        .map(role => ({
            name: role.name, family: role.family, familyLabel: FAMILY_LABELS[role.family],
            grants: objects
                .filter(object => role.grants.has(object.key))
                .map(object => ({ key: object.key, label: object.label, kind: object.kind, privileges: sortPrivileges(role.grants.get(object.key)) })),
        }))
        .sort((left, right) => (FAMILY_ORDER.indexOf(left.family) - FAMILY_ORDER.indexOf(right.family)) || left.name.localeCompare(right.name));
    if (list.length > MAX_ROLES) invalidData();

    const flags = [];

    const missing = objects.filter(object => !object.present);
    if (missing.length) {
        flags.push({
            code: 'MISSING_OBJECT', severity: 'warn',
            message: `有 ${missing.length} 个被检对象在本库不存在（迁移可能未应用）：${missing.map(object => object.label).join('、')}`,
        });
    }

    const publicRole = list.find(role => role.family === 'public');
    if (publicRole) {
        flags.push({
            code: 'PUBLIC_GRANT', severity: 'danger',
            message: `PUBLIC 对本库被检对象持有权限（应为空）：${publicRole.grants.map(grant => `${grant.label}(${grant.privileges.join('/')})`).join('、')}`,
        });
    }

    for (const role of list.filter(item => item.family === 'runtime')) {
        const leaked = role.grants.filter(grant => PROJECTION_ONLY_READS.includes(grant.key) && grant.privileges.includes('SELECT'));
        if (leaked.length) {
            flags.push({
                code: 'RUNTIME_DIRECT_READ', severity: 'danger', role: role.name,
                message: `运行身份 ${role.name} 可直接读 ${leaked.map(grant => grant.label).join('、')}；这类表只能经 SECURITY DEFINER 投影访问，请核对迁移里的 REVOKE 是否被绕过`,
            });
        }
    }

    for (const role of list.filter(item => !OWNER_FAMILIES.has(item.family))) {
        const mutate = role.grants.find(grant => grant.key === 'creditLedger'
            && grant.privileges.some(privilege => LEDGER_WRITE_PRIVILEGES.includes(privilege)));
        if (mutate) {
            flags.push({
                code: 'LEDGER_MUTATION', severity: 'danger', role: role.name,
                message: `非属主角色 ${role.name} 对账本事件表持有写权限（${mutate.privileges.join('/')}）；账本只经受控函数写入`,
            });
        }
    }

    const runtimeWrites = list
        .filter(role => role.family === 'runtime')
        .flatMap(role => role.grants
            .filter(grant => grant.privileges.some(privilege => LEDGER_WRITE_PRIVILEGES.includes(privilege)))
            .map(grant => ({ key: grant.key, label: grant.label, privileges: grant.privileges })));

    return {
        objects: objects.map(object => ({ ...object })),
        roles: list,
        flags: flags.slice(0, MAX_FLAGS),
        runtimeWrites,
        // 只用于界面提示「被检范围」，不是完整清单：未被检的表不在矩阵里。
        scope: { objectCount: objects.length, roleCount: list.length, checkedBy: 'acl' },
    };
}

function text(value, pattern) {
    if (typeof value !== 'string' || !pattern.test(value)) invalidData();
    return value;
}
function isoOrNull(value) {
    if (value === null || value === undefined) return null;
    const time = value instanceof Date ? value.getTime() : Date.parse(value);
    if (!Number.isFinite(time)) invalidData();
    return new Date(time).toISOString();
}

function switchesOf(environment) {
    return SWITCHES.map(entry => ({
        key: entry.key, label: entry.label, hint: entry.hint,
        enabled: environment[entry.key] === '1',
    }));
}

function configurationsOf(environment) {
    return CONFIGURATIONS.map(entry => ({
        key: entry.key, label: entry.label,
        configured: typeof environment[entry.variable] === 'string' && environment[entry.variable].trim() !== '',
    }));
}

function createAdminSettingsRead({ database = getDatabase, environment = process.env } = {}) {
    return Object.freeze({
        async read({ actor } = {}) {
            if (!actor || actor.role !== 'admin') throw new SettingsReadError('ADMIN_SETTINGS_ACTOR_INVALID');
            const db = typeof database === 'function' ? database() : database;
            // 两条查询必须落在同一个只读快照里：先把「我有什么权」和「全库谁有什么权」
            // 分开取，再在纯函数里合并判定；分开取也让上一版的自检行保持兼容。
            const [row, aclRows] = await db.transaction(async tx => {
                await tx.execute(sql`SET LOCAL statement_timeout = '5s'`);
                const checks = await tx.execute(rawExpression(checkStatement()));
                const grants = await tx.execute(rawExpression(grantStatement()));
                const first = Array.isArray(checks?.rows) ? checks.rows[0] : undefined;
                const rows = Array.isArray(grants?.rows) ? grants.rows : undefined;
                if (!rows) invalidData();
                return [first, rows];
            }, { isolationLevel: 'repeatable read', accessMode: 'read only' });

            if (!row) invalidData();
            const checks = projectChecks(row);
            const asOf = new Date().toISOString();
            return {
                ok: true,
                data: {
                    session: {
                        role: actor.role,
                        authLevel: actor.authLevel === 'mfa' ? 'mfa' : 'password',
                        mfaVerifiedAt: isoOrNull(actor.mfaVerifiedAt),
                        stepUpVerifiedAt: isoOrNull(actor.stepUpVerifiedAt),
                        // 2026-11-30 起启停端点已按用户决定降为 requireAdminMfa，
                        // 生产端点不再要求 step-up；这里显式给出该事实，避免页面暗示相反的门禁。
                        stepUpEnforced: false,
                    },
                    runtime: {
                        roleName: text(row.role_name, IDENTIFIER),
                        databaseName: text(row.database_name, IDENTIFIER),
                        serverVersion: text(row.server_version, VERSION_TEXT),
                        checks,
                    },
                    roles: buildGrantMatrix(row, aclRows),
                    switches: switchesOf(environment),
                    configurations: configurationsOf(environment),
                    environment: { nodeEnv: ['development', 'production', 'test'].includes(environment.NODE_ENV) ? environment.NODE_ENV : 'unknown' },
                },
                error: null,
                meta: {
                    source: 'api', mock: false, writesAvailable: false, contractVersion: CONTRACT_VERSION,
                    timeZone: 'UTC', asOf,
                    capabilities: { settingsRead: true, environmentValuesRead: false, settingsWrite: false },
                    fieldBoundary: { switches: 'booleansOnly', configurations: 'presenceOnly', excluded: ['environmentValues', 'connectionStrings', 'credentialRefs'] },
                },
            };
        },
    });
}

module.exports = {
    createAdminSettingsRead, SettingsReadError, CONTRACT_VERSION, SWITCHES, PROJECTIONS, DIRECT_READS,
    GRANT_OBJECTS, familyOf, buildGrantMatrix,
};
