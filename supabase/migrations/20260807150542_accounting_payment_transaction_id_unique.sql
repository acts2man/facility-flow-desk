-- Recovered from supabase_migrations.schema_migrations. Already applied in production. Do not edit.
CREATE UNIQUE INDEX IF NOT EXISTS ux_accounting_payment_transaction_id_active
  ON public.accounting_payment (transaction_id)
  WHERE transaction_id IS NOT NULL
    AND COALESCE(is_soft_deleted, false) = false;
