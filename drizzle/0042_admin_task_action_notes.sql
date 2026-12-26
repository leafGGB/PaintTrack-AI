-- Unknown-task review notes and task-scoped audit read projection.
-- The dedicated NOLOGIN owner is prepared by the migration host; runtime gets EXECUTE only.
DO $guard$
DECLARE owner_name text := 'pt_admin_task_actions_owner_' || pg_catalog.substr(pg_catalog.md5(pg_catalog.current_database()), 1, 16);
BEGIN
    IF NOT EXISTS (SELECT 1 FROM pg_catalog.pg_roles WHERE rolname = owner_name AND NOT rolcanlogin
        AND NOT rolinherit AND NOT rolsuper AND NOT rolcreatedb AND NOT rolcreaterole
        AND NOT rolreplication AND NOT rolbypassrls)
        OR NOT pg_catalog.pg_has_role(CURRENT_USER, owner_name, 'SET') THEN
        RAISE EXCEPTION USING ERRCODE = '42501', MESSAGE = 'ADMIN_TASK_ACTIONS_OWNER_NOT_PREPARED';
    END IF;
END
$guard$;
--> statement-breakpoint
CREATE TABLE "admin_task_action_events" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"actor_user_id" uuid NOT NULL,
	"action" text NOT NULL,
	"task_id" uuid NOT NULL,
	"call_id" uuid,
	"outcome" text NOT NULL,
	"reason" text NOT NULL,
	"evidence_ref" text,
	"before_status" text NOT NULL,
	"after_status" text NOT NULL,
	"request_hash" text NOT NULL,
	"request_id" text NOT NULL,
	"created_at" timestamp with time zone DEFAULT pg_catalog.clock_timestamp() NOT NULL,
	CONSTRAINT "admin_task_action_events_action_check" CHECK ("admin_task_action_events"."action" = 'review_note'),
	CONSTRAINT "admin_task_action_events_outcome_check" CHECK ("admin_task_action_events"."outcome" IN ('still_unknown', 'task_action_conflict')),
	CONSTRAINT "admin_task_action_events_status_check" CHECK (("admin_task_action_events"."outcome" = 'still_unknown' AND "admin_task_action_events"."before_status" = 'unknown' AND "admin_task_action_events"."after_status" = 'unknown') OR ("admin_task_action_events"."outcome" = 'task_action_conflict' AND "admin_task_action_events"."before_status" IN ('missing', 'queued', 'running', 'succeeded', 'failed', 'cancelled') AND "admin_task_action_events"."after_status" = "admin_task_action_events"."before_status")),
	CONSTRAINT "admin_task_action_events_reason_check" CHECK (length("admin_task_action_events"."reason") BETWEEN 1 AND 1000),
	CONSTRAINT "admin_task_action_events_evidence_check" CHECK ("admin_task_action_events"."evidence_ref" IS NULL OR length("admin_task_action_events"."evidence_ref") <= 256),
	CONSTRAINT "admin_task_action_events_hash_check" CHECK ("admin_task_action_events"."request_hash" ~ '^[0-9a-f]{64}$'),
	CONSTRAINT "admin_task_action_events_request_id_check" CHECK ("admin_task_action_events"."request_id" ~ '^[A-Za-z0-9._:-]{1,128}$')
);

--> statement-breakpoint
CREATE TABLE "admin_task_action_requests" (
	"actor_user_id" uuid NOT NULL,
	"action" text NOT NULL,
	"idempotency_key" text NOT NULL,
	"request_hash" text NOT NULL,
	"task_id" uuid NOT NULL,
	"event_id" uuid NOT NULL,
	"response" jsonb NOT NULL,
	"created_at" timestamp with time zone DEFAULT pg_catalog.clock_timestamp() NOT NULL,
	CONSTRAINT "admin_task_action_requests_pkey" PRIMARY KEY("actor_user_id","action","idempotency_key"),
	CONSTRAINT "admin_task_action_requests_action_check" CHECK ("admin_task_action_requests"."action" = 'review_note'),
	CONSTRAINT "admin_task_action_requests_key_check" CHECK ("admin_task_action_requests"."idempotency_key" ~ '^[A-Za-z0-9._:-]{16,128}$'),
	CONSTRAINT "admin_task_action_requests_hash_check" CHECK ("admin_task_action_requests"."request_hash" ~ '^[0-9a-f]{64}$'),
	CONSTRAINT "admin_task_action_requests_response_check" CHECK (jsonb_typeof("admin_task_action_requests"."response") = 'object')
);

--> statement-breakpoint
ALTER TABLE "admin_task_action_requests" ADD CONSTRAINT "admin_task_action_requests_event_fk" FOREIGN KEY ("event_id") REFERENCES "public"."admin_task_action_events"("id") ON DELETE restrict ON UPDATE no action;
--> statement-breakpoint
CREATE INDEX "admin_task_action_events_task_created_idx" ON "admin_task_action_events" USING btree ("task_id","created_at" DESC NULLS LAST,"id" DESC NULLS LAST);
--> statement-breakpoint
CREATE INDEX "admin_task_action_requests_created_idx" ON "admin_task_action_requests" USING btree ("created_at");
--> statement-breakpoint
CREATE FUNCTION public.admin_task_review_note(
    p_actor_user_id uuid,
    p_task_id uuid,
    p_idempotency_key text,
    p_request_hash text,
    p_reason text,
    p_evidence_ref text,
    p_request_id text)
RETURNS TABLE(outcome text, event_id uuid, task_status text, created_at timestamptz, replayed boolean, conflict boolean)
LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path = pg_catalog, pg_temp AS $fn$
DECLARE
    saved public.admin_task_action_requests%ROWTYPE;
    task_status_value text;
    call_id_value uuid;
    event_id_value uuid;
    event_time timestamptz;
BEGIN
    IF p_actor_user_id IS NULL OR p_task_id IS NULL THEN
        RAISE EXCEPTION USING ERRCODE = '22023', MESSAGE = 'ADMIN_TASK_REVIEW_INVALID_ID';
    END IF;
    IF p_idempotency_key IS NULL OR p_idempotency_key !~ '^[A-Za-z0-9._:-]{16,128}$'
        OR p_request_hash IS NULL OR p_request_hash !~ '^[0-9a-f]{64}$'
        OR p_request_id IS NULL OR p_request_id !~ '^[A-Za-z0-9._:-]{1,128}$'
        OR p_reason IS NULL OR pg_catalog.length(pg_catalog.btrim(p_reason)) NOT BETWEEN 1 AND 1000
        OR pg_catalog.octet_length(p_reason) > 4000
        OR (p_evidence_ref IS NOT NULL AND (pg_catalog.length(p_evidence_ref) > 256 OR p_evidence_ref ~ '[[:cntrl:]]')) THEN
        RAISE EXCEPTION USING ERRCODE = '22023', MESSAGE = 'ADMIN_TASK_REVIEW_INVALID_INPUT';
    END IF;

    PERFORM pg_catalog.pg_advisory_xact_lock(pg_catalog.hashtextextended(
        p_actor_user_id::text || ':review_note:' || p_idempotency_key, 0));
    SELECT r.* INTO saved FROM public.admin_task_action_requests AS r
    WHERE r.actor_user_id = p_actor_user_id AND r.action = 'review_note' AND r.idempotency_key = p_idempotency_key;
    IF FOUND THEN
        IF saved.request_hash <> p_request_hash OR saved.task_id <> p_task_id THEN
            RETURN QUERY SELECT 'idempotency_key_conflict'::text, NULL::uuid, NULL::text, NULL::timestamptz, false, true;
            RETURN;
        END IF;
        RETURN QUERY SELECT saved.response->>'outcome', saved.event_id,
            COALESCE(saved.response->>'taskStatus', 'unknown'),
            (saved.response->>'createdAt')::timestamptz, true,
            (saved.response->>'outcome') = 'task_action_conflict';
        RETURN;
    END IF;

    SELECT t.status,
        (SELECT c.id FROM public.provider_calls AS c WHERE c.task_id = t.id AND c.status IN ('unknown','submitting') ORDER BY c.attempt_no DESC, c.id DESC LIMIT 1)
    INTO task_status_value, call_id_value
    FROM public.generation_tasks AS t
    WHERE t.id = p_task_id
    FOR UPDATE OF t;

    IF task_status_value IS NULL OR task_status_value <> 'failed'
        OR NOT EXISTS (SELECT 1 FROM public.generation_tasks AS t WHERE t.id = p_task_id
            AND t.last_error ~ '^[[:space:]]*PROVIDER_SUBMISSION_UNKNOWN([[:space:]:]|$)')
        OR call_id_value IS NULL THEN
        task_status_value := COALESCE(task_status_value, 'missing');
        INSERT INTO public.admin_task_action_events(actor_user_id, action, task_id, call_id, outcome, reason, evidence_ref,
            before_status, after_status, request_hash, request_id)
        VALUES (p_actor_user_id, 'review_note', p_task_id, NULL, 'task_action_conflict', pg_catalog.btrim(p_reason), p_evidence_ref,
            task_status_value, task_status_value, p_request_hash, p_request_id)
        RETURNING id, admin_task_action_events.created_at INTO event_id_value, event_time;
        INSERT INTO public.admin_task_action_requests(actor_user_id, action, idempotency_key, request_hash, task_id, event_id, response)
        VALUES (p_actor_user_id, 'review_note', p_idempotency_key, p_request_hash, p_task_id, event_id_value,
            pg_catalog.jsonb_build_object('outcome','task_action_conflict','taskStatus',task_status_value,'eventId',event_id_value,'createdAt',event_time));
        RETURN QUERY SELECT 'task_action_conflict'::text, event_id_value, task_status_value, event_time, false, true;
        RETURN;
    END IF;

    INSERT INTO public.admin_task_action_events(actor_user_id, action, task_id, call_id, outcome, reason, evidence_ref,
        before_status, after_status, request_hash, request_id)
    VALUES (p_actor_user_id, 'review_note', p_task_id, call_id_value, 'still_unknown', pg_catalog.btrim(p_reason), p_evidence_ref,
        'unknown', 'unknown', p_request_hash, p_request_id)
    RETURNING id, admin_task_action_events.created_at INTO event_id_value, event_time;

    INSERT INTO public.admin_task_action_requests(actor_user_id, action, idempotency_key, request_hash, task_id, event_id, response)
    VALUES (p_actor_user_id, 'review_note', p_idempotency_key, p_request_hash, p_task_id, event_id_value,
        pg_catalog.jsonb_build_object('outcome','still_unknown','taskStatus','unknown','eventId',event_id_value,'createdAt',event_time));
    RETURN QUERY SELECT 'still_unknown'::text, event_id_value, 'unknown'::text, event_time, false, false;
END
$fn$;
--> statement-breakpoint
CREATE FUNCTION public.admin_task_action_events_read(
    p_task_id uuid,
    p_cursor_created timestamptz,
    p_cursor_id uuid,
    p_limit integer)
RETURNS TABLE(id uuid, action text, outcome text, reason text, evidence_ref text, before_status text, after_status text, created_at timestamptz, cursor_time text)
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = pg_catalog, pg_temp AS $fn$
BEGIN
    IF p_task_id IS NULL OR p_limit IS NULL OR p_limit < 1 OR p_limit > 21
        OR ((p_cursor_created IS NULL) <> (p_cursor_id IS NULL)) THEN
        RAISE EXCEPTION USING ERRCODE = '22023', MESSAGE = 'ADMIN_TASK_AUDIT_INVALID_QUERY';
    END IF;
    RETURN QUERY SELECT e.id, e.action, e.outcome, e.reason, e.evidence_ref, e.before_status, e.after_status, e.created_at,
        pg_catalog.to_char(e.created_at AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.US"Z"')
    FROM public.admin_task_action_events AS e
    WHERE e.task_id = p_task_id AND (p_cursor_created IS NULL OR (e.created_at, e.id) < (p_cursor_created, p_cursor_id))
    ORDER BY e.created_at DESC, e.id DESC LIMIT p_limit;
END
$fn$;
--> statement-breakpoint
REVOKE ALL ON FUNCTION public.admin_task_review_note(uuid, uuid, text, text, text, text, text) FROM PUBLIC;
--> statement-breakpoint
REVOKE ALL ON FUNCTION public.admin_task_action_events_read(uuid, timestamptz, uuid, integer) FROM PUBLIC;
--> statement-breakpoint
DO $ownership$
DECLARE owner_name text := 'pt_admin_task_actions_owner_' || pg_catalog.substr(pg_catalog.md5(pg_catalog.current_database()), 1, 16);
BEGIN
    EXECUTE pg_catalog.format('GRANT USAGE ON SCHEMA public TO %I', owner_name);
    EXECUTE pg_catalog.format('GRANT SELECT(id,status,last_error) ON public.generation_tasks TO %I', owner_name);
    EXECUTE pg_catalog.format('GRANT UPDATE(status) ON public.generation_tasks TO %I', owner_name);
    EXECUTE pg_catalog.format('GRANT SELECT(id,task_id,attempt_no,status) ON public.provider_calls TO %I', owner_name);
    EXECUTE pg_catalog.format('GRANT SELECT,INSERT ON public.admin_task_action_requests TO %I', owner_name);
    EXECUTE pg_catalog.format('GRANT SELECT,INSERT ON public.admin_task_action_events TO %I', owner_name);
    EXECUTE pg_catalog.format('GRANT CREATE ON SCHEMA public TO %I', owner_name);
    EXECUTE pg_catalog.format('ALTER FUNCTION public.admin_task_review_note(uuid,uuid,text,text,text,text,text) OWNER TO %I', owner_name);
    EXECUTE pg_catalog.format('ALTER FUNCTION public.admin_task_action_events_read(uuid,timestamptz,uuid,integer) OWNER TO %I', owner_name);
    EXECUTE pg_catalog.format('REVOKE CREATE ON SCHEMA public FROM %I', owner_name);
    IF pg_catalog.has_schema_privilege(owner_name, 'public', 'CREATE') THEN
        RAISE EXCEPTION USING ERRCODE = '42501', MESSAGE = 'ADMIN_TASK_ACTIONS_OWNER_SCHEMA_CREATE_FORBIDDEN';
    END IF;
END
$ownership$;

