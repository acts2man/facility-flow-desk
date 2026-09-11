-- Recovered from supabase_migrations.schema_migrations. Already applied in production. Do not edit.
-- Phase 2: attach the fail-safe recorder to billing_profile (first billing table).
drop trigger if exists trg_audit_billing_profile on public.billing_profile;
create trigger trg_audit_billing_profile
  after insert or update or delete on public.billing_profile
  for each row execute function public.record_audit_event();
