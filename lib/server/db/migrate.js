const path = require('node:path');
const crypto = require('node:crypto');
const { Client } = require('pg');
const { drizzle } = require('drizzle-orm/node-postgres');
const { migrate } = require('drizzle-orm/node-postgres/migrator');
const { assertMigrationIdentity, parseDatabaseTarget } = require('./testIsolation');

const migrationConfig = Object.freeze({
    migrationsFolder: path.resolve(__dirname, '../../../drizzle'),
    migrationsSchema: 'public',
    migrationsTable: '__drizzle_migrations',
});

const quote = (value) => `"${value.replaceAll('"', '""')}"`;
const ownerAttributes = ['rolcanlogin', 'rolinherit', 'rolsuper', 'rolcreatedb', 'rolcreaterole', 'rolreplication', 'rolbypassrls'];

function ledgerOwnerRole(database) {
    return `pt_ledger_owner_${crypto.createHash('md5').update(database, 'utf8').digest('hex').slice(0, 16)}`;
}

function workflowOwnerRole(database) {
    return `pt_workflow_owner_${crypto.createHash('md5').update(database, 'utf8').digest('hex').slice(0, 16)}`;
}

function workflowReadinessOwnerRole(database) {
    return `pt_worker_readiness_owner_${crypto.createHash('md5').update(database, 'utf8').digest('hex').slice(0, 16)}`;
}

function adminModelsOwnerRole(database) {
    return `pt_admin_models_owner_${crypto.createHash('md5').update(database, 'utf8').digest('hex').slice(0, 16)}`;
}

function adminProvidersOwnerRole(database) {
    return `pt_admin_providers_owner_${crypto.createHash('md5').update(database, 'utf8').digest('hex').slice(0, 16)}`;
}

async function prepareAdminProvidersOwner(client, database) {
    const role = adminProvidersOwnerRole(database);
    if (!await inspectNoLoginOwner(client, role, 'ADMIN_PROVIDERS_OWNER_ATTRIBUTES_INVALID')) {
        await client.query(`CREATE ROLE ${quote(role)} NOLOGIN NOINHERIT NOSUPERUSER NOCREATEDB NOCREATEROLE NOREPLICATION NOBYPASSRLS`);
        if (!await inspectNoLoginOwner(client, role, 'ADMIN_PROVIDERS_OWNER_NOT_PREPARED')) throw new Error('ADMIN_PROVIDERS_OWNER_NOT_PREPARED');
    }
    return role;
}

function adminTaskActionsOwnerRole(database) {
    return `pt_admin_task_actions_owner_${crypto.createHash('md5').update(database, 'utf8').digest('hex').slice(0, 16)}`;
}

function adminPricingOwnerRole(database) {
    return `pt_admin_pricing_owner_${crypto.createHash('md5').update(database, 'utf8').digest('hex').slice(0, 16)}`;
}

async function prepareAdminTaskActionsOwner(client, database) {
    const role = adminTaskActionsOwnerRole(database);
    if (!await inspectNoLoginOwner(client, role, 'ADMIN_TASK_ACTIONS_OWNER_ATTRIBUTES_INVALID')) {
        await client.query(`CREATE ROLE ${quote(role)} NOLOGIN NOINHERIT NOSUPERUSER NOCREATEDB NOCREATEROLE NOREPLICATION NOBYPASSRLS`);
        if (!await inspectNoLoginOwner(client, role, 'ADMIN_TASK_ACTIONS_OWNER_NOT_PREPARED')) throw new Error('ADMIN_TASK_ACTIONS_OWNER_NOT_PREPARED');
    }
    return role;
}

async function prepareAdminPricingOwner(client, database) {
    const role = adminPricingOwnerRole(database);
    if (!await inspectNoLoginOwner(client, role, 'ADMIN_PRICING_OWNER_ATTRIBUTES_INVALID')) {
        await client.query(`CREATE ROLE ${quote(role)} NOLOGIN NOINHERIT NOSUPERUSER NOCREATEDB NOCREATEROLE NOREPLICATION NOBYPASSRLS`);
        if (!await inspectNoLoginOwner(client, role, 'ADMIN_PRICING_OWNER_NOT_PREPARED')) throw new Error('ADMIN_PRICING_OWNER_NOT_PREPARED');
    }
    return role;
}

async function inspectNoLoginOwner(client, role, invalidCode, membershipInvalidCode = invalidCode) {
    const { rows } = await client.query(`SELECT ${ownerAttributes.join(', ')} FROM pg_catalog.pg_roles WHERE rolname = $1`, [role]);
    if (!rows.length) return false;
    if (rows.length !== 1 || ownerAttributes.some((key) => rows[0][key] !== false)) throw new Error(invalidCode);
    const memberships = await client.query(`SELECT 1 FROM pg_catalog.pg_auth_members
        WHERE roleid = (SELECT oid FROM pg_catalog.pg_roles WHERE rolname = $1)
           OR member = (SELECT oid FROM pg_catalog.pg_roles WHERE rolname = $1)`, [role]);
    if (memberships.rows.length) throw new Error(membershipInvalidCode);
    return true;
}

async function prepareAdminModelsOwner(client, database) {
    const role = adminModelsOwnerRole(database);
    if (!await inspectNoLoginOwner(client, role, 'ADMIN_MODELS_OWNER_ATTRIBUTES_INVALID')) {
        await client.query(`CREATE ROLE ${quote(role)} NOLOGIN NOINHERIT NOSUPERUSER NOCREATEDB NOCREATEROLE NOREPLICATION NOBYPASSRLS`);
        if (!await inspectNoLoginOwner(client, role, 'ADMIN_MODELS_OWNER_NOT_PREPARED')) throw new Error('ADMIN_MODELS_OWNER_NOT_PREPARED');
    }
    return role;
}

async function inspectLedgerOwner(client, role, database) {
    const { rows } = await client.query(`SELECT ${ownerAttributes.join(', ')} FROM pg_catalog.pg_roles WHERE rolname = $1`, [role]);
    if (!rows.length) return false;
    if (rows.length !== 1 || ownerAttributes.some((key) => rows[0][key] !== false)) {
        throw new Error('LEDGER_OWNER_ATTRIBUTES_INVALID');
    }
    const memberships = await client.query(`SELECT granted.rolname AS granted_role, member.rolname AS member_role,
            memberships.admin_option, memberships.inherit_option, memberships.set_option
        FROM pg_catalog.pg_auth_members memberships
        JOIN pg_catalog.pg_roles granted ON granted.oid = memberships.roleid
        JOIN pg_catalog.pg_roles member ON member.oid = memberships.member
        WHERE memberships.roleid = (SELECT oid FROM pg_catalog.pg_roles WHERE rolname = $1)
           OR memberships.member = (SELECT oid FROM pg_catalog.pg_roles WHERE rolname = $1)`, [role]);
    const allowedAcceptanceMembership = database === 'pt_local_auth_charged_accept01'
        && memberships.rows.length === 1
        && memberships.rows[0].granted_role === role
        && memberships.rows[0].member_role === 'pt_local_ledger_admin_charged_accept01'
        && memberships.rows[0].admin_option === false
        && memberships.rows[0].inherit_option === false
        && memberships.rows[0].set_option === true;
    if (memberships.rows.length && !allowedAcceptanceMembership) throw new Error('LEDGER_OWNER_MEMBERSHIP_INVALID');
    return true;
}

async function prepareLedgerOwner(client, database) {
    const role = ledgerOwnerRole(database);
    if (!await inspectLedgerOwner(client, role, database)) {
        await client.query(`CREATE ROLE ${quote(role)} NOLOGIN NOINHERIT NOSUPERUSER NOCREATEDB NOCREATEROLE NOREPLICATION NOBYPASSRLS`);
        if (!await inspectLedgerOwner(client, role, database)) throw new Error('LEDGER_OWNER_NOT_PREPARED');
    }
    return role;
}

async function prepareWorkflowOwner(client, database) {
    const role = workflowOwnerRole(database);
    if (!await inspectNoLoginOwner(client, role, 'WORKFLOW_OWNER_ATTRIBUTES_INVALID', 'WORKFLOW_OWNER_MEMBERSHIP_INVALID')) {
        await client.query(`CREATE ROLE ${quote(role)} NOLOGIN NOINHERIT NOSUPERUSER NOCREATEDB NOCREATEROLE NOREPLICATION NOBYPASSRLS`);
        if (!await inspectNoLoginOwner(client, role, 'WORKFLOW_OWNER_NOT_PREPARED', 'WORKFLOW_OWNER_MEMBERSHIP_INVALID')) throw new Error('WORKFLOW_OWNER_NOT_PREPARED');
    }
    return role;
}

async function prepareWorkflowReadinessOwner(client, database) {
    const role = workflowReadinessOwnerRole(database);
    if (!await inspectNoLoginOwner(client, role, 'WORKFLOW_READINESS_OWNER_ATTRIBUTES_INVALID', 'WORKFLOW_READINESS_OWNER_MEMBERSHIP_INVALID')) {
        await client.query(`CREATE ROLE ${quote(role)} NOLOGIN NOINHERIT NOSUPERUSER NOCREATEDB NOCREATEROLE NOREPLICATION NOBYPASSRLS`);
        if (!await inspectNoLoginOwner(client, role, 'WORKFLOW_READINESS_OWNER_NOT_PREPARED', 'WORKFLOW_READINESS_OWNER_MEMBERSHIP_INVALID')) throw new Error('WORKFLOW_READINESS_OWNER_NOT_PREPARED');
    }
    return role;
}

async function migrateDatabase({ migrationDatabaseUrl, databaseUrl, localDatabaseAdminUrl }, dependencies = {}) {
    const target = assertMigrationIdentity(migrationDatabaseUrl, databaseUrl);
    if (!localDatabaseAdminUrl) throw new Error('LOCAL_DATABASE_ADMIN_URL_REQUIRED');
    const adminTarget = parseDatabaseTarget(localDatabaseAdminUrl);
    const role = ledgerOwnerRole(target.database);
    const adminModelsRole = adminModelsOwnerRole(target.database);
    const adminProvidersRole = adminProvidersOwnerRole(target.database);
    const adminPricingRole = adminPricingOwnerRole(target.database);
    const adminTaskActionsRole = adminTaskActionsOwnerRole(target.database);
    const workflowRole = workflowOwnerRole(target.database);
    const workflowReadinessRole = workflowReadinessOwnerRole(target.database);
    if (!target.loopback || target.port !== 5433 || !adminTarget.loopback || adminTarget.database !== 'postgres'
        || target.host !== adminTarget.host || target.port !== adminTarget.port
        || [target.username, databaseUrl && parseDatabaseTarget(databaseUrl).username, adminTarget.username].some(name => [role, adminModelsRole, adminProvidersRole, adminPricingRole, adminTaskActionsRole, workflowRole, workflowReadinessRole].includes(name))
        || adminTarget.username === target.username
        || (databaseUrl && adminTarget.username === parseDatabaseTarget(databaseUrl).username)) {
        throw new Error('LOCAL_MIGRATION_ADMIN_TARGET_INVALID');
    }
    const DatabaseClient = dependencies.Client || Client;
    const apply = dependencies.migrate || migrate;
    const client = new DatabaseClient({
        connectionString: migrationDatabaseUrl,
        connectionTimeoutMillis: 3000,
        application_name: 'painttrack-migrator',
    });
    const admin = new DatabaseClient({
        connectionString: localDatabaseAdminUrl,
        connectionTimeoutMillis: 3000,
        application_name: 'painttrack-owner-preparation',
    });
    let locked = false;
    let grantAttempted = false;
    let adminModelsGrantAttempted = false;
    let adminProvidersGrantAttempted = false;
    let adminPricingGrantAttempted = false;
    let adminTaskActionsGrantAttempted = false;
    let workflowGrantAttempted = false;
    let workflowReadinessGrantAttempted = false;
    const errors = [];
    try {
        await client.connect();
        await client.query("SET lock_timeout = '5s'");
        await client.query("SET statement_timeout = '60s'");
        await client.query('SELECT pg_advisory_lock(724196231)');
        locked = true;
        const identity = (await client.query('SELECT current_database() AS database, current_user AS username')).rows[0];
        if (identity?.database !== target.database || identity?.username !== target.username) throw new Error('MIGRATION_IDENTITY_MISMATCH');
        await admin.connect();
        await prepareLedgerOwner(admin, target.database);
        await prepareAdminModelsOwner(admin, target.database);
        await prepareAdminProvidersOwner(admin, target.database);
        await prepareAdminPricingOwner(admin, target.database);
        await prepareAdminTaskActionsOwner(admin, target.database);
        await prepareWorkflowOwner(admin, target.database);
        await prepareWorkflowReadinessOwner(admin, target.database);
        // 在目标库迁移锁内授予，finally 撤回；不构造 owner 连接，不把管理员带入 Drizzle。
        grantAttempted = true;
        await admin.query(`GRANT ${quote(role)} TO ${quote(target.username)} WITH INHERIT FALSE, SET TRUE`);
        adminModelsGrantAttempted = true;
        await admin.query(`GRANT ${quote(adminModelsRole)} TO ${quote(target.username)} WITH INHERIT FALSE, SET TRUE`);
        adminProvidersGrantAttempted = true;
        await admin.query(`GRANT ${quote(adminProvidersRole)} TO ${quote(target.username)} WITH INHERIT FALSE, SET TRUE`);
        adminPricingGrantAttempted = true;
        await admin.query(`GRANT ${quote(adminPricingRole)} TO ${quote(target.username)} WITH INHERIT FALSE, SET TRUE`);
        adminTaskActionsGrantAttempted = true;
        await admin.query(`GRANT ${quote(adminTaskActionsRole)} TO ${quote(target.username)} WITH INHERIT FALSE, SET TRUE`);
        workflowGrantAttempted = true;
        await admin.query(`GRANT ${quote(workflowRole)} TO ${quote(target.username)} WITH INHERIT FALSE, SET TRUE`);
        workflowReadinessGrantAttempted = true;
        await admin.query(`GRANT ${quote(workflowReadinessRole)} TO ${quote(target.username)} WITH INHERIT FALSE, SET TRUE`);
        await apply(drizzle(client), migrationConfig);
    } catch (error) {
        errors.push(error);
    } finally {
        const cleanup = async (run) => { try { await run(); } catch (error) { errors.push(error); } };
        if (workflowReadinessGrantAttempted) await cleanup(async () => {
            await admin.query(`REVOKE ${quote(workflowReadinessRole)} FROM ${quote(target.username)}`);
            if (!await inspectNoLoginOwner(admin, workflowReadinessRole, 'WORKFLOW_READINESS_OWNER_NOT_PREPARED', 'WORKFLOW_READINESS_OWNER_MEMBERSHIP_INVALID')) throw new Error('WORKFLOW_READINESS_OWNER_NOT_PREPARED');
        });
        if (workflowGrantAttempted) await cleanup(async () => {
            await admin.query(`REVOKE ${quote(workflowRole)} FROM ${quote(target.username)}`);
            if (!await inspectNoLoginOwner(admin, workflowRole, 'WORKFLOW_OWNER_NOT_PREPARED', 'WORKFLOW_OWNER_MEMBERSHIP_INVALID')) throw new Error('WORKFLOW_OWNER_NOT_PREPARED');
        });
        if (adminTaskActionsGrantAttempted) await cleanup(async () => {
            await admin.query(`REVOKE ${quote(adminTaskActionsRole)} FROM ${quote(target.username)}`);
            if (!await inspectNoLoginOwner(admin, adminTaskActionsRole, 'ADMIN_TASK_ACTIONS_OWNER_NOT_PREPARED')) throw new Error('ADMIN_TASK_ACTIONS_OWNER_NOT_PREPARED');
        });
        if (adminPricingGrantAttempted) await cleanup(async () => {
            await admin.query(`REVOKE ${quote(adminPricingRole)} FROM ${quote(target.username)}`);
            if (!await inspectNoLoginOwner(admin, adminPricingRole, 'ADMIN_PRICING_OWNER_NOT_PREPARED')) throw new Error('ADMIN_PRICING_OWNER_NOT_PREPARED');
        });
        if (adminProvidersGrantAttempted) await cleanup(async () => {
            await admin.query(`REVOKE ${quote(adminProvidersRole)} FROM ${quote(target.username)}`);
            if (!await inspectNoLoginOwner(admin, adminProvidersRole, 'ADMIN_PROVIDERS_OWNER_NOT_PREPARED')) throw new Error('ADMIN_PROVIDERS_OWNER_NOT_PREPARED');
        });
        if (adminModelsGrantAttempted) await cleanup(async () => {
            await admin.query(`REVOKE ${quote(adminModelsOwnerRole(target.database))} FROM ${quote(target.username)}`);
            if (!await inspectNoLoginOwner(admin, adminModelsOwnerRole(target.database), 'ADMIN_MODELS_OWNER_NOT_PREPARED')) throw new Error('ADMIN_MODELS_OWNER_NOT_PREPARED');
        });
        if (grantAttempted) await cleanup(async () => {
            await admin.query(`REVOKE ${quote(role)} FROM ${quote(target.username)}`);
            if (!await inspectLedgerOwner(admin, role, target.database)) throw new Error('LEDGER_OWNER_NOT_PREPARED');
        });
        if (locked) await cleanup(() => client.query('SELECT pg_advisory_unlock(724196231)'));
        await cleanup(() => admin.end());
        await cleanup(() => client.end());
    }
    if (errors.length === 1) throw errors[0];
    if (errors.length) throw new AggregateError(errors, 'MIGRATION_OR_LEDGER_OWNER_CLEANUP_FAILED');
}

module.exports = { adminModelsOwnerRole, adminProvidersOwnerRole, adminPricingOwnerRole, adminTaskActionsOwnerRole, ledgerOwnerRole, workflowOwnerRole, workflowReadinessOwnerRole, migrateDatabase, migrationConfig, prepareAdminModelsOwner, prepareAdminProvidersOwner, prepareAdminPricingOwner, prepareAdminTaskActionsOwner, prepareLedgerOwner, prepareWorkflowOwner, prepareWorkflowReadinessOwner };
