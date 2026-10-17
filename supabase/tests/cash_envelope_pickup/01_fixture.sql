-- Minimal stand-in for the live objects 20261008143144_cash_envelope_pickup_tasks
-- touches or depends on. Shapes copied from the live database
-- (ntkmjjfjlipdqxkykrtw) on 2026-10-08: task (columns, constraints, BEFORE
-- trigger, RLS policies), can_see_task, is_exec_or_home_director, task_event,
-- system_alert (incl. the open context_key unique index), user_profile,
-- functional_assignment, user_coverage. auth.uid() reads the JWT claim the way
-- Supabase's does. A two-table money stand-in lets the suite prove the
-- migration and the task flow never touch a payment or invoice row.
create extension if not exists pgcrypto;

do $$ begin
  if not exists (select 1 from pg_roles where rolname = 'authenticated') then create role authenticated; end if;
end $$;

create schema if not exists auth;
create or replace function auth.uid() returns uuid language sql stable as $$
  select nullif(current_setting('request.jwt.claims', true)::jsonb ->> 'sub', '')::uuid
$$;
grant usage on schema auth to authenticated;
grant execute on function auth.uid() to authenticated;

create table public.user_profile (
  id uuid primary key default gen_random_uuid(),
  email text, first_name text, last_name text, display_name text,
  role text, is_admin boolean default false, is_active boolean default true);

create table public.functional_assignment (
  id uuid primary key default gen_random_uuid(),
  user_email text, assigned_role text, additional_roles jsonb, care_home_id text);

create table public.user_coverage (
  id uuid primary key default gen_random_uuid(),
  covering_user_id uuid, covered_user_id uuid, starts_on date, ends_on date);

create table public.task (
  id                    uuid primary key default gen_random_uuid(),
  task_type             text,
  due_date              date not null,
  completed_flag        boolean default false,
  status                text default 'pending',
  completed_datetime    timestamptz,
  created_at            timestamptz default now(),
  updated_at            timestamptz default now(),
  title                 text not null,
  description           text,
  acceptance_criteria   text not null,
  assigned_to           uuid references public.user_profile(id),
  assigned_by           uuid references public.user_profile(id),
  reviewer_id           uuid references public.user_profile(id),
  priority              text default 'normal',
  source                text default 'manual',
  submitted_at          timestamptz,
  reviewed_at           timestamptz,
  review_note           text,
  escalated_to          uuid references public.user_profile(id),
  first_submitted_at    timestamptz,
  closed_at             timestamptz,
  last_activity_at      timestamptz,
  source_entity_type    text,
  source_entity_id      uuid,
  requested_approver_id uuid references public.user_profile(id),
  constraint task_status_check   check (status in ('pending','submitted','approved','rework','cancelled')),
  constraint task_priority_check check (priority in ('low','normal','high')),
  constraint task_source_check   check (source in ('manual','auto','timecard_reject','system_alert')));

create table public.task_event (
  id uuid primary key default gen_random_uuid(),
  task_id uuid, event text, from_status text, to_status text, actor_id uuid, detail text,
  created_at timestamptz default now());

create table public.system_alert (
  id uuid primary key default gen_random_uuid(),
  alert_type text, alert_domain text, severity text, assigned_to_user_id text,
  title text, description text, action_url text, context_key text,
  source_entity_type text, source_entity_id text, task_id uuid,
  triggered_by_action text, escalation_status text,
  resolved_at timestamptz, resolved_by text, created_at timestamptz default now());
create unique index system_alert_open_context_key_uidx on public.system_alert (context_key) where resolved_at is null;

-- Live BEFORE trigger (the parts that matter here: Rule 1 self-close collapse
-- and the completed_* sync).
create or replace function public.task_sync_completed_flag()
returns trigger language plpgsql as $$
begin
  if new.status = 'submitted' and new.reviewer_id is not null and new.reviewer_id = new.assigned_to then
    new.status := 'approved';
    new.submitted_at := coalesce(new.submitted_at, now());
    new.first_submitted_at := coalesce(new.first_submitted_at, now());
    new.reviewed_at := now();
    new.closed_at := coalesce(new.closed_at, now());
  end if;
  new.completed_flag := (new.status = 'approved');
  if new.status = 'approved' then
    if new.completed_datetime is null then new.completed_datetime := now(); end if;
  elsif tg_op = 'UPDATE' and old.status = 'approved' then
    new.completed_datetime := null;
  end if;
  new.updated_at := now();
  return new;
end;
$$;
create trigger trg_task_sync_completed_flag before insert or update on public.task
  for each row execute function public.task_sync_completed_flag();

-- Live RLS helpers, verbatim.
create or replace function public.is_exec_or_home_director()
returns boolean language sql stable security definer set search_path to 'public' as $$
  SELECT EXISTS (SELECT 1 FROM user_profile up
                 WHERE up.id = auth.uid() AND up.is_active AND (up.role = 'admin' OR up.is_admin))
      OR EXISTS (SELECT 1 FROM user_profile up
                 JOIN functional_assignment fa ON lower(fa.user_email) = lower(up.email)
                 WHERE up.id = auth.uid() AND up.is_active
                   AND (fa.assigned_role IN ('executive_director','app_manager','home_director')
                        OR coalesce(fa.additional_roles,'[]'::jsonb) ?| array['executive_director','app_manager','home_director']));
$$;

create or replace function public.can_see_task(p_assigned_to uuid, p_assigned_by uuid, p_reviewer uuid, p_approver uuid, p_escalated uuid)
returns boolean language sql stable security definer set search_path to 'public' as $$
  SELECT auth.uid() IS NOT NULL AND (
       coalesce(auth.uid() IN (p_assigned_to, p_assigned_by, p_reviewer, p_approver, p_escalated), false)
    OR public.is_exec_or_home_director()
    OR EXISTS (SELECT 1 FROM user_coverage c
               WHERE c.covering_user_id = auth.uid()
                 AND c.covered_user_id IN (p_assigned_to, p_reviewer, p_approver)
                 AND current_date >= c.starts_on
                 AND (c.ends_on IS NULL OR current_date <= c.ends_on)));
$$;

alter table public.task enable row level security;
create policy task_select on public.task for select to authenticated
  using (can_see_task(assigned_to, assigned_by, reviewer_id, requested_approver_id, escalated_to));
create policy task_insert on public.task for insert to authenticated with check (true);
create policy task_update on public.task for update to authenticated
  using (can_see_task(assigned_to, assigned_by, reviewer_id, requested_approver_id, escalated_to)) with check (true);
create policy task_delete on public.task for delete to authenticated
  using (can_see_task(assigned_to, assigned_by, reviewer_id, requested_approver_id, escalated_to));

alter table public.task_event enable row level security;
create policy task_event_select on public.task_event for select to authenticated
  using (exists (select 1 from public.task t where t.id = task_event.task_id));
create policy task_event_insert on public.task_event for insert to authenticated with check (true);

alter table public.system_alert enable row level security;
create policy authenticated_all on public.system_alert for all to authenticated using (true) with check (true);

grant usage on schema public to authenticated;
grant select, insert, update, delete on public.task, public.task_event, public.system_alert to authenticated;
grant select on public.user_profile, public.functional_assignment, public.user_coverage to authenticated;

-- Money stand-in (never touched by anything under test).
create table public.accounting_invoice (id uuid primary key default gen_random_uuid(), total numeric, amount_paid numeric, balance numeric, status text);
create table public.accounting_payment (id uuid primary key default gen_random_uuid(), invoice_id uuid, check_group_id uuid, amount numeric,
  cash_not_deposited boolean, cash_taken_by text, cash_disposition text, notes text);
insert into public.accounting_invoice (id, total, amount_paid, balance, status) values
  ('cccccccc-0000-0000-0000-000000000001', 1600, 1600, 0, 'paid'),
  ('cccccccc-0000-0000-0000-000000000002', 1000, 1000, 0, 'paid');
insert into public.accounting_payment (id, invoice_id, check_group_id, amount, cash_not_deposited, cash_taken_by, cash_disposition, notes) values
  ('dddddddd-0000-0000-0000-000000000001', 'cccccccc-0000-0000-0000-000000000001', 'eeeeeeee-0000-0000-0000-000000000001', 1600, true, 'Placed in envelope for pickup later (MJ)', '1099', 'CASH NOT DEPOSITED — …'),
  ('dddddddd-0000-0000-0000-000000000002', 'cccccccc-0000-0000-0000-000000000002', 'eeeeeeee-0000-0000-0000-000000000001', 1000, true, 'Placed in envelope for pickup later (MJ)', '1099', 'CASH NOT DEPOSITED — …');

-- People, as live: Mark and Javier are executive_director (role admin);
-- Desiree is accounting_manager with role 'user' (no exec visibility).
insert into public.user_profile (id, email, first_name, last_name, role) values
  ('aaaaaaaa-0000-0000-0000-00000000000a', 'mark@example.com',    'Mark',    'Labella',  'admin'),
  ('aaaaaaaa-0000-0000-0000-00000000000b', 'javier@example.com',  'Javier',  'Castro',   'admin'),
  ('aaaaaaaa-0000-0000-0000-00000000000c', 'desiree@example.com', 'Desiree', 'Morales',  'user'),
  ('aaaaaaaa-0000-0000-0000-00000000000d', 'rsc@example.com',     'Alyssa',  'Kerswell', 'user');
insert into public.functional_assignment (user_email, assigned_role, additional_roles) values
  ('mark@example.com',    'executive_director',            '[]'),
  ('javier@example.com',  'executive_director',            '[]'),
  ('desiree@example.com', 'accounting_manager',            '[]'),
  ('rsc@example.com',     'resident_services_coordinator', '[]');
