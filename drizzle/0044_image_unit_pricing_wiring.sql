-- 让按张计价模板（image_unit_quantity）在数据库侧被认得。
--
-- 背景：#98 把图片计价模板从 image_resolution_quantity 换成 image_unit_quantity，
-- 但只改了 JS 报价侧。数据库独立复算函数仍只认旧模板，按张版本一旦启用收费提交，
-- 会在 credit_expected_task_price 落到 ELSE 分支并报 CREDIT_CHARGE_INVALID（23514）。
-- 后台价格版本投影也把新模板当未知值，tier_summary 返 NULL。
--
-- 两个函数的属主分别是 ledger owner 与 admin_pricing owner，迁移身份不是属主，
-- CREATE OR REPLACE 会 42501。migrate.js 在迁移事务前已 GRANT ... SET TRUE，
-- 所以这里显式 SET ROLE 到属主再替换，替换后立刻复核 proowner 未被改变。
-- 不用 DROP：DROP 要求属主且会连 ACL 一起丢。
--> statement-breakpoint
DO $replace_ledger$
DECLARE
    owner_name text := 'pt_ledger_owner_' || pg_catalog.substr(pg_catalog.md5(pg_catalog.current_database()), 1, 16);
    actual_owner text;
BEGIN
    IF NOT pg_catalog.pg_has_role(CURRENT_USER, owner_name, 'SET') THEN
        RAISE EXCEPTION USING ERRCODE = '42501', MESSAGE = 'LEDGER_OWNER_SET_FORBIDDEN';
    END IF;
    -- 替换已有函数要求「执行身份」对函数所在 schema 有 CREATE。
    -- owner 是 NOINHERIT 的专用角色，迁移后 schema CREATE 被刻意收回，所以这里临时授予再收回——
    -- 与 0030/0037 建函数时的做法一致，不能省这一步，否则 SET ROLE 后立刻 42501。
    EXECUTE pg_catalog.format('GRANT USAGE, CREATE ON SCHEMA public TO %I', owner_name);
    EXECUTE pg_catalog.format('SET ROLE %I', owner_name);
    EXECUTE $def$
CREATE OR REPLACE FUNCTION public.credit_expected_task_price(p_task_id uuid, p_pricing_version_id uuid)
RETURNS numeric
LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, pg_temp AS $fn$
DECLARE
    task_row public.generation_tasks%ROWTYPE;
    config jsonb;
    payload jsonb;
    item jsonb;
    band jsonb;
    rate jsonb;
    numerator numeric;
    denominator numeric := 1;
    duration_ms numeric;
    fps_value numeric;
    output_count numeric;
    mode text;
    unit_price text;
BEGIN
    SELECT * INTO task_row FROM public.generation_tasks WHERE id=p_task_id;
    SELECT v.config INTO config FROM public.pricing_versions AS v
     WHERE v.id=p_pricing_version_id AND v.logical_model_pk=task_row.logical_model_pk;
    IF task_row.id IS NULL OR config IS NULL THEN RAISE EXCEPTION USING ERRCODE='23514', MESSAGE='CREDIT_CHARGE_INVALID'; END IF;
    payload := task_row.payload;
    -- 按张计价：单价与清晰度档、像素尺寸都无关，只乘张数。
    -- 单价必须是规范十进制整数字符串，规则与 JS 的 decimal() 对齐：
    -- 无符号、无前导零、最多 18 位。两边规则不一致会出现「JS 拒了 DB 收了」。
    IF task_row.task_type IN ('image.generate','image.edit') AND config->>'templateType'='image_unit_quantity' THEN
        unit_price := config->>'unitPriceTenths';
        IF pg_catalog.jsonb_typeof(config->'unitPriceTenths') IS DISTINCT FROM 'string'
           OR unit_price COLLATE "C" !~ '^(0|[1-9][0-9]*)$'
           OR pg_catalog.length(unit_price) > 18
           OR pg_catalog.jsonb_typeof(config->'maxOutputCount') IS DISTINCT FROM 'number' THEN
            RAISE EXCEPTION USING ERRCODE='23514', MESSAGE='CREDIT_CHARGE_INVALID';
        END IF;
        output_count := (payload->>'outputCount')::numeric;
        IF output_count IS NULL OR output_count <> 1 OR output_count > (config->>'maxOutputCount')::numeric THEN
            RAISE EXCEPTION USING ERRCODE='23514', MESSAGE='CREDIT_CHARGE_INVALID';
        END IF;
        numerator := unit_price::numeric * output_count;
        denominator := 1;
    -- 旧模板按 size 精确查表，行为原样保留。任务类型放宽到 image.edit：
    -- 0030 写在 #97 之前，从来就不认识图生图，图生图一旦收费会直接落 ELSE。
    ELSIF task_row.task_type IN ('image.generate','image.edit') AND config->>'templateType'='image_resolution_quantity' THEN
        output_count := (payload->>'outputCount')::numeric;
        SELECT value INTO item FROM pg_catalog.jsonb_array_elements(config->'resolutions') AS value
         WHERE value->>'resolutionKey'=payload->>'size' AND value->>'enabled'='true' LIMIT 1;
        IF item IS NULL OR output_count<>1 OR output_count>(config->>'maxOutputCount')::numeric THEN
            RAISE EXCEPTION USING ERRCODE='23514', MESSAGE='CREDIT_CHARGE_INVALID';
        END IF;
        mode := config->>'quantityMode';
        IF mode='per_unit' THEN numerator := (item->>'unitPriceTenths')::numeric * output_count;
        ELSIF mode='base_plus_increment' THEN numerator := (item->>'basePriceTenths')::numeric + (item->>'incrementPriceTenths')::numeric*(output_count-1);
        ELSIF mode='tiered_total' THEN
            SELECT value INTO band FROM pg_catalog.jsonb_array_elements(item->'quantityBands') AS value
             WHERE output_count >= (value->>'start')::numeric AND output_count < (value->>'end')::numeric LIMIT 1;
            IF band IS NULL THEN RAISE EXCEPTION USING ERRCODE='23514', MESSAGE='CREDIT_CHARGE_INVALID'; END IF;
            numerator := (band->>'totalPriceTenths')::numeric;
        ELSE RAISE EXCEPTION USING ERRCODE='23514', MESSAGE='CREDIT_CHARGE_INVALID'; END IF;
    ELSIF task_row.task_type='video.generate' AND config->>'templateType'='video_duration_fps' THEN
        duration_ms := (payload->>'durationMs')::numeric;
        fps_value := (payload->>'fps')::numeric;
        SELECT value INTO band FROM pg_catalog.jsonb_array_elements(config->'durationBands') AS value
         WHERE duration_ms >= (value->>'start')::numeric AND duration_ms < (value->>'end')::numeric AND value->>'enabled'='true' LIMIT 1;
        SELECT value INTO rate FROM pg_catalog.jsonb_array_elements(config->'fpsRates') AS value
         WHERE fps_value=(value->>'fps')::numeric AND value->>'enabled'='true' LIMIT 1;
        IF band IS NULL OR rate IS NULL OR duration_ms<(config->>'minDurationMs')::numeric OR duration_ms>(config->>'maxDurationMs')::numeric THEN
            RAISE EXCEPTION USING ERRCODE='23514', MESSAGE='CREDIT_CHARGE_INVALID';
        END IF;
        numerator := (band->>'unitPriceTenths')::numeric*(rate->>'numerator')::numeric;
        denominator := (rate->>'denominator')::numeric;
        mode := config->>'durationMode';
        IF mode='per_second' THEN numerator := numerator*duration_ms; denominator := denominator*1000;
        ELSIF mode='per_frame' THEN
            numerator := numerator*duration_ms*fps_value; denominator := denominator*1000;
            IF numerator%denominator<>0 THEN RAISE EXCEPTION USING ERRCODE='23514', MESSAGE='CREDIT_CHARGE_INVALID'; END IF;
        ELSIF mode<>'band_total' THEN RAISE EXCEPTION USING ERRCODE='23514', MESSAGE='CREDIT_CHARGE_INVALID'; END IF;
    ELSE RAISE EXCEPTION USING ERRCODE='23514', MESSAGE='CREDIT_CHARGE_INVALID'; END IF;

    RETURN pg_catalog.ceil(numerator/denominator);
EXCEPTION WHEN invalid_text_representation OR numeric_value_out_of_range OR division_by_zero THEN
    RAISE EXCEPTION USING ERRCODE='23514', MESSAGE='CREDIT_CHARGE_INVALID';
END;
$fn$
$def$;
    -- REVOKE 必须是函数属主：放在 RESET ROLE 之前，以属主身份执行。
    -- CREATE OR REPLACE 本来会保留原 ACL，这里重发一次是为了挡住「历史上被误授过」的情况。
    EXECUTE 'REVOKE ALL ON FUNCTION public.credit_expected_task_price(uuid, uuid) FROM PUBLIC';
    RESET ROLE;
    SELECT pg_catalog.pg_get_userbyid(p.proowner) INTO actual_owner
      FROM pg_catalog.pg_proc AS p
     WHERE p.oid = 'public.credit_expected_task_price(uuid,uuid)'::pg_catalog.regprocedure;
    IF actual_owner IS DISTINCT FROM owner_name THEN
        RAISE EXCEPTION USING ERRCODE = '42501', MESSAGE = 'CREDIT_PRICE_OWNER_CHANGED';
    END IF;
    EXECUTE pg_catalog.format('REVOKE CREATE ON SCHEMA public FROM %I', owner_name);
    IF pg_catalog.has_schema_privilege(owner_name, 'public', 'CREATE') THEN
        RAISE EXCEPTION USING ERRCODE = '42501', MESSAGE = 'LEDGER_OWNER_SCHEMA_CREATE_FORBIDDEN';
    END IF;
END
$replace_ledger$;
--> statement-breakpoint
DO $replace_admin_pricing$
DECLARE
    owner_name text := 'pt_admin_pricing_owner_' || pg_catalog.substr(pg_catalog.md5(pg_catalog.current_database()), 1, 16);
    actual_owner text;
BEGIN
    IF NOT pg_catalog.pg_has_role(CURRENT_USER, owner_name, 'SET') THEN
        RAISE EXCEPTION USING ERRCODE = '42501', MESSAGE = 'ADMIN_PRICING_OWNER_SET_FORBIDDEN';
    END IF;
    EXECUTE pg_catalog.format('GRANT USAGE, CREATE ON SCHEMA public TO %I', owner_name);
    EXECUTE pg_catalog.format('SET ROLE %I', owner_name);
    EXECUTE $def$
CREATE OR REPLACE FUNCTION public.admin_pricing_tier_summary(p_config jsonb, p_media text)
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
    unit_price text;
BEGIN
    IF template IS NULL OR template NOT IN ('image_resolution_quantity', 'image_unit_quantity', 'video_duration_fps') THEN
        RETURN NULL;
    END IF;
    -- 按张：摘要只需要单价与上限；没有分辨率维度可展示。
    IF template = 'image_unit_quantity' AND p_media = 'image' THEN
        unit_price := p_config->>'unitPriceTenths';
        IF pg_catalog.jsonb_typeof(p_config->'maxOutputCount') IS DISTINCT FROM 'number'
            OR pg_catalog.jsonb_typeof(p_config->'unitPriceTenths') IS DISTINCT FROM 'string'
            OR unit_price COLLATE "C" !~ '^(0|[1-9][0-9]*)$'
            OR pg_catalog.length(unit_price) > 18 THEN
            RAISE data_exception USING MESSAGE = 'ADMIN_PRICING_SUMMARY_INVALID';
        END IF;
        max_count := (p_config->>'maxOutputCount')::numeric;
        IF max_count <> trunc(max_count) OR max_count NOT BETWEEN 1 AND 9007199254740990 THEN
            RAISE data_exception USING MESSAGE = 'ADMIN_PRICING_SUMMARY_INVALID';
        END IF;
        RETURN jsonb_build_object('maxOutputCount', max_count, 'unitPriceTenths', unit_price);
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
$summary$
$def$;
    EXECUTE 'REVOKE ALL ON FUNCTION public.admin_pricing_tier_summary(jsonb, text) FROM PUBLIC';
    RESET ROLE;
    SELECT pg_catalog.pg_get_userbyid(p.proowner) INTO actual_owner
      FROM pg_catalog.pg_proc AS p
     WHERE p.oid = 'public.admin_pricing_tier_summary(jsonb,text)'::pg_catalog.regprocedure;
    IF actual_owner IS DISTINCT FROM owner_name THEN
        RAISE EXCEPTION USING ERRCODE = '42501', MESSAGE = 'ADMIN_PRICING_SUMMARY_OWNER_CHANGED';
    END IF;
    EXECUTE pg_catalog.format('REVOKE CREATE ON SCHEMA public FROM %I', owner_name);
    IF pg_catalog.has_schema_privilege(owner_name, 'public', 'CREATE') THEN
        RAISE EXCEPTION USING ERRCODE = '42501', MESSAGE = 'ADMIN_PRICING_OWNER_SCHEMA_CREATE_FORBIDDEN';
    END IF;
END
$replace_admin_pricing$;
