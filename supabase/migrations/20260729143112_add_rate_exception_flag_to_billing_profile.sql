-- Recovered from supabase_migrations.schema_migrations. Already applied in production. Do not edit.
ALTER TABLE public.billing_profile
  ADD COLUMN IF NOT EXISTS rate_exception boolean NOT NULL DEFAULT false,
  ADD COLUMN IF NOT EXISTS rate_exception_standard_rate numeric,
  ADD COLUMN IF NOT EXISTS rate_exception_approved_at date,
  ADD COLUMN IF NOT EXISTS rate_exception_approved_by_user_id uuid REFERENCES public.user_profile(id),
  ADD COLUMN IF NOT EXISTS rate_exception_document_url text,
  ADD COLUMN IF NOT EXISTS rate_exception_set_by uuid REFERENCES public.user_profile(id),
  ADD COLUMN IF NOT EXISTS rate_exception_set_at timestamptz;

COMMENT ON COLUMN public.billing_profile.rate_exception IS
  'TRUE when rate_amount is a Mark/Javier-approved exception to the standard SBA rate. Drives the Custom Rate banner on the resident profile.';
COMMENT ON COLUMN public.billing_profile.rate_exception_standard_rate IS
  'What the standard/SBA rate would have been, for delta display on the banner.';
COMMENT ON COLUMN public.billing_profile.rate_exception_notes IS
  'General-purpose profile notes (legacy). NOT a rate-exception indicator - use rate_exception boolean.';

CREATE INDEX IF NOT EXISTS idx_billing_profile_rate_exception
  ON public.billing_profile (resident_id)
  WHERE rate_exception = true;

ALTER TABLE public.billing_profile
  DROP CONSTRAINT IF EXISTS chk_rate_exception_requires_authorizer;
ALTER TABLE public.billing_profile
  ADD CONSTRAINT chk_rate_exception_requires_authorizer
  CHECK (
    rate_exception = false
    OR (rate_exception_authorized_by IS NOT NULL AND btrim(rate_exception_authorized_by) <> '')
  );
