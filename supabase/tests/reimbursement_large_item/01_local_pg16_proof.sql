-- Local PG16 proof (throwaway cluster). Stubs only the tables/functions the three migrations touch.
-- Run: psql -v ON_ERROR_STOP=1 -f 01_local_pg16_proof.sql (then each migration is \i'd from ../../migrations).
create schema if not exists auth;
create role authenticated; create role anon; create role service_role;
create or replace function auth.uid() returns uuid language sql stable as $$ select nullif(current_setting('test.uid', true), '')::uuid $$;
create table public.user_profile(id uuid primary key, email text, is_active boolean default true);
create table public.functional_assignment(user_email text, assigned_role text);
create table public.facility(id uuid primary key default gen_random_uuid(), home_number text);
create table public.task(
  id uuid primary key default gen_random_uuid(), title text, task_type text, status text default 'pending',
  assigned_by uuid, assigned_to uuid, requested_approver_id uuid, approval_category text, approval_amount numeric,
  created_at timestamptz default now(), due_date date, reminder_stage text, last_reminder_at timestamptz, facility_id uuid);
create table public.task_event(task_id uuid, event text, to_status text, actor_id uuid, detail text);
create table public.system_alert(id uuid default gen_random_uuid(), alert_type text, alert_domain text, severity text, assigned_to_user_id text,
  title text, description text, action_url text, context_key text, source_entity_type text, source_entity_id text, triggered_by_action text,
  escalation_status text, resolved_at timestamptz);
create unique index on public.system_alert(context_key) where resolved_at is null;
create table public.overseer_repair_state(task_id uuid primary key, answer_id uuid, large_item boolean default false, large_due date, plan text, plan_note text, purchase_task_id uuid);
create table public.walkthrough_item(id uuid primary key default gen_random_uuid(), label text);
create table public.walkthrough_answer(id uuid primary key default gen_random_uuid(), item_id uuid);
create function public.overseer__today() returns date language sql as $$ select current_date $$;
create function public.overseer__is_member() returns boolean language sql as $$ select true $$;
create function public.overseer__is_leadership() returns boolean language sql as $$ select true $$;
create function public.maintenance_review_scope_ok(uuid) returns boolean language sql as $$ select true $$;
create function public.effective_actor_uuid(uuid) returns uuid language sql as $$ select $1 $$;
create function public._has_functional_role(r text[]) returns boolean language sql stable as $$
  select exists(select 1 from public.user_profile up join public.functional_assignment fa on fa.user_email = up.email
                where up.id = auth.uid() and fa.assigned_role = any(r)) $$;
-- real definitions from 20261223050000
create or replace function public.approval_is_money(p_category text, p_amount numeric)
returns boolean language sql immutable set search_path = public, pg_temp as $$
  select coalesce(p_category, '') <> 'task_extension'
     and (coalesce(p_category, '') not in ('policy_exception', 'other', '') or coalesce(p_amount, 0) > 0);
$$;
create or replace function public.can_view_money_approvals()
returns boolean language sql stable security definer set search_path = public, pg_temp as $$
  select auth.uid() is not null
     and exists (select 1 from public.user_profile up where up.id = auth.uid() and up.is_active)
     and public._has_functional_role(array['accounting_manager']);
$$;
-- pre-migration CHECK (live list, 21 values)
alter table public.task add constraint task_approval_category_check check (approval_category is null or approval_category = any (array[
 'payment_plan','write_off','fee_waiver','refund','ap_disbursement','rate_exception','subscription','software','equipment','supplies',
 'vendor_contract','repair','marketing','travel','hiring','contractor_rate','bonus','holiday_pay','policy_exception','other','task_extension']));
do $$ begin
  begin insert into public.task(approval_category) values ('reimbursement'); raise exception 'BEFORE: reimbursement should be refused';
  exception when check_violation then raise notice 'PASS before: reimbursement refused by old CHECK'; end;
end $$;
\i ../../migrations/20270103130000_approval_category_reimbursement.sql
\i ../../migrations/20270103130100_large_item_repair_due_date.sql
-- notify function stub dependencies: the migration references approval_rate_unit; add the column the live table has
alter table public.task add column approval_rate_unit text, add column approval_rate_from numeric, add column approval_rate_to numeric;
\i ../../migrations/20270103130200_approval_alert_reimbursement_label.sql

-- ── checks ──
insert into public.user_profile(id,email) values
 ('00000000-0000-0000-0000-000000000001','req@x'),('00000000-0000-0000-0000-000000000002','exec@x'),
 ('00000000-0000-0000-0000-000000000003','acct@x'),('00000000-0000-0000-0000-000000000004','hd@x'),
 ('00000000-0000-0000-0000-000000000005','ovs@x'),('00000000-0000-0000-0000-000000000006','cg@x');
insert into public.functional_assignment values ('exec@x','executive_director'),('acct@x','accounting_manager'),('hd@x','home_director'),('ovs@x','home_overseer'),('cg@x','caregiver'),('req@x','home_overseer');
do $$
declare r record; v boolean; n int; j jsonb; tid uuid; due date;
begin
  -- 1. CHECK after: reimbursement accepted, junk refused, the other 21 still accepted
  insert into public.task(approval_category, task_type, assigned_by, status, title) values ('reimbursement','approval_request','00000000-0000-0000-0000-000000000001','pending','Receipt') returning id into tid;
  begin insert into public.task(approval_category) values ('bogus'); raise exception 'bogus accepted'; exception when check_violation then null; end;
  select count(*) into n from unnest(array['payment_plan','write_off','fee_waiver','refund','ap_disbursement','rate_exception','subscription','software','equipment','supplies','vendor_contract','repair','marketing','travel','hiring','contractor_rate','bonus','holiday_pay','policy_exception','other','task_extension']) c
    where exists (select 1 from (select c as approval_category) x where x.approval_category = any (array['payment_plan','write_off','fee_waiver','refund','ap_disbursement','rate_exception','subscription','software','equipment','supplies','vendor_contract','repair','marketing','travel','hiring','contractor_rate','bonus','holiday_pay','policy_exception','other','task_extension']));
  insert into public.task(approval_category) select unnest(array['payment_plan','write_off','fee_waiver','refund','ap_disbursement','rate_exception','subscription','software','equipment','supplies','vendor_contract','repair','marketing','travel','hiring','contractor_rate','bonus','holiday_pay','policy_exception','other','task_extension']);
  raise notice 'PASS after: reimbursement accepted, bogus refused, all 21 old values still accepted';
  -- 2. role matrix on the real money-read predicate: only the accountant gets reimbursement via can_view_money_approvals; amount-less reimbursement counts as money
  assert public.approval_is_money('reimbursement', null), 'reimbursement must be money';
  for r in select id, email from public.user_profile order by email loop
    perform set_config('test.uid', r.id::text, true);
    v := public.can_view_money_approvals();
    raise notice 'role % can_view_money_approvals=%', r.email, v;
    assert v = (r.email = 'acct@x'), 'only accounting_manager may read money approvals: '||r.email;
  end loop;
  -- 3. alert label
  perform set_config('test.uid','00000000-0000-0000-0000-000000000001', true);
  j := public.task_approval_notify_executives(tid);
  raise notice 'alert description: %', (select description from public.system_alert limit 1);
  assert (select description from public.system_alert limit 1) like 'Reimbursement request awaiting%', 'label not plain';
  assert j->>'recipient_count' = '1', 'one exec recipient';
  -- 4. large-item: due date moves to +30 only for a large item, never earlier, and not touched when not large
  insert into public.task(id, task_type, status, due_date) values ('00000000-0000-0000-0000-0000000000a1','walkthrough_item','pending', current_date+7) ;
  insert into public.overseer_repair_state(task_id) values ('00000000-0000-0000-0000-0000000000a1');
  perform public.maintenance_set_repair_plan('00000000-0000-0000-0000-0000000000a1', true, 'fix', null);
  select due_date into due from public.task where id='00000000-0000-0000-0000-0000000000a1';
  assert due = current_date+30, 'large item due should be +30, got '||due;
  perform public.maintenance_set_repair_plan('00000000-0000-0000-0000-0000000000a1', false, 'fix', null);
  select due_date into due from public.task where id='00000000-0000-0000-0000-0000000000a1';
  assert due = current_date+30, 'unflagging must not shorten the due date';
  insert into public.task(id, task_type, status, due_date) values ('00000000-0000-0000-0000-0000000000a2','walkthrough_item','pending', current_date+7);
  insert into public.overseer_repair_state(task_id) values ('00000000-0000-0000-0000-0000000000a2');
  perform public.maintenance_set_repair_plan('00000000-0000-0000-0000-0000000000a2', false, 'fix', null);
  assert (select due_date from public.task where id='00000000-0000-0000-0000-0000000000a2') = current_date+7, 'non-large repair must keep its date';
  raise notice 'PASS large item: +30 days when flagged, not shortened, untouched when not large';
end $$;
select 'ALL ASSERTIONS PASSED' as result;
