'use strict';

// 只清理 accept-database-local.js 自己创建的随机隔离验收库与配套角色。
// 名称必须严格匹配 pt_acceptance_<后缀>，后缀角色名由后缀推导，不接受手输角色名；
// 六个 NOLOGIN owner 角色名由库名 md5 推导（见 lib/server/db/migrate.js），同样不接受手输。
// 因此不可能碰到 painttrack_dev / painttrack_test / 生产库或任何非本轮资源。
//
// 第二种模式 `--owner-role <hash>` 用于清理"库已被删、owner 角色仍残留"的历史孤儿：
// 这些角色的库名无法从 md5 反推，只能按哈希精确点名，且必须同时满足
//   ① 该哈希不对应任何现存库（否则说明它还在被用）
//   ② 角色无对象所有权、无角色成员关系
// 任一不满足就跳过并如实记录，不猜、不强删。

const { Client } = require('pg');
const { parseDatabaseTarget } = require('../lib/server/db/testIsolation');
const { adminModelsOwnerRole, adminPricingOwnerRole, adminProvidersOwnerRole, adminTaskActionsOwnerRole, ledgerOwnerRole, workflowOwnerRole } = require('../lib/server/db/migrate');

const ACCEPTANCE = /^pt_acceptance_([a-z0-9]+_[a-f0-9]{6})$/;
// accept-database-local.js 每轮建 5 个后缀角色，这里必须一一对应；
// 早先漏了 pt_cleanup_，导致 78 个清理角色在库已删除后仍长期残留。
// 后来又发现还漏了 ledger_owner / admin_models_owner 两类（18 个孤儿，2026-11-24 清掉）。
// owner 角色必须排在 DROP DATABASE 之后——它们拥有库内对象，库还在时 DROP ROLE 会撞 2BP01。
const ROLE_PREFIXES = ['pt_bootstrap_', 'pt_worker_', 'pt_runtime_', 'pt_migrate_', 'pt_cleanup_'];
const OWNER_ROLE_HASH = /^[a-f0-9]{16}$/;

const quote = (value) => `"${value.replaceAll('"', '""')}"`;

function parseTargets(values) {
    const seen = new Set();
    const targets = [];
    for (const raw of values || []) {
        const name = String(raw ?? '');
        const match = ACCEPTANCE.exec(name);
        if (!match) throw new Error(`只接受本脚本新建的 pt_acceptance_<后缀> 隔离库名，拒绝：${name || '(空)'}`);
        if (seen.has(name)) continue;
        seen.add(name);
        const suffix = match[1];
        targets.push({
            database: name,
            roles: [
                ...ROLE_PREFIXES.map((prefix) => `${prefix}${suffix}`),
                ledgerOwnerRole(name),
                adminModelsOwnerRole(name),
                adminProvidersOwnerRole(name),
                adminPricingOwnerRole(name),
                // 任务核查投影 owner 是 2026-12 新增的角色族；漏登记会让它在库删除后永久残留
                // （DROP ROLE 因仍拥有对象而 2BP01，而它已经无处可用）。
                adminTaskActionsOwnerRole(name),
                // workflow owner 会拥有固定工作流函数与表；必须在库删除后按库名精确派生清理。
                workflowOwnerRole(name),
            ],
        });
    }
    if (!targets.length) throw new Error('至少需要一个 --database <pt_acceptance_...>');
    return targets;
}

// 孤儿 owner 角色只能按哈希点名：没有库名可推导，也就没有"顺手多删一个"的空间。
function parseOwnerTargets(values) {
    const seen = new Set();
    const targets = [];
    for (const raw of values || []) {
        const hash = String(raw ?? '').trim();
        if (!OWNER_ROLE_HASH.test(hash)) throw new Error(`只接受 16 位小写十六进制的 owner 角色哈希，拒绝：${hash || '(空)'}`);
        if (seen.has(hash)) continue;
        seen.add(hash);
        targets.push({ hash, roles: [`pt_ledger_owner_${hash}`, `pt_admin_models_owner_${hash}`, `pt_admin_providers_owner_${hash}`, `pt_admin_pricing_owner_${hash}`, `pt_admin_task_actions_owner_${hash}`, `pt_workflow_owner_${hash}`] });
    }
    return targets;
}

function adminUrl(value) {
    const target = parseDatabaseTarget(value);
    if (!target.loopback || target.port !== 5433) throw new Error('管理员连接只允许 loopback:5433');
    if (target.database !== 'postgres') throw new Error('管理员连接只允许指向本机 postgres 管理数据库');
    const url = new URL(value);
    url.hostname = url.hostname === '[::1]' ? '[::1]' : '127.0.0.1';
    url.search = '';
    url.hash = '';
    return url.href;
}

async function ownerRoleDependencies(client, role) {
    // pg_shdepend 是共享目录，一次查询即可覆盖所有库：'o' = 拥有对象。
    // 成员关系两个方向都算：它属于别人、或别人属于它，都说明不是纯遗留物。
    const { rows } = await client.query(`SELECT
        (SELECT count(*)::int FROM pg_shdepend d WHERE d.refclassid='pg_authid'::regclass AND d.refobjid=ro.oid AND d.deptype='o') AS owns,
        (SELECT count(*)::int FROM pg_auth_members m WHERE m.member=ro.oid OR m.roleid=ro.oid) AS memberships
        FROM pg_roles ro WHERE ro.rolname=$1`, [role]);
    return rows[0] || null;
}

async function liveOwnerHashes(client) {
    const { rows } = await client.query('SELECT datname FROM pg_database');
    return new Set(rows.map(({ datname }) => ledgerOwnerRole(datname).slice('pt_ledger_owner_'.length)));
}

async function runCleanup({ client, targets }) {
    const results = [];
    for (const target of targets) {
        const entry = { database: target.database, database_status: null, roles: {} };
        // 仍有连接时直接跳过：DROP DATABASE 会失败，且说明有人在用，不能强清。
        const active = await client.query('SELECT count(*)::int AS count FROM pg_stat_activity WHERE datname=$1', [target.database]);
        if (active.rows[0].count > 0) {
            entry.database_status = `skipped_active_connections:${active.rows[0].count}`;
            results.push(entry);
            continue;
        }
        const existing = await client.query('SELECT 1 FROM pg_database WHERE datname=$1', [target.database]);
        if (!existing.rowCount) {
            entry.database_status = 'absent';
        } else {
            await client.query(`DROP DATABASE IF EXISTS ${quote(target.database)}`);
            entry.database_status = 'dropped';
        }
        for (const role of target.roles) {
            const present = await client.query('SELECT 1 FROM pg_roles WHERE rolname=$1', [role]);
            if (!present.rowCount) {
                entry.roles[role] = 'absent';
                continue;
            }
            try {
                await client.query(`DROP ROLE IF EXISTS ${quote(role)}`);
                entry.roles[role] = 'dropped';
            } catch (error) {
                entry.roles[role] = error.code === '2BP01' ? 'blocked_dependent_objects' : `failed:${error.code || 'UNKNOWN'}`;
            }
        }
        results.push(entry);
    }
    return results;
}

async function runOwnerCleanup({ client, targets }) {
    const results = [];
    if (!targets.length) return results;
    // 现存库的哈希一旦命中，说明这组 owner 角色仍属于某个活库，整体跳过。
    const liveHashes = await liveOwnerHashes(client);
    for (const target of targets) {
        const entry = { hash: target.hash, status: 'cleaned', roles: {} };
        if (liveHashes.has(target.hash)) {
            entry.status = 'kept_in_use_by_live_database';
            results.push(entry);
            continue;
        }
        for (const role of target.roles) {
            const present = await client.query('SELECT 1 FROM pg_roles WHERE rolname=$1', [role]);
            if (!present.rowCount) {
                entry.roles[role] = 'absent';
                continue;
            }
            const dependencies = await ownerRoleDependencies(client, role);
            if (!dependencies || dependencies.owns > 0 || dependencies.memberships > 0) {
                entry.roles[role] = 'kept_dependencies';
                entry.status = 'partial';
                continue;
            }
            try {
                await client.query(`DROP ROLE IF EXISTS ${quote(role)}`);
                entry.roles[role] = 'dropped';
            } catch (error) {
                entry.roles[role] = error.code === '2BP01' ? 'blocked_dependent_objects' : `failed:${error.code || 'UNKNOWN'}`;
                entry.status = 'partial';
            }
        }
        results.push(entry);
    }
    return results;
}

function collectArgs(argv) {
    const databases = [];
    const ownerHashes = [];
    for (let index = 0; index < argv.length; index += 1) {
        const item = argv[index];
        if (item.startsWith('--database=')) databases.push(item.slice('--database='.length));
        else if (item === '--database') { databases.push(argv[index + 1]); index += 1; }
        else if (item.startsWith('--owner-role=')) ownerHashes.push(item.slice('--owner-role='.length));
        else if (item === '--owner-role') { ownerHashes.push(argv[index + 1]); index += 1; }
        else if (!item.startsWith('--')) databases.push(item);
    }
    return { databases, ownerHashes };
}

async function main() {
    if (!process.env.LOCAL_DATABASE_ADMIN_URL) {
        console.error('缺少 LOCAL_DATABASE_ADMIN_URL；未连接数据库，未删除任何对象。');
        process.exitCode = 2;
        return;
    }
    const { databases, ownerHashes } = collectArgs(process.argv.slice(2));
    // 两种模式可单独使用：孤儿 owner 角色的库名早就没了，不能强制先给 --database。
    if (!databases.length && !ownerHashes.length) throw new Error('至少需要一个 --database <pt_acceptance_...> 或 --owner-role <hash>');
    const targets = databases.length ? parseTargets(databases) : [];
    const ownerTargets = parseOwnerTargets(ownerHashes);
    const client = new Client({ connectionString: adminUrl(process.env.LOCAL_DATABASE_ADMIN_URL), connectionTimeoutMillis: 3000 });
    await client.connect();
    try {
        const cleaned = await runCleanup({ client, targets });
        const ownerRoles = await runOwnerCleanup({ client, targets: ownerTargets });
        console.log(JSON.stringify(ownerRoles.length ? { cleaned, owner_roles: ownerRoles } : { cleaned }, null, 2));
    } finally {
        await client.end();
    }
}

if (require.main === module) {
    main().catch((error) => {
        // 只输出受控原因，不回显连接串或凭据。
        console.error(`清理中止：${error.message || 'UNKNOWN'}`);
        process.exitCode = 1;
    });
}

module.exports = { parseTargets, parseOwnerTargets, runCleanup, runOwnerCleanup };
