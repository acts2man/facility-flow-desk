-- Recovered from supabase_migrations.schema_migrations. Already applied in production. Do not edit.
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

CREATE INDEX IF NOT EXISTS idx_contractor_payment_staff ON public.contractor_payment(staff_id, pay_date DESC);
CREATE INDEX IF NOT EXISTS idx_contractor_payment_vendor ON public.contractor_payment(vendor_id, pay_date DESC);
CREATE INDEX IF NOT EXISTS idx_contractor_payment_llc_period ON public.contractor_payment(llc_id, period_start, period_end);
CREATE UNIQUE INDEX IF NOT EXISTS idx_contractor_payment_register_once
  ON public.contractor_payment(check_register_id) WHERE check_register_id IS NOT NULL;

ALTER TABLE public.contractor_payment ENABLE ROW LEVEL SECURITY;

DROP POLICY IF EXISTS contractor_payment_finance_only ON public.contractor_payment;
CREATE POLICY contractor_payment_finance_only ON public.contractor_payment
  AS PERMISSIVE FOR ALL TO authenticated
  USING (has_finance_access()) WITH CHECK (has_finance_access());

NOTIFY pgrst, 'reload schema';
