-- Recovered from supabase_migrations.schema_migrations. Already applied in production. Do not edit.
alter table public.resident_billing_flag
  add column if not exists dismissed_at timestamptz,
  add column if not exists dismissed_by text,
  add column if not exists dismissed_reason text;

comment on column public.resident_billing_flag.dismissed_at is 'Set when a user dismisses an auto-applied (derived) flag on one resident. The row stays so sync_resident_billing_flags() will not re-add it; the UI hides it.';

create index if not exists idx_resident_billing_flag_dismissed
  on public.resident_billing_flag (resident_id) where dismissed_at is not null;

notify pgrst, 'reload schema';
