-- Live-faithful stand-in for the objects 20261128214500_placement_agent_no_financial_writes.sql and
-- 20261128010000_rls_close_money_billing_tables.sql (#1240) touch, so the proof runs on a throwaway cluster
-- with no Supabase and no live data. Function bodies are copied verbatim from live (read 2026-11-28);
-- policies and grants are the state on live that day: the billing write gate (20261123033000) already in place on
-- accounting_invoice / billing_profile / payer_alias, intercompany_transfer already closed by Batch A
-- (20261124142100), and the ten tables #1240 covers still on one open policy.
create schema if not exists auth;
create role anon;
create role authenticated;
create role service_role;
-- service_role bypasses RLS on live, which is why the billing engine and the schedulers are unaffected.
alter role service_role bypassrls;
grant usage on schema public to anon, authenticated, service_role;

create table if not exists auth.users (id uuid primary key);
-- The signed-in user, switched per case.
create or replace function auth.uid() returns uuid language sql stable as
$$ select nullif(current_setting('test.uid', true), '')::uuid $$;

-- Column types match live (departments / tab_access / additional_roles are jsonb).
create table public.user_profile (
  id uuid primary key, email text, is_active boolean default true, is_admin boolean default false,
  role text, department text, departments jsonb, tab_access jsonb);
create table public.functional_assignment (
  id uuid primary key default gen_random_uuid(), user_email text, assigned_role text, additional_roles jsonb);
create table public.finance_access_grant (
  id uuid primary key default gen_random_uuid(), user_id uuid, starts_on date, expires_on date, revoked_at timestamptz);

-- ---- gate helpers: bodies verbatim from live -----------------------------------------------------------------------
create function public.normalize_role(p text) returns text language sql immutable as $fn$
  select case p
    when 'care_home_admin'    then 'home_admin'
    when 'care_home_director' then 'home_director'
    when 'care_home_staff'    then 'caregiver'
    else p end;
$fn$;

create function public._has_functional_role(p_roles text[]) returns boolean
language sql stable security definer as $fn$
  select exists (
    select 1
      from user_profile up
      join functional_assignment fa on fa.user_email = up.email
     where up.id = auth.uid()
       and (
         normalize_role(fa.assigned_role) = any(p_roles)
         or exists (
           select 1
             from jsonb_array_elements_text(coalesce(fa.additional_roles,'[]'::jsonb)) ar
            where normalize_role(ar) = any(p_roles)
         )
       )
  );
$fn$;
-- live: still executable by anon (PR #1235 is about that); left at the default grant here too.

create function public.has_finance_access() returns boolean
language sql stable security definer set search_path = public as $fn$
  select exists (
    select 1 from user_profile up
    where up.id = auth.uid() and up.is_active
      and (up.role = 'admin'
           or up.department = 'accounting'
           or up.departments ? 'accounting')
  )
  or exists (
    select 1 from finance_access_grant g
    join user_profile up on up.id = g.user_id and up.is_active
    where g.user_id = auth.uid() and g.revoked_at is null
      and (now() at time zone 'America/Los_Angeles')::date between g.starts_on and g.expires_on
  );
$fn$;

create function public.can_use_billing_money_tables() returns boolean
language sql stable security definer set search_path = public as $fn$
  select public.has_finance_access()
      or exists (
    select 1
      from user_profile up
      left join functional_assignment fa on lower(fa.user_email) = lower(up.email)
     where up.id = auth.uid()
       and up.is_active
       and (
             normalize_role(fa.assigned_role) in ('app_manager','executive_director','office_manager')
          or normalize_role(fa.assigned_role) in ('accounting_manager','resident_services_coordinator')
          or coalesce(fa.additional_roles, '[]'::jsonb) ?| array['accounting_manager','resident_services_coordinator']
          or exists (select 1
                       from jsonb_array_elements_text(coalesce(up.tab_access, '[]'::jsonb)) tok
                      where tok = 'Finance' or tok like 'Bank Activity%')
          or (fa.assigned_role is null and up.role = 'admin')
       )
  );
$fn$;
revoke all on function public.can_use_billing_money_tables() from public, anon;
grant execute on function public.can_use_billing_money_tables() to authenticated, service_role;

-- The starting point on live: placement_agent IS in the write list, and the read gate delegates to it.
create function public.can_write_billing_data() returns boolean
language sql stable security definer set search_path to 'public' as $fn$
  -- The established finance predicate, not re-implemented.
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

create function public.can_read_billing_data() returns boolean
language sql stable security definer set search_path to 'public' as $fn$
  select public.can_write_billing_data();
$fn$;
revoke all on function public.can_read_billing_data() from public, anon;
grant execute on function public.can_read_billing_data() to authenticated, service_role;

-- ---- tables (reduced columns; policies and grants as on live 2026-11-28) -----------------------------------------
create table public.accounting_invoice (id uuid primary key default gen_random_uuid(), resident_id uuid, total numeric, balance numeric);
create table public.billing_profile    (id uuid primary key default gen_random_uuid(), resident_id uuid, rate_amount numeric, status text);
create table public.payer_alias        (id uuid primary key default gen_random_uuid(), name text);
create table public.intercompany_transfer (id uuid primary key default gen_random_uuid(), from_llc_id text, to_llc_id text, amount numeric);

create table public.accounting_payment   (id uuid primary key default gen_random_uuid(), invoice_id uuid, amount numeric);
create table public.invoice_line_item    (id uuid primary key default gen_random_uuid(), invoice_id uuid, amount numeric);
create table public.collection_case      (id uuid primary key default gen_random_uuid(), resident_id uuid, balance numeric, status text);
create table public.collection_effort    (id uuid primary key default gen_random_uuid(), case_id uuid, note text);
create table public.collections_worklist_item (id uuid primary key default gen_random_uuid(), status text);
create table public.accounting_customer  (id uuid primary key default gen_random_uuid(), name text);
create table public.billing_entity       (id uuid primary key default gen_random_uuid(), name text);
create table public.billing_flag         (id uuid primary key default gen_random_uuid(), name text);
create table public.billing_flag_group   (id uuid primary key default gen_random_uuid(), name text);
create table public.billing_audit_log    (id uuid primary key default gen_random_uuid(), action text);

do $$
declare t text;
begin
  foreach t in array array['accounting_invoice','billing_profile','payer_alias','intercompany_transfer','accounting_payment',
                           'invoice_line_item','collection_case','collection_effort','collections_worklist_item',
                           'accounting_customer','billing_entity','billing_flag','billing_flag_group','billing_audit_log']
  loop
    execute format('alter table public.%I enable row level security', t);
    execute format('grant select, insert, update, delete on public.%I to service_role', t);
  end loop;
end $$;
grant select, insert, update, delete on public.accounting_invoice, public.billing_profile, public.payer_alias,
      public.intercompany_transfer, public.accounting_payment, public.invoice_line_item, public.collection_case,
      public.accounting_customer, public.billing_entity, public.billing_flag, public.billing_flag_group,
      public.billing_audit_log to authenticated;
grant select, insert on public.collection_effort to authenticated;                    -- append-only on live
grant select, update, references, trigger on public.collections_worklist_item to authenticated;

-- Billing write gate already live (20261123033000 / 20261123034500).
do $$
declare t text;
begin
  foreach t in array array['accounting_invoice','billing_profile','payer_alias'] loop
    execute format('create policy %I on public.%I for insert to authenticated with check (can_write_billing_data())', t||'_insert_billing_writer', t);
    execute format('create policy %I on public.%I for update to authenticated using (can_write_billing_data()) with check (can_write_billing_data())', t||'_update_billing_writer', t);
    execute format('create policy %I on public.%I for delete to authenticated using (can_write_billing_data())', t||'_delete_billing_writer', t);
  end loop;
end $$;
create policy accounting_invoice_select_authenticated on public.accounting_invoice for select to authenticated using (true);
create policy billing_profile_select_billing_reader on public.billing_profile for select to authenticated using (can_read_billing_data());
create policy payer_alias_select_billing_reader   on public.payer_alias   for select to authenticated using (can_read_billing_data());

-- intercompany_transfer already closed by Batch A (20261124142100).
create policy intercompany_transfer_select_finance_seat on public.intercompany_transfer for select to authenticated using (can_use_billing_money_tables());
create policy intercompany_transfer_insert_finance_seat on public.intercompany_transfer for insert to authenticated with check (can_use_billing_money_tables());
create policy intercompany_transfer_update_finance_seat on public.intercompany_transfer for update to authenticated using (can_use_billing_money_tables()) with check (can_use_billing_money_tables());
create policy intercompany_transfer_delete_finance_seat on public.intercompany_transfer for delete to authenticated using (can_use_billing_money_tables());

-- The ten tables #1240 covers: one open FOR ALL policy each (collections_worklist_item: its own gated cwi_* pair).
do $$
declare t text;
begin
  foreach t in array array['accounting_payment','invoice_line_item','collection_case','collection_effort',
                           'accounting_customer','billing_entity','billing_flag','billing_flag_group'] loop
    execute format('create policy authenticated_all on public.%I for all to authenticated using (true) with check (true)', t);
  end loop;
end $$;
create policy billing_audit_log_authenticated_all on public.billing_audit_log for all to authenticated using (true) with check (true);
create policy cwi_read  on public.collections_worklist_item for select to authenticated
  using (has_finance_access() or _has_functional_role(array['executive_director','app_manager','accounting_manager']));
create policy cwi_write on public.collections_worklist_item for update to authenticated
  using (has_finance_access() or _has_functional_role(array['executive_director','app_manager','accounting_manager'])) with check (true);

-- ---- seats, one per live role shape. exp_a / exp_b are HAND-WRITTEN expectations from role facts, not read from the
-- ---- policies: a = may write where the gate is can_write_billing_data(); b = may write where it is the finance seat.
create table public.zz_seat (uid uuid primary key, label text, exp_a boolean, exp_b boolean);
insert into public.user_profile (id, email, is_active, role, departments, tab_access) values
  ('10000000-0000-0000-0000-000000000001','exec@x.test',true,'staff','[]','[]'),
  ('10000000-0000-0000-0000-000000000002','acct@x.test',true,'staff','[]','[]'),
  ('10000000-0000-0000-0000-000000000003','rsc@x.test',true,'staff','[]','[]'),
  ('10000000-0000-0000-0000-000000000004','placement@x.test',true,'staff','[]','[]'),
  ('10000000-0000-0000-0000-000000000005','caregiver@x.test',true,'staff','[]','[]'),
  ('10000000-0000-0000-0000-000000000006','it@x.test',true,'staff','[]','[]'),
  ('10000000-0000-0000-0000-000000000007','placement-acct@x.test',true,'staff','["accounting"]','[]'),
  ('10000000-0000-0000-0000-000000000008','inactive-placement@x.test',false,'staff','[]','[]'),
  ('10000000-0000-0000-0000-000000000009','teamlead@x.test',true,'staff','[]','[]'),
  ('10000000-0000-0000-0000-00000000000a','office@x.test',true,'staff','[]','[]'),
  ('10000000-0000-0000-0000-00000000000b','app@x.test',true,'staff','[]','[]'),
  ('10000000-0000-0000-0000-00000000000c','homedir@x.test',true,'staff','[]','[]'),
  ('10000000-0000-0000-0000-00000000000d','placement-finance-tab@x.test',true,'staff','[]','["Finance"]');
insert into public.functional_assignment (user_email, assigned_role, additional_roles) values
  ('exec@x.test','executive_director','[]'),('acct@x.test','accounting_manager','[]'),
  ('rsc@x.test','resident_services_coordinator','[]'),('placement@x.test','placement_agent','[]'),
  ('caregiver@x.test','caregiver','[]'),('it@x.test','it_department','[]'),
  ('placement-acct@x.test','placement_agent','[]'),('inactive-placement@x.test','placement_agent','[]'),
  ('teamlead@x.test','compliance_manager','[]'),('office@x.test','office_manager','[]'),
  ('app@x.test','app_manager','[]'),('homedir@x.test','home_director','[]'),
  ('placement-finance-tab@x.test','placement_agent','[]');
-- a = can_write_billing_data() seats; b = finance-seat gate (Team Leads and placement agents are OUT of b).
insert into public.zz_seat values
  ('10000000-0000-0000-0000-000000000001','executive_director',true,true),
  ('10000000-0000-0000-0000-000000000002','accounting_manager',true,true),
  ('10000000-0000-0000-0000-000000000003','resident_services_coordinator',true,true),
  ('10000000-0000-0000-0000-000000000004','placement_agent',false,false),
  ('10000000-0000-0000-0000-000000000005','caregiver',false,false),
  ('10000000-0000-0000-0000-000000000006','it_department',false,false),
  ('10000000-0000-0000-0000-000000000007','placement_agent WITH accounting department',true,true),
  ('10000000-0000-0000-0000-000000000008','placement_agent, inactive',false,false),
  ('10000000-0000-0000-0000-000000000009','compliance_manager (Team Lead)',true,false),
  ('10000000-0000-0000-0000-00000000000a','office_manager',true,true),
  ('10000000-0000-0000-0000-00000000000b','app_manager',true,true),
  ('10000000-0000-0000-0000-00000000000c','home_director',false,false),
  ('10000000-0000-0000-0000-00000000000d','placement_agent WITH Finance tab grant',false,true);
grant select on public.zz_seat to authenticated;
grant select on public.user_profile, public.functional_assignment, public.finance_access_grant to authenticated;

insert into public.accounting_invoice (total, balance) values (100, 100);
insert into public.billing_profile (rate_amount, status) values (100, 'active');
insert into public.payer_alias (name) values ('Private Pay');
insert into public.intercompany_transfer (from_llc_id, to_llc_id, amount) values ('LLC-0001','LLC-0002',50);
insert into public.accounting_payment (amount) values (100);
insert into public.invoice_line_item (amount) values (100);
insert into public.collection_case (balance, status) values (100, 'open');
insert into public.collection_effort (note) values ('called');
insert into public.collections_worklist_item (status) values ('open');
insert into public.accounting_customer (name) values ('c');
insert into public.billing_entity (name) values ('e');
insert into public.billing_flag (name) values ('f');
insert into public.billing_flag_group (name) values ('g');
insert into public.billing_audit_log (action) values ('a');

-- Snapshot taken BEFORE any migration: the live pre-state gate bodies and each seat's answer from them.
create table public.zz_pre_src as
  select proname, prosrc from pg_proc p join pg_namespace n on n.oid = p.pronamespace
   where n.nspname = 'public' and proname in ('can_read_billing_data', 'can_write_billing_data');
create table public.zz_pre_gate (uid uuid primary key, w boolean, r boolean);
do $$
declare s record; v_w boolean; v_r boolean;
begin
  for s in select uid from public.zz_seat loop
    perform set_config('test.uid', s.uid::text, true);
    select public.can_write_billing_data(), public.can_read_billing_data() into v_w, v_r;
    insert into public.zz_pre_gate values (s.uid, v_w, v_r);
  end loop;
end $$;
grant select on public.zz_pre_src, public.zz_pre_gate to authenticated;
