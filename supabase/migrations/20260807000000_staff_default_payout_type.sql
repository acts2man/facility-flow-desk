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
-- dry-run. Dry-run inside BEGIN/ROLLBACK reported 159 rows and the rollback was
-- verified clean (0 filled / 159 still null) before the UPDATE below was
-- committed. Post-commit verification: default_payout_type '1099' -> 159, no NULLs.
ALTER TABLE public.staff
  ADD COLUMN IF NOT EXISTS default_payout_type text;

UPDATE public.staff
   SET default_payout_type = '1099'
 WHERE default_payout_type IS DISTINCT FROM '1099';

ALTER TABLE public.staff
  ALTER COLUMN default_payout_type SET DEFAULT '1099';

ALTER TABLE public.staff
  DROP CONSTRAINT IF EXISTS staff_default_payout_type_check;

ALTER TABLE public.staff
  ADD CONSTRAINT staff_default_payout_type_check
  CHECK (default_payout_type IS NULL OR default_payout_type IN ('owner_draw','1099'));

COMMENT ON COLUMN public.staff.default_payout_type IS
  'Worker classification driving payout_type for this person''s class A rows in v_payout_summary. Defaults to 1099 (contractor); set owner_draw for an owner drawing through the disbursement ledger.';

-- Mark LaBella -> owner_draw.
--
-- NOTE: this matches ZERO rows today, and that is not a mistake to fix here.
-- Mark LaBella has no `staff` record at all: he and Javier Castro live in
-- `admin_personnel` (relationship_type='owner', staff_id NULL) and neither has
-- a single disbursement_entry. His owner-draw classification already comes from
-- cash_allocation_rule.payout_type on the class B side, which is the only side
-- he appears on. This statement is kept so that IF a staff row is ever created
-- for him, the classification is already correct rather than silently 1099.
UPDATE public.staff
   SET default_payout_type = 'owner_draw'
 WHERE lower(btrim(coalesce(first_name,'') || ' ' || coalesce(last_name,''))) = 'mark labella';

NOTIFY pgrst, 'reload schema';
