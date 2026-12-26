-- 资产到期与保留期：新增 expires_at 列 + 到期软删的受控入口。
--
-- 为什么需要这条迁移（2026-12-04 实测的既有缺陷，不只是新功能）：
--   releaseInputAssets() 早已实现并有单测，但**生产代码零调用点**，于是
--   task_input_assets.released_at 永远是 NULL；而 assetPurge 的认领条件里有一条
--   「仍有未释放引用就跳过」。两者相乘的后果是：**任何被当过参考图的资产，即使用户
--   主动删除，对象也永远不会被清理**。本迁移之后由 taskQueue 的终态 CTE 补齐释放。
--
-- 为什么过期软删要放进 SECURITY DEFINER 函数，而不是给 cleanup 角色加 UPDATE(status)：
--   grantCleanupRuntimePermissions 的注释与 tests/fixtures/asset-purge-postgres.cjs 有
--   明确负例（`UPDATE assets SET status='ready'` 必须 42501），「清理只删二进制、
--   不改状态机」是被测过的边界。给 cleanup 补 status 写权限会直接推翻这些断言。
--   因此把「选到期行 + 软删」封进一个窄函数，cleanup 只拿 EXECUTE。
--
-- 属主复用 pt_admin_models_owner_*（与 0040/0041 同一个 owner）：
--   新造角色族要连带改 local-registration.js、验收脚本与清理脚本的角色正则，收益不抵风险。
--   该 owner 原先对 assets 无权限，这里只补函数真正用到的列，并显式收回 schema CREATE。

ALTER TABLE "assets" ADD COLUMN "expires_at" timestamp with time zone;
--> statement-breakpoint
CREATE INDEX "assets_expiry_pending_idx" ON "assets" USING btree ("expires_at") WHERE "assets"."status" = 'ready' AND "assets"."expires_at" IS NOT NULL;
--> statement-breakpoint
DO $guard$
DECLARE owner_name text := 'pt_admin_models_owner_' || pg_catalog.substr(pg_catalog.md5(pg_catalog.current_database()), 1, 16);
BEGIN
    IF NOT EXISTS (SELECT 1 FROM pg_catalog.pg_roles WHERE rolname = owner_name AND NOT rolcanlogin
        AND NOT rolinherit AND NOT rolsuper AND NOT rolcreatedb AND NOT rolcreaterole
        AND NOT rolreplication AND NOT rolbypassrls)
        OR NOT pg_catalog.pg_has_role(CURRENT_USER, owner_name, 'SET') THEN
        RAISE EXCEPTION USING ERRCODE = '42501', MESSAGE = 'ASSET_EXPIRY_OWNER_NOT_PREPARED';
    END IF;
END
$guard$;
--> statement-breakpoint
CREATE FUNCTION public.expire_ready_assets(p_limit integer)
RETURNS TABLE(asset_id uuid, owner_id uuid)
LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, pg_temp AS $fn$
BEGIN
    -- 批量上限在函数边界再校验一次：调用方已校验，但函数是唯一对外执行入口。
    IF p_limit IS NULL OR p_limit < 1 OR p_limit > 500 THEN
        RAISE EXCEPTION USING ERRCODE = '22023', MESSAGE = 'ASSET_EXPIRE_LIMIT_INVALID';
    END IF;
    RETURN QUERY
    WITH candidate AS MATERIALIZED (
        SELECT a.id
          FROM public.assets AS a
         WHERE a.status = 'ready'
           AND a.expires_at IS NOT NULL
           AND a.expires_at <= pg_catalog.now()
           -- 纵深防御：0043 的触发器也会拒绝「有活跃引用时软删」，这里先排除一次，
           -- 免得一条竞态行让整批 RAISE 掉，把可继续的清理整批打断。
           AND NOT EXISTS (
                SELECT 1 FROM public.task_input_assets AS r
                 WHERE r.asset_id = a.id AND r.released_at IS NULL
           )
         ORDER BY a.expires_at ASC, a.id ASC
         LIMIT p_limit
         FOR UPDATE SKIP LOCKED
    ), expired AS (
        UPDATE public.assets AS a
           SET status = 'deleted',
               deleted_at = pg_catalog.now(),
               updated_at = pg_catalog.now()
          FROM candidate AS c
         WHERE a.id = c.id AND a.status = 'ready'
        RETURNING a.id, a.owner_id
    )
    SELECT expired.id, expired.owner_id FROM expired;
END
$fn$;
--> statement-breakpoint
REVOKE ALL ON FUNCTION public.expire_ready_assets(integer) FROM PUBLIC;
--> statement-breakpoint
DO $ownership$
DECLARE owner_name text := 'pt_admin_models_owner_' || pg_catalog.substr(pg_catalog.md5(pg_catalog.current_database()), 1, 16);
BEGIN
    EXECUTE pg_catalog.format('GRANT USAGE ON SCHEMA public TO %I', owner_name);
    -- 只补函数真正用到的列：选行要 status/expires_at/id，软删要 status/deleted_at/updated_at。
    EXECUTE pg_catalog.format('GRANT SELECT(id,owner_id,status,expires_at,deleted_at) ON public.assets TO %I', owner_name);
    EXECUTE pg_catalog.format('GRANT UPDATE(status,deleted_at,updated_at) ON public.assets TO %I', owner_name);
    -- 活跃引用子查询只用这两列；不要顺手加列，否则函数在运行时就 42501。
    EXECUTE pg_catalog.format('GRANT SELECT(asset_id,released_at) ON public.task_input_assets TO %I', owner_name);
    EXECUTE pg_catalog.format('GRANT CREATE ON SCHEMA public TO %I', owner_name);
    EXECUTE pg_catalog.format('ALTER FUNCTION public.expire_ready_assets(integer) OWNER TO %I', owner_name);
    EXECUTE pg_catalog.format('REVOKE CREATE ON SCHEMA public FROM %I', owner_name);
    IF pg_catalog.has_schema_privilege(owner_name, 'public', 'CREATE') THEN
        RAISE EXCEPTION USING ERRCODE = '42501', MESSAGE = 'ASSET_EXPIRY_OWNER_SCHEMA_CREATE_FORBIDDEN';
    END IF;
END
$ownership$;
