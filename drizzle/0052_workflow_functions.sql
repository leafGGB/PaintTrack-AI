CREATE TABLE "workflow_templates" (
	"template_id" text NOT NULL,
	"template_version" integer NOT NULL,
	"contract_version" integer NOT NULL,
	"display_name" text NOT NULL,
	"public_schema" jsonb NOT NULL,
	"definition" jsonb NOT NULL,
	"definition_hash" text NOT NULL,
	"catalog_policy_version" integer NOT NULL,
	"pricing_policy_version" integer NOT NULL,
	"status" text NOT NULL,
	"created_at" timestamp with time zone DEFAULT clock_timestamp() NOT NULL,
	"published_at" timestamp with time zone,
	"disabled_at" timestamp with time zone,
	CONSTRAINT "workflow_templates_pkey" PRIMARY KEY("template_id","template_version"),
	CONSTRAINT "workflow_templates_versions_check" CHECK ("workflow_templates"."template_version" > 0 AND "workflow_templates"."contract_version" > 0 AND "workflow_templates"."catalog_policy_version" > 0 AND "workflow_templates"."pricing_policy_version" > 0),
	CONSTRAINT "workflow_templates_json_shape_check" CHECK (jsonb_typeof("workflow_templates"."public_schema") = 'object' AND jsonb_typeof("workflow_templates"."definition") = 'object'),
	CONSTRAINT "workflow_templates_definition_hash_check" CHECK ("workflow_templates"."definition_hash" ~ '^[0-9a-f]{64}$'),
	CONSTRAINT "workflow_templates_lifecycle_check" CHECK (
        ("workflow_templates"."status" = 'draft' AND "workflow_templates"."published_at" IS NULL AND "workflow_templates"."disabled_at" IS NULL)
        OR ("workflow_templates"."status" = 'published' AND "workflow_templates"."published_at" IS NOT NULL AND "workflow_templates"."published_at" >= "workflow_templates"."created_at" AND "workflow_templates"."disabled_at" IS NULL)
        OR ("workflow_templates"."status" = 'disabled' AND "workflow_templates"."published_at" IS NOT NULL AND "workflow_templates"."published_at" >= "workflow_templates"."created_at"
            AND "workflow_templates"."disabled_at" IS NOT NULL AND "workflow_templates"."disabled_at" >= "workflow_templates"."published_at"))
);
--> statement-breakpoint
CREATE TABLE "workflow_runs" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"owner_id" uuid NOT NULL,
	"template_id" text NOT NULL,
	"template_version" integer NOT NULL,
	"contract_version" integer NOT NULL,
	"definition_hash" text NOT NULL,
	"catalog_policy_version" integer NOT NULL,
	"pricing_policy_version" integer NOT NULL,
	"task_id" uuid NOT NULL,
	"idempotency_key_hash" text NOT NULL,
	"request_fingerprint" text NOT NULL,
	"output_asset_id" uuid,
	"created_at" timestamp with time zone DEFAULT clock_timestamp() NOT NULL,
	CONSTRAINT "workflow_runs_versions_check" CHECK ("workflow_runs"."template_version" > 0 AND "workflow_runs"."contract_version" > 0 AND "workflow_runs"."catalog_policy_version" > 0 AND "workflow_runs"."pricing_policy_version" > 0),
	CONSTRAINT "workflow_runs_hashes_check" CHECK ("workflow_runs"."definition_hash" ~ '^[0-9a-f]{64}$' AND "workflow_runs"."idempotency_key_hash" ~ '^[0-9a-f]{64}$' AND "workflow_runs"."request_fingerprint" ~ '^[0-9a-f]{64}$')
);
--> statement-breakpoint
ALTER TABLE "workflow_runs" ADD CONSTRAINT "workflow_runs_template_version_fk" FOREIGN KEY ("template_id","template_version") REFERENCES "public"."workflow_templates"("template_id","template_version") ON DELETE restrict ON UPDATE no action;
--> statement-breakpoint
ALTER TABLE "workflow_runs" ADD CONSTRAINT "workflow_runs_task_owner_fk" FOREIGN KEY ("task_id","owner_id") REFERENCES "public"."generation_tasks"("id","owner_id") ON DELETE restrict ON UPDATE no action;
--> statement-breakpoint
ALTER TABLE "workflow_runs" ADD CONSTRAINT "workflow_runs_output_asset_owner_fk" FOREIGN KEY ("output_asset_id","owner_id") REFERENCES "public"."assets"("id","owner_id") ON DELETE restrict ON UPDATE no action;
--> statement-breakpoint
CREATE UNIQUE INDEX "workflow_runs_task_unique" ON "workflow_runs" USING btree ("task_id");
--> statement-breakpoint
CREATE UNIQUE INDEX "workflow_runs_id_owner_unique" ON "workflow_runs" USING btree ("id","owner_id");
--> statement-breakpoint
CREATE UNIQUE INDEX "workflow_runs_owner_key_unique" ON "workflow_runs" USING btree ("owner_id","idempotency_key_hash");
--> statement-breakpoint
CREATE INDEX "workflow_runs_owner_history_idx" ON "workflow_runs" USING btree ("owner_id","created_at" DESC NULLS LAST,"id" DESC NULLS LAST);
--> statement-breakpoint
DO $workflow_owner_install$
DECLARE
    owner_name text := 'pt_workflow_owner_' || pg_catalog.substr(pg_catalog.md5(pg_catalog.current_database()), 1, 16);
    actual_owner text;
BEGIN
    IF NOT pg_catalog.pg_has_role(CURRENT_USER, owner_name, 'SET') THEN
        RAISE EXCEPTION USING ERRCODE='42501', MESSAGE='WORKFLOW_OWNER_SET_FORBIDDEN';
    END IF;

    EXECUTE pg_catalog.format('GRANT USAGE, CREATE ON SCHEMA public TO %I', owner_name);
    EXECUTE pg_catalog.format('GRANT SELECT(id,owner_id,task_type,idempotency_key,status,result,payload) ON public.generation_tasks TO %I', owner_name);
    EXECUTE pg_catalog.format('GRANT SELECT(id,owner_id,media_type,status,deleted_at,metadata) ON public.assets TO %I', owner_name);
    EXECUTE pg_catalog.format('ALTER TABLE public.workflow_templates OWNER TO %I', owner_name);
    EXECUTE pg_catalog.format('ALTER TABLE public.workflow_runs OWNER TO %I', owner_name);
    -- ALTER TABLE OWNER also transfers its indexes; no separate index-owner switch is needed.
    EXECUTE pg_catalog.format('SET ROLE %I', owner_name);

    EXECUTE $function$
CREATE FUNCTION public.workflow_templates_guard_update()
RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog AS $fn$
BEGIN
    IF TG_OP = 'DELETE' THEN
        RAISE EXCEPTION USING ERRCODE='23514', MESSAGE='WORKFLOW_TEMPLATE_DELETE_FORBIDDEN';
    END IF;
    IF OLD.status = 'draft'
       AND NEW.status = 'draft' THEN
        RETURN NEW;
    END IF;
    IF OLD.status = 'draft'
       AND NEW.status = 'published'
       AND NEW.published_at IS NOT NULL
       AND NEW.published_at >= OLD.created_at
       AND NEW.disabled_at IS NULL
       AND (pg_catalog.to_jsonb(NEW) - ARRAY['status','published_at'])
           = (pg_catalog.to_jsonb(OLD) - ARRAY['status','published_at']) THEN
        RETURN NEW;
    END IF;
    IF OLD.status = 'published'
       AND NEW.status = 'disabled'
       AND NEW.disabled_at IS NOT NULL
       AND NEW.disabled_at >= OLD.published_at
       AND (pg_catalog.to_jsonb(NEW) - ARRAY['status','disabled_at'])
           = (pg_catalog.to_jsonb(OLD) - ARRAY['status','disabled_at']) THEN
        RETURN NEW;
    END IF;
    RAISE EXCEPTION USING ERRCODE='23514', MESSAGE='WORKFLOW_TEMPLATE_VERSION_IMMUTABLE';
END
$fn$
$function$;

CREATE TRIGGER workflow_templates_guard_update
BEFORE UPDATE OR DELETE ON public.workflow_templates
FOR EACH ROW EXECUTE FUNCTION public.workflow_templates_guard_update();

-- The published seed must not depend on the evaluation order of two wall-clock reads.
EXECUTE $seed$
INSERT INTO public.workflow_templates (
    template_id, template_version, contract_version, display_name, public_schema, definition,
    definition_hash, catalog_policy_version, pricing_policy_version, status, created_at, published_at
) VALUES (
    'builtin.image.basic', 1, 1, '基础图片生成',
    $json${"type":"object","additionalProperties":false,"required":["inputs","selection"],"properties":{"inputs":{"type":"object","additionalProperties":false,"required":["prompt"],"properties":{"prompt":{"type":"string","minLength":1,"maxLength":4096},"aspectRatio":{"type":"string","enum":["1:1","16:9","9:16","4:3","3:4"],"default":"1:1"},"qualityTier":{"type":"string","enum":["1k","2k","4k"],"default":"1k"}}},"selection":{"type":"object","additionalProperties":false,"required":["logicalModelId"],"properties":{"logicalModelId":{"type":"string","pattern":"^[a-z0-9][a-z0-9._-]{1,127}$"}}}}}$json$::jsonb,
    $json${"contractVersion":1,"templateId":"builtin.image.basic","templateVersion":1,"catalogPolicyVersion":1,"pricingPolicyVersion":1,"nodes":[{"id":"prompt","type":"input.text","outputs":{"text":{"type":"text"}}},{"id":"generate","type":"model.image.generate","taskType":"image.generate","modelPolicy":{"kind":"current_enabled_catalog","mediaType":"image","operation":"image.generate"},"inputs":{"prompt":{"ref":"prompt.text"}},"parameters":{"aspectRatio":{"source":"input","default":"1:1","enum":["1:1","16:9","9:16","4:3","3:4"]},"qualityTier":{"source":"input","default":"1k","enum":["1k","2k","4k"]},"outputCount":1},"outputs":{"asset":{"type":"image_asset"}}},{"id":"result","type":"output.asset","inputs":{"asset":{"ref":"generate.asset"}}}],"edges":[{"source":"prompt","sourcePort":"text","target":"generate","targetPort":"prompt"},{"source":"generate","sourcePort":"asset","target":"result","targetPort":"asset"}],"output":{"nodeId":"result","port":"asset","type":"image_asset"},"limits":{"maxNodes":3,"maxEdges":2,"maxProviderCalls":1,"maxOutputAssets":1,"maxPromptChars":4096}}$json$::jsonb,
    'defab2c37b66686557e011fb93a0ad744cf2ba9d79d35b2c53418e7c86321c0d', 1, 1, 'published', $1, $1
);
$seed$ USING pg_catalog.clock_timestamp();

CREATE FUNCTION public.workflow_templates_public_read()
RETURNS TABLE (
    template_id text,
    template_version integer,
    contract_version integer,
    display_name text,
    public_schema jsonb,
    definition_hash text,
    catalog_policy_version integer,
    pricing_policy_version integer,
    published_at timestamp with time zone
)
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = pg_catalog AS $fn$
    SELECT t.template_id, t.template_version, t.contract_version, t.display_name,
           t.public_schema, t.definition_hash, t.catalog_policy_version,
           t.pricing_policy_version, t.published_at
      FROM public.workflow_templates AS t
     WHERE t.status = 'published'
     ORDER BY t.template_id, t.template_version DESC
$fn$;

CREATE FUNCTION public.workflow_template_for_execution(p_template_id text, p_template_version integer)
RETURNS TABLE (
    template_id text,
    template_version integer,
    contract_version integer,
    display_name text,
    public_schema jsonb,
    definition jsonb,
    definition_hash text,
    catalog_policy_version integer,
    pricing_policy_version integer
)
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = pg_catalog AS $fn$
    SELECT t.template_id, t.template_version, t.contract_version, t.display_name,
           t.public_schema, t.definition, t.definition_hash,
           t.catalog_policy_version, t.pricing_policy_version
      FROM public.workflow_templates AS t
     WHERE t.template_id = p_template_id
       AND t.template_version = p_template_version
       AND t.status = 'published'
$fn$;

CREATE FUNCTION public.workflow_run_create(
    p_owner_id uuid,
    p_template_id text,
    p_template_version integer,
    p_task_id uuid,
    p_idempotency_key text,
    p_idempotency_key_hash text,
    p_request_fingerprint text,
    p_replay_only boolean
)
RETURNS TABLE (run_id uuid, task_id uuid, output_asset_id uuid, replayed boolean)
LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path = pg_catalog AS $fn$
DECLARE
    template_row record;
    task_row record;
    prior_row record;
    expected_definition_hash text;
    is_replay boolean := false;
    inserted_id uuid;
BEGIN
    IF p_owner_id IS NULL OR p_task_id IS NULL
       OR p_template_id IS NULL OR p_template_id COLLATE "C" !~ '^[a-z0-9][a-z0-9._-]{1,127}$'
       OR p_template_version IS NULL OR p_template_version < 1
       OR p_idempotency_key IS NULL OR p_idempotency_key COLLATE "C" !~ '^[A-Za-z0-9._:-]{8,128}$'
       OR p_idempotency_key_hash IS NULL OR p_idempotency_key_hash COLLATE "C" !~ '^[0-9a-f]{64}$'
       OR p_request_fingerprint IS NULL OR p_request_fingerprint COLLATE "C" !~ '^[0-9a-f]{64}$'
       OR p_replay_only IS NULL
       OR p_idempotency_key_hash IS DISTINCT FROM pg_catalog.encode(
            pg_catalog.sha256(pg_catalog.convert_to(p_idempotency_key, 'UTF8')), 'hex') THEN
        RAISE EXCEPTION USING ERRCODE='22023', MESSAGE='WORKFLOW_RUN_INPUT_INVALID';
    END IF;

    PERFORM pg_catalog.pg_advisory_xact_lock(
        pg_catalog.hashtextextended(p_owner_id::text || ':' || p_idempotency_key, 625));

    SELECT r.id, r.task_id, r.output_asset_id, r.request_fingerprint,
           r.template_id, r.template_version, r.definition_hash
      INTO prior_row
      FROM public.workflow_runs AS r
     WHERE r.owner_id = p_owner_id AND r.idempotency_key_hash = p_idempotency_key_hash
     FOR UPDATE;
    IF FOUND THEN
        IF prior_row.request_fingerprint IS DISTINCT FROM p_request_fingerprint
           OR prior_row.template_id IS DISTINCT FROM p_template_id
           OR prior_row.template_version IS DISTINCT FROM p_template_version
           OR prior_row.task_id IS DISTINCT FROM p_task_id THEN
            RAISE EXCEPTION USING ERRCODE='23505', MESSAGE='WORKFLOW_RUN_IDEMPOTENCY_CONFLICT';
        END IF;
        expected_definition_hash := prior_row.definition_hash;
        is_replay := true;
    ELSE
        IF p_replay_only THEN
            RAISE EXCEPTION USING ERRCODE='23505', MESSAGE='WORKFLOW_RUN_IDEMPOTENCY_CONFLICT';
        END IF;
        SELECT t.contract_version, t.definition_hash, t.catalog_policy_version, t.pricing_policy_version
          INTO template_row
          FROM public.workflow_templates AS t
         WHERE t.template_id = p_template_id
           AND t.template_version = p_template_version
           AND t.status = 'published'
         FOR SHARE;
        IF NOT FOUND THEN
            RAISE EXCEPTION USING ERRCODE='P0002', MESSAGE='WORKFLOW_TEMPLATE_UNAVAILABLE';
        END IF;
        expected_definition_hash := template_row.definition_hash;
    END IF;

    SELECT t.task_type, t.status, t.idempotency_key, t.result, t.payload
      INTO task_row
      FROM public.generation_tasks AS t
     WHERE t.id = p_task_id AND t.owner_id = p_owner_id;
    IF NOT FOUND THEN
        RAISE EXCEPTION USING ERRCODE='P0002', MESSAGE='WORKFLOW_TASK_NOT_FOUND';
    END IF;
    -- Group the SQL CASE so its THEN cannot terminate the enclosing PL/pgSQL IF condition.
    IF task_row.task_type IS DISTINCT FROM 'image.generate'
       OR (NOT is_replay AND (task_row.status IS DISTINCT FROM 'queued' OR task_row.result IS NOT NULL))
       OR task_row.idempotency_key IS DISTINCT FROM p_idempotency_key
       OR (CASE
            WHEN pg_catalog.jsonb_typeof(task_row.payload) = 'object'
             AND pg_catalog.jsonb_typeof(task_row.payload -> '_workflow') = 'object'
            THEN (SELECT pg_catalog.count(*)
                    FROM pg_catalog.jsonb_object_keys(task_row.payload -> '_workflow')) <> 6
            ELSE true
          END)
       OR task_row.payload -> '_workflow' -> 'ownerId' IS DISTINCT FROM pg_catalog.to_jsonb(p_owner_id::text)
       OR task_row.payload -> '_workflow' -> 'templateId' IS DISTINCT FROM pg_catalog.to_jsonb(p_template_id)
       OR task_row.payload -> '_workflow' -> 'templateVersion' IS DISTINCT FROM pg_catalog.to_jsonb(p_template_version)
       OR task_row.payload -> '_workflow' -> 'definitionHash' IS DISTINCT FROM pg_catalog.to_jsonb(expected_definition_hash)
       OR task_row.payload -> '_workflow' -> 'requestFingerprint' IS DISTINCT FROM pg_catalog.to_jsonb(p_request_fingerprint)
       OR task_row.payload -> '_workflow' -> 'idempotencyKeyHash' IS DISTINCT FROM pg_catalog.to_jsonb(p_idempotency_key_hash) THEN
        RAISE EXCEPTION USING ERRCODE='23514', MESSAGE='WORKFLOW_TASK_MISMATCH';
    END IF;

    IF is_replay THEN
        RETURN QUERY SELECT prior_row.id, prior_row.task_id, prior_row.output_asset_id, true;
        RETURN;
    END IF;

    INSERT INTO public.workflow_runs (
        owner_id, template_id, template_version, contract_version, definition_hash,
        catalog_policy_version, pricing_policy_version, task_id,
        idempotency_key_hash, request_fingerprint
    ) VALUES (
        p_owner_id, p_template_id, p_template_version, template_row.contract_version,
        template_row.definition_hash, template_row.catalog_policy_version,
        template_row.pricing_policy_version, p_task_id,
        p_idempotency_key_hash, p_request_fingerprint
    ) RETURNING id INTO inserted_id;

    RETURN QUERY SELECT inserted_id, p_task_id, NULL::uuid, false;
END
$fn$;

CREATE FUNCTION public.workflow_runs_read(
    p_owner_id uuid,
    p_run_id uuid DEFAULT NULL,
    p_before_created_at timestamp with time zone DEFAULT NULL,
    p_before_id uuid DEFAULT NULL,
    p_limit integer DEFAULT 26
)
RETURNS TABLE (
    run_id uuid,
    template_id text,
    template_version integer,
    contract_version integer,
    definition_hash text,
    catalog_policy_version integer,
    pricing_policy_version integer,
    task_id uuid,
    output_asset_id uuid,
    created_at timestamp with time zone
)
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = pg_catalog AS $fn$
BEGIN
    IF p_owner_id IS NULL OR p_limit IS NULL OR p_limit < 1 OR p_limit > 101
       OR (p_run_id IS NOT NULL AND (p_before_created_at IS NOT NULL OR p_before_id IS NOT NULL))
       OR (p_run_id IS NULL AND ((p_before_created_at IS NULL) <> (p_before_id IS NULL))) THEN
        RAISE EXCEPTION USING ERRCODE='22023', MESSAGE='WORKFLOW_RUN_READ_INVALID';
    END IF;

    RETURN QUERY
    SELECT r.id, r.template_id, r.template_version, r.contract_version,
           r.definition_hash, r.catalog_policy_version, r.pricing_policy_version,
           r.task_id, r.output_asset_id, r.created_at
      FROM public.workflow_runs AS r
     WHERE r.owner_id = p_owner_id
       AND (p_run_id IS NULL OR r.id = p_run_id)
       AND (p_before_created_at IS NULL OR (r.created_at, r.id) < (p_before_created_at, p_before_id))
     ORDER BY r.created_at DESC, r.id DESC
     LIMIT CASE WHEN p_run_id IS NULL THEN p_limit ELSE 1 END;
END
$fn$;

CREATE FUNCTION public.workflow_run_attach_output(
    p_owner_id uuid,
    p_task_id uuid,
    p_asset_id uuid
)
RETURNS TABLE (run_id uuid, output_asset_id uuid, attached boolean)
LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path = pg_catalog AS $fn$
DECLARE
    run_row record;
    task_row record;
BEGIN
    IF p_owner_id IS NULL OR p_task_id IS NULL OR p_asset_id IS NULL THEN
        RAISE EXCEPTION USING ERRCODE='22023', MESSAGE='WORKFLOW_OUTPUT_INPUT_INVALID';
    END IF;

    -- task_id is unique; neither the Worker nor its caller supplies a run ID.
    SELECT r.id, r.output_asset_id, r.template_id, r.template_version, r.definition_hash,
           r.idempotency_key_hash, r.request_fingerprint
      INTO run_row
      FROM public.workflow_runs AS r
     WHERE r.task_id = p_task_id AND r.owner_id = p_owner_id
     FOR UPDATE;
    IF NOT FOUND THEN
        RAISE EXCEPTION USING ERRCODE='P0002', MESSAGE='WORKFLOW_RUN_NOT_FOUND';
    END IF;

    IF run_row.output_asset_id IS NOT NULL THEN
        IF run_row.output_asset_id <> p_asset_id THEN
            RAISE EXCEPTION USING ERRCODE='23505', MESSAGE='WORKFLOW_OUTPUT_ALREADY_ATTACHED';
        END IF;
        -- Replaying an established link does not resurrect a later deleted asset.
        RETURN QUERY SELECT run_row.id, run_row.output_asset_id, false;
        RETURN;
    END IF;

    SELECT t.task_type, t.status, t.result, t.payload -> '_workflow' AS marker
      INTO task_row
      FROM public.generation_tasks AS t
     WHERE t.id = p_task_id AND t.owner_id = p_owner_id;
    IF NOT FOUND OR task_row.task_type IS DISTINCT FROM 'image.generate'
       OR task_row.status IS DISTINCT FROM 'succeeded'
       OR task_row.marker IS DISTINCT FROM pg_catalog.jsonb_build_object(
           'ownerId', p_owner_id, 'templateId', run_row.template_id,
           'templateVersion', run_row.template_version, 'definitionHash', run_row.definition_hash,
           'idempotencyKeyHash', run_row.idempotency_key_hash, 'requestFingerprint', run_row.request_fingerprint
       )
       OR task_row.result ->> 'kind' IS DISTINCT FROM 'asset'
       OR task_row.result ->> 'mediaType' IS DISTINCT FROM 'image'
       OR task_row.result ->> 'archive' IS DISTINCT FROM 'ready'
       OR task_row.result ->> 'assetId' IS DISTINCT FROM p_asset_id::text THEN
        RAISE EXCEPTION USING ERRCODE='23514', MESSAGE='WORKFLOW_OUTPUT_TASK_RESULT_MISMATCH';
    END IF;

    -- In the completion path the archive row was inserted in this transaction and is not visible to cleanup yet.
    PERFORM 1 FROM public.assets AS a
     WHERE a.id = p_asset_id AND a.owner_id = p_owner_id
       AND a.status = 'ready' AND a.media_type = 'image' AND a.deleted_at IS NULL
       AND a.metadata ->> 'source' = 'provider' AND a.metadata ->> 'taskId' = p_task_id::text;
    IF NOT FOUND THEN
        RAISE EXCEPTION USING ERRCODE='23514', MESSAGE='WORKFLOW_OUTPUT_ASSET_UNAVAILABLE';
    END IF;

    UPDATE public.workflow_runs AS r
       SET output_asset_id = p_asset_id
     WHERE r.id = run_row.id AND r.owner_id = p_owner_id AND r.output_asset_id IS NULL;
    IF NOT FOUND THEN
        RAISE EXCEPTION USING ERRCODE='40001', MESSAGE='WORKFLOW_OUTPUT_ATTACH_CONFLICT';
    END IF;
    RETURN QUERY SELECT run_row.id, p_asset_id, true;
END
$fn$;

REVOKE ALL ON FUNCTION public.workflow_templates_guard_update() FROM PUBLIC;
REVOKE ALL ON FUNCTION public.workflow_templates_public_read() FROM PUBLIC;
REVOKE ALL ON FUNCTION public.workflow_template_for_execution(text, integer) FROM PUBLIC;
REVOKE ALL ON FUNCTION public.workflow_run_create(uuid, text, integer, uuid, text, text, text, boolean) FROM PUBLIC;
REVOKE ALL ON FUNCTION public.workflow_runs_read(uuid, uuid, timestamp with time zone, uuid, integer) FROM PUBLIC;
REVOKE ALL ON FUNCTION public.workflow_run_attach_output(uuid, uuid, uuid) FROM PUBLIC;
REVOKE ALL ON public.workflow_templates, public.workflow_runs FROM PUBLIC;

RESET ROLE;

SELECT pg_catalog.pg_get_userbyid(c.relowner) INTO actual_owner
  FROM pg_catalog.pg_class AS c
 WHERE c.oid = 'public.workflow_templates'::pg_catalog.regclass;
IF actual_owner IS DISTINCT FROM owner_name THEN
    RAISE EXCEPTION USING ERRCODE='42501', MESSAGE='WORKFLOW_TEMPLATE_TABLE_OWNER_CHANGED';
END IF;
SELECT pg_catalog.pg_get_userbyid(c.relowner) INTO actual_owner
  FROM pg_catalog.pg_class AS c
 WHERE c.oid = 'public.workflow_runs'::pg_catalog.regclass;
IF actual_owner IS DISTINCT FROM owner_name THEN
    RAISE EXCEPTION USING ERRCODE='42501', MESSAGE='WORKFLOW_RUN_TABLE_OWNER_CHANGED';
END IF;

IF EXISTS (
    SELECT 1
      FROM pg_catalog.pg_proc AS p
      JOIN pg_catalog.pg_namespace AS n ON n.oid = p.pronamespace
     WHERE n.nspname = 'public'
       AND p.oid IN (
           'public.workflow_templates_guard_update()'::pg_catalog.regprocedure,
           'public.workflow_templates_public_read()'::pg_catalog.regprocedure,
           'public.workflow_template_for_execution(text,integer)'::pg_catalog.regprocedure,
           'public.workflow_run_create(uuid,text,integer,uuid,text,text,text,boolean)'::pg_catalog.regprocedure,
           'public.workflow_runs_read(uuid,uuid,timestamp with time zone,uuid,integer)'::pg_catalog.regprocedure,
           'public.workflow_run_attach_output(uuid,uuid,uuid)'::pg_catalog.regprocedure
       )
       AND pg_catalog.pg_get_userbyid(p.proowner) IS DISTINCT FROM owner_name
) THEN
    RAISE EXCEPTION USING ERRCODE='42501', MESSAGE='WORKFLOW_FUNCTION_OWNER_CHANGED';
END IF;

EXECUTE pg_catalog.format('REVOKE CREATE ON SCHEMA public FROM %I', owner_name);
IF pg_catalog.has_schema_privilege(owner_name, 'public', 'CREATE') THEN
    RAISE EXCEPTION USING ERRCODE='42501', MESSAGE='WORKFLOW_OWNER_SCHEMA_CREATE_FORBIDDEN';
END IF;
END
$workflow_owner_install$;
