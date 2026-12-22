-- Minimal stand-in for the live objects the approval day-pay migration touches. Bodies of the rate, role and period
-- helpers are copied from live (read 2026-12-22); everything else is a column-compatible skeleton.
create extension if not exists pgcrypto;
do $$ begin
  if not exists (select 1 from pg_roles where rolname='anon') then create role anon nologin; end if;
  if not exists (select 1 from pg_roles where rolname='authenticated') then create role authenticated nologin; end if;
  if not exists (select 1 from pg_roles where rolname='service_role') then create role service_role nologin bypassrls; end if;
end $$;
create schema if not exists auth;
create or replace function auth.uid() returns uuid language sql stable as $$ select nullif(current_setting('request.uid', true), '')::uuid $$;
create or replace function auth.jwt() returns jsonb language sql stable as $$ select '{}'::jsonb $$;
grant usage on schema auth to authenticated, anon;
grant usage on schema public to authenticated, anon, service_role;

create table public.user_profile (id uuid primary key, email text, display_name text, first_name text, last_name text, is_active boolean default true);
create table public.functional_assignment (id uuid primary key default gen_random_uuid(), user_email text, assigned_role text, additional_roles jsonb default '[]');
create table public.user_coverage (covering_user_id uuid, covered_user_id uuid, starts_on date, ends_on date);
create table public.staff (id uuid primary key, first_name text, last_name text, pay_rate numeric, pay_rate_type text);
create table public.facility (id uuid primary key, name text, llc_id text);
create table public.resident (id uuid primary key);
create table public.staff_role_assignment (id uuid primary key default gen_random_uuid(), staff_id uuid, facility_id uuid, status text, pay_rate numeric, pay_rate_type text, is_primary boolean);
create table public.pay_cycle_setting (id int primary key, anchor_period_start date, submission_cutoff_time interval);
insert into public.pay_cycle_setting values (1, '2026-12-07', '23:59');
create table public.disbursement_batch (id uuid primary key default gen_random_uuid(), llc_id text, period_start date, period_end date, status text);
create table public.task (
  id uuid primary key default gen_random_uuid(), title text, task_type text, status text default 'pending',
  assigned_to uuid, assigned_by uuid, reviewer_id uuid, escalated_to uuid,
  requested_approver_id uuid references public.user_profile(id), approved_by uuid references public.user_profile(id),
  approval_category text, approval_amount numeric, approval_recurrence text, resident_id uuid, closed_at timestamptz);
alter table public.task add constraint task_approval_category_check check (approval_category is null or approval_category = any (array['bonus','other','policy_exception','refund','task_extension']));
create table public.timecard (id uuid primary key default gen_random_uuid(), staff_id uuid references public.staff(id), facility_id uuid references public.facility(id),
  work_date date, status text default 'pending', pay_days numeric, created_at timestamptz default now());
create table public.staff_payroll_adjustment (
  id uuid primary key default gen_random_uuid(), staff_id uuid not null references public.staff(id), period_start date not null, period_end date not null,
  adjustment_type text not null check (adjustment_type in ('deduction','addition','reimbursement')), amount numeric not null, description text not null,
  approved_by text, llc_id text not null, applied boolean not null default false, taxable_1099 boolean not null default false, created_at timestamptz not null default now(),
  applied_batch_id uuid, applied_at timestamptz, days_count numeric, service_date date, ride_bank_transaction_id uuid,
  constraint staff_payroll_adjustment_service_date_in_period check (service_date is null or (service_date >= period_start and service_date <= period_end)),
  constraint staff_payroll_adjustment_taxable_1099_derived check (taxable_1099 = (adjustment_type = 'addition')));
create or replace function public.spa_derive_taxable_1099() returns trigger language plpgsql as $$ begin new.taxable_1099 := new.adjustment_type = 'addition'; return new; end $$;
create trigger trg_spa_derive_taxable_1099 before insert or update on public.staff_payroll_adjustment for each row execute function public.spa_derive_taxable_1099();

create or replace function public.normalize_role(r text) returns text language sql immutable as $$ select lower(btrim(r)) $$;
create or replace function public._has_functional_role(p_roles text[]) returns boolean language sql stable security definer set search_path = public, pg_temp as $$
  select exists (select 1 from user_profile up join functional_assignment fa on fa.user_email = up.email
     where up.id = auth.uid() and (normalize_role(fa.assigned_role) = any(p_roles)
       or exists (select 1 from jsonb_array_elements_text(coalesce(fa.additional_roles,'[]'::jsonb)) ar where normalize_role(ar) = any(p_roles)))); $$;
create or replace function public.can_run_payout() returns boolean language sql stable security definer set search_path = public, pg_temp as $$
  select public._has_functional_role(array['app_manager','executive_director','office_manager']); $$;
create or replace function public.can_manage_payroll_adjustments() returns boolean language sql stable security definer set search_path = public, pg_temp as $$
  select public.can_run_payout() and exists (select 1 from user_profile up where up.id = auth.uid() and up.is_active); $$;
create or replace function public.is_exec_or_home_director() returns boolean language sql stable security definer set search_path = public, pg_temp as $$
  select public._has_functional_role(array['executive_director','app_manager','home_director']); $$;
create or replace function public.is_legal_exec() returns boolean language sql stable as $$ select false $$;
create or replace function public.is_exec_projects_access() returns boolean language sql stable as $$ select false $$;
create or replace function public.is_licensing_access() returns boolean language sql stable as $$ select false $$;
create or replace function public.effective_actor_uuid(p uuid default null) returns uuid language sql stable as $$ select p $$;
create or replace function public.can_see_task(p_assigned_to uuid, p_assigned_by uuid, p_reviewer uuid, p_approver uuid, p_escalated uuid)
 returns boolean language sql stable security definer set search_path = public, pg_temp as $$
  select auth.uid() is not null and (coalesce(auth.uid() in (p_assigned_to, p_assigned_by, p_reviewer, p_approver, p_escalated), false)
    or public.is_exec_or_home_director()
    or exists (select 1 from user_coverage c where c.covering_user_id = auth.uid() and c.covered_user_id in (p_assigned_to, p_reviewer, p_approver)
                 and current_date >= c.starts_on and (c.ends_on is null or current_date <= c.ends_on))); $$;
create or replace function public.payout_rate_at_home() returns table(staff_id uuid, facility_id uuid, pay_rate numeric, rate_source text) language sql stable as $$
with role_rate as (select sra.staff_id, sra.facility_id, max(sra.pay_rate) as pay_rate from public.staff_role_assignment sra
   where sra.status = 'active' and sra.staff_id is not null and sra.facility_id is not null group by sra.staff_id, sra.facility_id)
select st.id, f.id, coalesce(rr.pay_rate, st.pay_rate), case when rr.pay_rate is not null then 'role_assignment' when st.pay_rate is not null then 'staff' end
  from public.staff st cross join public.facility f left join role_rate rr on rr.staff_id = st.id and rr.facility_id = f.id
 where (select public.can_run_payout()) or current_user = 'postgres'; $$;
create or replace function public.payout_rate_type_at_home() returns table(staff_id uuid, facility_id uuid, pay_rate_type text, rate_type_source text) language sql stable as $$
with role_type as (select sra.staff_id, sra.facility_id, (array_agg(sra.pay_rate_type order by sra.pay_rate desc nulls last, sra.id))[1] as pay_rate_type
   from public.staff_role_assignment sra where sra.status = 'active' and sra.pay_rate is not null and sra.staff_id is not null and sra.facility_id is not null group by sra.staff_id, sra.facility_id)
select st.id, f.id, coalesce(rt.pay_rate_type, st.pay_rate_type), case when rt.pay_rate_type is not null then 'role_assignment' when st.pay_rate_type is not null then 'staff' end
  from public.staff st cross join public.facility f left join role_type rt on rt.staff_id = st.id and rt.facility_id = f.id
 where (select public.can_run_payout()) or current_user = 'postgres'; $$;
create or replace function public.get_pay_period(p_date date default current_date)
 returns table(period_start date, period_end date, week1_start date, week2_start date, submission_deadline timestamptz, days_remaining int) language plpgsql stable as $$
declare a date; n int; begin
  select anchor_period_start into a from pay_cycle_setting where id=1; n := floor((p_date - a)::numeric / 14);
  period_start := a + (n*14); period_end := period_start + 13; week1_start := period_start; week2_start := period_start + 7;
  submission_deadline := (period_end + (select submission_cutoff_time from pay_cycle_setting where id=1))::timestamptz; days_remaining := period_end - p_date; return next; end $$;

alter table public.task enable row level security;
create policy task_select on public.task for select to authenticated using (
  case when task_type = 'legal_case' then is_legal_exec() when task_type = 'permit_item' then is_exec_projects_access()
       when task_type = 'licensing_item' then is_licensing_access()
       else can_see_task(assigned_to, assigned_by, reviewer_id, requested_approver_id, escalated_to) end);
create policy task_update on public.task for update to authenticated using (can_see_task(assigned_to, assigned_by, reviewer_id, requested_approver_id, escalated_to)) with check (true);
create policy task_insert on public.task for insert to authenticated with check (true);
grant select, insert, update on public.task to authenticated;
grant select, update on public.timecard to authenticated;

-- Overseer lock stand-in: true while request.overseer = 'on' (live: any home_overseer role row).
create or replace function public.overseer_lock_applies() returns boolean language sql stable as $$
  select coalesce(current_setting('request.overseer', true), '') = 'on' $$;
grant execute on function public.overseer_lock_applies() to authenticated;
