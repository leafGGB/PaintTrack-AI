DO $guard$
DECLARE
    owner_name text := 'pt_admin_providers_owner_' || pg_catalog.substr(pg_catalog.md5(pg_catalog.current_database()), 1, 16);
BEGIN
    IF NOT EXISTS (SELECT 1 FROM pg_catalog.pg_roles WHERE rolname = owner_name AND NOT rolcanlogin
        AND NOT rolinherit AND NOT rolsuper AND NOT rolcreatedb AND NOT rolcreaterole
        AND NOT rolreplication AND NOT rolbypassrls)
        OR NOT pg_catalog.pg_has_role(CURRENT_USER, owner_name, 'SET') THEN
        RAISE EXCEPTION USING ERRCODE='42501', MESSAGE='ADMIN_PROVIDERS_OWNER_NOT_PREPARED';
    END IF;
END
$guard$;
--> statement-breakpoint
CREATE FUNCTION public.admin_provider_instances_read(p_enabled boolean, p_after_slug text, p_limit integer)
RETURNS TABLE(provider_instance_id uuid, slug text, display_name text, enabled boolean, config_version integer)
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = pg_catalog, pg_temp AS $fn$
BEGIN
    IF p_limit IS NULL OR p_limit NOT BETWEEN 1 AND 50
        OR (p_after_slug IS NOT NULL AND (pg_catalog.length(p_after_slug) NOT BETWEEN 2 AND 63
            OR p_after_slug COLLATE "C" !~ '^[a-z0-9][a-z0-9-]{1,62}$')) THEN
        RAISE EXCEPTION USING ERRCODE='22023', MESSAGE='ADMIN_PROVIDERS_INVALID_PAGE';
    END IF;
    RETURN QUERY
        SELECT instance.id, instance.slug, instance.display_name, instance.enabled, instance.config_version
        FROM public.provider_instances AS instance
        WHERE (p_enabled IS NULL OR instance.enabled = p_enabled)
          AND (p_after_slug IS NULL OR instance.slug COLLATE "C" > p_after_slug COLLATE "C")
        ORDER BY instance.slug COLLATE "C"
        LIMIT (p_limit + 1);
END
$fn$;
--> statement-breakpoint
REVOKE ALL ON FUNCTION public.admin_provider_instances_read(boolean, text, integer) FROM PUBLIC;
--> statement-breakpoint
DO $ownership$
DECLARE
    owner_name text := 'pt_admin_providers_owner_' || pg_catalog.substr(pg_catalog.md5(pg_catalog.current_database()), 1, 16);
BEGIN
    EXECUTE pg_catalog.format('GRANT USAGE ON SCHEMA public TO %I', owner_name);
    EXECUTE pg_catalog.format('GRANT SELECT(id,slug,display_name,enabled,config_version) ON public.provider_instances TO %I', owner_name);
    EXECUTE pg_catalog.format('GRANT CREATE ON SCHEMA public TO %I', owner_name);
    EXECUTE pg_catalog.format('ALTER FUNCTION public.admin_provider_instances_read(boolean, text, integer) OWNER TO %I', owner_name);
    EXECUTE pg_catalog.format('REVOKE CREATE ON SCHEMA public FROM %I', owner_name);
    IF pg_catalog.has_schema_privilege(owner_name, 'public', 'CREATE') THEN
        RAISE EXCEPTION USING ERRCODE='42501', MESSAGE='ADMIN_PROVIDERS_OWNER_SCHEMA_CREATE_FORBIDDEN';
    END IF;
END
$ownership$;
