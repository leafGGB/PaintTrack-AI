CREATE TABLE "workflow_worker_readiness" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"worker_id" text NOT NULL,
	"worker_instance_version" text NOT NULL,
	"task_type" text NOT NULL,
	"logical_model_pk" uuid NOT NULL,
	"logical_model_id" text NOT NULL,
	"route_snapshot_version" integer NOT NULL,
	"route_snapshot_hash" text NOT NULL,
	"route_snapshot" jsonb NOT NULL,
	"provider_instance_id" uuid NOT NULL,
	"provider_config_version" integer NOT NULL,
	"credential_ref_version" integer NOT NULL,
	"provider_model_id" uuid NOT NULL,
	"binding_id" uuid NOT NULL,
	"binding_version" integer NOT NULL,
	"adapter_type" text NOT NULL,
	"adapter_version" text NOT NULL,
	"upstream_model_name" text NOT NULL,
	"operation_profile" text NOT NULL,
	"capability_snapshot" jsonb NOT NULL,
	"database_probe" jsonb NOT NULL,
	"object_store_probe" jsonb NOT NULL,
	"heartbeat_interval_ms" integer DEFAULT 10000 NOT NULL,
	"lease_ttl_seconds" integer DEFAULT 30 NOT NULL,
	"state" text DEFAULT 'starting' NOT NULL,
	"last_heartbeat_at" timestamp with time zone DEFAULT pg_catalog.clock_timestamp() NOT NULL,
	"lease_expires_at" timestamp with time zone NOT NULL,
	"ready_at" timestamp with time zone,
	"drain_deadline" timestamp with time zone,
	"revoked_at" timestamp with time zone,
	"stopped_at" timestamp with time zone,
	"expired_at" timestamp with time zone,
	"failed_at" timestamp with time zone,
	"failure_code" text,
	"created_at" timestamp with time zone DEFAULT pg_catalog.clock_timestamp() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT pg_catalog.clock_timestamp() NOT NULL,
	CONSTRAINT "workflow_worker_readiness_worker_id_check" CHECK ("workflow_worker_readiness"."worker_id" COLLATE "C" ~ '^[A-Za-z0-9][A-Za-z0-9._:-]{0,127}$'),
	CONSTRAINT "workflow_worker_readiness_worker_instance_version_check" CHECK ("workflow_worker_readiness"."worker_instance_version" COLLATE "C" ~ '^[A-Za-z0-9][A-Za-z0-9._:-]{0,127}$'),
	CONSTRAINT "workflow_worker_readiness_task_type_check" CHECK ("workflow_worker_readiness"."task_type" = 'image.generate'),
	CONSTRAINT "workflow_worker_readiness_logical_model_id_check" CHECK ("workflow_worker_readiness"."logical_model_id" COLLATE "C" ~ '^[a-z0-9][a-z0-9._-]{1,127}$'),
	CONSTRAINT "workflow_worker_readiness_route_snapshot_version_check" CHECK ("workflow_worker_readiness"."route_snapshot_version" > 0),
	CONSTRAINT "workflow_worker_readiness_route_snapshot_hash_check" CHECK ("workflow_worker_readiness"."route_snapshot_hash" COLLATE "C" ~ '^[0-9a-f]{64}$'),
	CONSTRAINT "workflow_worker_readiness_route_snapshot_shape_check" CHECK (
        ("workflow_worker_readiness"."route_snapshot" = pg_catalog.jsonb_build_object(
            'snapshotVersion', "workflow_worker_readiness"."route_snapshot_version",
            'logicalModelId', "workflow_worker_readiness"."logical_model_id",
            'logicalModelVersion', "workflow_worker_readiness"."route_snapshot" -> 'logicalModelVersion',
            'providerInstanceId', "workflow_worker_readiness"."provider_instance_id",
            'providerConfigVersion', "workflow_worker_readiness"."provider_config_version",
            'credentialRefVersion', "workflow_worker_readiness"."credential_ref_version",
            'providerModelId', "workflow_worker_readiness"."provider_model_id",
            'upstreamModelName', "workflow_worker_readiness"."upstream_model_name",
            'adapterType', "workflow_worker_readiness"."adapter_type",
            'adapterVersion', "workflow_worker_readiness"."adapter_version",
            'operationProfile', "workflow_worker_readiness"."operation_profile",
            'bindingId', "workflow_worker_readiness"."binding_id",
            'bindingVersion', "workflow_worker_readiness"."binding_version",
            'requestMappingVersion', "workflow_worker_readiness"."route_snapshot" -> 'requestMappingVersion',
            'responseMappingVersion', "workflow_worker_readiness"."route_snapshot" -> 'responseMappingVersion',
            'capabilitySnapshot', pg_catalog.jsonb_build_object('operation', 'image.generate', 'mediaType', 'image'))
        AND pg_catalog.jsonb_typeof("workflow_worker_readiness"."route_snapshot" -> 'logicalModelVersion') = 'number'
        AND ("workflow_worker_readiness"."route_snapshot" ->> 'logicalModelVersion') ~ '^[1-9][0-9]*$'
        AND pg_catalog.jsonb_typeof("workflow_worker_readiness"."route_snapshot" -> 'requestMappingVersion') = 'number'
        AND ("workflow_worker_readiness"."route_snapshot" ->> 'requestMappingVersion') ~ '^[1-9][0-9]*$'
        AND pg_catalog.jsonb_typeof("workflow_worker_readiness"."route_snapshot" -> 'responseMappingVersion') = 'number'
        AND ("workflow_worker_readiness"."route_snapshot" ->> 'responseMappingVersion') ~ '^[1-9][0-9]*$') IS TRUE),
	CONSTRAINT "workflow_worker_readiness_provider_versions_check" CHECK ("workflow_worker_readiness"."provider_config_version" > 0 AND "workflow_worker_readiness"."credential_ref_version" > 0 AND "workflow_worker_readiness"."binding_version" > 0),
	CONSTRAINT "workflow_worker_readiness_adapter_fields_check" CHECK ("workflow_worker_readiness"."adapter_type" COLLATE "C" ~ '^[A-Za-z0-9][A-Za-z0-9_.:/-]{0,255}$' AND "workflow_worker_readiness"."adapter_version" COLLATE "C" ~ '^[A-Za-z0-9][A-Za-z0-9_.:/-]{0,255}$' AND "workflow_worker_readiness"."upstream_model_name" COLLATE "C" ~ '^[A-Za-z0-9][A-Za-z0-9_.:/-]{0,255}$' AND "workflow_worker_readiness"."operation_profile" = 'image.generate'),
	CONSTRAINT "workflow_worker_readiness_capability_snapshot_check" CHECK ("workflow_worker_readiness"."capability_snapshot" = pg_catalog.jsonb_build_object('taskType', 'image.generate', 'mediaType', 'image', 'operation', 'image.generate', 'qualityTiers', pg_catalog.jsonb_build_array('1k'), 'outputCount', 1, 'inputAssets', '[]'::jsonb)),
    CONSTRAINT "workflow_worker_readiness_probe_snapshots_check" CHECK (
        "workflow_worker_readiness"."database_probe" = pg_catalog.jsonb_build_object('status', 'ready', 'probeVersion', 1, 'checkedAtSource', 'postgresql.clock_timestamp')
        AND "workflow_worker_readiness"."object_store_probe" = pg_catalog.jsonb_build_object('status', 'ready', 'probeVersion', 1, 'checkedAtSource', 'postgresql.clock_timestamp')),
	CONSTRAINT "workflow_worker_readiness_heartbeat_lease_check" CHECK ("workflow_worker_readiness"."heartbeat_interval_ms" > 0 AND "workflow_worker_readiness"."lease_ttl_seconds" > 0 AND "workflow_worker_readiness"."heartbeat_interval_ms"::numeric < "workflow_worker_readiness"."lease_ttl_seconds"::numeric * 500),
	CONSTRAINT "workflow_worker_readiness_state_check" CHECK ("workflow_worker_readiness"."state" IN ('starting', 'ready', 'draining', 'stopped', 'revoked', 'expired', 'failed')),
	CONSTRAINT "workflow_worker_readiness_lifecycle_check" CHECK (
        ("workflow_worker_readiness"."state" = 'starting' AND "workflow_worker_readiness"."ready_at" IS NULL AND "workflow_worker_readiness"."drain_deadline" IS NULL AND "workflow_worker_readiness"."revoked_at" IS NULL AND "workflow_worker_readiness"."stopped_at" IS NULL AND "workflow_worker_readiness"."expired_at" IS NULL AND "workflow_worker_readiness"."failed_at" IS NULL AND "workflow_worker_readiness"."failure_code" IS NULL)
        OR ("workflow_worker_readiness"."state" = 'ready' AND "workflow_worker_readiness"."ready_at" IS NOT NULL AND "workflow_worker_readiness"."drain_deadline" IS NULL AND "workflow_worker_readiness"."revoked_at" IS NULL AND "workflow_worker_readiness"."stopped_at" IS NULL AND "workflow_worker_readiness"."expired_at" IS NULL AND "workflow_worker_readiness"."failed_at" IS NULL AND "workflow_worker_readiness"."failure_code" IS NULL)
        OR ("workflow_worker_readiness"."state" = 'draining' AND "workflow_worker_readiness"."ready_at" IS NOT NULL AND "workflow_worker_readiness"."drain_deadline" IS NOT NULL AND "workflow_worker_readiness"."revoked_at" IS NULL AND "workflow_worker_readiness"."stopped_at" IS NULL AND "workflow_worker_readiness"."expired_at" IS NULL AND "workflow_worker_readiness"."failed_at" IS NULL AND "workflow_worker_readiness"."failure_code" IS NULL)
        OR ("workflow_worker_readiness"."state" = 'stopped' AND "workflow_worker_readiness"."drain_deadline" IS NULL AND "workflow_worker_readiness"."stopped_at" IS NOT NULL AND "workflow_worker_readiness"."revoked_at" IS NULL AND "workflow_worker_readiness"."expired_at" IS NULL AND "workflow_worker_readiness"."failed_at" IS NULL AND "workflow_worker_readiness"."failure_code" IS NULL)
        OR ("workflow_worker_readiness"."state" = 'revoked' AND "workflow_worker_readiness"."drain_deadline" IS NULL AND "workflow_worker_readiness"."revoked_at" IS NOT NULL AND "workflow_worker_readiness"."stopped_at" IS NULL AND "workflow_worker_readiness"."expired_at" IS NULL AND "workflow_worker_readiness"."failed_at" IS NULL AND "workflow_worker_readiness"."failure_code" IS NULL)
        OR ("workflow_worker_readiness"."state" = 'expired' AND "workflow_worker_readiness"."drain_deadline" IS NULL AND "workflow_worker_readiness"."revoked_at" IS NULL AND "workflow_worker_readiness"."stopped_at" IS NULL AND "workflow_worker_readiness"."expired_at" IS NOT NULL AND "workflow_worker_readiness"."failed_at" IS NULL AND "workflow_worker_readiness"."failure_code" IS NULL)
        OR ("workflow_worker_readiness"."state" = 'failed' AND "workflow_worker_readiness"."drain_deadline" IS NULL AND "workflow_worker_readiness"."revoked_at" IS NULL AND "workflow_worker_readiness"."stopped_at" IS NULL AND "workflow_worker_readiness"."expired_at" IS NULL AND "workflow_worker_readiness"."failed_at" IS NOT NULL AND "workflow_worker_readiness"."failure_code" IS NOT NULL)),
	CONSTRAINT "workflow_worker_readiness_failure_code_check" CHECK ("workflow_worker_readiness"."failure_code" IS NULL OR "workflow_worker_readiness"."failure_code" COLLATE "C" ~ '^[A-Z][A-Z0-9_]{0,63}$')
);
--> statement-breakpoint
ALTER TABLE "workflow_worker_readiness" ADD CONSTRAINT "workflow_worker_readiness_logical_model_fk" FOREIGN KEY ("logical_model_pk") REFERENCES "public"."logical_models"("id") ON DELETE restrict ON UPDATE no action;
--> statement-breakpoint
ALTER TABLE "workflow_worker_readiness" ADD CONSTRAINT "workflow_worker_readiness_provider_instance_fk" FOREIGN KEY ("provider_instance_id") REFERENCES "public"."provider_instances"("id") ON DELETE restrict ON UPDATE no action;
--> statement-breakpoint
ALTER TABLE "workflow_worker_readiness" ADD CONSTRAINT "workflow_worker_readiness_provider_model_fk" FOREIGN KEY ("provider_model_id") REFERENCES "public"."provider_models"("id") ON DELETE restrict ON UPDATE no action;
--> statement-breakpoint
ALTER TABLE "workflow_worker_readiness" ADD CONSTRAINT "workflow_worker_readiness_binding_fk" FOREIGN KEY ("binding_id") REFERENCES "public"."model_provider_bindings"("id") ON DELETE restrict ON UPDATE no action;
--> statement-breakpoint
CREATE UNIQUE INDEX "workflow_worker_readiness_active_worker_unique" ON "workflow_worker_readiness" USING btree ("worker_id") WHERE "workflow_worker_readiness"."state" IN ('starting', 'ready', 'draining');
--> statement-breakpoint
CREATE INDEX "workflow_worker_readiness_state_lease_idx" ON "workflow_worker_readiness" USING btree ("state","lease_expires_at");
--> statement-breakpoint
CREATE INDEX "workflow_worker_readiness_route_match_idx" ON "workflow_worker_readiness" USING btree ("task_type","logical_model_pk","route_snapshot_version","route_snapshot_hash","state","lease_expires_at");
--> statement-breakpoint
CREATE INDEX "workflow_worker_readiness_history_idx" ON "workflow_worker_readiness" USING btree ("created_at" DESC NULLS LAST,"id" DESC NULLS LAST);
--> statement-breakpoint
DO $workflow_worker_readiness_owner_install$
DECLARE
    owner_name text := 'pt_worker_readiness_owner_' || pg_catalog.substr(pg_catalog.md5(pg_catalog.current_database()), 1, 16);
    actual_owner text;
BEGIN
    IF NOT pg_catalog.pg_has_role(CURRENT_USER, owner_name, 'SET') THEN
        RAISE EXCEPTION USING ERRCODE='42501', MESSAGE='WORKFLOW_WORKER_READINESS_OWNER_SET_FORBIDDEN';
    END IF;

    EXECUTE pg_catalog.format('GRANT USAGE, CREATE ON SCHEMA public TO %I', owner_name);
    EXECUTE pg_catalog.format('GRANT SELECT(id,task_type,payload,logical_model_pk,route_snapshot,route_snapshot_version,route_snapshot_hash) ON public.generation_tasks TO %I', owner_name);
    EXECUTE pg_catalog.format('ALTER TABLE public.workflow_worker_readiness OWNER TO %I', owner_name);
    EXECUTE pg_catalog.format('SET ROLE %I', owner_name);

    EXECUTE $function$
    CREATE FUNCTION public.workflow_worker_readiness_register(
        p_worker_id text,
        p_worker_instance_version text,
        p_task_type text,
        p_logical_model_pk uuid,
        p_logical_model_id text,
        p_route_snapshot_version integer,
        p_route_snapshot_hash text,
        p_route_snapshot jsonb,
        p_provider_instance_id uuid,
        p_provider_config_version integer,
        p_credential_ref_version integer,
        p_provider_model_id uuid,
        p_binding_id uuid,
        p_binding_version integer,
        p_adapter_type text,
        p_adapter_version text,
        p_upstream_model_name text,
        p_operation_profile text,
        p_capability_snapshot jsonb,
        p_database_probe jsonb,
        p_object_store_probe jsonb,
        p_heartbeat_interval_ms integer DEFAULT 10000,
        p_lease_ttl_seconds integer DEFAULT 30
    ) RETURNS uuid
    LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path = pg_catalog AS $fn$
    DECLARE
        v_active public.workflow_worker_readiness%ROWTYPE;
        v_now timestamp with time zone;
        v_id uuid;
        v_deadline_reached boolean;
    BEGIN
        IF p_worker_id IS NULL OR p_worker_id COLLATE "C" !~ '^[A-Za-z0-9][A-Za-z0-9._:-]{0,127}$'
           OR p_worker_instance_version IS NULL OR p_worker_instance_version COLLATE "C" !~ '^[A-Za-z0-9][A-Za-z0-9._:-]{0,127}$'
           OR p_task_type IS DISTINCT FROM 'image.generate'
           OR p_logical_model_pk IS NULL OR p_logical_model_id IS NULL OR p_logical_model_id COLLATE "C" !~ '^[a-z0-9][a-z0-9._-]{1,127}$'
           OR p_route_snapshot_version IS NULL OR p_route_snapshot_version < 1
           OR p_route_snapshot_hash IS NULL OR p_route_snapshot_hash COLLATE "C" !~ '^[0-9a-f]{64}$'
           OR p_provider_instance_id IS NULL OR p_provider_config_version IS NULL OR p_provider_config_version < 1
           OR p_credential_ref_version IS NULL OR p_credential_ref_version < 1
           OR p_provider_model_id IS NULL OR p_binding_id IS NULL OR p_binding_version IS NULL OR p_binding_version < 1
           OR p_adapter_type IS NULL OR p_adapter_type COLLATE "C" !~ '^[A-Za-z0-9][A-Za-z0-9_.:/-]{0,255}$'
           OR p_adapter_version IS NULL OR p_adapter_version COLLATE "C" !~ '^[A-Za-z0-9][A-Za-z0-9_.:/-]{0,255}$'
           OR p_upstream_model_name IS NULL OR p_upstream_model_name COLLATE "C" !~ '^[A-Za-z0-9][A-Za-z0-9_.:/-]{0,255}$'
           OR p_operation_profile IS DISTINCT FROM 'image.generate'
           OR (p_route_snapshot = pg_catalog.jsonb_build_object(
                'snapshotVersion', p_route_snapshot_version,
                'logicalModelId', p_logical_model_id,
                'logicalModelVersion', p_route_snapshot -> 'logicalModelVersion',
                'providerInstanceId', p_provider_instance_id,
                'providerConfigVersion', p_provider_config_version,
                'credentialRefVersion', p_credential_ref_version,
                'providerModelId', p_provider_model_id,
                'upstreamModelName', p_upstream_model_name,
                'adapterType', p_adapter_type,
                'adapterVersion', p_adapter_version,
                'operationProfile', p_operation_profile,
                'bindingId', p_binding_id,
                'bindingVersion', p_binding_version,
                'requestMappingVersion', p_route_snapshot -> 'requestMappingVersion',
                'responseMappingVersion', p_route_snapshot -> 'responseMappingVersion',
                'capabilitySnapshot', pg_catalog.jsonb_build_object('operation', 'image.generate', 'mediaType', 'image'))
                AND pg_catalog.jsonb_typeof(p_route_snapshot -> 'logicalModelVersion') = 'number'
                AND (p_route_snapshot ->> 'logicalModelVersion') ~ '^[1-9][0-9]*$'
                AND pg_catalog.jsonb_typeof(p_route_snapshot -> 'requestMappingVersion') = 'number'
                AND (p_route_snapshot ->> 'requestMappingVersion') ~ '^[1-9][0-9]*$'
                AND pg_catalog.jsonb_typeof(p_route_snapshot -> 'responseMappingVersion') = 'number'
                AND (p_route_snapshot ->> 'responseMappingVersion') ~ '^[1-9][0-9]*$') IS NOT TRUE
           OR p_capability_snapshot IS DISTINCT FROM pg_catalog.jsonb_build_object('taskType', 'image.generate', 'mediaType', 'image', 'operation', 'image.generate', 'qualityTiers', pg_catalog.jsonb_build_array('1k'), 'outputCount', 1, 'inputAssets', '[]'::jsonb)
           OR p_database_probe IS DISTINCT FROM pg_catalog.jsonb_build_object('status', 'ready', 'probeVersion', 1, 'checkedAtSource', 'postgresql.clock_timestamp')
           OR p_object_store_probe IS DISTINCT FROM pg_catalog.jsonb_build_object('status', 'ready', 'probeVersion', 1, 'checkedAtSource', 'postgresql.clock_timestamp')
           OR p_heartbeat_interval_ms IS NULL OR p_heartbeat_interval_ms < 1
           OR p_lease_ttl_seconds IS NULL OR p_lease_ttl_seconds < 1
           OR p_heartbeat_interval_ms::numeric >= p_lease_ttl_seconds::numeric * 500 THEN
            RAISE EXCEPTION USING ERRCODE='22023', MESSAGE='WORKFLOW_WORKER_READINESS_REGISTER_INVALID';
        END IF;

        SELECT r.* INTO v_active FROM public.workflow_worker_readiness AS r
         WHERE r.worker_id = p_worker_id AND r.state IN ('starting', 'ready', 'draining')
         FOR UPDATE;
        v_now := pg_catalog.clock_timestamp();
        IF v_active.id IS NOT NULL THEN
            IF v_active.lease_expires_at > v_now THEN
                RAISE EXCEPTION USING ERRCODE='23505', MESSAGE='WORKFLOW_WORKER_READINESS_ALREADY_ACTIVE';
            END IF;
            v_deadline_reached := v_active.state = 'draining'
                AND v_active.drain_deadline <= v_active.lease_expires_at;
            UPDATE public.workflow_worker_readiness AS r
               SET state = CASE WHEN v_deadline_reached THEN 'stopped' ELSE 'expired' END,
                   stopped_at = CASE WHEN v_deadline_reached THEN v_now END,
                   expired_at = CASE WHEN NOT v_deadline_reached THEN v_now END,
                   drain_deadline = NULL, updated_at = v_now
             WHERE r.id = v_active.id;
        END IF;

        BEGIN
            INSERT INTO public.workflow_worker_readiness (
                worker_id, worker_instance_version, task_type, logical_model_pk, logical_model_id,
                route_snapshot_version, route_snapshot_hash, route_snapshot, provider_instance_id,
                provider_config_version, credential_ref_version, provider_model_id, binding_id,
                binding_version, adapter_type, adapter_version, upstream_model_name, operation_profile,
                capability_snapshot, database_probe, object_store_probe, heartbeat_interval_ms,
                lease_ttl_seconds, state, last_heartbeat_at, lease_expires_at, created_at, updated_at
            ) VALUES (
                p_worker_id, p_worker_instance_version, p_task_type, p_logical_model_pk, p_logical_model_id,
                p_route_snapshot_version, p_route_snapshot_hash, p_route_snapshot, p_provider_instance_id,
                p_provider_config_version, p_credential_ref_version, p_provider_model_id, p_binding_id,
                p_binding_version, p_adapter_type, p_adapter_version, p_upstream_model_name, p_operation_profile,
                p_capability_snapshot, p_database_probe, p_object_store_probe, p_heartbeat_interval_ms,
                p_lease_ttl_seconds, 'starting', v_now,
                v_now + pg_catalog.make_interval(secs => p_lease_ttl_seconds::double precision), v_now, v_now
            ) RETURNING id INTO v_id;
        EXCEPTION WHEN unique_violation THEN
            RAISE EXCEPTION USING ERRCODE='23505', MESSAGE='WORKFLOW_WORKER_READINESS_ALREADY_ACTIVE';
        END;
        RETURN v_id;
    END;
    $fn$ $function$;

    EXECUTE $function$
    CREATE FUNCTION public.workflow_worker_readiness_mark_ready(p_readiness_id uuid)
    RETURNS timestamp with time zone
    LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path = pg_catalog AS $fn$
    DECLARE
        v_row public.workflow_worker_readiness%ROWTYPE;
        v_expiry timestamp with time zone;
        v_now timestamp with time zone;
    BEGIN
        SELECT r.* INTO v_row FROM public.workflow_worker_readiness AS r
         WHERE r.id = p_readiness_id FOR UPDATE;
        IF NOT FOUND THEN
            RAISE EXCEPTION USING ERRCODE='P0002', MESSAGE='WORKFLOW_WORKER_READINESS_NOT_FOUND';
        END IF;
        v_now := pg_catalog.clock_timestamp();
        IF v_row.state IS DISTINCT FROM 'starting' THEN
            RAISE EXCEPTION USING ERRCODE='55000', MESSAGE='WORKFLOW_WORKER_READINESS_NOT_STARTING';
        END IF;
        IF v_row.lease_expires_at <= v_now THEN
            RAISE EXCEPTION USING ERRCODE='55000', MESSAGE='WORKFLOW_WORKER_READINESS_EXPIRED';
        END IF;
        UPDATE public.workflow_worker_readiness AS r
           SET state = 'ready', ready_at = v_now, last_heartbeat_at = v_now,
               lease_expires_at = v_now + pg_catalog.make_interval(secs => v_row.lease_ttl_seconds::double precision),
               updated_at = v_now
         WHERE r.id = p_readiness_id
        RETURNING r.lease_expires_at INTO v_expiry;
        RETURN v_expiry;
    END;
    $fn$ $function$;

    EXECUTE $function$
    CREATE FUNCTION public.workflow_worker_readiness_heartbeat(p_readiness_id uuid)
    RETURNS TABLE (state text, lease_expires_at timestamp with time zone, drain_deadline timestamp with time zone)
    LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path = pg_catalog AS $fn$
    DECLARE
        v_row public.workflow_worker_readiness%ROWTYPE;
        v_now timestamp with time zone;
        v_expiry timestamp with time zone;
    BEGIN
        SELECT r.* INTO v_row FROM public.workflow_worker_readiness AS r
         WHERE r.id = p_readiness_id FOR UPDATE;
        IF NOT FOUND THEN
            RAISE EXCEPTION USING ERRCODE='P0002', MESSAGE='WORKFLOW_WORKER_READINESS_NOT_FOUND';
        END IF;
        v_now := pg_catalog.clock_timestamp();
        IF v_row.state = 'starting' THEN
            RAISE EXCEPTION USING ERRCODE='55000', MESSAGE='WORKFLOW_WORKER_READINESS_NOT_READY';
        END IF;
        IF v_row.state = 'revoked' THEN
            RAISE EXCEPTION USING ERRCODE='55000', MESSAGE='WORKER_READINESS_REVOKED';
        END IF;
        IF v_row.state = 'expired' THEN
            RAISE EXCEPTION USING ERRCODE='55000', MESSAGE='WORKER_READINESS_EXPIRED';
        END IF;
        IF v_row.state NOT IN ('ready', 'draining') THEN
            RAISE EXCEPTION USING ERRCODE='55000', MESSAGE='WORKFLOW_WORKER_READINESS_TERMINAL';
        END IF;
        IF v_row.state = 'draining' AND v_row.drain_deadline <= v_now
           AND v_row.drain_deadline <= v_row.lease_expires_at THEN
            RAISE EXCEPTION USING ERRCODE='55000', MESSAGE='WORKFLOW_WORKER_READINESS_DRAIN_DEADLINE_REACHED';
        END IF;
        IF v_row.lease_expires_at <= v_now THEN
            RAISE EXCEPTION USING ERRCODE='55000', MESSAGE='WORKER_READINESS_EXPIRED';
        END IF;
        v_expiry := v_now + pg_catalog.make_interval(secs => v_row.lease_ttl_seconds::double precision);
        IF v_row.state = 'draining' THEN
            v_expiry := LEAST(v_expiry, v_row.drain_deadline);
        END IF;
        UPDATE public.workflow_worker_readiness AS r
           SET last_heartbeat_at = v_now, lease_expires_at = v_expiry, updated_at = v_now
         WHERE r.id = p_readiness_id
        RETURNING r.* INTO v_row;
        RETURN QUERY SELECT v_row.state, v_row.lease_expires_at, v_row.drain_deadline;
    END;
    $fn$ $function$;

    EXECUTE $function$
    CREATE FUNCTION public.workflow_worker_readiness_begin_draining(
        p_readiness_id uuid,
        p_drain_deadline timestamp with time zone
    ) RETURNS timestamp with time zone
    LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path = pg_catalog AS $fn$
    DECLARE
        v_row public.workflow_worker_readiness%ROWTYPE;
        v_now timestamp with time zone;
    BEGIN
        SELECT r.* INTO v_row FROM public.workflow_worker_readiness AS r
         WHERE r.id = p_readiness_id FOR UPDATE;
        IF NOT FOUND THEN
            RAISE EXCEPTION USING ERRCODE='P0002', MESSAGE='WORKFLOW_WORKER_READINESS_NOT_FOUND';
        END IF;
        v_now := pg_catalog.clock_timestamp();
        IF v_row.state IS DISTINCT FROM 'ready' OR v_row.lease_expires_at <= v_now
           OR p_drain_deadline IS NULL OR NOT pg_catalog.isfinite(p_drain_deadline) OR p_drain_deadline <= v_now THEN
            RAISE EXCEPTION USING ERRCODE='55000', MESSAGE='WORKFLOW_WORKER_READINESS_DRAIN_INVALID';
        END IF;
        UPDATE public.workflow_worker_readiness AS r
           SET state = 'draining', drain_deadline = p_drain_deadline,
               lease_expires_at = LEAST(v_row.lease_expires_at, p_drain_deadline), updated_at = v_now
         WHERE r.id = p_readiness_id;
        RETURN p_drain_deadline;
    END;
    $fn$ $function$;

    EXECUTE $function$
    CREATE FUNCTION public.workflow_worker_readiness_stop(p_readiness_id uuid, p_reason_code text)
    RETURNS text
    LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path = pg_catalog AS $fn$
    DECLARE
        v_now timestamp with time zone;
        v_state text;
    BEGIN
        IF p_reason_code IS NULL OR p_reason_code COLLATE "C" !~ '^[A-Z][A-Z0-9_]{0,63}$' THEN
            RAISE EXCEPTION USING ERRCODE='22023', MESSAGE='WORKFLOW_WORKER_READINESS_REASON_INVALID';
        END IF;
        SELECT r.state INTO v_state FROM public.workflow_worker_readiness AS r
         WHERE r.id = p_readiness_id FOR UPDATE;
        IF NOT FOUND THEN
            RAISE EXCEPTION USING ERRCODE='P0002', MESSAGE='WORKFLOW_WORKER_READINESS_NOT_FOUND';
        END IF;
        IF v_state NOT IN ('starting', 'ready', 'draining') THEN
            RAISE EXCEPTION USING ERRCODE='55000', MESSAGE='WORKFLOW_WORKER_READINESS_TERMINAL';
        END IF;
        v_now := pg_catalog.clock_timestamp();
        UPDATE public.workflow_worker_readiness AS r
           SET state = 'stopped', stopped_at = v_now, drain_deadline = NULL,
               lease_expires_at = v_now, updated_at = v_now
         WHERE r.id = p_readiness_id
        RETURNING r.state INTO v_state;
        RETURN v_state;
    END;
    $fn$ $function$;

    EXECUTE $function$
    CREATE FUNCTION public.workflow_worker_readiness_revoke(p_readiness_id uuid, p_reason_code text)
    RETURNS text
    LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path = pg_catalog AS $fn$
    DECLARE
        v_now timestamp with time zone;
        v_state text;
    BEGIN
        IF p_reason_code IS NULL OR p_reason_code COLLATE "C" !~ '^[A-Z][A-Z0-9_]{0,63}$' THEN
            RAISE EXCEPTION USING ERRCODE='22023', MESSAGE='WORKFLOW_WORKER_READINESS_REASON_INVALID';
        END IF;
        SELECT r.state INTO v_state FROM public.workflow_worker_readiness AS r
         WHERE r.id = p_readiness_id FOR UPDATE;
        IF NOT FOUND THEN
            RAISE EXCEPTION USING ERRCODE='P0002', MESSAGE='WORKFLOW_WORKER_READINESS_NOT_FOUND';
        END IF;
        IF v_state NOT IN ('starting', 'ready', 'draining') THEN
            RAISE EXCEPTION USING ERRCODE='55000', MESSAGE='WORKFLOW_WORKER_READINESS_TERMINAL';
        END IF;
        v_now := pg_catalog.clock_timestamp();
        UPDATE public.workflow_worker_readiness AS r
           SET state = 'revoked', revoked_at = v_now, drain_deadline = NULL,
               lease_expires_at = v_now, updated_at = v_now
         WHERE r.id = p_readiness_id
        RETURNING r.state INTO v_state;
        RETURN v_state;
    END;
    $fn$ $function$;

    EXECUTE $function$
    CREATE FUNCTION public.workflow_worker_readiness_fail(p_readiness_id uuid, p_failure_code text)
    RETURNS text
    LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path = pg_catalog AS $fn$
    DECLARE
        v_now timestamp with time zone;
        v_state text;
    BEGIN
        IF p_failure_code IS NULL OR p_failure_code COLLATE "C" !~ '^[A-Z][A-Z0-9_]{0,63}$' THEN
            RAISE EXCEPTION USING ERRCODE='22023', MESSAGE='WORKFLOW_WORKER_READINESS_FAILURE_CODE_INVALID';
        END IF;
        SELECT r.state INTO v_state FROM public.workflow_worker_readiness AS r
         WHERE r.id = p_readiness_id FOR UPDATE;
        IF NOT FOUND THEN
            RAISE EXCEPTION USING ERRCODE='P0002', MESSAGE='WORKFLOW_WORKER_READINESS_NOT_FOUND';
        END IF;
        IF v_state NOT IN ('starting', 'ready', 'draining') THEN
            RAISE EXCEPTION USING ERRCODE='55000', MESSAGE='WORKFLOW_WORKER_READINESS_TERMINAL';
        END IF;
        v_now := pg_catalog.clock_timestamp();
        UPDATE public.workflow_worker_readiness AS r
           SET state = 'failed', failed_at = v_now, failure_code = p_failure_code,
               drain_deadline = NULL, lease_expires_at = v_now, updated_at = v_now
         WHERE r.id = p_readiness_id
        RETURNING r.state INTO v_state;
        RETURN v_state;
    END;
    $fn$ $function$;

    EXECUTE $function$
    CREATE FUNCTION public.workflow_worker_readiness_admit(
        p_task_type text,
        p_logical_model_pk uuid,
        p_route_snapshot_version integer,
        p_route_snapshot_hash text,
        p_route_snapshot jsonb,
        p_capability_snapshot jsonb
    ) RETURNS uuid
    LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path = pg_catalog AS $fn$
    DECLARE
        v_row public.workflow_worker_readiness%ROWTYPE;
        v_scan_at timestamp with time zone;
        v_now timestamp with time zone;
        v_probe jsonb := pg_catalog.jsonb_build_object('status', 'ready', 'probeVersion', 1, 'checkedAtSource', 'postgresql.clock_timestamp');
        v_capability jsonb := pg_catalog.jsonb_build_object('taskType', 'image.generate', 'mediaType', 'image', 'operation', 'image.generate', 'qualityTiers', pg_catalog.jsonb_build_array('1k'), 'outputCount', 1, 'inputAssets', '[]'::jsonb);
    BEGIN
        IF p_task_type IS DISTINCT FROM 'image.generate' OR p_logical_model_pk IS NULL
           OR p_route_snapshot_version IS NULL OR p_route_snapshot_version < 1
           OR p_route_snapshot_hash IS NULL OR p_route_snapshot_hash COLLATE "C" !~ '^[0-9a-f]{64}$'
           OR p_route_snapshot IS NULL OR pg_catalog.jsonb_typeof(p_route_snapshot) IS DISTINCT FROM 'object'
           OR p_capability_snapshot IS DISTINCT FROM v_capability THEN
            RAISE EXCEPTION USING ERRCODE='22023', MESSAGE='WORKFLOW_WORKER_READINESS_ADMIT_INVALID';
        END IF;

        -- The scan time only narrows candidates. The decision uses a fresh clock after locking.
        v_scan_at := pg_catalog.clock_timestamp();
        FOR v_row IN
            SELECT r.*
              FROM public.workflow_worker_readiness AS r
             WHERE r.task_type = p_task_type
               AND r.logical_model_pk = p_logical_model_pk
               AND r.route_snapshot_version = p_route_snapshot_version
               AND r.route_snapshot_hash = p_route_snapshot_hash
               AND r.route_snapshot = p_route_snapshot
               AND r.capability_snapshot = p_capability_snapshot
               AND r.state = 'ready'
               AND r.revoked_at IS NULL
               AND r.lease_expires_at > v_scan_at
               AND r.database_probe = v_probe
               AND r.object_store_probe = v_probe
             ORDER BY r.id
             FOR UPDATE
        LOOP
            v_now := pg_catalog.clock_timestamp();
            IF v_row.lease_expires_at > v_now THEN
                RETURN v_row.id;
            END IF;
        END LOOP;
        RAISE EXCEPTION USING ERRCODE='55000', MESSAGE='WORKFLOW_WORKER_READINESS_UNAVAILABLE';
    END;
    $fn$ $function$;

    EXECUTE $function$
    CREATE FUNCTION public.workflow_worker_readiness_claim_gate(
        p_readiness_id uuid,
        p_task_id uuid,
        p_task_type text,
        p_logical_model_pk uuid,
        p_route_snapshot_version integer,
        p_route_snapshot_hash text,
        p_route_snapshot jsonb,
        p_capability_snapshot jsonb
    ) RETURNS boolean
    LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path = pg_catalog AS $fn$
    DECLARE
        v_row public.workflow_worker_readiness%ROWTYPE;
        v_task record;
        v_now timestamp with time zone;
        v_probe jsonb := pg_catalog.jsonb_build_object('status', 'ready', 'probeVersion', 1, 'checkedAtSource', 'postgresql.clock_timestamp');
        v_capability jsonb := pg_catalog.jsonb_build_object('taskType', 'image.generate', 'mediaType', 'image', 'operation', 'image.generate', 'qualityTiers', pg_catalog.jsonb_build_array('1k'), 'outputCount', 1, 'inputAssets', '[]'::jsonb);
    BEGIN
        IF p_readiness_id IS NULL OR p_task_id IS NULL OR p_task_type IS DISTINCT FROM 'image.generate'
           OR p_logical_model_pk IS NULL OR p_route_snapshot_version IS NULL OR p_route_snapshot_version < 1
           OR p_route_snapshot_hash IS NULL OR p_route_snapshot_hash COLLATE "C" !~ '^[0-9a-f]{64}$'
           OR p_route_snapshot IS NULL OR pg_catalog.jsonb_typeof(p_route_snapshot) IS DISTINCT FROM 'object'
           OR p_capability_snapshot IS DISTINCT FROM v_capability THEN
            RAISE EXCEPTION USING ERRCODE='22023', MESSAGE='WORKFLOW_WORKER_READINESS_CLAIM_INPUT_INVALID';
        END IF;

        SELECT r.* INTO v_row FROM public.workflow_worker_readiness AS r
         WHERE r.id = p_readiness_id FOR UPDATE;
        IF NOT FOUND THEN
            RAISE EXCEPTION USING ERRCODE='P0002', MESSAGE='WORKFLOW_WORKER_READINESS_NOT_FOUND';
        END IF;
        v_now := pg_catalog.clock_timestamp();
        IF v_row.state = 'revoked' THEN
            RAISE EXCEPTION USING ERRCODE='55000', MESSAGE='WORKER_READINESS_REVOKED';
        END IF;
        IF v_row.state = 'expired' OR v_row.lease_expires_at <= v_now THEN
            RAISE EXCEPTION USING ERRCODE='55000', MESSAGE='WORKER_READINESS_EXPIRED';
        END IF;
        IF v_row.state IS DISTINCT FROM 'ready' OR v_row.revoked_at IS NOT NULL
           OR v_row.database_probe IS DISTINCT FROM v_probe
           OR v_row.object_store_probe IS DISTINCT FROM v_probe THEN
            RAISE EXCEPTION USING ERRCODE='55000', MESSAGE='WORKFLOW_WORKER_READINESS_UNAVAILABLE';
        END IF;
        IF v_row.task_type IS DISTINCT FROM p_task_type
           OR v_row.logical_model_pk IS DISTINCT FROM p_logical_model_pk
           OR v_row.route_snapshot_version IS DISTINCT FROM p_route_snapshot_version
           OR v_row.route_snapshot_hash IS DISTINCT FROM p_route_snapshot_hash
           OR v_row.route_snapshot IS DISTINCT FROM p_route_snapshot
           OR v_row.capability_snapshot IS DISTINCT FROM p_capability_snapshot THEN
            RAISE EXCEPTION USING ERRCODE='55000', MESSAGE='WORKER_READINESS_ROUTE_MISMATCH';
        END IF;

        SELECT t.task_type, t.payload, t.logical_model_pk, t.route_snapshot,
               t.route_snapshot_version, t.route_snapshot_hash
          INTO v_task
          FROM public.generation_tasks AS t
         WHERE t.id = p_task_id;
        IF NOT FOUND OR v_task.task_type IS DISTINCT FROM p_task_type
           OR v_task.logical_model_pk IS DISTINCT FROM p_logical_model_pk
           OR v_task.route_snapshot_version IS DISTINCT FROM p_route_snapshot_version
           OR v_task.route_snapshot_hash IS DISTINCT FROM p_route_snapshot_hash
           OR v_task.route_snapshot IS DISTINCT FROM p_route_snapshot
           OR pg_catalog.jsonb_typeof(v_task.payload) IS DISTINCT FROM 'object'
           OR v_task.payload -> 'logicalModelId' IS DISTINCT FROM pg_catalog.to_jsonb(v_row.logical_model_id)
           OR v_task.payload -> 'qualityTier' IS DISTINCT FROM '"1k"'::jsonb
           OR v_task.payload -> 'outputCount' IS DISTINCT FROM '1'::jsonb
           OR pg_catalog.jsonb_typeof(v_task.payload -> 'prompt') IS DISTINCT FROM 'string'
           OR pg_catalog.jsonb_typeof(v_task.payload -> 'aspectRatio') IS DISTINCT FROM 'string'
           OR pg_catalog.jsonb_typeof(v_task.payload -> 'size') IS DISTINCT FROM 'string'
           OR pg_catalog.jsonb_typeof(v_task.payload -> '_workflow') IS DISTINCT FROM 'object'
           -- The trusted submitter derives no material references for image.generate.
           -- Reject all extra payload keys, including any asset IDs/URLs, without a new table grant.
           OR (CASE WHEN pg_catalog.jsonb_typeof(v_task.payload) = 'object' THEN
                (v_task.payload - ARRAY['logicalModelId','prompt','aspectRatio','qualityTier','size','outputCount','_workflow']::text[])
                    IS DISTINCT FROM '{}'::jsonb
              ELSE true END) THEN
            RAISE EXCEPTION USING ERRCODE='55000', MESSAGE='WORKER_READINESS_ROUTE_MISMATCH';
        END IF;
        RETURN true;
    END;
    $fn$ $function$;

    EXECUTE $function$
    CREATE FUNCTION public.workflow_worker_readiness_expire_stale(p_limit integer)
    RETURNS integer
    LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path = pg_catalog AS $fn$
    DECLARE
        v_now timestamp with time zone;
        v_count integer;
    BEGIN
        IF p_limit IS NULL OR p_limit < 1 OR p_limit > 500 THEN
            RAISE EXCEPTION USING ERRCODE='22023', MESSAGE='WORKFLOW_WORKER_READINESS_EXPIRE_LIMIT_INVALID';
        END IF;
        v_now := pg_catalog.clock_timestamp();
        WITH stale AS (
            SELECT r.id, (r.state = 'draining' AND r.drain_deadline <= r.lease_expires_at) AS deadline_reached
              FROM public.workflow_worker_readiness AS r
             WHERE r.state IN ('starting', 'ready', 'draining')
               AND r.lease_expires_at <= v_now
             ORDER BY r.lease_expires_at, r.id
             LIMIT p_limit
             FOR UPDATE SKIP LOCKED
        )
        UPDATE public.workflow_worker_readiness AS r
           SET state = CASE WHEN stale.deadline_reached THEN 'stopped' ELSE 'expired' END,
               stopped_at = CASE WHEN stale.deadline_reached THEN v_now END,
               expired_at = CASE WHEN NOT stale.deadline_reached THEN v_now END,
               drain_deadline = NULL, updated_at = v_now
          FROM stale
         WHERE r.id = stale.id;
        GET DIAGNOSTICS v_count = ROW_COUNT;
        RETURN v_count;
    END;
    $fn$ $function$;

    REVOKE ALL ON FUNCTION public.workflow_worker_readiness_register(text,text,text,uuid,text,integer,text,jsonb,uuid,integer,integer,uuid,uuid,integer,text,text,text,text,jsonb,jsonb,jsonb,integer,integer) FROM PUBLIC;
    REVOKE ALL ON FUNCTION public.workflow_worker_readiness_mark_ready(uuid) FROM PUBLIC;
    REVOKE ALL ON FUNCTION public.workflow_worker_readiness_heartbeat(uuid) FROM PUBLIC;
    REVOKE ALL ON FUNCTION public.workflow_worker_readiness_begin_draining(uuid,timestamp with time zone) FROM PUBLIC;
    REVOKE ALL ON FUNCTION public.workflow_worker_readiness_stop(uuid,text) FROM PUBLIC;
    REVOKE ALL ON FUNCTION public.workflow_worker_readiness_revoke(uuid,text) FROM PUBLIC;
    REVOKE ALL ON FUNCTION public.workflow_worker_readiness_fail(uuid,text) FROM PUBLIC;
    REVOKE ALL ON FUNCTION public.workflow_worker_readiness_admit(text,uuid,integer,text,jsonb,jsonb) FROM PUBLIC;
    REVOKE ALL ON FUNCTION public.workflow_worker_readiness_claim_gate(uuid,uuid,text,uuid,integer,text,jsonb,jsonb) FROM PUBLIC;
    REVOKE ALL ON FUNCTION public.workflow_worker_readiness_expire_stale(integer) FROM PUBLIC;
    REVOKE ALL ON TABLE public.workflow_worker_readiness FROM PUBLIC;

    RESET ROLE;

    SELECT pg_catalog.pg_get_userbyid(c.relowner) INTO actual_owner
      FROM pg_catalog.pg_class AS c
     WHERE c.oid = 'public.workflow_worker_readiness'::pg_catalog.regclass;
    IF actual_owner IS DISTINCT FROM owner_name THEN
        RAISE EXCEPTION USING ERRCODE='42501', MESSAGE='WORKFLOW_WORKER_READINESS_TABLE_OWNER_CHANGED';
    END IF;

    IF EXISTS (
        SELECT 1
          FROM pg_catalog.pg_proc AS p
          JOIN pg_catalog.pg_namespace AS n ON n.oid = p.pronamespace
         WHERE n.nspname = 'public'
           AND p.proname LIKE 'workflow_worker_readiness_%'
           AND pg_catalog.pg_get_userbyid(p.proowner) IS DISTINCT FROM owner_name
    ) THEN
        RAISE EXCEPTION USING ERRCODE='42501', MESSAGE='WORKFLOW_WORKER_READINESS_FUNCTION_OWNER_CHANGED';
    END IF;

    EXECUTE pg_catalog.format('REVOKE CREATE ON SCHEMA public FROM %I', owner_name);
    IF pg_catalog.has_schema_privilege(owner_name, 'public', 'CREATE') THEN
        RAISE EXCEPTION USING ERRCODE='42501', MESSAGE='WORKFLOW_WORKER_READINESS_OWNER_SCHEMA_CREATE_FORBIDDEN';
    END IF;
END;
$workflow_worker_readiness_owner_install$;
