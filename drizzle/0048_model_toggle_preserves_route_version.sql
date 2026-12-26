-- Keep route/pricing snapshots on catalog_version. Availability has its own
-- compare-and-swap token so disable/enable cycles cannot validate stale previews.
ALTER TABLE public.logical_models
    ADD COLUMN availability_version integer NOT NULL DEFAULT 1;
--> statement-breakpoint
ALTER TABLE public.logical_models
    ADD CONSTRAINT logical_models_availability_version_check CHECK (availability_version > 0);
--> statement-breakpoint
UPDATE public.logical_models SET availability_version = catalog_version;
--> statement-breakpoint
ALTER TABLE public.admin_model_toggle_requests
    ADD COLUMN availability_version integer NOT NULL DEFAULT 1;
--> statement-breakpoint
ALTER TABLE public.admin_model_toggle_requests
    ADD CONSTRAINT admin_model_toggle_requests_availability_version_check CHECK (availability_version > 0);
--> statement-breakpoint
UPDATE public.admin_model_toggle_requests
SET availability_version = catalog_version,
    response = response || pg_catalog.jsonb_build_object('availabilityVersion', catalog_version);
--> statement-breakpoint
DO $replace_admin_models$
DECLARE
    owner_name text := 'pt_admin_models_owner_' || pg_catalog.substr(pg_catalog.md5(pg_catalog.current_database()), 1, 16);
    actual_owner text;
BEGIN
    IF NOT pg_catalog.pg_has_role(CURRENT_USER, owner_name, 'SET') THEN
        RAISE EXCEPTION USING ERRCODE='42501', MESSAGE='ADMIN_MODELS_OWNER_SET_FORBIDDEN';
    END IF;
    EXECUTE pg_catalog.format('GRANT USAGE, CREATE ON SCHEMA public TO %I', owner_name);
    EXECUTE pg_catalog.format('SET ROLE %I', owner_name);
    EXECUTE $def$
CREATE OR REPLACE FUNCTION public.admin_model_toggle(p_actor uuid, p_model_id uuid, p_enabled boolean,
    p_expected_version integer, p_reason text, p_idempotency_key text, p_request_hash text, p_request_id text)
RETURNS jsonb LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path = pg_catalog, pg_temp AS $fn$
DECLARE
    prior public.admin_model_toggle_requests%ROWTYPE;
    model_id uuid;
    model_media_type text;
    model_enabled boolean;
    model_catalog_version integer;
    model_availability_version integer;
    next_version integer;
    audit_id uuid;
    response jsonb;
    action_name text;
BEGIN
    IF p_actor IS NULL OR p_model_id IS NULL OR p_enabled IS NULL OR p_expected_version IS NULL OR p_expected_version < 1
        OR p_reason IS NULL OR pg_catalog.length(pg_catalog.btrim(p_reason)) NOT BETWEEN 1 AND 500
        OR p_idempotency_key IS NULL OR p_idempotency_key COLLATE "C" !~ '^[A-Za-z0-9_-]{22,128}$'
        OR p_request_hash IS NULL OR p_request_hash COLLATE "C" !~ '^[0-9a-f]{64}$'
        OR p_request_id IS NULL OR pg_catalog.length(p_request_id) NOT BETWEEN 1 AND 128 THEN
        RAISE EXCEPTION USING ERRCODE='22023', MESSAGE='ADMIN_MODEL_TOGGLE_INVALID';
    END IF;

    PERFORM pg_catalog.pg_advisory_xact_lock(pg_catalog.hashtextextended(p_actor::text || ':' || p_idempotency_key, 0));
    SELECT * INTO prior FROM public.admin_model_toggle_requests
      WHERE actor_user_id=p_actor AND idempotency_key=p_idempotency_key;
    IF FOUND THEN
        IF prior.request_hash <> p_request_hash THEN
            RAISE EXCEPTION USING ERRCODE='23505', MESSAGE='ADMIN_MODEL_TOGGLE_IDEMPOTENCY_CONFLICT';
        END IF;
        RETURN prior.response;
    END IF;

    SELECT id,media_type,enabled,catalog_version,availability_version
      INTO model_id,model_media_type,model_enabled,model_catalog_version,model_availability_version
      FROM public.logical_models WHERE id=p_model_id FOR UPDATE;
    IF NOT FOUND THEN RAISE EXCEPTION USING ERRCODE='P0002', MESSAGE='ADMIN_MODEL_NOT_FOUND'; END IF;
    IF model_availability_version <> p_expected_version THEN
        RAISE EXCEPTION USING ERRCODE='40001', MESSAGE='ADMIN_MODEL_VERSION_CONFLICT';
    END IF;
    IF model_enabled = p_enabled THEN
        RAISE EXCEPTION USING ERRCODE='22023', MESSAGE='ADMIN_MODEL_TOGGLE_NO_CHANGE';
    END IF;
    IF p_enabled AND NOT EXISTS (
        SELECT 1 FROM public.model_provider_bindings b
        JOIN public.provider_models pm ON pm.id=b.provider_model_id
        JOIN public.provider_instances pi ON pi.id=pm.provider_instance_id
        WHERE b.logical_model_pk=p_model_id AND b.enabled AND b.is_primary
          AND pm.enabled AND pm.validation_state='verified' AND pm.media_type=model_media_type AND pi.enabled
    ) THEN
        RAISE EXCEPTION USING ERRCODE='23514', MESSAGE='ADMIN_MODEL_PRIMARY_ROUTE_UNAVAILABLE';
    END IF;

    next_version := model_availability_version + 1;
    UPDATE public.logical_models SET enabled=p_enabled, availability_version=next_version,
        disabled_at=CASE WHEN p_enabled THEN NULL ELSE pg_catalog.clock_timestamp() END,
        updated_at=pg_catalog.clock_timestamp()
      WHERE id=p_model_id AND availability_version=p_expected_version;
    IF NOT FOUND THEN RAISE EXCEPTION USING ERRCODE='40001', MESSAGE='ADMIN_MODEL_VERSION_CONFLICT'; END IF;

    audit_id := pg_catalog.gen_random_uuid();
    action_name := CASE WHEN p_enabled THEN 'enable' ELSE 'disable' END;
    INSERT INTO public.provider_config_audit_events(actor_user_id,resource_type,resource_id,action,
        config_version_before,config_version_after,change_summary,request_id,outcome,reason_code)
    VALUES (p_actor,'logical_model',p_model_id,action_name,model_catalog_version,model_catalog_version,
        pg_catalog.jsonb_build_object('enabledBefore',model_enabled,'enabledAfter',p_enabled,
            'availabilityVersionBefore',model_availability_version,'availabilityVersionAfter',next_version,
            'reason',pg_catalog.btrim(p_reason),'requestHash',p_request_hash),p_request_id,'succeeded',NULL)
    RETURNING id INTO audit_id;

    response := pg_catalog.jsonb_build_object('modelId',p_model_id,'enabled',p_enabled,
        'catalogVersion',model_catalog_version,'availabilityVersion',next_version,
        'auditEventId',audit_id,'requestId',p_request_id);
    INSERT INTO public.admin_model_toggle_requests(actor_user_id,idempotency_key,request_hash,
        model_id,enabled,catalog_version,availability_version,audit_event_id,response)
    VALUES (p_actor,p_idempotency_key,p_request_hash,p_model_id,p_enabled,
        model_catalog_version,next_version,audit_id,response);
    RETURN response;
END
$fn$
$def$;
    EXECUTE $def$
CREATE OR REPLACE FUNCTION public.admin_model_toggle_preview(p_model_id uuid)
RETURNS jsonb LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = pg_catalog, pg_temp AS $fn$
DECLARE
    v_logical_model_id text;
    v_display_name text;
    v_media_type text;
    v_enabled boolean;
    v_catalog_version integer;
    v_availability_version integer;
BEGIN
    IF p_model_id IS NULL THEN
        RAISE EXCEPTION USING ERRCODE='22023', MESSAGE='ADMIN_MODEL_TOGGLE_INVALID';
    END IF;
    SELECT logical_model_id, display_name, media_type, enabled, catalog_version, availability_version
      INTO v_logical_model_id, v_display_name, v_media_type, v_enabled, v_catalog_version, v_availability_version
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
        'availabilityVersion', v_availability_version,
        'routeAvailable', public.admin_model_primary_route_available(p_model_id, v_media_type));
END
$fn$
$def$;
    EXECUTE 'REVOKE ALL ON FUNCTION public.admin_model_toggle(uuid,uuid,boolean,integer,text,text,text,text) FROM PUBLIC';
    EXECUTE 'REVOKE ALL ON FUNCTION public.admin_model_toggle_preview(uuid) FROM PUBLIC';
    RESET ROLE;
    SELECT pg_catalog.pg_get_userbyid(p.proowner) INTO actual_owner
      FROM pg_catalog.pg_proc AS p
     WHERE p.oid = 'public.admin_model_toggle(uuid,uuid,boolean,integer,text,text,text,text)'::pg_catalog.regprocedure;
    IF actual_owner IS DISTINCT FROM owner_name THEN
        RAISE EXCEPTION USING ERRCODE='42501', MESSAGE='ADMIN_MODEL_TOGGLE_OWNER_CHANGED';
    END IF;
    SELECT pg_catalog.pg_get_userbyid(p.proowner) INTO actual_owner
      FROM pg_catalog.pg_proc AS p
     WHERE p.oid = 'public.admin_model_toggle_preview(uuid)'::pg_catalog.regprocedure;
    IF actual_owner IS DISTINCT FROM owner_name THEN
        RAISE EXCEPTION USING ERRCODE='42501', MESSAGE='ADMIN_MODEL_TOGGLE_PREVIEW_OWNER_CHANGED';
    END IF;
    EXECUTE pg_catalog.format('REVOKE CREATE ON SCHEMA public FROM %I', owner_name);
    IF pg_catalog.has_schema_privilege(owner_name, 'public', 'CREATE') THEN
        RAISE EXCEPTION USING ERRCODE='42501', MESSAGE='ADMIN_MODELS_OWNER_SCHEMA_CREATE_FORBIDDEN';
    END IF;
END
$replace_admin_models$;
--> statement-breakpoint
DO $ownership$
DECLARE owner_name text := 'pt_admin_models_owner_' || pg_catalog.substr(pg_catalog.md5(pg_catalog.current_database()), 1, 16);
BEGIN
    EXECUTE pg_catalog.format('GRANT SELECT(availability_version) ON public.logical_models TO %I', owner_name);
    EXECUTE pg_catalog.format('GRANT UPDATE(availability_version) ON public.logical_models TO %I', owner_name);
    EXECUTE pg_catalog.format('GRANT SELECT,INSERT ON public.admin_model_toggle_requests TO %I', owner_name);
END
$ownership$;
