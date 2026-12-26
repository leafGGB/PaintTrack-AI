-- 0043 task input asset references (I2V/V2V)
-- Why a table instead of an assets.pin / ref_count column:
--   a counter has to be incremented and decremented exactly once per task lifecycle
--   transition (create, retry, recover, cancel, finish). A missed decrement leaks the
--   object forever; a double decrement frees it while a worker still needs it. A row per
--   task/role makes the truth recomputable and lets the database reject an active delete.
--
-- Order matters here: the composite foreign keys below reference (id, owner_id) on the
-- parent tables, so those unique indexes must exist first. Drizzle emits them last; the
-- migration is reordered deliberately.
CREATE UNIQUE INDEX "assets_id_owner_unique" ON "assets" USING btree ("id","owner_id");
--> statement-breakpoint
CREATE UNIQUE INDEX "generation_tasks_id_owner_unique" ON "generation_tasks" USING btree ("id","owner_id");
--> statement-breakpoint
CREATE TABLE "task_input_assets" (
	"task_id" uuid NOT NULL,
	"owner_id" uuid NOT NULL,
	"asset_id" uuid NOT NULL,
	"input_role" text NOT NULL,
	"contract_version" integer DEFAULT 1 NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"released_at" timestamp with time zone,
	"release_reason" text,
	CONSTRAINT "task_input_assets_pkey" PRIMARY KEY("task_id","input_role"),
	CONSTRAINT "task_input_assets_input_role_check" CHECK ("task_input_assets"."input_role" IN ('source_image', 'source_video')),
	CONSTRAINT "task_input_assets_contract_version_check" CHECK ("task_input_assets"."contract_version" > 0),
	CONSTRAINT "task_input_assets_release_pair_check" CHECK (("task_input_assets"."released_at" IS NULL AND "task_input_assets"."release_reason" IS NULL) OR ("task_input_assets"."released_at" IS NOT NULL AND "task_input_assets"."release_reason" IN ('succeeded', 'failed', 'cancelled'))),
	CONSTRAINT "task_input_assets_release_after_create_check" CHECK ("task_input_assets"."released_at" IS NULL OR "task_input_assets"."released_at" >= "task_input_assets"."created_at")
);
--> statement-breakpoint
ALTER TABLE "task_input_assets" ADD CONSTRAINT "task_input_assets_task_owner_fk" FOREIGN KEY ("task_id","owner_id") REFERENCES "public"."generation_tasks"("id","owner_id") ON DELETE restrict ON UPDATE no action;
--> statement-breakpoint
ALTER TABLE "task_input_assets" ADD CONSTRAINT "task_input_assets_asset_owner_fk" FOREIGN KEY ("asset_id","owner_id") REFERENCES "public"."assets"("id","owner_id") ON DELETE restrict ON UPDATE no action;
--> statement-breakpoint
CREATE INDEX "task_input_assets_active_asset_idx" ON "task_input_assets" USING btree ("asset_id") WHERE "task_input_assets"."released_at" IS NULL;
--> statement-breakpoint
-- Soft delete is the only user-reachable way to make an asset unreadable, so the "keep the
-- input readable until the task ends" rule is enforced here rather than trusted to callers.
-- Application code that still needs a friendly ASSET_IN_USE error must translate SQLSTATE
-- P0001 with this message; no runtime role is granted this table in this migration.
CREATE FUNCTION public.assets_reject_active_task_input_delete()
RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, pg_temp AS $fn$
BEGIN
    IF NEW.status = 'deleted' AND OLD.status IS DISTINCT FROM 'deleted' THEN
        IF EXISTS (
            SELECT 1 FROM public.task_input_assets AS r
            WHERE r.asset_id = NEW.id AND r.released_at IS NULL
        ) THEN
            RAISE EXCEPTION USING ERRCODE = 'P0001', MESSAGE = 'ASSET_HAS_ACTIVE_TASK_REFERENCE';
        END IF;
    END IF;
    RETURN NEW;
END
$fn$;
--> statement-breakpoint
CREATE TRIGGER assets_reject_active_task_input_delete
BEFORE UPDATE OF status ON public.assets
FOR EACH ROW
EXECUTE FUNCTION public.assets_reject_active_task_input_delete();
--> statement-breakpoint
REVOKE ALL ON FUNCTION public.assets_reject_active_task_input_delete() FROM PUBLIC;
