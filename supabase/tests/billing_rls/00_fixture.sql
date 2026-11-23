-- A throwaway model of just enough of the CRM to exercise RLS on the three billing tables: the two profile tables,
-- the payer reference table, the user tables the predicate reads, and the finance predicate itself.
\set ON_ERROR_STOP 1
create extension if not exists pgcrypto;
do $$ begin
  if not exists (select 1 from pg_roles where rolname = 'anon') then create role anon; end if;
  if not exists (select 1 from pg_roles where rolname = 'authenticated') then create role authenticated; end if;
  if not exists (select 1 from pg_roles where rolname = 'service_role') then create role service_role; end if;
end $$;
-- On live, service_role and postgres carry BYPASSRLS (read from the catalogue 2026-11-23: rolbypassrls = true for
-- both, false for anon and authenticated). The fixture matches that, so "the billing engine is unaffected" is tested
-- against the real privilege rather than assumed.
alter role service_role bypassrls;
create schema if not exists auth;
create table if not exists auth.users (id uuid primary key);
-- The signed-in user, switched per test.
create or replace function auth.uid() returns uuid language sql stable as
$$ select nullif(current_setting('test.uid', true), '')::uuid $$;

create table public.user_profile (
  id uuid primary key, email text, is_active boolean default true, is_admin boolean default false,
  role text, department text, departments text[]);
create table public.functional_assignment (
  id uuid primary key default gen_random_uuid(), user_email text, assigned_role text, additional_roles text[]);
create table public.finance_access_grant (user_id uuid, starts_on date, expires_on date, revoked_at timestamptz);

-- has_finance_access(), with LIVE'S OWN three arms (platform admin / the accounting department / a current grant).
-- Only the container type differs: this fixture models `departments` as text[] where live uses jsonb.
create or replace function public.has_finance_access() returns boolean
language sql stable security definer set search_path to 'public' as $$
  select exists (
    select 1 from user_profile up
     where up.id = auth.uid() and up.is_active
       and (up.role = 'admin' or up.department = 'accounting'
            or (up.departments is not null and 'accounting' = any(up.departments)))
  ) or exists (
    select 1 from finance_access_grant g
      join user_profile up on up.id = g.user_id and up.is_active
     where g.user_id = auth.uid() and g.revoked_at is null
       and (now() at time zone 'America/Los_Angeles')::date between g.starts_on and g.expires_on
  );
$$;

create table public.billing_profile (
  id uuid primary key default gen_random_uuid(), resident_id uuid, payer_alias_id uuid, payer_name text,
  rate_type text, rate_amount numeric, status text, billing_active boolean, billing_type text,
  -- The columns public.billing_profile_operational projects (migration
  -- 20261123034500), plus two of the sensitive ones the view must NOT carry,
  -- so 02_read_gate.sql is checking a real projection and not an empty table.
  start_date date, recoup_start_date date, recoup_override text,
  payer_email text, billing_contact_phone text, rate_exception_notes text, loa_document_url text,
  is_soft_deleted boolean default false);
create table public.accounting_invoice (
  id uuid primary key default gen_random_uuid(), resident_id uuid, facility_id uuid,
  billing_profile_id uuid, number text,
  period_start date, period_end date, status text, balance numeric, total numeric,
  -- The columns public.accounting_invoice_operational projects (migration
  -- 20261123041500), plus sensitive ones it must NOT carry, so
  -- 03_invoice_read_gate.sql checks a real projection.
  invoice_type text, delivery_status text, delivery_method text, delivery_email text,
  scheduled_send_at timestamptz, delivered_at timestamptz, delivered_by text,
  delivery_attempts integer, last_delivery_error text, last_delivery_attempted_at timestamptz,
  resend_id text, portal_alert_sent boolean, portal_alert_sent_at timestamptz,
  stripe_payment_status text, created_at timestamptz default now(), updated_at timestamptz default now(),
  subtotal numeric, tax numeric, amount_paid numeric, credits_applied numeric,
  write_offs_applied numeric, stripe_link_amount numeric, pdf_url text, stripe_payment_url text,
  notes text, void_reason text, credit_reason text, correction_note text,
  is_soft_deleted boolean default false);
create table public.payer_alias (
  id uuid primary key default gen_random_uuid(), name text, canonical text, billing_type text, active boolean default true);

-- The starting point this migration changes: ONE policy, FOR ALL, predicate true.
do $$
declare t text;
begin
  foreach t in array array['billing_profile','accounting_invoice','payer_alias'] loop
    execute format('alter table public.%I enable row level security', t);
    execute format('create policy authenticated_all on public.%I for all to authenticated using (true) with check (true)', t);
    execute format('grant select, insert, update, delete on public.%I to authenticated', t);
    execute format('grant select on public.%I to anon', t);
    execute format('grant all on public.%I to service_role', t);
  end loop;
end $$;
grant usage on schema public to anon, authenticated, service_role;
grant select on public.user_profile, public.functional_assignment, public.finance_access_grant to authenticated;

-- One seat per role the audit named, plus the finance shapes.
insert into auth.users (id) select ('00000000-0000-0000-0000-0000000000' || lpad(n::text, 2, '0'))::uuid
  from generate_series(1, 20) n;
insert into public.user_profile (id, email, is_active, is_admin, role, department) values
  ('00000000-0000-0000-0000-000000000001', 'exec@test',        true,  false, 'user',  null),
  ('00000000-0000-0000-0000-000000000002', 'officemgr@test',   true,  false, 'user',  null),
  ('00000000-0000-0000-0000-000000000003', 'compliance@test',  true,  false, 'user',  null),
  ('00000000-0000-0000-0000-000000000004', 'appmgr@test',      true,  false, 'user',  null),
  ('00000000-0000-0000-0000-000000000005', 'acctmgr@test',     true,  false, 'user',  null),
  ('00000000-0000-0000-0000-000000000006', 'rsc@test',         true,  false, 'user',  null),
  ('00000000-0000-0000-0000-000000000007', 'placement@test',   true,  false, 'user',  null),
  ('00000000-0000-0000-0000-000000000008', 'caregiver@test',   true,  false, 'user',  null),
  ('00000000-0000-0000-0000-000000000009', 'homedir@test',     true,  false, 'user',  null),
  ('00000000-0000-0000-0000-000000000010', 'homeadmin@test',   true,  false, 'user',  null),
  ('00000000-0000-0000-0000-000000000011', 'it@test',          true,  false, 'user',  null),
  ('00000000-0000-0000-0000-000000000012', 'platadmin@test',   true,  false, 'admin', null),
  ('00000000-0000-0000-0000-000000000013', 'acctdept@test',    true,  false, 'user',  'accounting'),
  ('00000000-0000-0000-0000-000000000014', 'granted@test',     true,  false, 'user',  null),
  ('00000000-0000-0000-0000-000000000015', 'exec_inactive@test', false, false, 'user', null),
  ('00000000-0000-0000-0000-000000000016', 'plat_inactive@test', false, false, 'admin', null),
  ('00000000-0000-0000-0000-000000000017', 'norole@test',      true,  false, 'user',  null);
insert into public.functional_assignment (user_email, assigned_role) values
  ('exec@test', 'executive_director'), ('officemgr@test', 'office_manager'),
  ('compliance@test', 'compliance_manager'), ('appmgr@test', 'app_manager'),
  ('acctmgr@test', 'accounting_manager'), ('rsc@test', 'resident_services_coordinator'),
  ('placement@test', 'placement_agent'), ('caregiver@test', 'caregiver'),
  ('homedir@test', 'home_director'), ('homeadmin@test', 'home_admin'),
  ('it@test', 'it_department'), ('exec_inactive@test', 'executive_director'),
  ('granted@test', 'placement_agent');
insert into public.finance_access_grant (user_id, starts_on, expires_on, revoked_at)
values ('00000000-0000-0000-0000-000000000014', current_date - 1, current_date + 30, null);

-- One row in each table to read and to try to change.
insert into public.payer_alias (id, name, canonical, billing_type)
values ('cccccccc-0000-0000-0000-000000000001', 'MasterCare Long-Term', 'mastercare_long_term', 'usage_based');
insert into public.billing_profile (id, resident_id, payer_alias_id, rate_amount, status, billing_active, billing_type)
values ('bbbbbbbb-0000-0000-0000-000000000001', '66666666-6666-6666-6666-666666666666',
        'cccccccc-0000-0000-0000-000000000001', 6500, 'active', true, 'recuperative');
insert into public.accounting_invoice (id, resident_id, billing_profile_id, number, period_start, period_end, total, balance, status)
values ('aaaaaaaa-0000-0000-0000-000000000001', '66666666-6666-6666-6666-666666666666',
        'bbbbbbbb-0000-0000-0000-000000000001', 'LLC01-INV-2026-0042', '2026-05-01', '2026-05-31', 6500, 6500, 'open');
