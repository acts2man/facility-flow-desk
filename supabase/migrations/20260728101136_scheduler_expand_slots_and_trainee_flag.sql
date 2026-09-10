-- Recovered from supabase_migrations.schema_migrations. Already applied in production. Do not edit.
ALTER TABLE public.schedule_assignment DROP CONSTRAINT chk_slot;
ALTER TABLE public.schedule_assignment ADD CONSTRAINT chk_slot CHECK (slot >= 1 AND slot <= 10);
ALTER TABLE public.schedule_assignment ADD COLUMN IF NOT EXISTS is_trainee boolean NOT NULL DEFAULT false;
COMMENT ON COLUMN public.schedule_assignment.is_trainee IS 'Per-shift trainee marker. Visual/ops only - does NOT affect pay, payout preview, or eligibility. Self-expires because it lives on the shift row, not the staff profile.';
