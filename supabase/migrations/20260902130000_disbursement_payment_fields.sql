-- Payment fields on the contractor payout entry, and a real state machine on
-- the batch that carries it.
--
-- ── WHY THIS EXISTS ─────────────────────────────────────────────────────────
-- Verified against production on 2026-09-02:
--
--   * disbursement_batch / disbursement_entry record what a caregiver EARNED —
--     worker, LLC, days, rate, gross, adjustments, net. Correct as far as it
--     goes.
--   * They record NOTHING about how the money moved. No method, no paid date,
--     no reference (check number / ACH trace / confirmation), no paid-by. All
--     703 batches sit at status 'exported'; not one says paid.
--   * 2,190 timecards carry status='paid' and EVERY ONE has
--     disbursement_batch_id NULL. The flag is being flipped by hand, so nothing
--     connects a paid day to a payment.
--
-- The consequence is not cosmetic: when a caregiver asks "when did you pay me
-- for August 3", the CRM cannot answer, 1099s carry a work date but no payment
-- date, and a loan repayment cannot point at the payout it came out of.
-- bed_lease_payout_obligation has had paid_date and payment_reference all
-- along. Contractors have had neither.
--
-- This migration is schema only. It writes no data, backfills nothing, and
-- leaves every existing row's existing columns exactly as they are.

-- ---------------------------------------------------------------------------
-- 1. disbursement_entry — how the money actually moved
-- ---------------------------------------------------------------------------

ALTER TABLE public.disbursement_entry
  ADD COLUMN IF NOT EXISTS payment_method              text,
  ADD COLUMN IF NOT EXISTS paid_date                   date,
  ADD COLUMN IF NOT EXISTS payment_reference           text,
  -- NO DEFAULT HERE — see the separate SET DEFAULT below.
  ADD COLUMN IF NOT EXISTS payment_status              text,
  ADD COLUMN IF NOT EXISTS paid_by                     uuid REFERENCES public.user_profile(id),
  ADD COLUMN IF NOT EXISTS paid_at                     timestamptz,
  ADD COLUMN IF NOT EXISTS matched_bank_transaction_id uuid REFERENCES public.bank_transaction(id),
  ADD COLUMN IF NOT EXISTS payment_note                text;

-- The default is set in a SEPARATE statement, AFTER the column exists.
--
-- Adding the column WITH the default would have backfilled all 3,743 existing
-- entries across 703 batches as 'pending' — asserting that contractors who were
-- in fact paid, months ago, are awaiting payment. NULL is the honest value:
-- this database has no record of how those payouts moved, because the old
-- batches never recorded one.
--
-- Setting the default afterwards touches no existing row and still gives every
-- NEW entry 'pending', which is what a freshly built payout run should say.
ALTER TABLE public.disbursement_entry
  ALTER COLUMN payment_status SET DEFAULT 'pending';

COMMENT ON COLUMN public.disbursement_entry.payment_method IS
  'How this worker was paid for this run. Defaults in the UI from '
  'staff.payment_method but is overridable per payment — a direct-deposit '
  'worker is sometimes handed a live check.';

COMMENT ON COLUMN public.disbursement_entry.payment_reference IS
  'Check number, ACH trace, or confirmation number. The answer to "when and how '
  'did you pay me for that day".';

COMMENT ON COLUMN public.disbursement_entry.payment_status IS
  'pending | sent | cleared | returned | voided, defaulting to ''pending'' for '
  'NEW entries only. NULL on all 3,743 pre-existing entries and that is '
  'deliberate: those contractors were paid, but the old batches never recorded '
  'how, so NULL says "unknown" rather than ''pending'' saying "still owed". '
  'Every consumer reads it as coalesce(payment_status, ''pending'') for the '
  'purpose of "is this run finished", and no screen treats a legacy '
  '''exported'' batch as an unpaid queue.';

COMMENT ON COLUMN public.disbursement_entry.matched_bank_transaction_id IS
  'Deliberately added now and left UNPOPULATED. The reconciliation matcher that '
  'fills it is separate work; the column exists here so that work needs no '
  'second migration. There is no matching logic in this change.';

-- Enumerated columns get real constraints. Both tolerate NULL: an entry that
-- has not been paid yet has no method, and payment_status is only ever NULL on
-- a row created before this migration by a client that names the column
-- explicitly.
ALTER TABLE public.disbursement_entry
  DROP CONSTRAINT IF EXISTS disbursement_entry_payment_method_chk;
ALTER TABLE public.disbursement_entry
  ADD CONSTRAINT disbursement_entry_payment_method_chk
  CHECK (payment_method IS NULL
         OR payment_method IN ('direct_deposit','live_check','cash','zelle','other'));

ALTER TABLE public.disbursement_entry
  DROP CONSTRAINT IF EXISTS disbursement_entry_payment_status_chk;
ALTER TABLE public.disbursement_entry
  ADD CONSTRAINT disbursement_entry_payment_status_chk
  CHECK (payment_status IS NULL
         OR payment_status IN ('pending','sent','cleared','returned','voided'));

-- "What did we pay out on this date" and "which payout does this bank line
-- belong to" are the two lookups these columns exist to answer.
CREATE INDEX IF NOT EXISTS idx_disbursement_entry_paid_date
  ON public.disbursement_entry(paid_date);
CREATE INDEX IF NOT EXISTS idx_disbursement_entry_matched_bank_txn
  ON public.disbursement_entry(matched_bank_transaction_id)
  WHERE matched_bank_transaction_id IS NOT NULL;

-- The staff-profile payment history reads every entry for one worker, newest
-- first. Without this it is a sequential scan of the whole table per profile.
CREATE INDEX IF NOT EXISTS idx_disbursement_entry_staff
  ON public.disbursement_entry(staff_id);

-- ---------------------------------------------------------------------------
-- 2. disbursement_batch — draft → approved → paid → closed
-- ---------------------------------------------------------------------------
--
-- 'exported' STAYS VALID. 703 historical rows use it and are NOT migrated to a
-- new status: they are the record of the pre-payment-tracking era, and
-- rewriting them would invent a payment history that was never recorded. The
-- payout-run state machine simply never issues 'exported' for a new run.

ALTER TABLE public.disbursement_batch
  DROP CONSTRAINT IF EXISTS disbursement_batch_status_check;
ALTER TABLE public.disbursement_batch
  ADD CONSTRAINT disbursement_batch_status_check
  CHECK (status IN ('draft','approved','exported','paid','closed'));

ALTER TABLE public.disbursement_batch
  ADD COLUMN IF NOT EXISTS approved_by uuid REFERENCES public.user_profile(id),
  ADD COLUMN IF NOT EXISTS approved_at timestamptz,
  ADD COLUMN IF NOT EXISTS closed_by   uuid REFERENCES public.user_profile(id),
  ADD COLUMN IF NOT EXISTS closed_at   timestamptz;

COMMENT ON COLUMN public.disbursement_batch.status IS
  'draft | approved | paid | closed are the payout-run state machine. '
  '''exported'' is the LEGACY value carried by 703 pre-2026-07-21 batches; it is '
  'kept valid on purpose and is never issued for a new run.';

-- A payout run is identified by its LLC and its pay period. The screen looks
-- runs up by exactly that triple.
CREATE INDEX IF NOT EXISTS idx_disbursement_batch_period_llc
  ON public.disbursement_batch(period_start, period_end, llc_id);

NOTIFY pgrst, 'reload schema';
