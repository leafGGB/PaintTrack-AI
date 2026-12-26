-- Narrow logical-model enable/disable command. Web can EXECUTE the fixed function only;
-- it cannot update logical_models or write provider_config_audit_events directly.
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
CREATE TABLE "admin_model_toggle_requests" (
	"actor_user_id" uuid NOT NULL,
	"idempotency_key" text NOT NULL,
	"request_hash" text NOT NULL,
	"model_id" uuid NOT NULL,
	"enabled" boolean NOT NULL,
	"catalog_version" integer NOT NULL,
	"audit_event_id" uuid NOT NULL,
	"response" jsonb NOT NULL,
	"created_at" timestamp with time zone DEFAULT clock_timestamp() NOT NULL,
	CONSTRAINT "admin_model_toggle_requests_pkey" PRIMARY KEY("actor_user_id","idempotency_key"),
	CONSTRAINT "admin_model_toggle_requests_idempotency_key_check" CHECK ("admin_model_toggle_requests"."idempotency_key" COLLATE "C" ~ '^[A-Za-z0-9_-]{22,128}$'),
	CONSTRAINT "admin_model_toggle_requests_request_hash_check" CHECK ("admin_model_toggle_requests"."request_hash" COLLATE "C" ~ '^[0-9a-f]{64}$'),
	CONSTRAINT "admin_model_toggle_requests_catalog_version_check" CHECK ("admin_model_toggle_requests"."catalog_version" > 0),
	CONSTRAINT "admin_model_toggle_requests_response_object_check" CHECK (jsonb_typeof("admin_model_toggle_requests"."response") = 'object')
);
--> statement-breakpoint
ALTER TABLE "admin_model_toggle_requests" ADD CONSTRAINT "admin_model_toggle_requests_actor_user_id_users_id_fk" FOREIGN KEY ("actor_user_id") REFERENCES "public"."users"("id") ON DELETE restrict ON UPDATE no action;
--> statement-breakpoint
ALTER TABLE "admin_model_toggle_requests" ADD CONSTRAINT "admin_model_toggle_requests_model_id_logical_models_id_fk" FOREIGN KEY ("model_id") REFERENCES logical_models("id") ON DELETE restrict ON UPDATE no action;
--> statement-breakpoint
CREATE FUNCTION public.admin_model_toggle(p_actor uuid, p_model_id uuid, p_enabled boolean,
    p_expected_version integer, p_reason text, p_idempotency_key text, p_request_hash text, p_request_id text)
RETURNS jsonb LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path = pg_catalog, pg_temp AS $fn$
DECLARE
    prior public.admin_model_toggle_requests%ROWTYPE;
    model_id uuid;
    model_media_type text;
    model_enabled boolean;
    model_catalog_version integer;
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

    SELECT id,media_type,enabled,catalog_version INTO model_id,model_media_type,model_enabled,model_catalog_version
      FROM public.logical_models WHERE id=p_model_id FOR UPDATE;
    IF NOT FOUND THEN RAISE EXCEPTION USING ERRCODE='P0002', MESSAGE='ADMIN_MODEL_NOT_FOUND'; END IF;
    IF model_catalog_version <> p_expected_version THEN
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

    next_version := model_catalog_version + 1;
    UPDATE public.logical_models SET enabled=p_enabled, catalog_version=next_version,
        disabled_at=CASE WHEN p_enabled THEN NULL ELSE pg_catalog.clock_timestamp() END,
        updated_at=pg_catalog.clock_timestamp()
      WHERE id=p_model_id AND catalog_version=p_expected_version;
    IF NOT FOUND THEN RAISE EXCEPTION USING ERRCODE='40001', MESSAGE='ADMIN_MODEL_VERSION_CONFLICT'; END IF;

    audit_id := pg_catalog.gen_random_uuid();
    action_name := CASE WHEN p_enabled THEN 'enable' ELSE 'disable' END;
    INSERT INTO public.provider_config_audit_events(actor_user_id,resource_type,resource_id,action,
        config_version_before,config_version_after,change_summary,request_id,outcome,reason_code)
    VALUES (p_actor,'logical_model',p_model_id,action_name,model_catalog_version,next_version,
        pg_catalog.jsonb_build_object('enabledBefore',model_enabled,'enabledAfter',p_enabled,
            'reason',pg_catalog.btrim(p_reason),'requestHash',p_request_hash),p_request_id,'succeeded',NULL)
    RETURNING id INTO audit_id;

    response := pg_catalog.jsonb_build_object('modelId',p_model_id,'enabled',p_enabled,
        'catalogVersion',next_version,'auditEventId',audit_id,'requestId',p_request_id);
    INSERT INTO public.admin_model_toggle_requests(actor_user_id,idempotency_key,request_hash,
        model_id,enabled,catalog_version,audit_event_id,response)
    VALUES (p_actor,p_idempotency_key,p_request_hash,p_model_id,p_enabled,next_version,audit_id,response);
    RETURN response;
END
$fn$;
--> statement-breakpoint
REVOKE ALL ON FUNCTION public.admin_model_toggle(uuid, uuid, boolean, integer, text, text, text, text) FROM PUBLIC;
--> statement-breakpoint
DO $ownership$
DECLARE owner_name text := 'pt_admin_models_owner_' || pg_catalog.substr(pg_catalog.md5(pg_catalog.current_database()), 1, 16);
BEGIN
    EXECUTE pg_catalog.format('GRANT USAGE ON SCHEMA public TO %I', owner_name);
    EXECUTE pg_catalog.format('GRANT SELECT(id,media_type,enabled,catalog_version) ON public.logical_models TO %I', owner_name);
    EXECUTE pg_catalog.format('GRANT UPDATE(enabled,catalog_version,disabled_at,updated_at) ON public.logical_models TO %I', owner_name);
    EXECUTE pg_catalog.format('GRANT SELECT(id,logical_model_pk,provider_model_id,is_primary,enabled,priority) ON public.model_provider_bindings TO %I', owner_name);
    EXECUTE pg_catalog.format('GRANT SELECT(id,provider_instance_id,media_type,validation_state,enabled) ON public.provider_models TO %I', owner_name);
    EXECUTE pg_catalog.format('GRANT SELECT(id,enabled) ON public.provider_instances TO %I', owner_name);
    EXECUTE pg_catalog.format('GRANT INSERT(actor_user_id,resource_type,resource_id,action,config_version_before,config_version_after,change_summary,request_id,outcome,reason_code) ON public.provider_config_audit_events TO %I', owner_name);
    EXECUTE pg_catalog.format('GRANT SELECT(id) ON public.provider_config_audit_events TO %I', owner_name);
    EXECUTE pg_catalog.format('GRANT SELECT,INSERT ON public.admin_model_toggle_requests TO %I', owner_name);
    EXECUTE pg_catalog.format('GRANT REFERENCES(id) ON public.users TO %I', owner_name);
    EXECUTE pg_catalog.format('GRANT REFERENCES(id) ON public.logical_models TO %I', owner_name);
    EXECUTE pg_catalog.format('GRANT REFERENCES(id) ON public.provider_config_audit_events TO %I', owner_name);
    EXECUTE pg_catalog.format('GRANT CREATE ON SCHEMA public TO %I', owner_name);
    EXECUTE pg_catalog.format('ALTER FUNCTION public.admin_model_toggle(uuid,uuid,boolean,integer,text,text,text,text) OWNER TO %I', owner_name);
    EXECUTE pg_catalog.format('REVOKE CREATE ON SCHEMA public FROM %I', owner_name);
END
$ownership$;
