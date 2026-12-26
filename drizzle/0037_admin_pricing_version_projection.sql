DO $guard$
DECLARE owner_name text := 'pt_admin_pricing_owner_' || pg_catalog.substr(pg_catalog.md5(pg_catalog.current_database()), 1, 16);
BEGIN
    IF NOT EXISTS (SELECT 1 FROM pg_catalog.pg_roles WHERE rolname = owner_name AND NOT rolcanlogin
        AND NOT rolinherit AND NOT rolsuper AND NOT rolcreatedb AND NOT rolcreaterole
        AND NOT rolreplication AND NOT rolbypassrls)
        OR NOT pg_catalog.pg_has_role(CURRENT_USER, owner_name, 'SET') THEN
        RAISE EXCEPTION USING ERRCODE = '42501', MESSAGE = 'ADMIN_PRICING_OWNER_NOT_PREPARED';
    END IF;
END
$guard$;
--> statement-breakpoint
CREATE FUNCTION public.admin_pricing_tier_summary(p_config jsonb, p_media text)
RETURNS jsonb LANGUAGE plpgsql IMMUTABLE SET search_path = pg_catalog, pg_temp AS $summary$
DECLARE
    template text := p_config->>'templateType';
    items jsonb;
    item jsonb;
    dimensions text[] := ARRAY[]::text[];
    fps_values numeric[] := ARRAY[]::numeric[];
    resolution text;
    fps numeric;
    max_count numeric;
    min_duration numeric;
    max_duration numeric;
BEGIN
    IF template IS NULL OR template NOT IN ('image_resolution_quantity', 'video_duration_fps') THEN
        RETURN NULL;
    END IF;
    IF template = 'image_resolution_quantity' AND p_media = 'image' THEN
        items := p_config->'resolutions';
        IF jsonb_typeof(items) IS DISTINCT FROM 'array'
            OR jsonb_typeof(p_config->'maxOutputCount') IS DISTINCT FROM 'number' THEN
            RAISE data_exception USING MESSAGE = 'ADMIN_PRICING_SUMMARY_INVALID';
        END IF;
        max_count := (p_config->>'maxOutputCount')::numeric;
        IF jsonb_array_length(items) NOT BETWEEN 1 AND 50 OR max_count <> trunc(max_count)
            OR max_count NOT BETWEEN 1 AND 9007199254740990 THEN
            RAISE data_exception USING MESSAGE = 'ADMIN_PRICING_SUMMARY_INVALID';
        END IF;
        FOR item IN SELECT value FROM jsonb_array_elements(items) LOOP
            resolution := item->>'resolutionKey';
            IF jsonb_typeof(item->'resolutionKey') IS DISTINCT FROM 'string'
                OR resolution COLLATE "C" !~ '^[1-9][0-9]{0,7}x[1-9][0-9]{0,7}$'
                OR resolution = ANY(dimensions) THEN
                RAISE data_exception USING MESSAGE = 'ADMIN_PRICING_SUMMARY_INVALID';
            END IF;
            dimensions := array_append(dimensions, resolution);
        END LOOP;
        RETURN jsonb_build_object('resolutionKeys', (SELECT jsonb_agg(d ORDER BY d COLLATE "C") FROM unnest(dimensions) AS entries(d)),
            'maxOutputCount', max_count);
    END IF;
    IF template = 'video_duration_fps' AND p_media = 'video' THEN
        items := p_config->'fpsRates';
        IF jsonb_typeof(items) IS DISTINCT FROM 'array'
            OR jsonb_typeof(p_config->'minDurationMs') IS DISTINCT FROM 'number'
            OR jsonb_typeof(p_config->'maxDurationMs') IS DISTINCT FROM 'number' THEN
            RAISE data_exception USING MESSAGE = 'ADMIN_PRICING_SUMMARY_INVALID';
        END IF;
        min_duration := (p_config->>'minDurationMs')::numeric;
        max_duration := (p_config->>'maxDurationMs')::numeric;
        IF jsonb_array_length(items) NOT BETWEEN 1 AND 50 OR min_duration <> trunc(min_duration) OR max_duration <> trunc(max_duration)
            OR min_duration < 1 OR max_duration NOT BETWEEN min_duration AND 9007199254740990 THEN
            RAISE data_exception USING MESSAGE = 'ADMIN_PRICING_SUMMARY_INVALID';
        END IF;
        FOR item IN SELECT value FROM jsonb_array_elements(items) LOOP
            IF jsonb_typeof(item->'fps') IS DISTINCT FROM 'number' THEN
                RAISE data_exception USING MESSAGE = 'ADMIN_PRICING_SUMMARY_INVALID';
            END IF;
            fps := (item->>'fps')::numeric;
            IF fps <> trunc(fps) OR fps NOT BETWEEN 1 AND 9007199254740991 OR fps = ANY(fps_values) THEN
                RAISE data_exception USING MESSAGE = 'ADMIN_PRICING_SUMMARY_INVALID';
            END IF;
            fps_values := array_append(fps_values, fps);
        END LOOP;
        RETURN jsonb_build_object('minDurationMs', min_duration, 'maxDurationMs', max_duration,
            'fps', (SELECT jsonb_agg(f ORDER BY f) FROM unnest(fps_values) AS entries(f)));
    END IF;
    RAISE data_exception USING MESSAGE = 'ADMIN_PRICING_SUMMARY_INVALID';
END
$summary$;
--> statement-breakpoint
REVOKE ALL ON FUNCTION public.admin_pricing_tier_summary(jsonb, text) FROM PUBLIC;
--> statement-breakpoint
CREATE FUNCTION public.admin_pricing_versions_read(p_model_id text, p_cursor_model_pk uuid, p_before_us numeric, p_limit integer)
RETURNS jsonb LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = pg_catalog, pg_temp AS $projection$
DECLARE
    sampled_at numeric := trunc(extract(epoch FROM pg_catalog.clock_timestamp()) * 1000000);
    model record;
    head_version record;
    head_id uuid;
    head_summary jsonb;
    versions jsonb;
BEGIN
    IF p_model_id IS NULL OR p_model_id COLLATE "C" !~ '^[a-z0-9][a-z0-9._-]{1,127}$'
        OR p_limit IS NULL OR p_limit NOT BETWEEN 1 AND 50
        OR (p_cursor_model_pk IS NULL) <> (p_before_us IS NULL)
        OR (p_before_us IS NOT NULL AND (p_before_us NOT BETWEEN 0 AND 253402300799999999 OR mod(p_before_us, 1000000) <> 0)) THEN
        RAISE EXCEPTION USING ERRCODE = '22023', MESSAGE = 'ADMIN_PRICING_INVALID_PAGE';
    END IF;
    SELECT m.id, m.logical_model_id, m.media_type, m.catalog_version INTO model
        FROM public.logical_models AS m WHERE m.logical_model_id = p_model_id;
    IF NOT FOUND THEN RETURN NULL; END IF;
    IF p_cursor_model_pk IS NOT NULL AND p_cursor_model_pk <> model.id THEN
        RAISE EXCEPTION USING ERRCODE = '22023', MESSAGE = 'ADMIN_PRICING_INVALID_PAGE';
    END IF;

    SELECT v.id, v.revoked_at_us, v.config INTO head_version
        FROM public.pricing_versions AS v WHERE v.logical_model_pk = model.id
        AND v.published_at_us <= sampled_at AND v.effective_from_us <= sampled_at
        AND (v.cancelled_at_us IS NULL OR v.cancelled_at_us > sampled_at)
        ORDER BY v.effective_from_us DESC LIMIT 1;
    IF FOUND THEN
        head_id := head_version.id;
        head_summary := jsonb_build_object('versionId', head_id, 'state', CASE
            WHEN head_version.revoked_at_us <= sampled_at THEN 'revoked'
            WHEN head_version.config->'enabled' = 'false'::jsonb THEN 'disabled'
            WHEN head_version.config->'modelVersion' IS DISTINCT FROM to_jsonb(model.catalog_version)
                OR head_version.config->'modelId' IS DISTINCT FROM to_jsonb(model.logical_model_id) THEN 'model_version_mismatch'
            WHEN public.admin_pricing_tier_summary(head_version.config, model.media_type) IS NULL THEN 'unsupported_template'
            WHEN head_version.config->'enabled' = 'true'::jsonb THEN 'current'
            ELSE 'invalid_config' END);
    END IF;

    SELECT coalesce(jsonb_agg(jsonb_build_object(
            'versionId', page.id, 'version', page.pricing_version,
            'template', CASE WHEN summary.tiers IS NOT NULL THEN page.config->>'templateType' END,
            'effectiveFromUs', trunc(page.effective_from_us)::text,
            'status', CASE WHEN page.cancelled_at_us <= sampled_at THEN 'cancelled'
                WHEN page.revoked_at_us <= sampled_at THEN 'revoked'
                WHEN page.effective_from_us > sampled_at THEN 'scheduled'
                WHEN page.id = head_id THEN 'effective' ELSE 'superseded' END,
            'tierSummary', summary.tiers) ORDER BY page.effective_from_us DESC), '[]'::jsonb) INTO versions
        FROM (SELECT v.id, v.pricing_version, v.config, v.effective_from_us, v.cancelled_at_us, v.revoked_at_us
              FROM public.pricing_versions AS v WHERE v.logical_model_pk = model.id AND v.published_at_us <= sampled_at
              AND (p_before_us IS NULL OR v.effective_from_us < p_before_us)
              ORDER BY v.effective_from_us DESC LIMIT (p_limit + 1)) AS page
        CROSS JOIN LATERAL (SELECT public.admin_pricing_tier_summary(page.config, model.media_type) AS tiers OFFSET 0) AS summary;
    RETURN jsonb_build_object('modelPk', model.id, 'asOfUs', sampled_at::text, 'head', head_summary, 'versions', versions);
END
$projection$;
--> statement-breakpoint
REVOKE ALL ON FUNCTION public.admin_pricing_versions_read(text, uuid, numeric, integer) FROM PUBLIC;
--> statement-breakpoint
DO $ownership$
DECLARE owner_name text := 'pt_admin_pricing_owner_' || pg_catalog.substr(pg_catalog.md5(pg_catalog.current_database()), 1, 16);
BEGIN
    EXECUTE pg_catalog.format('GRANT USAGE ON SCHEMA public TO %I', owner_name);
    EXECUTE pg_catalog.format('GRANT SELECT(id,logical_model_id,media_type,catalog_version) ON public.logical_models TO %I', owner_name);
    EXECUTE pg_catalog.format('GRANT SELECT(id,logical_model_pk,pricing_version,config,effective_from_us,published_at_us,revoked_at_us,cancelled_at_us) ON public.pricing_versions TO %I', owner_name);
    EXECUTE pg_catalog.format('GRANT CREATE ON SCHEMA public TO %I', owner_name);
    EXECUTE pg_catalog.format('ALTER FUNCTION public.admin_pricing_tier_summary(jsonb,text) OWNER TO %I', owner_name);
    EXECUTE pg_catalog.format('ALTER FUNCTION public.admin_pricing_versions_read(text,uuid,numeric,integer) OWNER TO %I', owner_name);
    EXECUTE pg_catalog.format('REVOKE CREATE ON SCHEMA public FROM %I', owner_name);
    IF pg_catalog.has_schema_privilege(owner_name, 'public', 'CREATE') THEN
        RAISE EXCEPTION USING ERRCODE = '42501', MESSAGE = 'ADMIN_PRICING_OWNER_SCHEMA_CREATE_FORBIDDEN';
    END IF;
END
$ownership$;
