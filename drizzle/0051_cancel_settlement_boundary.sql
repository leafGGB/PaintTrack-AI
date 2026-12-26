ALTER TABLE "generation_tasks" DROP CONSTRAINT "generation_tasks_cancel_request_check";
--> statement-breakpoint
DO $install$
DECLARE
    owner_name text := 'pt_ledger_owner_' || pg_catalog.substr(pg_catalog.md5(pg_catalog.current_database()), 1, 16);
BEGIN
    IF NOT pg_catalog.pg_has_role(current_user, owner_name, 'SET') THEN
        RAISE EXCEPTION USING ERRCODE='42501', MESSAGE='LEDGER_OWNER_NOT_PREPARED';
    END IF;
    EXECUTE pg_catalog.format('GRANT SELECT(task_id,status,provider_job_id,last_error_code) ON public.provider_calls TO %I', owner_name);
    EXECUTE pg_catalog.format('GRANT CREATE ON SCHEMA public TO %I', owner_name);
    EXECUTE pg_catalog.format('SET LOCAL ROLE %I', owner_name);

    -- 同一份判定供扫描和单笔裁决使用。旧 failed/取消记录只有明确的上游证据才可释放。
    EXECUTE $decision$
CREATE FUNCTION public.credit_task_outcome(p_task_id uuid, p_task_status text) RETURNS text
LANGUAGE sql STABLE SET search_path = pg_catalog, pg_temp AS $body$
    SELECT CASE
        WHEN p_task_status NOT IN ('succeeded', 'failed', 'cancelled') THEN NULL
        WHEN p_task_status = 'succeeded' OR count(*) FILTER (WHERE p.status = 'succeeded') > 0 THEN 'settle'
        WHEN count(*) = count(*) FILTER (WHERE
            (p.status = 'failed' AND p.provider_job_id IS NOT NULL
                AND p.last_error_code IN ('PROVIDER_JOB_FAILED', 'PROVIDER_JOB_EXPIRED'))
            OR (p.status = 'cancelled' AND p.provider_job_id IS NOT NULL
                AND p.last_error_code = 'PROVIDER_CANCELLED')
            OR (p.status = 'failed' AND p.provider_job_id IS NULL AND p.last_error_code IN (
                'PROVIDER_SUBMIT_REJECTED_INVALID_REQUEST', 'PROVIDER_SUBMIT_REJECTED_AUTH_CONFIGURATION',
                'PROVIDER_SUBMIT_REJECTED_FORBIDDEN', 'PROVIDER_SUBMIT_REJECTED_RATE_LIMITED',
                'PROVIDER_SUBMIT_NOT_DISPATCHED'
            ))
        ) THEN 'release'
        ELSE NULL
    END
    FROM public.provider_calls p WHERE p.task_id = p_task_id;
$body$;
$decision$;
    REVOKE ALL ON FUNCTION public.credit_task_outcome(uuid, text) FROM PUBLIC;

    EXECUTE $finalize$
CREATE OR REPLACE FUNCTION public.credit_finalize_task(p_user_id uuid, p_task_id uuid, p_outcome text) RETURNS uuid
LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, pg_temp AS $fn$
DECLARE
    reservation public.credit_reservations%ROWTYPE;
    existing public.credit_settlements%ROWTYPE;
    task_status text;
    allowed_outcome text;
    event_id uuid;
BEGIN
    IF p_user_id IS NULL OR p_task_id IS NULL
       OR p_outcome IS NULL OR p_outcome NOT IN ('settle', 'release') THEN
        RAISE EXCEPTION USING ERRCODE='22023', MESSAGE='CREDIT_OUTCOME_INVALID';
    END IF;
    PERFORM pg_catalog.pg_advisory_xact_lock(pg_catalog.hashtextextended('credit_finalize:' || p_task_id::text, 627));
    SELECT * INTO existing FROM public.credit_settlements WHERE task_id = p_task_id;
    IF FOUND THEN
        IF existing.user_id <> p_user_id OR existing.kind <> p_outcome THEN
            RAISE EXCEPTION USING ERRCODE='23505', MESSAGE='CREDIT_SETTLE_CONFLICT';
        END IF;
        RETURN existing.event_id;
    END IF;
    SELECT * INTO reservation FROM public.credit_reservations
      WHERE task_id = p_task_id AND user_id = p_user_id;
    IF NOT FOUND THEN
        RAISE EXCEPTION USING ERRCODE='55000', MESSAGE='CREDIT_RESERVE_NOT_FOUND';
    END IF;
    SELECT t.status, public.credit_task_outcome(t.id, t.status) INTO task_status, allowed_outcome
      FROM public.generation_tasks t WHERE t.id = p_task_id AND t.owner_id = p_user_id;
    IF task_status IS NULL THEN
        RAISE EXCEPTION USING ERRCODE='55000', MESSAGE='CREDIT_TASK_NOT_FOUND';
    END IF;
    IF task_status NOT IN ('succeeded', 'failed', 'cancelled') THEN
        RAISE EXCEPTION USING ERRCODE='55000', MESSAGE='CREDIT_TASK_NOT_TERMINAL';
    END IF;
    IF allowed_outcome IS NULL THEN
        RAISE EXCEPTION USING ERRCODE='55000', MESSAGE='CREDIT_PROVIDER_OUTCOME_UNPROVEN';
    END IF;
    IF allowed_outcome <> p_outcome THEN
        RAISE EXCEPTION USING ERRCODE='55000', MESSAGE='CREDIT_TASK_NOT_TERMINAL';
    END IF;

    UPDATE public.credit_accounts
       SET reserved_tenths = reserved_tenths - reservation.credit_tenths,
           available_tenths = available_tenths
             + CASE WHEN p_outcome = 'release' THEN reservation.credit_tenths ELSE 0 END
     WHERE user_id = p_user_id AND reserved_tenths >= reservation.credit_tenths;
    IF NOT FOUND THEN
        RAISE EXCEPTION USING ERRCODE='55000', MESSAGE='CREDIT_RESERVED_UNDERFLOW';
    END IF;
    INSERT INTO public.credit_ledger_events(user_id,task_id,kind,credit_tenths,source_type,source_id,idempotency_key,actor)
      VALUES (p_user_id,p_task_id,p_outcome,reservation.credit_tenths,'task',p_task_id,
              p_outcome || ':' || p_task_id::text,'system')
      RETURNING id INTO event_id;
    INSERT INTO public.credit_settlements(task_id,user_id,kind,credit_tenths,event_id)
      VALUES (p_task_id,p_user_id,p_outcome,reservation.credit_tenths,event_id);
    RETURN event_id;
END;
$fn$;
$finalize$;
    EXECUTE $pending$
CREATE OR REPLACE FUNCTION public.credit_pending_settlements(p_limit integer)
RETURNS TABLE(task_id uuid, user_id uuid, credit_tenths numeric, outcome text)
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = pg_catalog, pg_temp AS $fn$
BEGIN
    IF p_limit IS NULL OR p_limit < 1 OR p_limit > 500 THEN
        RAISE EXCEPTION USING ERRCODE='22023', MESSAGE='CREDIT_SWEEP_LIMIT_INVALID';
    END IF;
    RETURN QUERY
      SELECT r.task_id, r.user_id, r.credit_tenths,
             public.credit_task_outcome(t.id, t.status)
        FROM public.credit_reservations r
        JOIN public.generation_tasks t ON t.id = r.task_id AND t.owner_id = r.user_id
        LEFT JOIN public.credit_settlements s ON s.task_id = r.task_id
       WHERE s.task_id IS NULL
         AND public.credit_task_outcome(t.id, t.status) IS NOT NULL
       ORDER BY t.completed_at NULLS LAST, r.task_id
       LIMIT p_limit;
END;
$fn$;
$pending$;
    REVOKE ALL ON FUNCTION public.credit_finalize_task(uuid, uuid, text) FROM PUBLIC;
    REVOKE ALL ON FUNCTION public.credit_pending_settlements(integer) FROM PUBLIC;
    RESET ROLE;
    EXECUTE pg_catalog.format('REVOKE CREATE ON SCHEMA public FROM %I', owner_name);
END;
$install$;
