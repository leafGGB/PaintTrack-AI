-- Toggle preview projection. The web role receives EXECUTE on one fixed function and
-- never SELECT on provider_instances / provider_models / model_provider_bindings.
-- Route availability here must stay identical to the check inside admin_model_toggle,
-- otherwise the two-step UI could offer an enable the command layer then rejects.
DO $guard$
DECLARE owner_name text := 'pt_admin_models_owner_' || pg_catalog.substr(pg_catalog.md5(pg_catalog.current_database()), 1, 16);
BEGIN
    IF NOT EXISTS (SELECT 1 FROM pg_catalog.pg_roles WHERE rolname = owner_name AND NOT rolcanlogin
        AND NOT rolinherit AND NOT rolsuper AND NOT rolcreatedb AND NOT rolcreaterole
        AND NOT rolreplication AND NOT rolbypassrls)
        OR NOT pg_catalog.pg_has_role(CURRENT_USER, owner_name, 'SET') THEN
        RAISE EXCEPTION USING ERRCODE='42501', MESSAGE='ADMIN_MODELS_OWNER_NOT_PREPARED';
    END IF;
END
$guard$;
--> statement-breakpoint
CREATE FUNCTION public.admin_model_primary_route_available(p_model_id uuid, p_media_type text)
RETURNS boolean LANGUAGE sql STABLE SECURITY DEFINER SET search_path = pg_catalog, pg_temp AS $fn$
    SELECT EXISTS (
        SELECT 1 FROM public.model_provider_bindings b
        JOIN public.provider_models pm ON pm.id = b.provider_model_id
        JOIN public.provider_instances pi ON pi.id = pm.provider_instance_id
        WHERE b.logical_model_pk = p_model_id AND b.enabled AND b.is_primary
          AND pm.enabled AND pm.validation_state = 'verified'
          AND pm.media_type = p_media_type AND pi.enabled
    )
$fn$;
--> statement-breakpoint
REVOKE ALL ON FUNCTION public.admin_model_primary_route_available(uuid, text) FROM PUBLIC;
--> statement-breakpoint
CREATE FUNCTION public.admin_model_toggle_preview(p_model_id uuid)
RETURNS jsonb LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = pg_catalog, pg_temp AS $fn$
DECLARE
    v_logical_model_id text;
    v_display_name text;
    v_media_type text;
    v_enabled boolean;
    v_catalog_version integer;
BEGIN
    IF p_model_id IS NULL THEN
        RAISE EXCEPTION USING ERRCODE='22023', MESSAGE='ADMIN_MODEL_TOGGLE_INVALID';
    END IF;
    SELECT logical_model_id, display_name, media_type, enabled, catalog_version
      INTO v_logical_model_id, v_display_name, v_media_type, v_enabled, v_catalog_version
      FROM public.logical_models WHERE id = p_model_id;
    IF NOT FOUND THEN
        RAISE EXCEPTION USING ERRCODE='P0002', MESSAGE='ADMIN_MODEL_NOT_FOUND';
    END IF;
    RETURN pg_catalog.jsonb_build_object(
        'modelPk', p_model_id,
        'logicalModelId', v_logical_model_id,
        'displayName', v_display_name,
        'mediaType', v_media_type,
        'enabled', v_enabled,
        'catalogVersion', v_catalog_version,
        'routeAvailable', public.admin_model_primary_route_available(p_model_id, v_media_type));
END
$fn$;
--> statement-breakpoint
REVOKE ALL ON FUNCTION public.admin_model_toggle_preview(uuid) FROM PUBLIC;
--> statement-breakpoint
DO $ownership$
DECLARE owner_name text := 'pt_admin_models_owner_' || pg_catalog.substr(pg_catalog.md5(pg_catalog.current_database()), 1, 16);
BEGIN
    EXECUTE pg_catalog.format('GRANT SELECT(logical_model_id,display_name) ON public.logical_models TO %I', owner_name);
    EXECUTE pg_catalog.format('GRANT CREATE ON SCHEMA public TO %I', owner_name);
    EXECUTE pg_catalog.format('ALTER FUNCTION public.admin_model_primary_route_available(uuid,text) OWNER TO %I', owner_name);
    EXECUTE pg_catalog.format('ALTER FUNCTION public.admin_model_toggle_preview(uuid) OWNER TO %I', owner_name);
    EXECUTE pg_catalog.format('REVOKE CREATE ON SCHEMA public FROM %I', owner_name);
    IF pg_catalog.has_schema_privilege(owner_name, 'public', 'CREATE') THEN
        RAISE EXCEPTION USING ERRCODE='42501', MESSAGE='ADMIN_MODELS_OWNER_SCHEMA_CREATE_FORBIDDEN';
    END IF;
END
$ownership$;
