-- Recovered from supabase_migrations.schema_migrations. Already applied in production. Do not edit.
create table if not exists collections_reminder_log (
  id            uuid primary key default gen_random_uuid(),
  work_date     date not null,
  days_offset   int  not null,
  track         text not null,
  invoice_id    uuid references accounting_invoice(id),
  invoice_number text,
  resident_name text,
  amount        numeric(12,2),
  trigger       text not null,
  dry_run       boolean not null default true,
  sandbox       boolean,
  resend_id     text,
  status        text not null,
  error         text,
  fired_by      text,
  created_at    timestamptz not null default now()
);

create index if not exists crl_by_date on collections_reminder_log (work_date, days_offset);
create unique index if not exists crl_no_dupe_real
  on collections_reminder_log (work_date, days_offset, invoice_id)
  where dry_run = false and status = 'sent';

alter table collections_reminder_log enable row level security;

create policy crl_read on collections_reminder_log for select to authenticated
  using (has_finance_access() or _has_functional_role(
         array['executive_director','app_manager','accounting_manager']));
