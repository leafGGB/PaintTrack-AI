-- Serialize catalog activation/version changes with charged task submission.
-- The charged submission path already holds this seed-626 xact lock while it
-- validates catalog_version and commits the task, quote, and reservation.
CREATE FUNCTION public.lock_logical_model_submission()
RETURNS trigger LANGUAGE plpgsql SET search_path = pg_catalog, pg_temp AS $fn$
BEGIN
    PERFORM pg_catalog.pg_advisory_xact_lock(pg_catalog.hashtextextended(NEW.id::text, 626));
    RETURN NEW;
END
$fn$;
--> statement-breakpoint
REVOKE ALL ON FUNCTION public.lock_logical_model_submission() FROM PUBLIC;
--> statement-breakpoint
CREATE TRIGGER logical_models_submission_version_lock
BEFORE UPDATE OF enabled, catalog_version ON public.logical_models
FOR EACH ROW
WHEN (OLD.enabled IS DISTINCT FROM NEW.enabled OR OLD.catalog_version IS DISTINCT FROM NEW.catalog_version)
EXECUTE FUNCTION public.lock_logical_model_submission();
