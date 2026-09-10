-- Recovered from supabase_migrations.schema_migrations. Already applied in production. Do not edit.
ALTER TABLE public.staff_loan
  ADD COLUMN IF NOT EXISTS advanced_on        date,
  ADD COLUMN IF NOT EXISTS advance_method     text,
  ADD COLUMN IF NOT EXISTS advance_reference  text,
  ADD COLUMN IF NOT EXISTS first_period_start date,
  ADD COLUMN IF NOT EXISTS first_period_end   date,
  ADD COLUMN IF NOT EXISTS created_by         uuid,
  ADD COLUMN IF NOT EXISTS paused_at          timestamptz,
  ADD COLUMN IF NOT EXISTS paused_by          uuid,
  ADD COLUMN IF NOT EXISTS pause_reason       text,
  ADD COLUMN IF NOT EXISTS written_off_at     timestamptz,
  ADD COLUMN IF NOT EXISTS written_off_by     uuid,
  ADD COLUMN IF NOT EXISTS write_off_reason   text,
  ADD COLUMN IF NOT EXISTS written_off_amount numeric;

COMMENT ON COLUMN public.staff_loan.advanced_on IS
  'The date the money actually left the lending company. NULL on the four loans that predate this screen - deliberately not inferred from created_at.';

COMMENT ON COLUMN public.staff_loan.advance_method IS
  'check | ach | zelle | cash | other - how the advance was paid OUT. Same vocabulary as contractor_payment.method.';

COMMENT ON COLUMN public.staff_loan.first_period_start IS
  'The first pay period a deduction may be taken from. NULL means no earlier bound and keeps the pre-existing behaviour exactly.';

COMMENT ON COLUMN public.staff_loan.written_off_amount IS
  'What was still owed at the moment of the write-off. balance_remaining goes to 0 in the same statement.';

ALTER TABLE public.staff_loan DROP CONSTRAINT IF EXISTS staff_loan_status_chk;
ALTER TABLE public.staff_loan
  ADD CONSTRAINT staff_loan_status_chk
  CHECK (status IN ('active','paused','paid','written_off'));

COMMENT ON COLUMN public.staff_loan.status IS
  'active | paused | paid | written_off. ONLY active is deducted: get_period_payout_preview and get_period_loan_attachment both filter on it.';

ALTER TABLE public.staff_loan DROP CONSTRAINT IF EXISTS staff_loan_advance_method_chk;
ALTER TABLE public.staff_loan
  ADD CONSTRAINT staff_loan_advance_method_chk
  CHECK (advance_method IS NULL OR advance_method IN ('check','ach','zelle','cash','other'));

ALTER TABLE public.staff_loan DROP CONSTRAINT IF EXISTS staff_loan_first_period_chk;
ALTER TABLE public.staff_loan
  ADD CONSTRAINT staff_loan_first_period_chk
  CHECK ((first_period_start IS NULL) = (first_period_end IS NULL)
         AND (first_period_start IS NULL OR first_period_end > first_period_start));

ALTER TABLE public.staff_loan_installment
  ADD COLUMN IF NOT EXISTS batch_id uuid REFERENCES public.disbursement_batch(id) ON DELETE SET NULL;

COMMENT ON COLUMN public.staff_loan_installment.batch_id IS
  'The payout run whose close recorded this installment. NULL on the eleven rows that predate it - deliberately not guessed.';

CREATE INDEX IF NOT EXISTS idx_staff_loan_installment_batch
  ON public.staff_loan_installment(batch_id) WHERE batch_id IS NOT NULL;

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
  'outside_cash - a repayment the worker handed over directly, which never touched a payout. legacy_deduction - one of the three July 2026 rows that recorded a PAYROLL deduction here; those are never counted.';

COMMENT ON COLUMN public.staff_loan_payment.counts_toward_balance IS
  'False only on the three legacy rows. Every balance reads this column rather than assuming.';

UPDATE public.staff_loan_payment
   SET kind = 'legacy_deduction',
       counts_toward_balance = false,
       paid_on = COALESCE(paid_on, pay_period_end)
 WHERE created_at < timestamptz '2026-09-05 00:00:00-07'
   AND kind <> 'legacy_deduction';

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
  'Append-only record of every decision taken on a worker loan. actor_id is auth.uid() at the time; a NULL actor means the event was reconstructed by a migration.';

COMMENT ON COLUMN public.staff_loan_event.from_value IS
  'The value BEFORE the change, as text. History is never rewritten, so this is the only place the previous figure survives.';

CREATE INDEX IF NOT EXISTS idx_staff_loan_event_loan
  ON public.staff_loan_event(loan_id, occurred_at DESC);

ALTER TABLE public.staff_loan_event ENABLE ROW LEVEL SECURITY;

DROP POLICY IF EXISTS staff_loan_event_read ON public.staff_loan_event;
CREATE POLICY staff_loan_event_read ON public.staff_loan_event
  FOR SELECT TO authenticated USING (true);

REVOKE INSERT, UPDATE, DELETE ON public.staff_loan_event FROM anon, authenticated;
GRANT SELECT ON public.staff_loan_event TO authenticated;

INSERT INTO public.staff_loan_event (loan_id, event_type, actor_id, occurred_at, amount, reason)
SELECT l.id, 'created', NULL, l.created_at, l.original_principal,
       'Reconstructed on 2026-09-05. This loan was created directly in SQL before the loans screen existed, so no actor was recorded.'
FROM public.staff_loan l
WHERE NOT EXISTS (
  SELECT 1 FROM public.staff_loan_event e
   WHERE e.loan_id = l.id AND e.event_type = 'created');

NOTIFY pgrst, 'reload schema';
