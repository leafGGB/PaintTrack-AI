-- Internal projection for charged image reads; no public or automatic runtime grant.
DO $install$
DECLARE
    owner_name text := 'pt_admin_pricing_owner_' || pg_catalog.substr(pg_catalog.md5(pg_catalog.current_database()), 1, 16);
BEGIN
    IF NOT pg_catalog.pg_has_role(current_user, owner_name, 'SET') THEN
        RAISE EXCEPTION USING ERRCODE = '42501', MESSAGE = 'IMAGE_PRICE_OWNER_NOT_PREPARED';
    END IF;
    EXECUTE pg_catalog.format('GRANT SELECT(enabled,supported_operations) ON public.logical_models TO %I', owner_name);
    EXECUTE pg_catalog.format('GRANT SELECT(config_hash,publication_mode) ON public.pricing_versions TO %I', owner_name);
    EXECUTE pg_catalog.format('GRANT CREATE ON SCHEMA public TO %I', owner_name);
    EXECUTE pg_catalog.format('SET LOCAL ROLE %I', owner_name);
    EXECUTE $projection$
CREATE FUNCTION public.image_price_head_read(p_model_pk uuid, p_model_id text, p_model_version integer, p_operation text)
RETURNS TABLE(model_pk uuid, model_id text, model_version integer, sampled_at_us text,
    pricing_version text, config jsonb, config_hash text, publication_mode text,
    published_at_us text, effective_from_us text, revoked_at_us text, cancelled_at_us text)
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = pg_catalog, pg_temp AS $fn$
    WITH sampled AS MATERIALIZED (
        SELECT trunc(extract(epoch FROM pg_catalog.clock_timestamp()) * 1000000) AS us
    )
    SELECT m.id, m.logical_model_id, m.catalog_version, s.us::text,
        h.pricing_version, h.config, h.config_hash, h.publication_mode,
        h.published_at_us::text, h.effective_from_us::text, h.revoked_at_us::text, h.cancelled_at_us::text
    FROM public.logical_models AS m CROSS JOIN sampled AS s
    LEFT JOIN LATERAL (
        SELECT v.pricing_version, v.config, v.config_hash, v.publication_mode,
            v.published_at_us, v.effective_from_us, v.revoked_at_us, v.cancelled_at_us
        FROM public.pricing_versions AS v
        WHERE v.logical_model_pk = m.id AND v.published_at_us <= s.us
            AND v.effective_from_us <= s.us AND v.cancelled_at_us IS NULL
        ORDER BY v.effective_from_us DESC LIMIT 1
    ) AS h ON true
    WHERE m.id = p_model_pk AND m.logical_model_id = p_model_id AND m.catalog_version = p_model_version
        AND m.enabled AND m.media_type = 'image'
        AND p_operation IN ('image.generate', 'image.edit')
        AND jsonb_typeof(m.supported_operations) = 'array' AND m.supported_operations ? p_operation;
$fn$;
$projection$;
    REVOKE ALL ON FUNCTION public.image_price_head_read(uuid,text,integer,text) FROM PUBLIC;
    RESET ROLE;
    EXECUTE pg_catalog.format('REVOKE CREATE ON SCHEMA public FROM %I', owner_name);
END;
$install$;
