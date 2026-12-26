-- 后台「任务运营 · 上游调用明细」只读投影。
--
-- 权限前提（已实测，不是猜的）：runtime 角色对 provider_calls 的 SELECT 为 false
-- （grantWebRuntimePermissions 只给 Worker 授过读权），所以 /admin/tasks 的列表
-- **刻意不 join 该表**，明细必须走这条 SECURITY DEFINER 函数。
--
-- 为什么按 task_id 强制入参：明细天然是"某个任务的上游调用流水"，不提供全表遍历能力。
-- 若允许无 task_id 查询，等于把全站上游调用（含 provider_job_id）开成可枚举的列表，
-- 既超出"任务运营"的用途，也让分页与游标失去意义。函数里对 NULL 直接报错，不靠调用方自觉。
--
-- 属主选择：复用 pt_admin_models_owner_*（与 0040 同一个 owner），不新造角色族——
-- 新角色族要连带改 local-registration.js、两个验收脚本与清理脚本的角色正则，收益不抵风险。
-- 该 owner 原先没有 provider_calls 的任何权限，这里只补列级 SELECT，不扩大写面。
--
-- 字段最小化（安全取舍）：idempotency_key 是去重凭据、lease_token 是租约能力凭证、
-- worker_id 是宿主机身份，三者一律不出库；provider_instance_id / provider_model_id /
-- binding_id 与 route_snapshot_hash 也不返回，配置身份用"版本号 + 适配器类型"表达即可。
DO $guard$
DECLARE owner_name text := 'pt_admin_models_owner_' || pg_catalog.substr(pg_catalog.md5(pg_catalog.current_database()), 1, 16);
BEGIN
    IF NOT EXISTS (SELECT 1 FROM pg_catalog.pg_roles WHERE rolname = owner_name AND NOT rolcanlogin
        AND NOT rolinherit AND NOT rolsuper AND NOT rolcreatedb AND NOT rolcreaterole
        AND NOT rolreplication AND NOT rolbypassrls)
        OR NOT pg_catalog.pg_has_role(CURRENT_USER, owner_name, 'SET') THEN
        RAISE EXCEPTION USING ERRCODE = '42501', MESSAGE = 'ADMIN_PROVIDER_CALLS_OWNER_NOT_PREPARED';
    END IF;
END
$guard$;
--> statement-breakpoint
CREATE FUNCTION public.admin_provider_calls_read(
    p_task_id uuid,
    p_limit integer)
RETURNS TABLE(
    id uuid,
    task_id uuid,
    attempt_no integer,
    provider_name text,
    provider_job_id text,
    status text,
    recovery_attempts integer,
    last_error_code text,
    adapter_type text,
    adapter_version text,
    upstream_model_name text,
    operation_profile text,
    logical_model_id text,
    binding_version integer,
    credential_ref_version integer,
    provider_config_version integer,
    lease_expires_at timestamptz,
    available_at timestamptz,
    created_at timestamptz,
    updated_at timestamptz)
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = pg_catalog, pg_temp AS $fn$
BEGIN
    -- 参数在函数边界再校验一次：读取层已校验，但函数是唯一对外的执行入口。
    IF p_task_id IS NULL THEN
        RAISE EXCEPTION USING ERRCODE = '22023', MESSAGE = 'ADMIN_PROVIDER_CALLS_TASK_REQUIRED';
    END IF;
    IF p_limit IS NULL OR p_limit < 1 OR p_limit > 51 THEN
        RAISE EXCEPTION USING ERRCODE = '22023', MESSAGE = 'ADMIN_PROVIDER_CALLS_INVALID_LIMIT';
    END IF;

    RETURN QUERY
    SELECT c.id,
        c.task_id,
        c.attempt_no,
        c.provider_name,
        c.provider_job_id,
        c.status,
        c.recovery_attempts,
        c.last_error_code,
        c.adapter_type,
        c.adapter_version,
        c.upstream_model_name,
        c.operation_profile,
        c.logical_model_id,
        c.binding_version,
        c.credential_ref_version,
        c.provider_config_version,
        c.lease_expires_at,
        c.available_at,
        c.created_at,
        c.updated_at
    FROM public.provider_calls AS c
    WHERE c.task_id = p_task_id
    -- 按尝试序号升序：明细的用途是复述"这个任务试过哪几次"，时间倒序反而要读者自己倒着读。
    ORDER BY c.attempt_no ASC, c.id ASC
    LIMIT p_limit;
END
$fn$;
--> statement-breakpoint
REVOKE ALL ON FUNCTION public.admin_provider_calls_read(uuid, integer) FROM PUBLIC;
--> statement-breakpoint
DO $ownership$
DECLARE owner_name text := 'pt_admin_models_owner_' || pg_catalog.substr(pg_catalog.md5(pg_catalog.current_database()), 1, 16);
BEGIN
    EXECUTE pg_catalog.format('GRANT USAGE ON SCHEMA public TO %I', owner_name);
    -- 只补读权，且只补函数真正 SELECT 的列（不含 idempotency_key / worker_id / lease_token）。
    EXECUTE pg_catalog.format('GRANT SELECT(id,task_id,attempt_no,provider_name,provider_job_id,status,recovery_attempts,last_error_code,adapter_type,adapter_version,upstream_model_name,operation_profile,logical_model_id,binding_version,credential_ref_version,provider_config_version,lease_expires_at,available_at,created_at,updated_at) ON public.provider_calls TO %I', owner_name);
    EXECUTE pg_catalog.format('GRANT CREATE ON SCHEMA public TO %I', owner_name);
    EXECUTE pg_catalog.format('ALTER FUNCTION public.admin_provider_calls_read(uuid, integer) OWNER TO %I', owner_name);
    EXECUTE pg_catalog.format('REVOKE CREATE ON SCHEMA public FROM %I', owner_name);
    IF pg_catalog.has_schema_privilege(owner_name, 'public', 'CREATE') THEN
        RAISE EXCEPTION USING ERRCODE = '42501', MESSAGE = 'ADMIN_PROVIDER_CALLS_OWNER_SCHEMA_CREATE_FORBIDDEN';
    END IF;
END
$ownership$;
