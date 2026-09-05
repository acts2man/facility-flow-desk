-- Worker loans get a lifecycle: how the advance went out, when deductions
-- start, pausing, writing off, and an append-only record of who did each.
--
-- ── WHAT ALREADY EXISTED (verified against the live database 2026-09-05) ────
-- The loan tables themselves are sound and are NOT redesigned here:
--
--   staff_loan              original_principal, installment_amount,
--                           total_installments, installments_paid,
--                           balance_remaining, status, notes, llc_id.
--   staff_loan_installment  one row per pay period actually deducted, UNIQUE on
--                           (loan_id, period_start, period_end).
--   staff_loan_payment      loan_id, pay_period_end, amount, deducted_via, note.
--
-- get_period_payout_preview already attaches an installment to the LENDING
-- LLC's row (20260902130200), and payout_run_close already records the
-- installment on close, LLC-scoped and idempotent. Neither is rebuilt here.
--
-- What was missing is everything AROUND the money: the four live loans were
-- typed in by hand in SQL, so nothing records how the cash left, which pay
-- period the deductions were meant to start from, or who decided anything.
-- That is what this migration adds.
--
-- ── WHAT THIS MIGRATION DOES NOT DO ────────────────────────────────────────
-- It does not guess. No existing value is rewritten except the two legacy
-- classification columns on staff_loan_payment described in section 3, and
-- those are set from arithmetic that is stated in full there. No loan's
-- balance, counter, principal or llc_id is touched.

-- ---------------------------------------------------------------------------
-- 1. staff_loan — the advance, the start of deductions, and the lifecycle
-- ---------------------------------------------------------------------------

ALTER TABLE public.staff_loan
  -- How the money went OUT. Distinct from how it comes back: the advance is a
  -- single event on a date by a method, the repayment is a schedule.
  ADD COLUMN IF NOT EXISTS advanced_on        date,
  ADD COLUMN IF NOT EXISTS advance_method     text,
  ADD COLUMN IF NOT EXISTS advance_reference  text,

  -- The first pay period deductions may be taken from. Until now this lived
  -- only as English in `notes` ("first deduction on the 09/11/26 pay date"),
  -- which no query can read — so the payout preview offered an installment on
  -- the very next period regardless of what the worker had been told.
  -- get_period_payout_preview honours it as of 20260905140200.
  ADD COLUMN IF NOT EXISTS first_period_start date,
  ADD COLUMN IF NOT EXISTS first_period_end   date,

  -- Lifecycle. Every one of these is written only by the RPCs in the next
  -- migration, each of which records an event row as well.
  ADD COLUMN IF NOT EXISTS created_by         uuid,
  ADD COLUMN IF NOT EXISTS paused_at          timestamptz,
  ADD COLUMN IF NOT EXISTS paused_by          uuid,
  ADD COLUMN IF NOT EXISTS pause_reason       text,
  ADD COLUMN IF NOT EXISTS written_off_at     timestamptz,
  ADD COLUMN IF NOT EXISTS written_off_by     uuid,
  ADD COLUMN IF NOT EXISTS write_off_reason   text,
  ADD COLUMN IF NOT EXISTS written_off_amount numeric;

COMMENT ON COLUMN public.staff_loan.advanced_on IS
  'The date the money actually left the lending company. NULL on the four loans '
  'that predate this screen — deliberately not inferred from created_at, which '
  'is when somebody typed the row, not when the cash moved.';

COMMENT ON COLUMN public.staff_loan.advance_method IS
  'check | ach | zelle | cash | other — how the advance was paid OUT. Same '
  'vocabulary as contractor_payment.method so the two can be read together.';

COMMENT ON COLUMN public.staff_loan.first_period_start IS
  'The first pay period a deduction may be taken from. NULL means "no earlier '
  'bound" and keeps the pre-existing behaviour exactly: the next period is '
  'fair game. get_period_payout_preview and get_period_loan_attachment both '
  'refuse to offer an installment for a period starting before this date.';

COMMENT ON COLUMN public.staff_loan.written_off_amount IS
  'What was still owed at the moment of the write-off. balance_remaining goes '
  'to 0 in the same statement, so the two together say "this much was forgiven" '
  'without the balance pretending money is still collectable.';

-- status has never had a constraint; live data is 'active' on all four rows and
-- payout_run_close already writes 'paid'. Pausing and writing off need two more
-- values, and the whole set is pinned here so a typo cannot invent a status
-- that get_period_payout_preview's `status = 'active'` test would silently skip.
ALTER TABLE public.staff_loan DROP CONSTRAINT IF EXISTS staff_loan_status_chk;
ALTER TABLE public.staff_loan
  ADD CONSTRAINT staff_loan_status_chk
  CHECK (status IN ('active','paused','paid','written_off'));

COMMENT ON COLUMN public.staff_loan.status IS
  'active | paused | paid | written_off. ONLY ''active'' is deducted: '
  'get_period_payout_preview and get_period_loan_attachment both filter on it, '
  'so pausing a loan is what stops the next payout run taking an installment.';

ALTER TABLE public.staff_loan DROP CONSTRAINT IF EXISTS staff_loan_advance_method_chk;
ALTER TABLE public.staff_loan
  ADD CONSTRAINT staff_loan_advance_method_chk
  CHECK (advance_method IS NULL OR advance_method IN ('check','ach','zelle','cash','other'));

-- Both halves of a pay period or neither — a half-set bound is not a bound.
ALTER TABLE public.staff_loan DROP CONSTRAINT IF EXISTS staff_loan_first_period_chk;
ALTER TABLE public.staff_loan
  ADD CONSTRAINT staff_loan_first_period_chk
  CHECK ((first_period_start IS NULL) = (first_period_end IS NULL)
         AND (first_period_start IS NULL OR first_period_end > first_period_start));

-- ---------------------------------------------------------------------------
-- 2. staff_loan_installment — which payout run took it
-- ---------------------------------------------------------------------------
-- The installment row has always known the pay period but never the run. The
-- schedule on the loan screen has to link a deducted row to the payout it came
-- out of, and the notes field ("Recorded on close of the LLC-0006 payout run")
-- is prose, not a link.
ALTER TABLE public.staff_loan_installment
  ADD COLUMN IF NOT EXISTS batch_id uuid REFERENCES public.disbursement_batch(id) ON DELETE SET NULL;

COMMENT ON COLUMN public.staff_loan_installment.batch_id IS
  'The payout run whose close recorded this installment. Set by payout_run_close '
  'from 20260905140200 onward. NULL on the eleven rows that predate it — those '
  'were hand-backfilled from bank arithmetic and are DELIBERATELY NOT guessed: '
  'checked on 2026-09-05, not one of them has an unambiguous batch for its '
  '(worker, period, lending LLC), so any backfill would be a fabricated link '
  'between a deduction and a payout that may not be the one it came from.';

CREATE INDEX IF NOT EXISTS idx_staff_loan_installment_batch
  ON public.staff_loan_installment(batch_id) WHERE batch_id IS NOT NULL;

-- ---------------------------------------------------------------------------
-- 3. staff_loan_payment — repayments that did NOT come off a payout
-- ---------------------------------------------------------------------------
-- ⚠️ THIS TABLE DOES NOT CURRENTLY MEAN WHAT ITS NAME SUGGESTS, and the three
-- rows in it must not be added to any balance. Verified row by row on
-- 2026-09-05:
--
--   Sera Nakalevu   $500  pay_period_end 2026-07-10  "Direct Deposit / Check"
--   Timoci Nakalevu $500  pay_period_end 2026-07-10
--   Isikeli T.      $200  pay_period_end 2026-07-10
--
-- All three are PAYROLL DEDUCTIONS, not outside payments. Sera's and Timoci's
-- duplicate the staff_loan_installment rows for 2026-06-27–2026-07-10 exactly.
-- Isikeli's has no matching installment row, but his balance ($400 on a $1,000
-- principal, against three installments of $200) already excludes it, and the
-- owner confirmed 3 of 5 — so counting it would make his balance $200 and
-- contradict what the worker has been told.
--
-- Counting any of the three would therefore double-count real money. They are
-- classified as legacy and excluded from every balance, and the loan screen
-- shows them under their own heading saying exactly that. From here on the
-- table means one thing only: a repayment that did NOT come off a payout.
ALTER TABLE public.staff_loan_payment
  ADD COLUMN IF NOT EXISTS kind         text NOT NULL DEFAULT 'outside_cash',
  ADD COLUMN IF NOT EXISTS counts_toward_balance boolean NOT NULL DEFAULT true,
  ADD COLUMN IF NOT EXISTS paid_on      date,
  ADD COLUMN IF NOT EXISTS method       text,
  ADD COLUMN IF NOT EXISTS reference    text,
  ADD COLUMN IF NOT EXISTS recorded_by  uuid;

ALTER TABLE public.staff_loan_payment DROP CONSTRAINT IF EXISTS staff_loan_payment_kind_chk;
ALTER TABLE public.staff_loan_payment
  ADD CONSTRAINT staff_loan_payment_kind_chk
  CHECK (kind IN ('outside_cash','legacy_deduction'));

ALTER TABLE public.staff_loan_payment DROP CONSTRAINT IF EXISTS staff_loan_payment_method_chk;
ALTER TABLE public.staff_loan_payment
  ADD CONSTRAINT staff_loan_payment_method_chk
  CHECK (method IS NULL OR method IN ('check','ach','zelle','cash','other'));

ALTER TABLE public.staff_loan_payment DROP CONSTRAINT IF EXISTS staff_loan_payment_amount_chk;
ALTER TABLE public.staff_loan_payment
  ADD CONSTRAINT staff_loan_payment_amount_chk CHECK (amount > 0);

COMMENT ON COLUMN public.staff_loan_payment.kind IS
  'outside_cash — a repayment the worker handed over directly (cash, a personal '
  'check, a Zelle), which never touched a payout. legacy_deduction — one of the '
  'three July 2026 rows that recorded a PAYROLL deduction here before '
  'staff_loan_installment existed; those are never counted, see the migration.';

COMMENT ON COLUMN public.staff_loan_payment.counts_toward_balance IS
  'False only on the three legacy rows. Every balance and every reconciliation '
  'reads this column rather than assuming, so the legacy rows stay visible on '
  'screen without ever being added to a total.';

-- Classify the pre-existing rows. Bounded to rows created before this migration
-- so re-running it cannot reclassify a real outside payment recorded later.
UPDATE public.staff_loan_payment
   SET kind = 'legacy_deduction',
       counts_toward_balance = false,
       paid_on = COALESCE(paid_on, pay_period_end)
 WHERE created_at < timestamptz '2026-09-05 00:00:00-07'
   AND kind <> 'legacy_deduction';

-- ---------------------------------------------------------------------------
-- 4. staff_loan_event — who did what, and when
-- ---------------------------------------------------------------------------
-- Append-only. Every lifecycle RPC writes exactly one row. Nothing updates or
-- deletes from it, and no client grant allows a write: the RPCs are SECURITY
-- DEFINER, so the trail cannot be edited from the screen that produces it.
CREATE TABLE IF NOT EXISTS public.staff_loan_event (
  id           uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  loan_id      uuid NOT NULL REFERENCES public.staff_loan(id) ON DELETE CASCADE,
  event_type   text NOT NULL CHECK (event_type IN (
                 'created','paused','resumed','installment_changed',
                 'cash_payment_recorded','written_off')),
  actor_id     uuid,
  occurred_at  timestamptz NOT NULL DEFAULT now(),
  amount       numeric,
  from_value   text,
  to_value     text,
  reason       text,
  details      jsonb
);

COMMENT ON TABLE public.staff_loan_event IS
  'Append-only record of every decision taken on a worker loan: paused, resumed, '
  'installment changed, cash taken, written off. actor_id is auth.uid() at the '
  'time; a NULL actor means the event was reconstructed by a migration and says '
  'so in `reason`.';

COMMENT ON COLUMN public.staff_loan_event.from_value IS
  'The value BEFORE the change, as text, for the changes that have one — an '
  'installment amount or a status. History is never rewritten, so this is the '
  'only place the previous figure survives.';

CREATE INDEX IF NOT EXISTS idx_staff_loan_event_loan
  ON public.staff_loan_event(loan_id, occurred_at DESC);

ALTER TABLE public.staff_loan_event ENABLE ROW LEVEL SECURITY;

-- Readable by any signed-in user the app already lets near this data (the loan
-- screens are gated at the route layer by PAYROLL_PATHS and PayrollAccessGuard).
-- There is deliberately NO insert/update/delete policy: writes reach this table
-- only through the SECURITY DEFINER RPCs, which run as the owner and bypass RLS.
DROP POLICY IF EXISTS staff_loan_event_read ON public.staff_loan_event;
CREATE POLICY staff_loan_event_read ON public.staff_loan_event
  FOR SELECT TO authenticated USING (true);

REVOKE INSERT, UPDATE, DELETE ON public.staff_loan_event FROM anon, authenticated;
GRANT SELECT ON public.staff_loan_event TO authenticated;

-- The four loans that predate this screen get a 'created' event so the trail is
-- not silently empty for them. The actor is NULL because there is genuinely no
-- record of who typed the SQL — inventing one would be worse than saying so.
INSERT INTO public.staff_loan_event (loan_id, event_type, actor_id, occurred_at, amount, reason)
SELECT l.id, 'created', NULL, l.created_at, l.original_principal,
       'Reconstructed on 2026-09-05. This loan was created directly in SQL before '
       'the loans screen existed, so no actor was recorded.'
FROM public.staff_loan l
WHERE NOT EXISTS (
  SELECT 1 FROM public.staff_loan_event e
   WHERE e.loan_id = l.id AND e.event_type = 'created');

NOTIFY pgrst, 'reload schema';
