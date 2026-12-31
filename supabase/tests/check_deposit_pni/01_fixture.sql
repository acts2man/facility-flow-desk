-- Minimal stand-in for the live objects the check-deposit and intercompany migrations read. Local throwaway cluster only.
create role anon nologin; create role authenticated nologin; create role service_role nologin bypassrls;
create schema auth; create schema storage;
create function auth.uid() returns uuid language sql stable as
  $$ select nullif(current_setting('request.jwt.claim.sub', true), '')::uuid $$;
grant usage on schema auth, public, storage to anon, authenticated, service_role;
grant execute on function auth.uid() to public;
create table storage.buckets (id text primary key, name text, public boolean, file_size_limit bigint, allowed_mime_types text[]);
create table storage.objects (bucket_id text, name text, owner uuid, owner_id text);
alter table storage.objects enable row level security;

create table public.user_profile (id uuid primary key, email text, is_active boolean, exclude_from_task_assignment boolean,
  created_at timestamptz default now(), display_name text, first_name text, last_name text, role text);
create table public.functional_assignment (user_email text, assigned_role text, additional_roles jsonb default '[]');
create function public.normalize_role(text) returns text language sql immutable as $$ select lower(btrim($1)) $$;
create function public.effective_actor_uuid(p uuid default null) returns uuid language sql stable as $$ select p $$;
create table public.llc (llc_id text primary key, name text);
create table public.bank_account (id uuid primary key default gen_random_uuid(), llc_id text, last_four text, bank_name text,
  account_name text, active boolean default true);
create table public.payer_alias (id uuid primary key, alias text);
create table public.resident (id uuid primary key, first_name text, last_name text);
create table public.accounting_invoice (id uuid primary key, number text);
create table public.accounting_payment (id uuid primary key default gen_random_uuid(), method text, is_soft_deleted boolean,
  status text, cascaded_from_payment_id uuid, bank_transaction_id uuid, is_legacy_import boolean, import_source text,
  qb_payment_id text, check_group_id uuid, reference_number text, llc_id text, payment_date date, amount numeric,
  payer_alias_id uuid, resident_id uuid, invoice_id uuid, created_at timestamptz default now(), attachment_urls text[]);
create table public.pni_transaction (id uuid primary key default gen_random_uuid(), resident_id uuid, llc_id text, txn_type text, amount numeric, transaction_date date, description text, source_name text, reference_number text, receipt_url text, created_at timestamptz default now(), written_off_at timestamptz, check_group_id uuid, payment_method text, bank_transaction_id uuid, voided_at timestamptz, deleted_at timestamptz, cash_not_deposited boolean default false);
create function public.payment_cascade_total(p uuid) returns numeric language sql stable as $$ select amount from public.accounting_payment where id = p $$;
create table public.task (id uuid primary key default gen_random_uuid(), title text, description text, acceptance_criteria text,
  due_date date, priority text, source text, task_type text, assigned_to uuid, assigned_by uuid, reviewer_id uuid,
  status text, source_entity_type text, source_entity_id uuid, department text, last_activity_at timestamptz,
  closed_at timestamptz, reviewed_at timestamptz, review_note text, updated_at timestamptz);
create table public.task_event (id bigserial primary key, task_id uuid, event text, from_status text, to_status text,
  actor_id uuid, detail text);
create table public.intercompany_reason (id uuid primary key default gen_random_uuid(), label text, active boolean default true);
create table public.intercompany_transfer (id uuid primary key default gen_random_uuid(), from_llc_id text, to_llc_id text,
  resident_id uuid, invoice_id uuid, amount numeric, expected_by date, reference text, reason text,
  status text default 'pending', payment_method text default 'intercompany', confirmed_payment_id uuid,
  confirmed_at timestamptz, confirmed_by text, matched_by text, canceled_at timestamptz, cancel_reason text,
  created_at timestamptz default now(), created_by_email text, transfer_started_date date,
  reason_id uuid references public.intercompany_reason(id), from_bank_account_id uuid references public.bank_account(id),
  to_bank_account_id uuid references public.bank_account(id), check_group_id uuid);
grant select, insert, update on public.task, public.intercompany_transfer to authenticated;
