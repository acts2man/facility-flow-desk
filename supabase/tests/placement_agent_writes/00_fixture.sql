-- Minimal stand-in for the live objects 20261123042919 changes, so the proof
-- runs on a throwaway cluster with no Supabase and no live data.
create schema if not exists auth;
create role anon;
create role authenticated;
create role service_role;
-- service_role bypasses RLS on live (read from pg_authid 2026-11-23), which is
-- why the billing engine and the schedulers are unaffected by any policy here.
alter role service_role bypassrls;
grant usage on schema public to anon, authenticated, service_role;

create table if not exists auth.users (id uuid primary key);
-- The signed-in user, switched per case.
create or replace function auth.uid() returns uuid language sql stable as
$$ select nullif(current_setting('test.uid', true), '')::uuid $$;

create table public.user_profile (
  id uuid primary key, email text, is_active boolean default true,
  is_admin boolean default false, role text, department text, departments text[]);
create table public.functional_assignment (
  id uuid primary key default gen_random_uuid(), user_email text,
  assigned_role text, additional_roles text[]);
create table public.finance_access_grant (
  id uuid primary key default gen_random_uuid(), user_id uuid,
  revoked_at timestamptz, expires_on date);

-- Live's has_finance_access(), reduced to the arms this proof exercises.
create or replace function public.has_finance_access() returns boolean
language sql stable security definer set search_path to 'public' as $fn$
  select exists (
    select 1 from public.user_profile up
     where up.id = auth.uid() and up.is_active
       and (up.role = 'admin' or up.is_admin = true
            or up.department = 'accounting'
            or up.departments @> array['accounting'])
  ) or exists (
    select 1 from public.finance_access_grant g
     where g.user_id = auth.uid() and g.revoked_at is null
       and (g.expires_on is null or g.expires_on >= current_date)
  );
$fn$;
revoke all on function public.has_finance_access() from public, anon;
grant execute on function public.has_finance_access() to authenticated, service_role;

-- The starting point: placement_agent IS in the write list, matching live
-- before this migration.
create or replace function public.can_write_billing_data() returns boolean
language sql stable security definer set search_path to 'public' as $fn$
  select public.has_finance_access()
     or exists (
       select 1 from public.user_profile up
        left join public.functional_assignment fa on lower(fa.user_email) = lower(up.email)
        where up.id = auth.uid() and up.is_active = true
          and (up.role = 'admin' or up.is_admin = true
               or fa.assigned_role in ('executive_director', 'office_manager', 'compliance_manager', 'app_manager',
                                       'accounting_manager', 'resident_services_coordinator', 'placement_agent'))
     );
$fn$;
revoke all on function public.can_write_billing_data() from public, anon;
grant execute on function public.can_write_billing_data() to authenticated, service_role;

create or replace function public.can_read_billing_data() returns boolean
language sql stable security definer set search_path to 'public' as $fn$
  select public.can_write_billing_data();
$fn$;
revoke all on function public.can_read_billing_data() from public, anon;
grant execute on function public.can_read_billing_data() to authenticated, service_role;

-- The financial tables, with the policies live actually had.
create table public.accounting_payment (
  id uuid primary key default gen_random_uuid(), invoice_id uuid, resident_id uuid,
  amount numeric, reference_number text, is_soft_deleted boolean default false);
create table public.invoice_line_item (
  id uuid primary key default gen_random_uuid(), invoice_id uuid, description text, amount numeric);
create table public.collection_case (
  id uuid primary key default gen_random_uuid(), resident_id uuid, balance numeric, status text);
create table public.collection_effort (
  id uuid primary key default gen_random_uuid(), case_id uuid, note text);
create table public.intercompany_transfer (
  id uuid primary key default gen_random_uuid(), from_llc_id text, to_llc_id text, amount numeric);

-- One ALL/true policy each, exactly as measured on live.
do $$
declare t text;
begin
  foreach t in array array['accounting_payment','invoice_line_item','collection_case','collection_effort']
  loop
    execute format('alter table public.%I enable row level security', t);
    execute format('create policy authenticated_all on public.%I for all to authenticated using (true) with check (true)', t);
    execute format('grant select, insert, update, delete on public.%I to authenticated', t);
    -- service_role holds the same grants on live and bypasses RLS, which is
    -- how the billing engine and the schedulers write.
    execute format('grant select, insert, update, delete on public.%I to service_role', t);
  end loop;
end $$;
-- intercompany_transfer had RLS DISABLED and no policy, with full grants.
grant select, insert, update, delete on public.intercompany_transfer to authenticated;
grant select, insert, update, delete on public.intercompany_transfer to service_role;

-- Seats, one per live role.
insert into public.user_profile (id, email, is_active, role) values
  ('11111111-1111-1111-1111-111111111111','exec@x.test',true,'staff'),
  ('22222222-2222-2222-2222-222222222222','acct@x.test',true,'staff'),
  ('33333333-3333-3333-3333-333333333333','rsc@x.test',true,'staff'),
  ('44444444-4444-4444-4444-444444444444','placement@x.test',true,'staff'),
  ('55555555-5555-5555-5555-555555555555','caregiver@x.test',true,'staff'),
  ('66666666-6666-6666-6666-666666666666','it@x.test',true,'staff'),
  ('77777777-7777-7777-7777-777777777777','placement-acct@x.test',true,'staff'),
  ('88888888-8888-8888-8888-888888888888','inactive-placement@x.test',false,'staff');
-- A placement agent who ALSO holds the accounting department: still a writer,
-- by has_finance_access(), and this proof says so explicitly.
update public.user_profile set department = 'accounting' where email = 'placement-acct@x.test';

insert into public.functional_assignment (user_email, assigned_role) values
  ('exec@x.test','executive_director'),
  ('acct@x.test','accounting_manager'),
  ('rsc@x.test','resident_services_coordinator'),
  ('placement@x.test','placement_agent'),
  ('caregiver@x.test','caregiver'),
  ('it@x.test','it_department'),
  ('placement-acct@x.test','placement_agent'),
  ('inactive-placement@x.test','placement_agent');

insert into public.accounting_payment (amount) values (100);
insert into public.invoice_line_item (amount, description) values (100, 'room');
insert into public.collection_case (balance, status) values (100, 'open');
insert into public.collection_effort (note) values ('called');
insert into public.intercompany_transfer (from_llc_id, to_llc_id, amount) values ('LLC-0001','LLC-0002',50);
