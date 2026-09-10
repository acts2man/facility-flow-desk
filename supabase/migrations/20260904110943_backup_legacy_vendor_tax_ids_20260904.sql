-- Recovered from supabase_migrations.schema_migrations. Already applied in production. Do not edit.
CREATE TABLE IF NOT EXISTS public.vendor_tax_id_legacy_backup_20260904 (
  vendor_id uuid PRIMARY KEY,
  display_name text,
  payee_type text,
  tax_id_type text,
  tax_id_encrypted text,
  tax_id_last4 text,
  backed_up_at timestamptz NOT NULL DEFAULT now()
);

ALTER TABLE public.vendor_tax_id_legacy_backup_20260904 ENABLE ROW LEVEL SECURITY;

INSERT INTO public.vendor_tax_id_legacy_backup_20260904
  (vendor_id, display_name, payee_type, tax_id_type, tax_id_encrypted, tax_id_last4)
SELECT v.id, v.display_name, v.payee_type, v.tax_id_type, v.tax_id_encrypted, v.tax_id_last4
FROM public.vendor v
WHERE v.tax_id_encrypted ~ '^[0-9a-f]{24}:[0-9a-f]+$'
ON CONFLICT (vendor_id) DO NOTHING;

NOTIFY pgrst, 'reload schema';
