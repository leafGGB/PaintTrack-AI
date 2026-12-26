ALTER TABLE "pricing_versions" DROP CONSTRAINT "pricing_versions_time_check";--> statement-breakpoint
ALTER TABLE "pricing_versions" ADD COLUMN "publication_mode" text DEFAULT 'scheduled' NOT NULL;--> statement-breakpoint
ALTER TABLE "pricing_versions" ADD COLUMN "publication_intent" jsonb;--> statement-breakpoint
ALTER TABLE "pricing_versions" ADD COLUMN "publication_audit" jsonb;--> statement-breakpoint
ALTER TABLE "pricing_versions" ADD CONSTRAINT "pricing_versions_publication_check" CHECK (("pricing_versions"."publication_mode" = 'scheduled' AND mod("pricing_versions"."effective_from_us", 1000000) = 0 AND "pricing_versions"."publication_intent" IS NULL AND "pricing_versions"."publication_audit" IS NULL) OR ("pricing_versions"."publication_mode" = 'immediate' AND "pricing_versions"."effective_from_us" = "pricing_versions"."published_at_us" AND "pricing_versions"."cancelled_at_us" IS NULL AND "pricing_versions"."publication_intent" IS NOT NULL AND jsonb_typeof("pricing_versions"."publication_intent") = 'object' AND "pricing_versions"."publication_audit" IS NOT NULL AND jsonb_typeof("pricing_versions"."publication_audit") = 'object'));--> statement-breakpoint
ALTER TABLE "pricing_versions" ADD CONSTRAINT "pricing_versions_time_check" CHECK ("pricing_versions"."published_at_us" BETWEEN 0 AND 253402300799999999 AND "pricing_versions"."published_at_us" = trunc("pricing_versions"."published_at_us") AND "pricing_versions"."effective_from_us" BETWEEN "pricing_versions"."published_at_us" AND 253402300799999999 AND ("pricing_versions"."revoked_at_us" IS NULL OR ("pricing_versions"."revoked_at_us" BETWEEN "pricing_versions"."published_at_us" AND 253402300799999999 AND "pricing_versions"."revoked_at_us" = trunc("pricing_versions"."revoked_at_us"))) AND ("pricing_versions"."cancelled_at_us" IS NULL OR ("pricing_versions"."cancelled_at_us" >= "pricing_versions"."published_at_us" AND "pricing_versions"."cancelled_at_us" < "pricing_versions"."effective_from_us" AND "pricing_versions"."cancelled_at_us" = trunc("pricing_versions"."cancelled_at_us"))) AND NOT ("pricing_versions"."revoked_at_us" IS NOT NULL AND "pricing_versions"."cancelled_at_us" IS NOT NULL));
--> statement-breakpoint
DO $install$
DECLARE
    owner_name text := 'pt_ledger_owner_' || substr(md5(current_database()), 1, 16);
    acl record;
BEGIN
    IF NOT pg_catalog.pg_has_role(current_user, owner_name, 'SET') THEN
        RAISE EXCEPTION USING ERRCODE='42501', MESSAGE='LEDGER_OWNER_NOT_PREPARED';
    END IF;
    EXECUTE format('GRANT CREATE ON SCHEMA public TO %I', owner_name);
    EXECUTE format('SET LOCAL ROLE %I', owner_name);
    EXECUTE $guard$
CREATE OR REPLACE FUNCTION public.pricing_guard_version() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, pg_temp AS $fn$
DECLARE
    model record;
    sampled numeric;
    expected text[];
    actual text[];
    targets uuid[];
    changed integer;
BEGIN
    PERFORM pg_advisory_xact_lock(hashtextextended(NEW.logical_model_pk::text, 626));
    SELECT id,logical_model_id,catalog_version,media_type INTO model FROM public.logical_models WHERE id=NEW.logical_model_pk;
    IF NOT FOUND THEN RAISE EXCEPTION USING ERRCODE='23514', MESSAGE='PRICING_MODEL_REQUIRED'; END IF;
    sampled := trunc(extract(epoch FROM clock_timestamp()) * 1000000);
    IF TG_OP='INSERT' THEN
        IF NEW.config->>'modelId' IS DISTINCT FROM model.logical_model_id
            OR NEW.config->>'modelVersion' IS DISTINCT FROM model.catalog_version::text
            OR NEW.config->>'pricingVersion' IS DISTINCT FROM NEW.pricing_version
            OR NEW.revoked_at_us IS NOT NULL OR NEW.cancelled_at_us IS NOT NULL THEN
            RAISE EXCEPTION USING ERRCODE='23514', MESSAGE='PRICING_PUBLISH_INVALID';
        END IF;
        IF NEW.publication_mode='scheduled' THEN
            IF NEW.effective_from_us <= sampled THEN
                RAISE EXCEPTION USING ERRCODE='23514', MESSAGE='PRICING_PUBLISH_INVALID';
            END IF;
        ELSIF NEW.publication_mode='immediate' THEN
            IF NOT COALESCE((model.media_type='image' AND NEW.config->>'templateType' IN ('image_unit_quantity','image_resolution_quantity'))
                OR (model.media_type='video' AND NEW.config->>'templateType'='video_duration_fps'), false)
                OR jsonb_typeof(NEW.publication_intent) IS DISTINCT FROM 'object'
                OR jsonb_typeof(NEW.publication_intent->'reason') IS DISTINCT FROM 'string'
                OR length(btrim(NEW.publication_intent->>'reason')) NOT BETWEEN 1 AND 1000
                OR jsonb_typeof(NEW.publication_intent->'cancelScheduledVersions') IS DISTINCT FROM 'array'
                OR NEW.publication_intent - 'reason' - 'cancelScheduledVersions' <> '{}'::jsonb THEN
                RAISE EXCEPTION USING ERRCODE='23514', MESSAGE='PRICING_PUBLISH_INVALID';
            END IF;
            IF jsonb_array_length(NEW.publication_intent->'cancelScheduledVersions') > 10000 OR EXISTS (
                SELECT 1 FROM jsonb_array_elements(NEW.publication_intent->'cancelScheduledVersions') AS item(value)
                WHERE jsonb_typeof(value) <> 'string' OR (value #>> '{}') !~ '^[A-Za-z0-9][A-Za-z0-9._:/-]{0,127}$') THEN
                RAISE EXCEPTION USING ERRCODE='23514', MESSAGE='PRICING_PUBLISH_INVALID';
            END IF;
            SELECT ARRAY(SELECT value FROM jsonb_array_elements_text(NEW.publication_intent->'cancelScheduledVersions') AS item(value) ORDER BY value COLLATE "C") INTO expected;
            IF EXISTS (SELECT 1 FROM public.pricing_versions AS v WHERE v.logical_model_pk=NEW.logical_model_pk AND v.published_at_us >= sampled) THEN
                RAISE EXCEPTION USING ERRCODE='23514', MESSAGE='PRICING_CLOCK_CONFLICT';
            END IF;
            SELECT coalesce(array_agg(v.pricing_version ORDER BY v.pricing_version COLLATE "C"), ARRAY[]::text[]),
                   coalesce(array_agg(v.id ORDER BY v.pricing_version COLLATE "C"), ARRAY[]::uuid[])
              INTO actual, targets FROM public.pricing_versions AS v
             WHERE v.logical_model_pk=NEW.logical_model_pk AND v.publication_mode='scheduled'
               AND v.effective_from_us>sampled AND v.cancelled_at_us IS NULL AND v.revoked_at_us IS NULL;
            IF actual IS DISTINCT FROM expected THEN
                RAISE EXCEPTION USING ERRCODE='23514', MESSAGE='SCHEDULE_CONFLICT';
            END IF;
            UPDATE public.pricing_versions SET cancelled_at_us=sampled WHERE id=ANY(targets);
            GET DIAGNOSTICS changed = ROW_COUNT;
            IF changed <> cardinality(targets) THEN
                RAISE EXCEPTION USING ERRCODE='23514', MESSAGE='SCHEDULE_CONFLICT';
            END IF;
            NEW.effective_from_us := sampled;
            NEW.publication_intent := jsonb_build_object('reason', btrim(NEW.publication_intent->>'reason'), 'cancelScheduledVersions', expected);
            NEW.publication_audit := jsonb_build_object('actor', session_user, 'cancelledVersionIds', targets);
        ELSE
            RAISE EXCEPTION USING ERRCODE='23514', MESSAGE='PRICING_PUBLISH_INVALID';
        END IF;
        NEW.published_at_us := sampled;
    ELSE
        IF (to_jsonb(NEW) - 'revoked_at_us' - 'cancelled_at_us') IS DISTINCT FROM
            (to_jsonb(OLD) - 'revoked_at_us' - 'cancelled_at_us')
            OR OLD.revoked_at_us IS NOT NULL OR OLD.cancelled_at_us IS NOT NULL
            OR (NEW.revoked_at_us IS NULL) = (NEW.cancelled_at_us IS NULL) THEN
            RAISE EXCEPTION USING ERRCODE='42501', MESSAGE='PRICING_VERSION_IMMUTABLE';
        END IF;
        IF NEW.cancelled_at_us IS NOT NULL THEN
            IF sampled >= OLD.effective_from_us THEN
                RAISE EXCEPTION USING ERRCODE='23514', MESSAGE='PRICING_CANCEL_TOO_LATE';
            END IF;
            NEW.cancelled_at_us := sampled;
        ELSE NEW.revoked_at_us := sampled;
        END IF;
    END IF;
    RETURN NEW;
END;
$fn$;
$guard$;
    EXECUTE $publish$
CREATE FUNCTION public.pricing_publish_immediate(p_model uuid, p_config jsonb, p_hash text, p_intent jsonb)
RETURNS TABLE(id uuid, publication_mode text, config_hash text, published_at_us numeric, effective_from_us numeric)
LANGUAGE plpgsql VOLATILE SECURITY INVOKER SET search_path = pg_catalog, pg_temp AS $fn$
DECLARE
    prior public.pricing_versions%ROWTYPE;
BEGIN
    PERFORM pg_advisory_xact_lock(hashtextextended(p_model::text, 626));
    SELECT v.* INTO prior FROM public.pricing_versions AS v
     WHERE v.logical_model_pk=p_model AND v.pricing_version=p_config->>'pricingVersion';
    IF FOUND THEN
        IF prior.publication_mode <> 'immediate' OR prior.config IS DISTINCT FROM p_config
            OR prior.config_hash IS DISTINCT FROM p_hash OR prior.publication_intent IS DISTINCT FROM p_intent THEN
            RAISE EXCEPTION USING ERRCODE='23514', MESSAGE='VERSION_CONFLICT';
        END IF;
        RETURN QUERY SELECT prior.id, prior.publication_mode, prior.config_hash, prior.published_at_us, prior.effective_from_us;
        RETURN;
    END IF;
    RETURN QUERY INSERT INTO public.pricing_versions AS v
        (logical_model_pk,pricing_version,config,config_hash,publication_mode,publication_intent)
        VALUES (p_model,p_config->>'pricingVersion',p_config,p_hash,'immediate',p_intent)
        RETURNING v.id,v.publication_mode,v.config_hash,v.published_at_us,v.effective_from_us;
END;
$fn$;
$publish$;
    REVOKE ALL ON FUNCTION public.pricing_publish_immediate(uuid,jsonb,text,jsonb) FROM PUBLIC;
    -- OUT columns change the return type. Migrate the existing EXECUTE ACL,
    -- not a guessed list of role names; no new principal can read pricing.
    ALTER FUNCTION public.pricing_versions_for_submission(uuid) RENAME TO pricing_versions_for_submission_0048;
    EXECUTE $projection$
CREATE FUNCTION public.pricing_versions_for_submission(p_logical_model_pk uuid)
RETURNS TABLE(id uuid, pricing_version text, config jsonb, config_hash text,
              effective_from_us numeric, published_at_us numeric, revoked_at_us numeric, cancelled_at_us numeric,
              publication_mode text)
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = pg_catalog, pg_temp AS $fn$
    SELECT v.id,v.pricing_version,v.config,v.config_hash,v.effective_from_us,v.published_at_us,
           v.revoked_at_us,v.cancelled_at_us,v.publication_mode
      FROM public.pricing_versions AS v WHERE v.logical_model_pk=p_logical_model_pk ORDER BY v.effective_from_us;
$fn$;
$projection$;
    REVOKE ALL ON FUNCTION public.pricing_versions_for_submission(uuid) FROM PUBLIC;
    FOR acl IN SELECT r.rolname, a.is_grantable
        FROM pg_proc AS p CROSS JOIN LATERAL aclexplode(p.proacl) AS a
        JOIN pg_roles AS r ON r.oid=a.grantee
        WHERE p.oid='public.pricing_versions_for_submission_0048(uuid)'::regprocedure
            AND a.privilege_type='EXECUTE' AND a.grantee<>p.proowner
    LOOP
        EXECUTE format('GRANT EXECUTE ON FUNCTION public.pricing_versions_for_submission(uuid) TO %I%s',
            acl.rolname, CASE WHEN acl.is_grantable THEN ' WITH GRANT OPTION' ELSE '' END);
    END LOOP;
    DROP FUNCTION public.pricing_versions_for_submission_0048(uuid);
    RESET ROLE;
    EXECUTE format('REVOKE CREATE ON SCHEMA public FROM %I', owner_name);
END;
$install$;
