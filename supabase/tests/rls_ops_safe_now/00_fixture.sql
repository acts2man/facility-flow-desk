-- A throwaway model of just enough of the CRM to exercise supabase/migrations/20261126013500_rls_ops_safe_now.sql:
-- the user tables the gate reads, has_finance_access() / normalize_role() (live's own logic), the 20 tables the migration
-- touches in their LIVE starting shape (one `authenticated_all` policy), the Batch A tables that share the money gate, the
-- real update_llc_details() and guard_payment_not_income_coded() bodies, and one row per table to read and try to change.
\set ON_ERROR_STOP 1
create extension if not exists pgcrypto;
do $$ begin
  if not exists (select 1 from pg_roles where rolname = 'anon') then create role anon; end if;
  if not exists (select 1 from pg_roles where rolname = 'authenticated') then create role authenticated; end if;
  if not exists (select 1 from pg_roles where rolname = 'service_role') then create role service_role; end if;
end $$;
alter role service_role bypassrls;   -- as on live (read from the catalogue 2026-11-26)
create schema if not exists auth;
create table if not exists auth.users (id uuid primary key);
create or replace function auth.uid() returns uuid language sql stable as
$$ select nullif(current_setting('test.uid', true), '')::uuid $$;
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

-- has_finance_access(): live's three arms (platform admin / accounting department / a current grant), copied from live 2026-11-26.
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

-- The money gate EXACTLY as live 2026-11-26 (migration 20261124142100), compliance_manager included. The migration replaces it.
create or replace function public.can_use_billing_money_tables() returns boolean
language sql stable security definer set search_path to 'public' as $fn$
  select public.has_finance_access()
      or exists (
    select 1 from user_profile up
      left join functional_assignment fa on lower(fa.user_email) = lower(up.email)
     where up.id = auth.uid() and up.is_active
       and (
             normalize_role(fa.assigned_role) in ('app_manager','executive_director','office_manager','compliance_manager')
          or normalize_role(fa.assigned_role) in ('accounting_manager','resident_services_coordinator')
          or coalesce(fa.additional_roles, '[]'::jsonb) ?| array['accounting_manager','resident_services_coordinator']
          or exists (select 1 from jsonb_array_elements_text(coalesce(up.tab_access, '[]'::jsonb)) tok
                      where tok = 'Finance' or tok like 'Bank Activity%')
          or (fa.assigned_role is null and up.role = 'admin')
       )
  );
$fn$;
create or replace function public.can_use_bed_lease_payouts() returns boolean
language sql stable security definer set search_path to 'public' as $fn$
  select public.can_use_billing_money_tables()
      or exists (select 1 from user_profile up where up.id = auth.uid() and up.is_active
                  and coalesce(up.tab_access, '[]'::jsonb) ?| array['Facilities','Facilities:bed-lease']);
$fn$;
create or replace function public.can_read_resident_billing_tables() returns boolean
language sql stable security definer set search_path to 'public' as $fn$ select public.can_use_billing_money_tables(); $fn$;

grant usage on schema public to anon, authenticated, service_role;
grant select on public.user_profile, public.functional_assignment, public.finance_access_grant to authenticated;

-- THE STARTING POINT: every table the migration touches, with its live policy.
create table public.llc (id uuid primary key default gen_random_uuid(), llc_id text, name text, ein text, ccld text,
  pending_license_change boolean, remit_to_name text, remit_to_address text, remit_instructions text, updated_at timestamptz,
  statement_template_id text);
create table public.llc_audit_log (id uuid primary key default gen_random_uuid(), llc_id text, change_type text, old_value text,
  new_value text, changed_by text, changed_at timestamptz, effective_date date, notes text);
do $$
declare t text;
begin
  foreach t in array array['bank_account','bank_transaction','bank_payment_match','bank_statement_balance','transaction_allocation',
    'payment_allocation','cash_allocation_rule','disbursement_batch','disbursement_entry','vendor_rule','intercompany_reason',
    'invoice_sequence','budget_alert','expense_category','ai_knowledge','overage_request','pni_payment','staff_loan_event'] loop
    execute format('create table public.%I (id uuid primary key default gen_random_uuid(), note text, status text)', t);
  end loop;
  foreach t in array array['bank_account','bank_transaction','bank_payment_match','bank_statement_balance','transaction_allocation',
    'payment_allocation','cash_allocation_rule','disbursement_batch','disbursement_entry','vendor_rule','intercompany_reason',
    'invoice_sequence','budget_alert','expense_category','ai_knowledge','overage_request','llc','llc_audit_log'] loop
    execute format('alter table public.%I enable row level security', t);
    execute format('create policy %I on public.%I for all to authenticated using (true) with check (true)',
                   case t when 'budget_alert' then 'budget_alert_authenticated_all' else 'authenticated_all' end, t);
  end loop;
  foreach t in array array['pni_payment','staff_loan_event'] loop
    execute format('alter table public.%I enable row level security', t);
  end loop;
  create policy pni_payment_authenticated_read on public.pni_payment for select to authenticated using (true);
  create policy staff_loan_event_read on public.staff_loan_event for select to authenticated using (true);
  foreach t in array array['bank_account','bank_transaction','bank_payment_match','bank_statement_balance','transaction_allocation',
    'payment_allocation','cash_allocation_rule','disbursement_batch','disbursement_entry','vendor_rule','intercompany_reason',
    'invoice_sequence','budget_alert','expense_category','ai_knowledge','overage_request','llc','llc_audit_log','pni_payment','staff_loan_event'] loop
    execute format('grant select, insert, update, delete on public.%I to authenticated', t);
    execute format('grant all on public.%I to service_role', t);
  end loop;
end $$;

-- Tables that ALREADY share the money gate (Batch A), to prove gap 1 reaches them and nothing else is surprised.
create table public.intercompany_transfer (id uuid primary key default gen_random_uuid(), note text, status text);
create table public.mastercare_remittance (id uuid primary key default gen_random_uuid(), note text, status text);
create table public.bed_lease_payout_rate (id uuid primary key default gen_random_uuid(), note text, status text);
alter table public.intercompany_transfer enable row level security;
alter table public.mastercare_remittance enable row level security;
alter table public.bed_lease_payout_rate enable row level security;
create policy ict_all on public.intercompany_transfer for all to authenticated
  using (public.can_use_billing_money_tables()) with check (public.can_use_billing_money_tables());
create policy mcr_all on public.mastercare_remittance for all to authenticated
  using (public.can_use_billing_money_tables()) with check (public.can_use_billing_money_tables());
create policy blpr_all on public.bed_lease_payout_rate for all to authenticated
  using (public.can_use_bed_lease_payouts()) with check (public.can_use_bed_lease_payouts());
grant select, insert, update, delete on public.intercompany_transfer, public.mastercare_remittance, public.bed_lease_payout_rate to authenticated;

-- accounting_payment + the INVOKER guard trigger, body copied from live 2026-11-26. This is the KEEPS WORKING case.
create table public.accounting_payment (id uuid primary key default gen_random_uuid(), bank_transaction_id uuid, amount numeric);
alter table public.accounting_payment enable row level security;
create policy authenticated_all on public.accounting_payment for all to authenticated using (true) with check (true);
grant select, insert, update, delete on public.accounting_payment to authenticated;
alter table public.transaction_allocation add column if not exists bank_transaction_id uuid;
create or replace function public.guard_payment_not_income_coded() returns trigger language plpgsql as $function$
begin
  if NEW.bank_transaction_id is not null then
    if exists (
      select 1 from bank_transaction b
      where b.id = NEW.bank_transaction_id
        and ( b.status = 'coded'
              or exists (select 1 from transaction_allocation a where a.bank_transaction_id = b.id) )
    ) then
      raise exception 'This deposit is already coded and cannot also be matched to invoices.';
    end if;
  end if;
  return NEW;
end; $function$;
create trigger trg_guard_payment_not_income_coded before insert on public.accounting_payment
  for each row execute function public.guard_payment_not_income_coded();
-- live's ACL on this function (read 2026-11-26): PUBLIC, anon, authenticated and service_role all hold EXECUTE explicitly.
grant execute on function public.guard_payment_not_income_coded() to anon, authenticated, service_role;

-- update_llc_details(), SECURITY INVOKER, body copied from live 2026-11-26 (shortened to the fields the proof changes).
create or replace function public.update_llc_details(p_record_id uuid, p_legal_name text default null)
returns jsonb language plpgsql as $function$
DECLARE
  v_llc record;
  v_actor text := coalesce(nullif(current_setting('request.jwt.claims', true), '')::jsonb ->> 'email', 'system');
  v_when timestamptz := now();
  v_count int := 0;
BEGIN
  SELECT * INTO v_llc FROM public.llc WHERE id = p_record_id;
  IF NOT FOUND THEN RETURN jsonb_build_object('success', false, 'error', 'LLC not found'); END IF;
  IF p_legal_name IS NOT NULL AND p_legal_name IS DISTINCT FROM v_llc.name THEN
    INSERT INTO public.llc_audit_log(llc_id, change_type, old_value, new_value, changed_by, changed_at, notes)
    VALUES (v_llc.llc_id, 'legal_name', v_llc.name, p_legal_name, v_actor, v_when, null);
    v_count := v_count + 1;
  END IF;
  UPDATE public.llc SET name = coalesce(p_legal_name, name), updated_at = now() WHERE id = p_record_id;
  RETURN jsonb_build_object('success', true, 'audit_entries_created', v_count);
EXCEPTION WHEN OTHERS THEN
  RETURN jsonb_build_object('success', false, 'error', SQLERRM);
END;
$function$;
grant execute on function public.update_llc_details(uuid, text) to authenticated;

-- One row per table.
do $$
declare t text;
begin
  foreach t in array array['bank_account','bank_transaction','bank_payment_match','bank_statement_balance','transaction_allocation',
    'payment_allocation','cash_allocation_rule','disbursement_batch','disbursement_entry','vendor_rule','intercompany_reason',
    'invoice_sequence','budget_alert','expense_category','ai_knowledge','overage_request','pni_payment','staff_loan_event',
    'intercompany_transfer','mastercare_remittance','bed_lease_payout_rate'] loop
    execute format('insert into public.%I (id, note, status) values (%L, %L, %L)', t,
                   '00000000-0000-0000-0000-0000000000aa', 'seed', 'open');
  end loop;
end $$;
insert into public.llc (id, llc_id, name, ein) values ('00000000-0000-0000-0000-0000000000aa', 'LLC-0001', 'Seed LLC', '00-0000000');
insert into public.llc_audit_log (id, llc_id, change_type) values ('00000000-0000-0000-0000-0000000000aa', 'LLC-0001', 'seed');
-- a coded deposit, for the guard
update public.bank_transaction set status = 'coded' where id = '00000000-0000-0000-0000-0000000000aa';

-- Personas: the live seat shapes (live 2026-11-26: executive_director x3, app_manager, office_manager, accounting_manager,
-- placement_agent x3, compliance_manager x2, home_director, it_department, caregiver, resident_services_coordinator) plus
-- the edge shapes the gate has arms for.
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
    (5,'TL_ACCT_ROLE','user','compliance_manager','["accounting_manager"]','[]','[]',true),
    (6,'TL_FINANCE_TAB','user','compliance_manager','[]','[]','["Finance"]',true),
    (7,'ACCT','user','accounting_manager','[]','["accounting"]','["Facilities:bed-lease"]',true),
    (8,'RSC','user','resident_services_coordinator','[]','[]','[]',true),
    (9,'PLACE','user','placement_agent','[]','["placement"]','[]',true),
    (10,'HD','user','home_director','[]','[]','[]',true),
    (11,'CARE','user','caregiver','[]','[]','[]',true),
    (12,'HADMIN','user','home_admin','[]','[]','[]',true),
    (13,'IT','user','it_department','[]','[]','[]',true),
    (14,'PLATADMIN','admin',null,'[]','[]','[]',true),
    (15,'ACCTDEPT','user','home_director','[]','["accounting"]','[]',true),
    (16,'SYSSETTINGS','user','home_director','[]','[]','["System Settings"]',true),
    (17,'INACT_ED','user','executive_director','[]','[]','[]',false),
    (18,'PLACE_ACCT_ROLE','user','placement_agent','["accounting_manager"]','[]','[]',true)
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
