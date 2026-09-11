-- Recovered from supabase_migrations.schema_migrations. Already applied in production. Do not edit.
ALTER TABLE public.contractor_payment
  ADD COLUMN IF NOT EXISTS covered_timecard_ids   uuid[],
  ADD COLUMN IF NOT EXISTS applied_adjustment_ids uuid[],
  ADD COLUMN IF NOT EXISTS loan_id                uuid REFERENCES public.staff_loan(id),
  ADD COLUMN IF NOT EXISTS loan_installment_id    uuid REFERENCES public.staff_loan_installment(id) ON DELETE SET NULL;

CREATE OR REPLACE FUNCTION public.payments_ui_register_method(p_method text)
RETURNS text LANGUAGE sql IMMUTABLE AS $fix$
  SELECT CASE p_method
           WHEN 'check' THEN 'live_check'
           WHEN 'ach'   THEN 'ach'
           WHEN 'zelle' THEN 'zelle'
           WHEN 'cash'  THEN 'cash'
           ELSE 'other'
         END;
$fix$;

CREATE OR REPLACE FUNCTION public.payments_ui_category_id(p_payment_type text)
RETURNS uuid LANGUAGE sql STABLE SET search_path TO 'public' AS $fix$
  SELECT ec.id
    FROM expense_category ec
   WHERE ec.name = CASE p_payment_type
                     WHEN 'loan_advance'   THEN 'Worker Advances (Repayable)'
                     WHEN 'transportation' THEN 'Transportation'
                     ELSE 'Contract Labor'
                   END
     AND COALESCE(ec.active, true)
   ORDER BY ec.created_at
   LIMIT 1;
$fix$;

GRANT EXECUTE ON FUNCTION public.payments_ui_register_method(text) TO authenticated;
GRANT EXECUTE ON FUNCTION public.payments_ui_category_id(text)     TO authenticated;
