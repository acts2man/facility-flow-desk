-- Recovered from supabase_migrations.schema_migrations. Already applied in production. Do not edit.
create table if not exists collections_worklist_item (
  id                uuid primary key default gen_random_uuid(),
  work_date         date not null default (now() at time zone 'America/Los_Angeles')::date,
  collection_case_id uuid references collection_case(id) on delete cascade,
  invoice_id        uuid references accounting_invoice(id) on delete cascade,
  track             text not null,
  reason            text not null,
  reason_detail     text,
  days_offset       int,
  amount            numeric(12,2),
  section           text not null,
  status            text not null default 'open',
  completed_at      timestamptz,
  completed_by      uuid,
  created_at        timestamptz not null default now(),
  constraint cwi_section_check check (section in ('overdue','due_soon','mastercare','remittance')),
  constraint cwi_status_check  check (status  in ('open','done','deferred'))
);

create unique index if not exists cwi_unique_case_day
  on collections_worklist_item (work_date, collection_case_id, reason)
  where collection_case_id is not null;

create unique index if not exists cwi_unique_invoice_day
  on collections_worklist_item (work_date, invoice_id, reason)
  where collection_case_id is null and invoice_id is not null;

create index if not exists cwi_open_by_date
  on collections_worklist_item (work_date, status);

alter table collections_worklist_item enable row level security;

create policy cwi_read on collections_worklist_item for select to authenticated
  using (has_finance_access() or _current_functional_role() in
         ('executive_director','app_manager','accounting_manager'));

create policy cwi_write on collections_worklist_item for update to authenticated
  using (has_finance_access() or _current_functional_role() in
         ('executive_director','app_manager','accounting_manager'))
  with check (true);
