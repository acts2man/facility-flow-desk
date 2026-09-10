-- Recovered from supabase_migrations.schema_migrations. Already applied in production. Do not edit.
-- Backfill every existing disbursement_entry row to payout_class 'A' (the
-- regular staff-payout bucket), then pin the default + constraint so future
-- inserts land in 'A' unless the caller says otherwise. Dry-run of this UPDATE
-- (BEGIN/ROLLBACK) reported 3743 rows.
UPDATE public.disbursement_entry
   SET payout_class = 'A'
 WHERE payout_class IS DISTINCT FROM 'A';

ALTER TABLE public.disbursement_entry
  ALTER COLUMN payout_class SET DEFAULT 'A';

ALTER TABLE public.disbursement_entry
  DROP CONSTRAINT IF EXISTS disbursement_entry_payout_class_check;

ALTER TABLE public.disbursement_entry
  ADD CONSTRAINT disbursement_entry_payout_class_check
  CHECK (payout_class IS NULL OR payout_class IN ('A','B'));

COMMENT ON COLUMN public.disbursement_entry.payout_class IS
  'Reporting bucket for v_payout_summary. A = regular staff disbursement (this ledger). B = cash allocations from payment_allocation.';
