-- Recovered from supabase_migrations.schema_migrations. Already applied in production. Do not edit.
ALTER TABLE public.payer_alias
  ADD COLUMN IF NOT EXISTS portal_url text,
  ADD COLUMN IF NOT EXISTS portal_label text,
  ADD COLUMN IF NOT EXISTS portal_notes text;

COMMENT ON COLUMN public.payer_alias.portal_url IS 'Direct login/upload URL for this payer billing portal. Must be https.';
COMMENT ON COLUMN public.payer_alias.portal_label IS 'Button text shown in UI, e.g. "Open Kaiser Portal". Falls back to alias if null.';
COMMENT ON COLUMN public.payer_alias.portal_notes IS 'Login hints or upload instructions. Never store passwords here - vault item label only.';

ALTER TABLE public.payer_alias
  ADD CONSTRAINT payer_alias_portal_url_https
  CHECK (portal_url IS NULL OR portal_url ~ '^https://');
