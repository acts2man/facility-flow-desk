-- A throwaway model of just enough of the CRM to exercise supabase/migrations/20261126034500_rls_ops_followup_invoice_sequence_billing_contact.sql:
-- the user tables the gates read, live's has_finance_access() / can_use_billing_money_tables() (as merged in #1199, Team Lead removed),
-- billing_contact and invoice_sequence in their LIVE starting shape, and the REAL claim_invoice_number(text, integer) body.
\set ON_ERROR_STOP 1
create extension if not exists pgcrypto;
do $$ begin
  if not exists (select 1 from pg_roles where rolname = 'anon') then create role anon; end if;
  if not exists (select 1 from pg_roles where rolname = 'authenticated') then create role authenticated; end if;
  if not exists (select 1 from pg_roles where rolname = 'service_role') then create role service_role; end if;
end $$;
alter role service_role bypassrls;
create schema if not exists auth;
create table if not exists auth.users (id uuid primary key);
-- like live's auth.uid(), this reads the JWT subject (request.jwt.claim.sub); test.uid is the fixture's own switch and wins when set
create or replace function auth.uid() returns uuid language sql stable as
$$ select coalesce(nullif(current_setting('test.uid', true), ''), nullif(current_setting('request.jwt.claim.sub', true), ''))::uuid $$;
grant usage on schema auth to anon, authenticated, service_role;
grant execute on function auth.uid() to anon, authenticated, service_role;

create table public.user_profile (
  id uuid primary key, email text, is_active boolean default true, role text, department text,
  departments jsonb default '[]'::jsonb, tab_access jsonb default '[]'::jsonb);
create table public.functional_assignment (
  id uuid primary key default gen_random_uuid(), user_email text, assigned_role text, additional_roles jsonb default '[]'::jsonb);
create table public.finance_access_grant (user_id uuid, starts_on date, expires_on date, revoked_at timestamptz);
create or replace function public.normalize_role(r text) returns text language sql immutable as
$$ select case lower(coalesce(r,'')) when 'care_home_director' then 'home_director' when '' then null else lower(r) end $$;

create or replace function public.has_finance_access() returns boolean
language sql stable security definer set search_path to 'public' as $$
  select exists (
    select 1 from user_profile up
    where up.id = auth.uid() and up.is_active
      and (up.role = 'admin' or up.department = 'accounting' or up.departments ? 'accounting')
  ) or exists (
    select 1 from finance_access_grant g join user_profile up on up.id = g.user_id and up.is_active
    where g.user_id = auth.uid() and g.revoked_at is null
      and (now() at time zone 'America/Los_Angeles')::date between g.starts_on and g.expires_on
  );
$$;
-- The money gate as MERGED in #1199 (compliance_manager removed).
create or replace function public.can_use_billing_money_tables() returns boolean
language sql stable security definer set search_path to 'public' as $fn$
  select public.has_finance_access()
      or exists (
    select 1 from user_profile up
      left join functional_assignment fa on lower(fa.user_email) = lower(up.email)
     where up.id = auth.uid() and up.is_active
       and (
             normalize_role(fa.assigned_role) in ('app_manager','executive_director','office_manager')
          or normalize_role(fa.assigned_role) in ('accounting_manager','resident_services_coordinator')
          or coalesce(fa.additional_roles, '[]'::jsonb) ?| array['accounting_manager','resident_services_coordinator']
          or exists (select 1 from jsonb_array_elements_text(coalesce(up.tab_access, '[]'::jsonb)) tok
                      where tok = 'Finance' or tok like 'Bank Activity%')
          or (fa.assigned_role is null and up.role = 'admin')
       )
  );
$fn$;
grant usage on schema public to anon, authenticated, service_role;
grant select on public.user_profile, public.functional_assignment, public.finance_access_grant to authenticated;

-- THE STARTING POINT --------------------------------------------------------------------------------------------------------------
create table public.billing_contact (id uuid primary key default gen_random_uuid(), name text, type text, email text, phone text,
  status text, notes text, created_at timestamptz default now(), updated_at timestamptz default now());
alter table public.billing_contact enable row level security;
create policy authenticated_all on public.billing_contact for all to authenticated using (true) with check (true);
grant select, insert, update, delete on public.billing_contact to authenticated;
grant all on public.billing_contact to service_role;
insert into public.billing_contact (id, name, type, email) values ('00000000-0000-0000-0000-0000000000aa', 'Seed contact', 'person', 'seed@example.invalid');

create table public.invoice_sequence (llc_id text not null, year int not null, last_seq int not null, primary key (llc_id, year));
alter table public.invoice_sequence enable row level security;
create policy invoice_sequence_select_finance_seat on public.invoice_sequence for select to authenticated using ((select public.can_use_billing_money_tables()));
create policy invoice_sequence_insert_finance_seat on public.invoice_sequence for insert to authenticated with check ((select public.can_use_billing_money_tables()));
create policy invoice_sequence_update_finance_seat on public.invoice_sequence for update to authenticated using ((select public.can_use_billing_money_tables())) with check ((select public.can_use_billing_money_tables()));
create policy invoice_sequence_delete_finance_seat on public.invoice_sequence for delete to authenticated using ((select public.can_use_billing_money_tables()));
grant select, insert, update, delete on public.invoice_sequence to authenticated;
grant all on public.invoice_sequence to service_role;
insert into public.invoice_sequence values ('LLC-0001', 2026, 41);

create table public.llc (id uuid primary key default gen_random_uuid(), llc_id text unique, name text);
insert into public.llc (llc_id, name) values ('LLC-0001', 'Seed LLC');
create table public.accounting_invoice (id uuid primary key default gen_random_uuid(), number text, status text default 'draft');
create table public.facility (id uuid primary key default gen_random_uuid(), llc_id text);
insert into public.facility (llc_id) values ('LLC-0001');
create table public.accounting_customer (id uuid primary key default gen_random_uuid());
insert into public.accounting_customer default values;
insert into public.accounting_invoice (number) values ('LLC0001-INV-2026-0041');
grant select on public.llc, public.accounting_invoice to authenticated;

-- claim_invoice_number(text, integer): the REAL body from live 2026-11-26. SECURITY DEFINER, owned by the (superuser) creator.
create or replace function public.claim_invoice_number(p_llc_id text, p_year integer DEFAULT NULL::integer)
 returns text language plpgsql security definer set search_path to 'public' as $function$
declare
  v_year int := coalesce(p_year, (extract(year from (now() at time zone 'America/Los_Angeles')))::int);
  v_prefix text; v_max_used int; v_seq int;
begin
  if not exists (select 1 from llc where llc_id = p_llc_id) then
    raise exception 'Unknown llc_id: %', p_llc_id;
  end if;
  v_prefix := replace(p_llc_id, '-', '') || '-INV-' || v_year::text || '-';
  perform pg_advisory_xact_lock(hashtextextended(p_llc_id || ':' || v_year::text, 0));
  select coalesce(max((substring(number from length(v_prefix) + 1))::int), 0) into v_max_used
  from accounting_invoice
  where number like v_prefix || '%' and substring(number from length(v_prefix) + 1) ~ '^[0-9]+$';
  insert into invoice_sequence (llc_id, year, last_seq)
  values (p_llc_id, v_year, v_max_used + 1)
  on conflict (llc_id, year) do update set last_seq = greatest(invoice_sequence.last_seq, v_max_used) + 1
  returning last_seq into v_seq;
  return v_prefix || lpad(v_seq::text, 4, '0');
end; $function$;
-- live ACL: authenticated and service_role hold EXECUTE explicitly
revoke all on function public.claim_invoice_number(text, integer) from public, anon;
grant execute on function public.claim_invoice_number(text, integer) to authenticated, service_role;
-- The nine-argument app-facing overload calls the text one, as live does (live also derives the LLC from the facility and inserts a
-- draft invoice; that full body is exercised by the live proof). Same name, same argument types, so the migration's self-check finds it.
create or replace function public.claim_invoice_number(p_facility_id uuid, p_customer_id uuid, p_date date DEFAULT CURRENT_DATE,
  p_resident_id uuid DEFAULT NULL, p_billing_profile_id uuid DEFAULT NULL, p_payer_alias_id uuid DEFAULT NULL,
  p_period_start date DEFAULT NULL, p_period_end date DEFAULT NULL, p_notes text DEFAULT NULL) returns jsonb
language plpgsql security definer set search_path to 'public' as $$
begin return jsonb_build_object('invoice_number', public.claim_invoice_number('LLC-0001', 2026)); end $$;
revoke all on function public.claim_invoice_number(uuid,uuid,date,uuid,uuid,uuid,date,date,text) from public, anon;
grant execute on function public.claim_invoice_number(uuid,uuid,date,uuid,uuid,uuid,date,date,text) to authenticated, service_role;

-- Personas: live seat shapes plus the edges the compose rule has arms for.
create table public.zz_persona(seq int primary key, key text unique, uid uuid, kind text);
grant all on public.zz_persona to public;
do $$
declare r record; v uuid;
begin
  for r in select * from (values
    (1,'ED','user','executive_director','[]','[]','[]',true),
    (2,'APP','user','app_manager','[]','[]','[]',true),
    (3,'OFFICE','user','office_manager','[]','[]','[]',true),
    (4,'TEAMLEAD','user','compliance_manager','[]','[]','["Communications","Documents","Facilities:care-homes","Residents","Workforce"]',true),
    (5,'ACCT','user','accounting_manager','[]','["accounting"]','["Facilities:bed-lease"]',true),
    (6,'RSC','user','resident_services_coordinator','[]','[]','[]',true),
    (7,'PLACE','user','placement_agent','[]','["placement"]','[]',true),
    (8,'IT','user','it_department','[]','[]','[]',true),
    (9,'HD','user','home_director','[]','[]','[]',true),
    (10,'CARE','user','caregiver','[]','[]','[]',true),
    (11,'HADMIN','user','home_admin','[]','[]','[]',true),
    (12,'PLATADMIN','admin',null,'[]','[]','[]',true),
    (13,'HD_COMMS_TAB','user','home_director','[]','[]','["Communications"]',true),
    (14,'CARE_PLACE_ADDL','user','caregiver','["placement_agent"]','[]','[]',true),
    (15,'ACCTDEPT','user','home_director','[]','["accounting"]','[]',true),
    (16,'TL_ACCT_ROLE','user','compliance_manager','["accounting_manager"]','[]','[]',true),
    (17,'INACT_ED','user','executive_director','[]','[]','[]',false),
    (18,'HD_OTHER_TAB','user','home_director','[]','[]','["Residents","Documents"]',true)
  ) t(seq,key,plat,fr,addl,depts,tabs,active) loop
    v := gen_random_uuid();
    insert into auth.users(id) values (v);
    insert into public.user_profile(id,email,is_active,role,departments,tab_access)
      values (v, lower(r.key)||'@test', r.active, r.plat, r.depts::jsonb, r.tabs::jsonb);
    if r.fr is not null then
      insert into public.functional_assignment(user_email,assigned_role,additional_roles) values (lower(r.key)||'@test', r.fr, r.addl::jsonb);
    end if;
    insert into zz_persona values (r.seq, r.key, v, 'auth');
  end loop;
  insert into zz_persona values (19,'NOPROFILE',gen_random_uuid(),'auth');
  insert into zz_persona values (20,'ANON',null,'anon');
end $$;

-- the migration ledger, so the post-merge check can ask whether the migration is recorded
create schema if not exists supabase_migrations;
create table supabase_migrations.schema_migrations (version text primary key, name text);
