// 仅迁移/本机准备进程使用；应用运行进程不调用授权 SQL。
const ROLE_PATTERN = /^pt_(?:local_(?:runtime|worker|cleanup)_(?:ci_)?[a-f0-9]{12}|local_(?:runtime|worker|cleanup)_charged_accept01|(?:runtime|worker|cleanup)_[a-z0-9]+_[a-f0-9]{6}|runtime_webprobe_[a-f0-9]{6})$/;

function assertRole(role) {
    if (typeof role !== 'string' || !ROLE_PATTERN.test(role)) throw new Error('无效隔离运行角色');
}

async function grantWebRuntimePermissions(client, role) {
    assertRole(role);
    // 只为全新、无继承成员关系的运行角色授权；不通过宽泛 REVOKE 改动现有角色权限。
    await client.query(`GRANT SELECT,DELETE ON public.users TO "${role}"`);
    await client.query(`GRANT INSERT(id,email,password_hash,email_verified_at,created_at),UPDATE(password_hash,email_verified_at) ON public.users TO "${role}"`);
    await client.query(`GRANT SELECT,INSERT,UPDATE,DELETE ON email_verification_tokens,password_reset_tokens,auth_rate_limits,auth_sessions,admin_mfa_factors,admin_recovery_codes TO "${role}"`);
    await client.query(`GRANT INSERT ON email_outbox TO "${role}"`);
    await client.query(`GRANT SELECT ON assets TO "${role}"`);
    // 用户删除只走软删除：仅这三列可写，mime_type/size_bytes/storage_key 等元数据
    // 与物理对象归属仍由 Worker 归档与后续清理流程掌握，Web 不能篡改。
    await client.query(`GRANT UPDATE(status,updated_at,deleted_at) ON assets TO "${role}"`);
    // 参考图上传（#100）：Web 要复用 assetArchive 的「插 pending 行 → 写对象 → 转 ready」，
    // 因此必须拿到归档路径实际用到的列。两条都是**列级**授权，不是表级：
    //   · INSERT 含 expires_at 是硬要求——assetArchive 的 INSERT 显式点名该列，
    //     PostgreSQL 按「语句里出现的列」判权限，值传 NULL 也一样要权限，缺了就 42501；
    //   · UPDATE 只有归档收尾要写的四列，**不含 owner_id**（能改 owner 就能把资产送人/抢来），
    //     也不含 mime_type/size_bytes（上传只写自己的字节，不许事后改口径）。
    // 仍然没有 DELETE：物理清理属 cleanup 角色，Web 只做软删除。
    await client.query(`GRANT INSERT(owner_id,media_type,mime_type,size_bytes,metadata,status,expires_at) ON assets TO "${role}"`);
    await client.query(`GRANT UPDATE(status,storage_key,checksum_sha256,updated_at) ON assets TO "${role}"`);
    await client.query(`GRANT SELECT (id,logical_model_id,display_name,provider_display_name,media_type,supported_operations,capability_template_key,capability_template_version,parameter_schema,parameter_schema_version,description,icon_key,enabled,sort_order,catalog_version,updated_at) ON logical_models TO "${role}"`);
    await client.query(`GRANT SELECT ON model_catalog_public TO "${role}"`);
    // 提交时解析路由需要的**最小列级**读权（设计 `PHASE9_DB_CATALOG_ROUTING_DESIGN.md` §5.2 / D2）。
    // 为什么不复用 `model_catalog_public`：那个视图是给前端选模型的**安全投影**，不含绑定与能力位，
    // 拿不到 `adapterType`/`upstreamModelName`/`capabilities` 就凑不出路由快照。
    // 刻意不给的列：`base_url`（上游地址对 Web 无收益）、`credential_ref`（凭据引用）、
    // `parameter_mapping`、`created_by/updated_by`。给多了就是把「只读元数据」扩成「可探测上游」。
    await client.query(`GRANT SELECT (id,enabled,adapter_type,config_version,credential_version) ON provider_instances TO "${role}"`);
    await client.query(`GRANT SELECT (id,provider_instance_id,upstream_model_name,media_type,operation_profile,capabilities,request_mapping_version,response_mapping_version,validation_state,enabled) ON provider_models TO "${role}"`);
    await client.query(`GRANT SELECT (id,logical_model_pk,provider_model_id,priority,is_primary,enabled,binding_version) ON model_provider_bindings TO "${role}"`);
    await client.query(`REVOKE INSERT ON provider_config_audit_events FROM "${role}"`);
    await client.query(`GRANT SELECT ON generation_tasks TO "${role}"`);
    // 用户账户页只读账务投影；不授予 ledger owner、账务函数或任何 credit 写权限。
    await client.query(`GRANT SELECT (user_id,available_tenths,reserved_tenths,unit_version) ON credit_accounts TO "${role}"`);
    await client.query(`GRANT SELECT (id,user_id,task_id,kind,credit_tenths,source_type,created_at) ON credit_ledger_events TO "${role}"`);
    await client.query(`GRANT INSERT(task_type,payload,max_attempts,available_at,updated_at,owner_id,idempotency_key,request_fingerprint) ON generation_tasks TO "${role}"`);
    // 提交时写路由快照：没有这四列，Web 要么建出「没有路由」的任务（#119 的 `route_snapshot IS NULL`），
    // 要么只能退回不解析目录的旧路径。与收费路径共用同一个列集常量，避免三处漂移。
    await client.query(`GRANT INSERT(${ROUTE_SNAPSHOT_COLUMNS}) ON generation_tasks TO "${role}"`);
    await client.query(`GRANT UPDATE(status,cancel_requested_at,completed_at,updated_at) ON generation_tasks TO "${role}"`);
    // 输入素材引用（0043）：Web 只在建任务时追加引用行，不读回、不释放、不能改写引用。
    // 释放属于任务终态处理，由 Worker 完成；给 Web UPDATE 会多出一条「谁都能提前放开素材」的路径。
    await client.query(`GRANT INSERT(task_id,owner_id,asset_id,input_role,contract_version) ON task_input_assets TO "${role}"`);
}

// 仅由目标库的本机准备管理员调用；普通迁移身份不持有函数属主权限。
async function grantAdminModelsProjectionPermission(client, role) {
    assertRole(role);
    if (!/^pt_(?:local_runtime_(?:ci_)?[a-f0-9]{12}|local_runtime_charged_accept01|runtime_[a-z0-9]+_[a-f0-9]{6})$/.test(role)) throw new Error('无效模型投影 Web 角色');
    await client.query(`GRANT EXECUTE ON FUNCTION public.admin_model_bindings_read(uuid[]) TO "${role}"`);
    const result = await client.query(`SELECT pg_catalog.has_function_privilege($1, 'public.admin_model_bindings_read(uuid[])', 'EXECUTE') AS allowed`, [role]);
    if (result.rows[0]?.allowed !== true) throw new Error('ADMIN_MODELS_EXECUTE_GRANT_FAILED');
}

async function grantAdminProvidersProjectionPermission(client, role) {
    assertRole(role);
    if (!/^pt_(?:local_runtime_(?:ci_)?[a-f0-9]{12}|local_runtime_charged_accept01|runtime_[a-z0-9]+_[a-f0-9]{6})$/.test(role)) throw new Error('无效实例投影 Web 角色');
    await client.query(`GRANT EXECUTE ON FUNCTION public.admin_provider_instances_read(boolean, text, integer) TO "${role}"`);
    const result = await client.query(`SELECT pg_catalog.has_function_privilege($1, 'public.admin_provider_instances_read(boolean,text,integer)', 'EXECUTE') AS allowed`, [role]);
    if (result.rows[0]?.allowed !== true) throw new Error('ADMIN_PROVIDERS_EXECUTE_GRANT_FAILED');
}

async function grantAdminPricingProjectionPermission(client, role) {
    assertRole(role);
    if (!/^pt_(?:local_runtime_(?:ci_)?[a-f0-9]{12}|local_runtime_charged_accept01|runtime_[a-z0-9]+_[a-f0-9]{6})$/.test(role)) throw new Error('无效定价投影 Web 角色');
    await client.query(`GRANT EXECUTE ON FUNCTION public.admin_pricing_versions_read(text, uuid, numeric, integer) TO "${role}"`);
    const result = await client.query(`SELECT pg_catalog.has_function_privilege($1, 'public.admin_pricing_versions_read(text,uuid,numeric,integer)', 'EXECUTE') AS allowed`, [role]);
    if (result.rows[0]?.allowed !== true) throw new Error('ADMIN_PRICING_EXECUTE_GRANT_FAILED');
}

/**
 * 审计只读投影：runtime 只拿一个固定 SECURITY DEFINER 函数的 EXECUTE，
 * 始终拿不到 provider_config_audit_events / users 的直接 SELECT。
 * 函数由 0040 创建、属主是 pt_admin_models_owner_*（审计行本来就是它写的）。
 */
async function grantAdminAuditProjectionPermission(client, role) {
    assertRole(role);
    if (!/^pt_(?:local_runtime_(?:ci_)?[a-f0-9]{12}|local_runtime_charged_accept01|runtime_[a-z0-9]+_[a-f0-9]{6})$/.test(role)) throw new Error('无效审计投影 Web 角色');
    await client.query(`GRANT EXECUTE ON FUNCTION public.admin_audit_events_read(text, text, text, timestamptz, uuid, integer) TO "${role}"`);
    const result = await client.query(`SELECT pg_catalog.has_function_privilege($1, 'public.admin_audit_events_read(text,text,text,timestamptz,uuid,integer)', 'EXECUTE') AS allowed`, [role]);
    if (result.rows[0]?.allowed !== true) throw new Error('ADMIN_AUDIT_EXECUTE_GRANT_FAILED');
}

async function grantAdminTaskActionsPermission(client, role, ownerRole, migrationRole) {
    assertRole(role);
    if (!/^pt_(?:local_runtime_(?:ci_)?[a-f0-9]{12}|local_runtime_charged_accept01|runtime_[a-z0-9]+_[a-f0-9]{6})$/.test(role)
        || typeof ownerRole !== 'string' || !/^pt_admin_task_actions_owner_[a-f0-9]{16}$/.test(ownerRole)
        || typeof migrationRole !== 'string' || !/^pt_(?:local_migrate_(?:ci_)?[a-f0-9]{12}|local_migrate_[a-z0-9_]{1,24}|migrate_[a-z0-9]+_[a-f0-9]{6})$/.test(migrationRole)) {
        throw new Error('无效任务审计授权身份');
    }
    await client.query(`GRANT "${ownerRole}" TO "${migrationRole}" WITH INHERIT FALSE, SET TRUE`);
    try {
        await client.query(`SET ROLE "${migrationRole}"`);
        await client.query(`SET ROLE "${ownerRole}"`);
        await client.query(`GRANT EXECUTE ON FUNCTION public.admin_task_review_note(uuid,uuid,text,text,text,text,text) TO "${role}"`);
        await client.query(`GRANT EXECUTE ON FUNCTION public.admin_task_action_events_read(uuid,timestamptz,uuid,integer) TO "${role}"`);
        await client.query('RESET ROLE');
    } finally {
        await client.query('RESET ROLE').catch(() => {});
        await client.query(`REVOKE "${ownerRole}" FROM "${migrationRole}"`);
    }
    const result = await client.query(`SELECT pg_catalog.has_function_privilege($1, 'public.admin_task_review_note(uuid,uuid,text,text,text,text,text)', 'EXECUTE') AS write_allowed, pg_catalog.has_function_privilege($1, 'public.admin_task_action_events_read(uuid,timestamptz,uuid,integer)', 'EXECUTE') AS read_allowed`, [role]);
    if (result.rows[0]?.write_allowed !== true || result.rows[0]?.read_allowed !== true) throw new Error('ADMIN_TASK_ACTIONS_EXECUTE_GRANT_FAILED');
}

async function grantAdminProviderCallsProjectionPermission(client, role) {
    assertRole(role);
    if (!/^pt_(?:local_runtime_(?:ci_)?[a-f0-9]{12}|local_runtime_charged_accept01|runtime_[a-z0-9]+_[a-f0-9]{6})$/.test(role)) throw new Error('无效上游调用投影 Web 角色');
    // 只授函数 EXECUTE：runtime 仍然没有 provider_calls 的表级/列级 SELECT。
    await client.query('GRANT EXECUTE ON FUNCTION public.admin_provider_calls_read(uuid, integer) TO "' + role + '"');
    const result = await client.query(`SELECT pg_catalog.has_function_privilege($1, 'public.admin_provider_calls_read(uuid,integer)', 'EXECUTE') AS allowed`, [role]);
    if (result.rows[0]?.allowed !== true) throw new Error('ADMIN_PROVIDER_CALLS_EXECUTE_GRANT_FAILED');
}

async function grantAdminModelTogglePermission(client, role, ownerRole, migrationRole) {
    assertRole(role);
    if (!/^pt_(?:local_runtime_(?:ci_)?[a-f0-9]{12}|local_runtime_charged_accept01|runtime_[a-z0-9]+_[a-f0-9]{6})$/.test(role)) throw new Error('无效模型写入 Web 角色');
    if (typeof ownerRole !== 'string' || !/^pt_admin_models_owner_[a-f0-9]{16}$/.test(ownerRole)
        || typeof migrationRole !== 'string' || !/^pt_(?:local_migrate_(?:ci_)?[a-f0-9]{12}|local_migrate_charged_accept01|migrate_[a-z0-9]+_[a-f0-9]{6})$/.test(migrationRole)) {
        throw new Error('无效模型写入授权身份');
    }
    await client.query(`REVOKE INSERT ON provider_config_audit_events FROM "${role}"`);
    await client.query(`GRANT "${ownerRole}" TO "${migrationRole}" WITH INHERIT FALSE, SET TRUE`);
    try {
        await client.query(`SET ROLE "${migrationRole}"`);
        await client.query(`SET ROLE "${ownerRole}"`);
        await client.query(`GRANT EXECUTE ON FUNCTION public.admin_model_toggle(uuid,uuid,boolean,integer,text,text,text,text) TO "${role}"`);
        // 预览走固定投影函数：Web 只需 EXECUTE，不拿 provider/绑定表的 SELECT。
        await client.query(`GRANT EXECUTE ON FUNCTION public.admin_model_toggle_preview(uuid) TO "${role}"`);
        await client.query('RESET ROLE');
    } finally {
        await client.query('RESET ROLE').catch(() => {});
        await client.query(`REVOKE "${ownerRole}" FROM "${migrationRole}"`);
    }
    const result = await client.query(`SELECT pg_catalog.has_function_privilege($1, 'public.admin_model_toggle(uuid,uuid,boolean,integer,text,text,text,text)', 'EXECUTE') AS allowed`, [role]);
    if (result.rows[0]?.allowed !== true) throw new Error('ADMIN_MODEL_TOGGLE_EXECUTE_GRANT_FAILED');
    const preview = await client.query(`SELECT pg_catalog.has_function_privilege($1, 'public.admin_model_toggle_preview(uuid)', 'EXECUTE') AS allowed`, [role]);
    if (preview.rows[0]?.allowed !== true) throw new Error('ADMIN_MODEL_TOGGLE_PREVIEW_EXECUTE_GRANT_FAILED');
}

const WORKFLOW_FUNCTION_SIGNATURES = Object.freeze([
    'public.workflow_templates_guard_update()',
    'public.workflow_templates_public_read()',
    'public.workflow_template_for_execution(text,integer)',
    'public.workflow_run_create(uuid,text,integer,uuid,text,text,text,boolean)',
    'public.workflow_runs_read(uuid,uuid,timestamp with time zone,uuid,integer)',
    'public.workflow_run_attach_output(uuid,uuid,uuid)',
]);

async function workflowFunctionsInstalled(client) {
    const projections = WORKFLOW_FUNCTION_SIGNATURES.map((signature, index) =>
        `pg_catalog.to_regprocedure('${signature}') IS NOT NULL AS present_${index}`);
    const result = await client.query(`SELECT ${projections.join(', ')}`);
    const row = result.rows[0];
    if (!row) throw new Error('WORKFLOW_FUNCTION_PROBE_FAILED');
    const presence = WORKFLOW_FUNCTION_SIGNATURES.map((_, index) => row[`present_${index}`] === true);
    if (presence.every(Boolean)) return true;
    if (presence.every((present) => !present)) return false;
    throw new Error('WORKFLOW_FUNCTION_SET_INCOMPLETE');
}

async function grantWorkflowFunctionsAsOwner(client, role, ownerRole, migrationRole, functionGrants, verificationSql, errorCode) {
    const installed = await workflowFunctionsInstalled(client);
    if (!installed) return false;

    let transactionStarted = false;
    try {
        await client.query('BEGIN');
        transactionStarted = true;
        // Serialize temporary owner membership against migrateDatabase's session lock.
        await client.query('SELECT pg_catalog.pg_advisory_xact_lock(724196231)');
        const priorMembership = await client.query(`SELECT EXISTS (
            SELECT 1 FROM pg_catalog.pg_auth_members
             WHERE roleid = (SELECT oid FROM pg_catalog.pg_roles WHERE rolname = $1)
                OR member = (SELECT oid FROM pg_catalog.pg_roles WHERE rolname = $1)
        ) AS present`, [ownerRole]);
        if (priorMembership.rows[0]?.present !== false) throw new Error('WORKFLOW_OWNER_MEMBERSHIP_INVALID');
        await client.query(`GRANT "${ownerRole}" TO "${migrationRole}" WITH INHERIT FALSE, SET TRUE`);
        await client.query(`SET ROLE "${migrationRole}"`);
        await client.query(`SET ROLE "${ownerRole}"`);
        const switched = (await client.query('SELECT current_user AS role')).rows[0]?.role;
        if (switched !== ownerRole) throw new Error('WORKFLOW_OWNER_SWITCH_FAILED');
        for (const signature of functionGrants) {
            await client.query(`GRANT EXECUTE ON FUNCTION ${signature} TO "${role}"`);
        }
        await client.query('RESET ROLE');

        const result = await client.query(verificationSql, [role]);
        if (!result.rows[0] || Object.values(result.rows[0]).some((allowed) => allowed !== true)) {
            throw new Error(errorCode);
        }
        await client.query(`REVOKE "${ownerRole}" FROM "${migrationRole}"`);
        const membership = await client.query(`SELECT NOT EXISTS (
            SELECT 1 FROM pg_catalog.pg_auth_members
             WHERE roleid = (SELECT oid FROM pg_catalog.pg_roles WHERE rolname = $1)
                OR member = (SELECT oid FROM pg_catalog.pg_roles WHERE rolname = $1)
        ) AS absent`, [ownerRole]);
        if (membership.rows[0]?.absent !== true) throw new Error('WORKFLOW_OWNER_MEMBERSHIP_REMAINS');
        await client.query('COMMIT');
        transactionStarted = false;
        return true;
    } catch (error) {
        const cleanupErrors = [];
        if (transactionStarted) {
            try { await client.query('ROLLBACK'); } catch (cleanupError) { cleanupErrors.push(cleanupError); }
        }
        try { await client.query('RESET ROLE'); } catch (cleanupError) { cleanupErrors.push(cleanupError); }
        if (cleanupErrors.length) throw new AggregateError([error, ...cleanupErrors], 'WORKFLOW_PERMISSION_GRANT_FAILED');
        throw error;
    }
}

function assertWorkflowOwnerGrantIdentity(ownerRole, migrationRole) {
    if (typeof ownerRole !== 'string' || !/^pt_workflow_owner_[a-f0-9]{16}$/.test(ownerRole)
        || typeof migrationRole !== 'string' || !/^pt_(?:local_migrate_(?:ci_)?[a-f0-9]{12}|local_migrate_[a-z0-9_]{1,24}|migrate_[a-z0-9]+_[a-f0-9]{6})$/.test(migrationRole)) {
        throw new Error('无效工作流函数授权身份');
    }
}

async function grantWorkflowRuntimePermissions(client, role, ownerRole, migrationRole) {
    assertRole(role);
    if (!/^pt_(?:local_runtime_(?:ci_)?[a-f0-9]{12}|local_runtime_charged_accept01|runtime_[a-z0-9]+_[a-f0-9]{6})$/.test(role)) {
        throw new Error('无效工作流 Web 角色');
    }
    assertWorkflowOwnerGrantIdentity(ownerRole, migrationRole);
    return grantWorkflowFunctionsAsOwner(client, role, ownerRole, migrationRole, [
        'public.workflow_templates_public_read()',
        'public.workflow_template_for_execution(text,integer)',
        'public.workflow_run_create(uuid,text,integer,uuid,text,text,text,boolean)',
        'public.workflow_runs_read(uuid,uuid,timestamp with time zone,uuid,integer)',
    ],
    `SELECT pg_catalog.has_function_privilege($1, 'public.workflow_templates_public_read()', 'EXECUTE') AS public_read, pg_catalog.has_function_privilege($1, 'public.workflow_template_for_execution(text,integer)', 'EXECUTE') AS execution_read, pg_catalog.has_function_privilege($1, 'public.workflow_run_create(uuid,text,integer,uuid,text,text,text,boolean)', 'EXECUTE') AS run_create, pg_catalog.has_function_privilege($1, 'public.workflow_runs_read(uuid,uuid,timestamp with time zone,uuid,integer)', 'EXECUTE') AS run_read`,
    'WORKFLOW_WEB_EXECUTE_GRANT_FAILED');
}

async function grantWorkflowWorkerPermission(client, role, ownerRole, migrationRole) {
    assertRole(role);
    if (!/^pt_(?:local_worker_(?:ci_)?[a-f0-9]{12}|local_worker_charged_accept01|worker_[a-z0-9]+_[a-f0-9]{6})$/.test(role)) {
        throw new Error('无效工作流 Worker 角色');
    }
    assertWorkflowOwnerGrantIdentity(ownerRole, migrationRole);
    return grantWorkflowFunctionsAsOwner(client, role, ownerRole, migrationRole, [
        'public.workflow_run_attach_output(uuid,uuid,uuid)',
    ],
    `SELECT pg_catalog.has_function_privilege($1, 'public.workflow_run_attach_output(uuid,uuid,uuid)', 'EXECUTE') AS allowed`,
    'WORKFLOW_WORKER_EXECUTE_GRANT_FAILED');
}

const READINESS_FUNCTIONS = Object.freeze({
    web: Object.freeze(['public.workflow_worker_readiness_admit(text,uuid,integer,text,jsonb,jsonb)']),
    worker: Object.freeze([
        'public.workflow_worker_readiness_register(text,text,text,uuid,text,integer,text,jsonb,uuid,integer,integer,uuid,uuid,integer,text,text,text,text,jsonb,jsonb,jsonb,integer,integer)',
        'public.workflow_worker_readiness_mark_ready(uuid)',
        'public.workflow_worker_readiness_heartbeat(uuid)',
        'public.workflow_worker_readiness_begin_draining(uuid,timestamp with time zone)',
        'public.workflow_worker_readiness_stop(uuid,text)',
        'public.workflow_worker_readiness_fail(uuid,text)',
        'public.workflow_worker_readiness_claim_gate(uuid,uuid,text,uuid,integer,text,jsonb,jsonb)',
    ]),
    cleanup: Object.freeze(['public.workflow_worker_readiness_expire_stale(integer)']),
});
// Revocation is a controlled owner operation, not a routine Worker lifecycle privilege.
const ALL_READINESS_FUNCTIONS = Object.freeze([
    ...Object.values(READINESS_FUNCTIONS).flat(), 'public.workflow_worker_readiness_revoke(uuid,text)',
]);

// Explicit provisioning on a dedicated administrator connection; never called by runtime processes.
async function grantWorkflowReadinessPermissions(client, { webRole, workerRole, cleanupRole, ownerRole, migrationRole }) {
    const grants = [[webRole, READINESS_FUNCTIONS.web], [workerRole, READINESS_FUNCTIONS.worker]];
    if (cleanupRole !== undefined) grants.push([cleanupRole, READINESS_FUNCTIONS.cleanup]);
    const kinds = ['runtime', 'worker', 'cleanup'];
    for (const [index, [role]] of grants.entries()) {
        assertRole(role);
        const kind = kinds[index];
        if (role.startsWith('pt_runtime_webprobe_')
            || !new RegExp(`^pt_(?:local_${kind}_(?:ci_)?[a-f0-9]{12}|local_${kind}_charged_accept01|${kind}_[a-z0-9]+_[a-f0-9]{6})$`).test(role)) {
            throw new Error('WORKFLOW_READINESS_RUNTIME_ROLE_INVALID');
        }
    }
    if (typeof ownerRole !== 'string' || !/^pt_worker_readiness_owner_[a-f0-9]{16}$/.test(ownerRole)
        || typeof migrationRole !== 'string' || !/^pt_(?:local_migrate_(?:ci_)?[a-f0-9]{12}|local_migrate_[a-z0-9_]{1,24}|migrate_[a-z0-9]+_[a-f0-9]{6})$/.test(migrationRole)) {
        throw new Error('WORKFLOW_READINESS_GRANT_IDENTITY_INVALID');
    }

    return grantWorkflowReadinessAsOwner(client, { grants, ownerRole, migrationRole });
}

async function grantWorkflowReadinessAsOwner(client, { grants, ownerRole, migrationRole }) {
    await client.query('BEGIN');
    try {
        // Serialize the probe and temporary membership with migrateDatabase.
        await client.query('SELECT pg_catalog.pg_advisory_xact_lock(724196231)');
        const { rows: [probe] } = await client.query(`SELECT count(p.oid)::int AS installed,
            bool_and(pg_catalog.pg_get_userbyid(p.proowner) = $2::name AND p.prosecdef
                AND p.proconfig = ARRAY['search_path=pg_catalog']) AS valid
            FROM pg_catalog.unnest($1::text[]) AS expected(signature)
            LEFT JOIN pg_catalog.pg_proc p ON p.oid = pg_catalog.to_regprocedure(expected.signature)`, [ALL_READINESS_FUNCTIONS, ownerRole]);
        if (probe?.installed === 0) {
            await client.query('COMMIT');
            return false;
        }
        if (probe?.installed !== ALL_READINESS_FUNCTIONS.length) throw new Error('WORKFLOW_READINESS_FUNCTION_SET_INCOMPLETE');
        if (probe.valid !== true) throw new Error('WORKFLOW_READINESS_FUNCTION_OWNER_INVALID');

        const membershipSql = `SELECT NOT EXISTS (
            SELECT 1 FROM pg_catalog.pg_auth_members
            WHERE roleid = (SELECT oid FROM pg_catalog.pg_roles WHERE rolname = $1)
               OR member = (SELECT oid FROM pg_catalog.pg_roles WHERE rolname = $1)
        ) AS absent`;
        const ownerMembershipAbsent = async () => (await client.query(membershipSql, [ownerRole])).rows[0]?.absent === true;
        if (!await ownerMembershipAbsent()) throw new Error('WORKFLOW_READINESS_OWNER_MEMBERSHIP_INVALID');
        await client.query(`GRANT "${ownerRole}" TO "${migrationRole}" WITH INHERIT FALSE, SET TRUE`);
        await client.query(`SET LOCAL ROLE "${migrationRole}"`);
        await client.query(`SET LOCAL ROLE "${ownerRole}"`);
        if ((await client.query('SELECT current_user AS role')).rows[0]?.role !== ownerRole) {
            throw new Error('WORKFLOW_READINESS_OWNER_SWITCH_FAILED');
        }
        for (const [role, functions] of grants) {
            for (const signature of functions) await client.query(`GRANT EXECUTE ON FUNCTION ${signature} TO "${role}"`);
        }
        await client.query('RESET ROLE');
        await client.query(`REVOKE "${ownerRole}" FROM "${migrationRole}"`);
        if (!await ownerMembershipAbsent()) throw new Error('WORKFLOW_READINESS_OWNER_MEMBERSHIP_REMAINS');

        // Verify effective rights, including inherited rights and grant options, not just emitted GRANTs.
        for (const [role, functions] of [...grants, [migrationRole, []]]) {
            const { rows: [acl] } = await client.query(`SELECT bool_and(
                pg_catalog.has_function_privilege($1::name, expected.signature, 'EXECUTE')
                    = (expected.signature = ANY($3::text[]))
                AND NOT pg_catalog.has_function_privilege($1::name, expected.signature, 'EXECUTE WITH GRANT OPTION')
            ) AS functions_ok,
                NOT pg_catalog.has_table_privilege($1::name, 'public.workflow_worker_readiness',
                    'SELECT,INSERT,UPDATE,DELETE,TRUNCATE,REFERENCES,TRIGGER')
                AND NOT pg_catalog.has_any_column_privilege($1::name, 'public.workflow_worker_readiness',
                    'SELECT,INSERT,UPDATE,REFERENCES') AS table_ok
            FROM pg_catalog.unnest($2::text[]) AS expected(signature)`, [role, ALL_READINESS_FUNCTIONS, functions]);
            if (acl?.functions_ok !== true || acl.table_ok !== true) throw new Error('WORKFLOW_READINESS_EXECUTE_GRANT_FAILED');
        }
        await client.query('COMMIT');
        return true;
    } catch (error) {
        // SET LOCAL and the temporary membership are both scoped to this transaction.
        try { await client.query('ROLLBACK'); } catch (cleanupError) {
            throw new AggregateError([error, cleanupError], 'WORKFLOW_READINESS_PERMISSION_GRANT_FAILED');
        }
        throw error;
    }
}

async function grantWorkerRuntimePermissions(client, role) {
    assertRole(role);
    await client.query(`GRANT SELECT ON generation_tasks TO "${role}"`);
    await client.query(`GRANT UPDATE(status,attempts,available_at,lease_token,lease_expires_at,worker_id,last_error,updated_at,completed_at,result) ON generation_tasks TO "${role}"`);
    await client.query(`GRANT SELECT,INSERT ON provider_calls TO "${role}"`);
    // 试跑派发日志只允许 Worker 追加：一行代表一次已经发出的请求。
    // 不给 SELECT/UPDATE/DELETE —— Worker 不需要读回，也不能改写或抹掉已有计数。
    await client.query(`GRANT INSERT ON trial_dispatch_log TO "${role}"`);
    await client.query(`GRANT UPDATE(status,provider_job_id,worker_id,lease_token,lease_expires_at,available_at,last_error_code,recovery_attempts,updated_at) ON provider_calls TO "${role}"`);
    await client.query(`GRANT SELECT,UPDATE ON email_outbox TO "${role}"`);
    await client.query(`GRANT SELECT ON logical_models TO "${role}"`);
    // expires_at：归档出图结果时写保留期；任务终态释放参考图时改写为「用后即删」。
    // 只加这一列，不扩大到其它生命周期列。
    await client.query(`GRANT INSERT(owner_id,media_type,mime_type,size_bytes,metadata,status,expires_at) ON assets TO "${role}"`);
    await client.query(`GRANT SELECT(id,owner_id,status) ON assets TO "${role}"`);
    await client.query(`GRANT UPDATE(status,storage_key,thumbnail_storage_key,checksum_sha256,updated_at,deleted_at,expires_at) ON assets TO "${role}"`);
    // 读取 I2V/V2V 输入素材所必需的列：Worker 需要 storage_key 才能取对象，
    // 需要 media_type/mime_type 才能确认引用角色与实际媒体一致。仍不授予 metadata / checksum。
    await client.query(`GRANT SELECT(media_type,mime_type,size_bytes,storage_key,deleted_at,expires_at) ON assets TO "${role}"`);
    // 输入引用：Worker 按 task_id + input_role 读取，并在任务终态释放。
    // 不授予 DELETE：引用行保留为审计与恢复依据，释放只写时间与原因。
    // contract_version 必须可读：`loadTaskInputAsset` 会把它带回给适配器，
    // 少这一列会让 Worker 第一次读输入素材就直接 42501（替身测试抓不到列级权限）。
    await client.query(`GRANT SELECT(task_id,owner_id,asset_id,input_role,contract_version,released_at) ON task_input_assets TO "${role}"`);
    await client.query(`GRANT UPDATE(released_at,release_reason) ON task_input_assets TO "${role}"`);
    await client.query(`GRANT SELECT (id,slug,display_name,adapter_type,base_url,credential_ref,credential_version,enabled,health_state,config_version,created_at,updated_at,disabled_at) ON provider_instances TO "${role}"`);
    await client.query(`GRANT SELECT (id,provider_instance_id,upstream_model_name,media_type,operation_profile,capabilities,parameter_mapping,request_mapping_version,response_mapping_version,validation_state,enabled,created_at,updated_at,disabled_at) ON provider_models TO "${role}"`);
    await client.query(`GRANT SELECT (id,logical_model_pk,provider_model_id,priority,is_primary,enabled,binding_version,created_by,updated_by,created_at,updated_at,disabled_at) ON model_provider_bindings TO "${role}"`);
}

/**
 * 收费提交专用授权：只在显式开启收费入口的部署里追加，默认运行授权不涉及账务。
 * - 任务行仍由 Web 自己插入，因此补齐可信路由快照四列的 INSERT（由表属主或管理员授予）；
 * - 价格时间轴与「报价 + 冻结」只能经 owner 所有的 SECURITY DEFINER 函数间接完成，
 *   而函数执行权只有属主能授予，所以调用方必须能切换到该 owner（本机注册/验收的管理员身份）。
 *   运行身份始终拿不到 pricing_versions / pricing_quotes / 账本的直接读写权限。
 */
/**
 * 路由快照四列：Web 提交（免费路径 / 收费路径）与本地启动器的 mock/受控模式都要写它们。
 * 三处各写一份 SQL 必然漂移，而漂移的表象是「本地能提交、线上 42501」——
 * 所以列集只在这里定义一次，谁要写快照就引用它。
 */
const ROUTE_SNAPSHOT_COLUMNS = 'logical_model_pk,route_snapshot,route_snapshot_version,route_snapshot_hash';

async function grantChargedSubmissionPermissions(client, role, ownerRole) {
    assertRole(role);
    if (typeof ownerRole !== 'string' || !/^pt_ledger_owner_[a-f0-9]{16}$/.test(ownerRole)) throw new Error('无效账本 owner 角色');
    await client.query('BEGIN');
    try {
        await client.query(`GRANT INSERT(${ROUTE_SNAPSHOT_COLUMNS}) ON public.generation_tasks TO "${role}"`);
        await client.query(`SET LOCAL ROLE "${ownerRole}"`);
        const switched = (await client.query('SELECT current_user AS role')).rows[0]?.role;
        if (switched !== ownerRole) throw new Error('LEDGER_OWNER_SWITCH_FAILED');
        await client.query(`REVOKE EXECUTE ON FUNCTION public.credit_charge_task(uuid, uuid, uuid, jsonb, text, numeric, numeric, numeric) FROM "${role}"`);
        await client.query(`GRANT EXECUTE ON FUNCTION public.pricing_versions_for_submission(uuid) TO "${role}"`);
        await client.query(`GRANT EXECUTE ON FUNCTION public.credit_charge_task_verified(uuid, uuid, uuid, jsonb, text, numeric, numeric, numeric) TO "${role}"`);
        await client.query('COMMIT');
    } catch (error) {
        await client.query('ROLLBACK').catch(() => {});
        throw error;
    }
}

// Explicit provisioning only, after the host has verified the charged-read scope.
async function grantImagePriceHeadReadPermission(client, role) {
    assertRole(role);
    if (!/^pt_(?:local_runtime_(?:ci_)?[a-f0-9]{12}|local_runtime_charged_accept01|runtime_[a-z0-9]+_[a-f0-9]{6})$/.test(role)) {
        throw new Error('无效图片定价读取 Web 角色');
    }
    await client.query(`GRANT EXECUTE ON FUNCTION public.image_price_head_read(uuid,text,integer,text) TO "${role}"`);
}

// 兼容既有 Web 初始化调用，但拒绝重新引入同一身份合并 Web/Worker 权限。
async function grantRuntimePermissions(client, role, { worker = false } = {}) {
    if (worker) throw new Error('Web and Worker permissions require distinct database roles');
    return grantWebRuntimePermissions(client, role);
}

/**
 * 资产清理进程专用角色。它只做一件事：把已软删除资产的对象删掉。
 * - 只读定位所需的列，读不到 metadata、checksum、内容本身；
 * - 只写清理进度三列，不能改 status/storage_key，因此无法伪装成归档或删除他人资产；
 * - 没有 INSERT/DELETE 表级权限，也读不到用户、任务、目录等其他表。
 */
async function grantCleanupRuntimePermissions(client, role, { adminClient = client, ownerRole, migrationRole } = {}) {
    assertRole(role);
    // 可读：定位对象所需的键与生命周期时间；created_at 用于判定「这行等了多久」。
    // 可写：只有清理进度列。刻意不含 status/storage_key/mime_type/size_bytes/owner_id ——
    // 验收脚本对这几列有 42501 负例，扩大权限会直接破坏资产归属与状态机的边界。
    // 唯一的例外是「到期软删」，它被封进 expire_ready_assets() 函数，cleanup 只拿执行权。
    await client.query(`GRANT SELECT (id,owner_id,status,storage_key,thumbnail_storage_key,deleted_at,purged_at,purge_attempts,created_at,abandoned_at,expires_at) ON assets TO "${role}"`);
    await client.query(`GRANT UPDATE(purged_at,purge_attempts,last_purge_error,updated_at,abandoned_at) ON assets TO "${role}"`);
    // 认领查询要排除「仍有活跃任务引用」的素材。只给这两列：cleanup 能判断「能不能删」，
    // 但读不到任务内容、也读不到引用的其它字段（更没有任何写权限）。
    await client.query(`GRANT SELECT(asset_id,released_at) ON task_input_assets TO "${role}"`);
    // 过期软删的唯一入口：函数内自带「未到期不选、有活跃引用不选」，cleanup 只拿执行权。
    // 迁移 0045 之前这条函数不存在，这里按存在性授予，避免「先授权后迁移」的启动顺序把它打挂。
    const expireFunction = await client.query(
        `SELECT pg_catalog.to_regprocedure('public.expire_ready_assets(integer)') IS NOT NULL AS present`,
    );
    if (expireFunction?.rows?.[0]?.present === true) {
        if (typeof ownerRole !== 'string' || !/^pt_admin_models_owner_[a-f0-9]{16}$/.test(ownerRole)
            || typeof migrationRole !== 'string' || !/^pt_(?:local_migrate_(?:ci_)?[a-f0-9]{12}|local_migrate_[a-z0-9_]{1,24}|migrate_[a-z0-9]+_[a-f0-9]{6})$/.test(migrationRole)) {
            throw new Error('无效资产到期函数授权身份');
        }
        // 该 SECURITY DEFINER 函数由受限 owner 持有；只有函数属主能授 EXECUTE。
        // 临时把 owner 的 SET 能力交给迁移身份，再由独立管理员连接完成授权并立即撤回。
        await adminClient.query(`GRANT "${ownerRole}" TO "${migrationRole}" WITH INHERIT FALSE, SET TRUE`);
        try {
            await adminClient.query(`SET ROLE "${migrationRole}"`);
            await adminClient.query(`SET ROLE "${ownerRole}"`);
            await adminClient.query(`GRANT EXECUTE ON FUNCTION public.expire_ready_assets(integer) TO "${role}"`);
            await adminClient.query('RESET ROLE');
        } finally {
            await adminClient.query('RESET ROLE').catch(() => {});
            await adminClient.query(`REVOKE "${ownerRole}" FROM "${migrationRole}"`);
        }
        const granted = await adminClient.query(
            `SELECT pg_catalog.has_function_privilege($1, 'public.expire_ready_assets(integer)', 'EXECUTE') AS allowed`, [role],
        );
        if (granted.rows[0]?.allowed !== true) throw new Error('ASSET_EXPIRY_EXECUTE_GRANT_FAILED');
    }
}

module.exports = {
    ROUTE_SNAPSHOT_COLUMNS,
    grantImagePriceHeadReadPermission,
    grantAdminModelsProjectionPermission, grantAdminProvidersProjectionPermission, grantAdminPricingProjectionPermission, grantAdminAuditProjectionPermission, grantAdminTaskActionsPermission, grantAdminProviderCallsProjectionPermission, grantAdminModelTogglePermission, grantChargedSubmissionPermissions,
    grantRuntimePermissions, grantWebRuntimePermissions, grantWorkerRuntimePermissions, grantCleanupRuntimePermissions,
    grantWorkflowRuntimePermissions, grantWorkflowWorkerPermission, grantWorkflowReadinessPermissions,
};
