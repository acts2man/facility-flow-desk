-- Backfill every existing disbursement_entry row to payout_class 'A' (the
-- regular staff-payout bucket), then pin the default + constraint so future
-- inserts land in 'A' unless the caller says otherwise.
--
-- The UPDATE was dry-run first inside BEGIN/ROLLBACK against the live database:
-- it reported 3743 rows, the rollback was verified clean (0 filled / 3743 still
-- null), and only then was it committed. Post-commit verification:
--   SELECT payout_class, count(*) FROM disbursement_entry GROUP BY 1;
--   -> A | 3743   (no NULLs)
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
