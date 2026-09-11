-- Recovered from supabase_migrations.schema_migrations. Already applied in production. Do not edit.
-- Phase 2: attach the fail-safe recorder to the two high-volume billing tables.
drop trigger if exists trg_audit_accounting_invoice on public.accounting_invoice;
create trigger trg_audit_accounting_invoice
  after insert or update or delete on public.accounting_invoice
  for each row execute function public.record_audit_event();

drop trigger if exists trg_audit_accounting_payment on public.accounting_payment;
create trigger trg_audit_accounting_payment
  after insert or update or delete on public.accounting_payment
  for each row execute function public.record_audit_event();
