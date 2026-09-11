-- Recovered from supabase_migrations.schema_migrations. Already applied in production. Do not edit.
ALTER TABLE public.accounting_payment
  DROP CONSTRAINT IF EXISTS accounting_payment_status_check;

ALTER TABLE public.accounting_payment
  ADD CONSTRAINT accounting_payment_status_check
  CHECK (status = ANY (ARRAY[
    'pending'::text,
    'completed'::text,
    'failed'::text,
    'returned'::text,
    'chargeback'::text,
    'refund'::text,
    'reversed'::text
  ]));
