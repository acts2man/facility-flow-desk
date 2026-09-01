-- Contractor payment ledger — the single record of money actually paid to
-- contractors (caregivers and vendors).
--
-- Why this table exists
-- --------------------
-- Contractor money currently lives in two disconnected places, and neither one
-- can produce a 1099:
--
--   * `disbursement_entry` records what a caregiver EARNED per period. It has
--     the period, the days, the rate and the facility — but nothing about how
--     the money moved. It stopped receiving rows on 2026-07-21 because batch
--     generation has no cron and only ever ran by hand.
--   * `check_register` records what LEFT THE BANK. It has the check number, the
--     method and the bank account — but no per-period or per-person earnings
--     context, and it mixes in non-1099 items.
--
-- `contractor_payment` is the join of those two shapes: one row per payment
-- event, carrying both the earnings context (period / days / rate / gross) and
-- the movement context (pay date / method / reference / bank account). It is
-- the foundation for the 1099 build, the staff-file Payout History card, and
-- the Payments UI that follows in a later PR.
--
-- This migration is schema + backfill only. It does not modify, drop or write
-- to check_register, disbursement_entry, disbursement_batch, timecard,
-- staff_payroll_adjustment or staff_loan_installment.

-- ---------------------------------------------------------------------------
-- 1. Table
-- ---------------------------------------------------------------------------

CREATE TABLE IF NOT EXISTS public.contractor_payment (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  staff_id uuid REFERENCES public.staff(id),
  vendor_id uuid REFERENCES public.vendor(id),
  llc_id text NOT NULL,
  facility_id uuid REFERENCES public.facility(id),
  period_start date,
  period_end date,
  pay_date date NOT NULL,
  method text NOT NULL CHECK (method IN ('ach','check','zelle','cash','other')),
  reference text,
  bank_account_id uuid REFERENCES public.bank_account(id),
  days numeric(6,2),
  rate numeric(10,2),
  gross numeric(12,2),
  adjustments_total numeric(12,2) NOT NULL DEFAULT 0,
  loan_deduction numeric(12,2) NOT NULL DEFAULT 0,
  net_amount numeric(12,2) NOT NULL,
  payment_type text NOT NULL DEFAULT 'contractor_payout'
    CHECK (payment_type IN ('contractor_payout','rate_correction','bonus','extra_days',
                            'transportation','loan_advance','loan_repayment','reimbursement','other')),
  taxable_1099 boolean NOT NULL DEFAULT true,
  check_register_id uuid REFERENCES public.check_register(id) ON DELETE SET NULL,
  status text NOT NULL DEFAULT 'recorded' CHECK (status IN ('recorded','cleared','voided')),
  source text NOT NULL DEFAULT 'manual'
    CHECK (source IN ('manual','check_register_backfill','disbursement_backfill','payments_ui','batch')),
  notes text,
  entered_by text,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT contractor_payment_payee_required CHECK (staff_id IS NOT NULL OR vendor_id IS NOT NULL)
);

COMMENT ON TABLE public.contractor_payment IS
  'Single ledger of contractor payments (staff and vendor). Carries both earnings '
  'context (period/days/rate/gross) and payment movement (pay_date/method/reference). '
  'Source of truth for 1099 totals and the staff-file Payout History card.';

COMMENT ON COLUMN public.contractor_payment.taxable_1099 IS
  'False for money that is not income — most importantly repayable worker advances, '
  'which must never reach a 1099.';

COMMENT ON COLUMN public.contractor_payment.check_register_id IS
  'Link to the bank-side check_register row when the payment was cut through the '
  'check register. Unique when present — one register row maps to at most one '
  'ledger row.';

CREATE INDEX IF NOT EXISTS idx_contractor_payment_staff
  ON public.contractor_payment(staff_id, pay_date DESC);
CREATE INDEX IF NOT EXISTS idx_contractor_payment_vendor
  ON public.contractor_payment(vendor_id, pay_date DESC);
CREATE INDEX IF NOT EXISTS idx_contractor_payment_llc_period
  ON public.contractor_payment(llc_id, period_start, period_end);
CREATE INDEX IF NOT EXISTS idx_contractor_payment_year
  ON public.contractor_payment(staff_id, (date_part('year', pay_date)));

-- One check_register row can back at most one ledger row, so the backfill (and
-- any later UI that links a payment to a check) can never double-count a check.
CREATE UNIQUE INDEX IF NOT EXISTS idx_contractor_payment_register_once
  ON public.contractor_payment(check_register_id) WHERE check_register_id IS NOT NULL;

-- DELIBERATELY NO unique constraint on (staff_id, llc_id, period_start, period_end).
-- A single period payout is legitimately split across multiple checks — John
-- Conteh's 08/08–08/21 Vita Bella payout went out as check #2185 ($640) and
-- check #2187 ($1,600). Duplicate detection belongs in the UI as a warning, not
-- as a database constraint that would block a real split.

-- ---------------------------------------------------------------------------
-- 2. updated_at trigger — reuses the repo's existing set_updated_at()
-- ---------------------------------------------------------------------------

DROP TRIGGER IF EXISTS trg_contractor_payment_updated_at ON public.contractor_payment;
CREATE TRIGGER trg_contractor_payment_updated_at
  BEFORE UPDATE ON public.contractor_payment
  FOR EACH ROW EXECUTE FUNCTION public.set_updated_at();

-- ---------------------------------------------------------------------------
-- 3. RLS — mirrors check_register exactly
--    (check_register_finance_only: ALL, authenticated, has_finance_access())
-- ---------------------------------------------------------------------------

ALTER TABLE public.contractor_payment ENABLE ROW LEVEL SECURITY;

DROP POLICY IF EXISTS contractor_payment_finance_only ON public.contractor_payment;
CREATE POLICY contractor_payment_finance_only ON public.contractor_payment
  FOR ALL TO authenticated
  USING (public.has_finance_access())
  WITH CHECK (public.has_finance_access());

-- ---------------------------------------------------------------------------
-- 4. Backfill A — from check_register
--    One ledger row per existing contractor check, so nothing already logged in
--    the check register is lost. Guarded by NOT EXISTS on check_register_id so
--    re-running this migration cannot duplicate rows.
-- ---------------------------------------------------------------------------

INSERT INTO public.contractor_payment
  (staff_id, vendor_id, llc_id, pay_date, method, reference, bank_account_id,
   net_amount, payment_type, taxable_1099, check_register_id, status, source, notes, entered_by)
SELECT
  v.staff_id,
  cr.vendor_id,
  cr.llc_id,
  cr.check_date,
  -- check_register stores 'live_check'; the ledger's vocabulary is 'check'.
  -- Map it here rather than widening the ledger CHECK constraint. A handful of
  -- register rows already carry the literal 'check', so pass that through too.
  CASE WHEN cr.method IN ('live_check','check') THEN 'check'
       WHEN cr.method IN ('ach','zelle','cash') THEN cr.method
       ELSE 'other' END,
  cr.check_number,
  cr.bank_account_id,
  cr.amount,
  CASE WHEN ec.name = 'Worker Advances (Repayable)' THEN 'loan_advance'
       WHEN ec.name = 'Transportation' THEN 'transportation'
       WHEN cr.memo ILIKE '%RATE CORRECTION%' OR cr.memo ILIKE '%Retro rate%' THEN 'rate_correction'
       ELSE 'contractor_payout' END,
  -- A repayable advance is a loan, not income. It must never reach a 1099.
  CASE WHEN ec.name = 'Worker Advances (Repayable)' THEN false ELSE true END,
  cr.id,
  'recorded',
  'check_register_backfill',
  cr.memo,
  'backfill'
FROM public.check_register cr
LEFT JOIN public.vendor v ON v.id = cr.vendor_id
LEFT JOIN public.expense_category ec ON ec.id = cr.category_id
WHERE cr.check_type = 'contractor'
  AND cr.vendor_id IS NOT NULL
  AND NOT EXISTS (
    SELECT 1 FROM public.contractor_payment cp
    WHERE cp.check_register_id = cr.id
  );

-- ---------------------------------------------------------------------------
-- 5. Backfill B — from disbursement_entry
--    Every disbursement entry becomes a ledger row so Payout History keeps its
--    pre-July history. method = 'other' with no reference is correct and
--    intentional: the batch tables genuinely never recorded how the money
--    moved, and guessing 'check' would put a false fact in the ledger.
--
--    llc_id is NOT NULL on the ledger but nullable on both batch tables (183
--    entries have no LLC anywhere in the chain). Those fall back to the
--    'UNASSIGNED' sentinel rather than being dropped from the backfill —
--    losing the history is worse than an obviously-wrong LLC label, and the
--    sentinel surfaces in the 1099 totals so it gets corrected.
-- ---------------------------------------------------------------------------

INSERT INTO public.contractor_payment
  (staff_id, llc_id, facility_id, period_start, period_end, pay_date, method,
   days, rate, gross, adjustments_total, net_amount, payment_type, taxable_1099,
   status, source, notes, entered_by)
SELECT
  de.staff_id,
  COALESCE(de.llc_id, db.llc_id, f.llc_id, 'UNASSIGNED'),
  de.facility_id,
  db.period_start,
  db.period_end,
  db.period_end + 7,
  'other',
  de.days_worked,
  de.rate,
  de.gross_disbursement,
  COALESCE(de.adjustments_total, 0),
  COALESCE(de.net_disbursement, de.gross_disbursement),
  'contractor_payout',
  true,
  'recorded',
  'disbursement_backfill',
  'Backfilled from disbursement batch. Payment method and reference unknown - the batch recorded '
  || 'what was earned, not how it was paid.',
  'backfill'
FROM public.disbursement_entry de
JOIN public.disbursement_batch db ON db.id = de.batch_id
LEFT JOIN public.facility f ON f.id = de.facility_id
WHERE de.staff_id IS NOT NULL
  AND NOT EXISTS (
    SELECT 1 FROM public.contractor_payment cp
    WHERE cp.source = 'disbursement_backfill'
      AND cp.staff_id = de.staff_id
      AND cp.period_start IS NOT DISTINCT FROM db.period_start
      AND cp.period_end IS NOT DISTINCT FROM db.period_end
      AND cp.facility_id IS NOT DISTINCT FROM de.facility_id
      AND cp.gross IS NOT DISTINCT FROM de.gross_disbursement
      AND cp.net_amount = COALESCE(de.net_disbursement, de.gross_disbursement)
  );

-- ---------------------------------------------------------------------------
-- 6. Read functions for the staff file
--    SECURITY DEFINER so the payroll-gated staff profile can read a payment
--    history the finance-only RLS policy would otherwise hide. Both are scoped
--    to a single staff member and expose no other payee's rows.
-- ---------------------------------------------------------------------------

CREATE OR REPLACE FUNCTION public.get_staff_payment_history(p_staff_id uuid)
RETURNS TABLE (
  id uuid, pay_date date, period_start date, period_end date,
  llc_name text, facility_name text, method text, reference text,
  days numeric, rate numeric, gross numeric, adjustments_total numeric,
  loan_deduction numeric, net_amount numeric, payment_type text,
  taxable_1099 boolean, status text, source text, notes text
) LANGUAGE sql STABLE SECURITY DEFINER SET search_path TO 'public' AS $$
  SELECT cp.id, cp.pay_date, cp.period_start, cp.period_end,
         COALESCE(l.name, cp.llc_id), f.name, cp.method, cp.reference,
         cp.days, cp.rate, cp.gross, cp.adjustments_total, cp.loan_deduction,
         cp.net_amount, cp.payment_type, cp.taxable_1099, cp.status, cp.source, cp.notes
  FROM contractor_payment cp
  LEFT JOIN llc l ON l.llc_id = cp.llc_id
  LEFT JOIN facility f ON f.id = cp.facility_id
  WHERE cp.staff_id = p_staff_id AND cp.status <> 'voided'
  ORDER BY cp.pay_date DESC, cp.created_at DESC;
$$;

CREATE OR REPLACE FUNCTION public.get_staff_1099_totals(p_staff_id uuid)
RETURNS TABLE (tax_year int, llc_id text, llc_name text, total numeric, payment_count bigint)
LANGUAGE sql STABLE SECURITY DEFINER SET search_path TO 'public' AS $$
  SELECT date_part('year', cp.pay_date)::int, cp.llc_id, COALESCE(l.name, cp.llc_id),
         SUM(cp.net_amount), COUNT(*)
  FROM contractor_payment cp
  LEFT JOIN llc l ON l.llc_id = cp.llc_id
  WHERE cp.staff_id = p_staff_id AND cp.status <> 'voided' AND cp.taxable_1099 = true
  GROUP BY 1,2,3 ORDER BY 1 DESC, 4 DESC;
$$;

GRANT EXECUTE ON FUNCTION public.get_staff_payment_history(uuid) TO authenticated;
GRANT EXECUTE ON FUNCTION public.get_staff_1099_totals(uuid) TO authenticated;

NOTIFY pgrst, 'reload schema';
