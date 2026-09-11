-- Recovered from supabase_migrations.schema_migrations. Already applied in production. Do not edit.
DO $$
BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM pg_constraint
    WHERE conname = 'pni_transaction_llc_id_required'
      AND conrelid = 'public.pni_transaction'::regclass
  ) THEN
    ALTER TABLE public.pni_transaction
      ADD CONSTRAINT pni_transaction_llc_id_required
      CHECK (nullif(btrim(llc_id), '') IS NOT NULL OR deleted_at IS NOT NULL);
  END IF;
END $$;
