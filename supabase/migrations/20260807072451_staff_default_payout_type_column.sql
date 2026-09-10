-- Recovered from supabase_migrations.schema_migrations. Already applied in production. Do not edit.
-- staff.default_payout_type — drives payout_type for class A rows in
-- v_payout_summary, which previously hardcoded '1099' for every disbursement
-- entry.
--
-- Nothing existing on `staff` could carry this: tax_id_type is ssn/itin/null
-- (an identity document, not a worker classification) and `role` is
-- caregiver/licensee/etc. Hence a dedicated column.
--
-- Added WITHOUT a default so the backfill is a real, observable UPDATE — a
-- DEFAULT on ADD COLUMN fills every existing row silently and leaves nothing to
-- dry-run. The DEFAULT and CHECK go on after the backfill is verified.
ALTER TABLE public.staff
  ADD COLUMN IF NOT EXISTS default_payout_type text;
