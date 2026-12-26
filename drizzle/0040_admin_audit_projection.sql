-- 后台「风险与审计」只读投影。
--
-- 权限前提（已实测，不是猜的）：runtime 角色对 provider_config_audit_events
-- 的 SELECT / INSERT 都是 false（grantWebRuntimePermissions 里只有一句 REVOKE INSERT，
-- 从来没有 GRANT SELECT），所以本页**不能**像 /admin/tasks、/admin/billing 那样直接查。
--
-- 属主选择：该表属主是迁移角色，而 pt_admin_models_owner_* 只持有 INSERT(...) 与
-- SELECT(id)。因此**不能**把投影函数挂在它名下就完事——必须在本迁移里补列级 SELECT，
-- 否则函数体一读别的列就 42501。这里复用 admin_models owner 而不是新造一个 owner 角色族：
-- 审计行本来就是由该 owner 的 admin_model_toggle 写入的，读写同一子系统；
-- 新造角色族会连带改动 launcher/验收/清理脚本的角色正则，收益不抵风险。
--
-- 字段最小化：change_summary 是 jsonb，值里可能有配置片段，这里只给**顶层键名**
-- （最多 32 个，按字典序），值一律不出库；actor 邮箱在 SQL 内掩码，明文不离开数据库。
DO $guard$
DECLARE owner_name text := 'pt_admin_models_owner_' || pg_catalog.substr(pg_catalog.md5(pg_catalog.current_database()), 1, 16);
BEGIN
    IF NOT EXISTS (SELECT 1 FROM pg_catalog.pg_roles WHERE rolname = owner_name AND NOT rolcanlogin
        AND NOT rolinherit AND NOT rolsuper AND NOT rolcreatedb AND NOT rolcreaterole
        AND NOT rolreplication AND NOT rolbypassrls)
        OR NOT pg_catalog.pg_has_role(CURRENT_USER, owner_name, 'SET') THEN
        RAISE EXCEPTION USING ERRCODE = '42501', MESSAGE = 'ADMIN_AUDIT_OWNER_NOT_PREPARED';
    END IF;
END
$guard$;
--> statement-breakpoint
CREATE FUNCTION public.admin_audit_events_read(
    p_action text,
    p_resource_type text,
    p_outcome text,
    p_cursor_created timestamptz,
    p_cursor_id uuid,
    p_limit integer)
RETURNS TABLE(
    id uuid,
    actor_user_id uuid,
    actor_email_masked text,
    resource_type text,
    resource_id uuid,
    action text,
    config_version_before integer,
    config_version_after integer,
    outcome text,
    reason_code text,
    request_id text,
    change_summary_keys text[],
    created_at timestamptz,
    cursor_time text)
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = pg_catalog, pg_temp AS $fn$
BEGIN
    -- 参数在函数边界再校验一次：调用方（读取层）已校验，但函数是唯一对外的执行入口。
    IF p_limit IS NULL OR p_limit < 1 OR p_limit > 51 THEN
        RAISE EXCEPTION USING ERRCODE = '22023', MESSAGE = 'ADMIN_AUDIT_INVALID_LIMIT';
    END IF;
    IF p_action IS NOT NULL AND p_action NOT IN ('create', 'update', 'enable', 'disable', 'credential_rotate', 'validate', 'bind', 'make_primary', 'delete_rejected') THEN
        RAISE EXCEPTION USING ERRCODE = '22023', MESSAGE = 'ADMIN_AUDIT_INVALID_ACTION';
    END IF;
    IF p_resource_type IS NOT NULL AND p_resource_type NOT IN ('provider_instance', 'provider_model', 'logical_model', 'binding') THEN
        RAISE EXCEPTION USING ERRCODE = '22023', MESSAGE = 'ADMIN_AUDIT_INVALID_RESOURCE_TYPE';
    END IF;
    IF p_outcome IS NOT NULL AND p_outcome NOT IN ('succeeded', 'rejected') THEN
        RAISE EXCEPTION USING ERRCODE = '22023', MESSAGE = 'ADMIN_AUDIT_INVALID_OUTCOME';
    END IF;
    IF (p_cursor_created IS NULL) <> (p_cursor_id IS NULL) THEN
        RAISE EXCEPTION USING ERRCODE = '22023', MESSAGE = 'ADMIN_AUDIT_INVALID_CURSOR';
    END IF;

    RETURN QUERY
    SELECT e.id,
        e.actor_user_id,
        CASE WHEN u.email IS NULL THEN NULL
            ELSE pg_catalog.left(pg_catalog.split_part(u.email, '@', 1), 2) || '***@' || pg_catalog.split_part(u.email, '@', 2)
        END AS actor_email_masked,
        e.resource_type,
        e.resource_id,
        e.action,
        e.config_version_before,
        e.config_version_after,
        e.outcome,
        e.reason_code,
        e.request_id,
        COALESCE((SELECT pg_catalog.array_agg(k ORDER BY k)
                    FROM (SELECT pg_catalog.jsonb_object_keys(e.change_summary) AS k LIMIT 32) AS keys), ARRAY[]::text[]) AS change_summary_keys,
        e.created_at,
        pg_catalog.to_char(e.created_at AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.US"Z"') AS cursor_time
    FROM public.provider_config_audit_events AS e
    LEFT JOIN public.users AS u ON u.id = e.actor_user_id
    WHERE (p_action IS NULL OR e.action = p_action)
      AND (p_resource_type IS NULL OR e.resource_type = p_resource_type)
      AND (p_outcome IS NULL OR e.outcome = p_outcome)
      AND (p_cursor_created IS NULL OR (e.created_at, e.id) < (p_cursor_created, p_cursor_id))
    ORDER BY e.created_at DESC, e.id DESC
    LIMIT p_limit;
END
$fn$;
--> statement-breakpoint
REVOKE ALL ON FUNCTION public.admin_audit_events_read(text, text, text, timestamptz, uuid, integer) FROM PUBLIC;
--> statement-breakpoint
DO $ownership$
DECLARE owner_name text := 'pt_admin_models_owner_' || pg_catalog.substr(pg_catalog.md5(pg_catalog.current_database()), 1, 16);
BEGIN
    EXECUTE pg_catalog.format('GRANT USAGE ON SCHEMA public TO %I', owner_name);
    -- 只补读权：该 owner 本来就以 INSERT 身份写这些列，读回来不扩大写面。
    EXECUTE pg_catalog.format('GRANT SELECT(id,actor_user_id,resource_type,resource_id,action,config_version_before,config_version_after,change_summary,request_id,outcome,reason_code,created_at) ON public.provider_config_audit_events TO %I', owner_name);
    -- 掩码在 SQL 内完成，email 明文不进进程；只要 id 与 email 两列。
    EXECUTE pg_catalog.format('GRANT SELECT(id,email) ON public.users TO %I', owner_name);
    EXECUTE pg_catalog.format('GRANT CREATE ON SCHEMA public TO %I', owner_name);
    EXECUTE pg_catalog.format('ALTER FUNCTION public.admin_audit_events_read(text, text, text, timestamptz, uuid, integer) OWNER TO %I', owner_name);
    EXECUTE pg_catalog.format('REVOKE CREATE ON SCHEMA public FROM %I', owner_name);
    IF pg_catalog.has_schema_privilege(owner_name, 'public', 'CREATE') THEN
        RAISE EXCEPTION USING ERRCODE = '42501', MESSAGE = 'ADMIN_AUDIT_OWNER_SCHEMA_CREATE_FORBIDDEN';
    END IF;
END
$ownership$;
