-- Minimal shapes of the live objects the recurring-tasks migrations need, so
-- migrations 20261117180100, 20261118044356 and
-- 20261119020205_recurring_tasks_management_screen can be REPLAYED on a
-- throwaway PostgreSQL cluster.
--
-- THROWAWAY CLUSTER ONLY — scripts/verify-recurring-tasks-management-sql.sh.
-- It never runs against live and is not applied by any deploy.
--
-- The table shapes were generated from live information_schema on 2026-11-19
-- (task, task_event, system_alert, user_profile, functional_assignment) so the
-- migrations meet the real column lists, not a guess. Constraints, defaults and
-- RLS on those five are NOT reproduced: this fixture exists to let the
-- migrations compile and run, not to re-test them.
--
-- Stubs: auth.uid() reads request.jwt.claim.sub, and `cron` is three plain
-- tables plus schedule/alter_job/unschedule functions that only record, so
-- migration 1's "register the job inactive" step works with nothing scheduled.
create extension if not exists pgcrypto;

do $$ begin
  if not exists (select 1 from pg_roles where rolname = 'anon') then create role anon; end if;
  if not exists (select 1 from pg_roles where rolname = 'authenticated') then create role authenticated; end if;
  if not exists (select 1 from pg_roles where rolname = 'service_role') then create role service_role; end if;
end $$;

create schema if not exists auth;
-- Byte-for-byte the body of live's auth.uid() (read from live 2026-11-19), so a
-- proof that sets request.jwt.claims behaves here exactly as it does there.
create or replace function auth.uid() returns uuid language sql stable as $function$
  select
  coalesce(
    nullif(current_setting('request.jwt.claim.sub', true), ''),
    (nullif(current_setting('request.jwt.claims', true), '')::jsonb ->> 'sub')
  )::uuid
$function$;

-- Live grants the Supabase roles access to auth.uid(); without this a plain
-- `authenticated` UPDATE on recurring_task_template fails here with
-- "permission denied for schema auth" when the stamp trigger calls it, which
-- live would not do.
grant usage on schema auth to anon, authenticated, service_role;
grant execute on function auth.uid() to anon, authenticated, service_role;

-- ── cron stub ───────────────────────────────────────────────────────────────
create schema if not exists cron;
create table cron.job (
  jobid bigserial primary key, schedule text, command text, nodename text default 'localhost',
  nodeport int default 5432, database text default current_database(), username text default current_user,
  active boolean default true, jobname text unique);
create table cron.job_run_details (
  jobid bigint, runid bigserial primary key, job_pid int, database text, username text,
  command text, status text, return_message text, start_time timestamptz, end_time timestamptz);

create or replace function cron.schedule(p_name text, p_schedule text, p_command text)
returns bigint language plpgsql as $$
declare v bigint;
begin
  insert into cron.job (schedule, command, jobname) values (p_schedule, p_command, p_name)
  returning jobid into v;
  return v;
end $$;

create or replace function cron.alter_job(job_id bigint, active boolean default null)
returns void language sql as $$
  update cron.job set active = coalesce($2, cron.job.active) where jobid = $1;
$$;

create or replace function cron.unschedule(p_name text) returns boolean language sql as $$
  delete from cron.job where jobname = p_name returning true;
$$;

-- ── the five live tables the migrations reference ───────────────────────────
create table public.user_profile (id uuid primary key default gen_random_uuid(), email text, first_name text, last_name text, role text, profile_photo_url text, is_active boolean, created_at timestamptz default now(), updated_at timestamptz, is_admin boolean, display_name text, departments jsonb, department text, inbox_email text, tab_access jsonb, approval_status text, approved_by text, approved_at timestamptz, denial_reason text, ssn_pin_hash text, ssn_pin_attempts integer, ssn_pin_locked_until timestamptz, email_signature text, mfa_required boolean, exclude_from_task_assignment boolean);

create table public.functional_assignment (id uuid primary key default gen_random_uuid(), user_email text, assigned_role text, additional_roles jsonb, care_home_id text, created_at timestamptz default now(), updated_at timestamptz);

create table public.task (id uuid primary key default gen_random_uuid(), legacy_base44_id text, care_home_id text, task_type text, client_name text, due_date date, completed_flag boolean, status text, completed_datetime timestamptz, completed_by text, attachments jsonb, created_at timestamptz default now(), updated_at timestamptz, title text, description text, acceptance_criteria text, assigned_to uuid, assigned_by uuid, reviewer_id uuid, priority text, source text, rework_count integer, submitted_at timestamptz, reviewed_at timestamptz, review_note text, escalated_at timestamptz, resident_id uuid, facility_id uuid, reminder_stage text, last_reminder_at timestamptz, escalated_to uuid, first_submitted_at timestamptz, closed_at timestamptz, last_activity_at timestamptz, source_entity_type text, source_entity_id uuid, timecard_id uuid, approval_amount numeric, approval_category text, approved_by uuid, approval_recurrence text, requested_approver_id uuid, snoozed_until date, error_what_wrong text, error_what_affected text, error_corrected boolean, error_closed_by uuid, acknowledged_at timestamptz, acknowledged_by uuid, department text, verification_outcome text, verification_note text, verification_period text, error_made_by uuid, error_made_by_confirmed_by uuid, error_made_by_confirmed_at timestamptz, question_pending_since timestamptz, error_review_outcome text, error_review_decided_by uuid, error_review_decided_at timestamptz, error_type text, error_correction_task_id uuid);

create table public.task_event (id uuid primary key default gen_random_uuid(), task_id uuid, event text, from_status text, to_status text, actor_id uuid, detail text, created_at timestamptz default now());

create table public.system_alert (id uuid primary key default gen_random_uuid(), alert_type text, alert_domain text, severity text, assigned_role text, notify_roles text[], assigned_to_user_id text, resident_id uuid, facility_id uuid, llc_id text, triggered_at timestamptz default now(), triggered_by_action text, grace_period_minutes integer, last_escalated_at timestamptz, escalation_status text, context_key text, title text, description text, action_url text, source_entity_type text, source_entity_id text, resolved_at timestamptz, resolved_by text, resolved_notes text, created_at timestamptz default now(), updated_at timestamptz, task_id uuid, notified_at timestamptz, promotable boolean);

-- normalize_role: the live function maps the legacy care_home_director onto
-- home_director and passes everything else through, lowercased and trimmed.
create or replace function public.normalize_role(p_role text)
returns text language sql immutable as $$
  select case
    when p_role is null then null
    when lower(btrim(p_role)) = 'care_home_director' then 'home_director'
    else nullif(lower(btrim(p_role)), '')
  end;
$$;

-- ── the people the proof simulates (same emails and roles as live) ─────────
insert into public.user_profile (id, email, first_name, last_name, is_active, created_at) values
  ('00000000-0000-4000-8000-000000000001', 'troy@reputationguardians.net', 'Troy',   'Johnson',  true, '2025-01-01'),
  ('00000000-0000-4000-8000-000000000002', 'ninaj1984@gmail.com',          'Nina',   'Johnson',  true, '2025-01-02'),
  ('00000000-0000-4000-8000-000000000003', 'tikotikocaesther@gmail.com',   'Esther', 'Waqalala', true, '2025-01-03'),
  ('00000000-0000-4000-8000-000000000004', 'sophi.3c09@gmail.com',         'Sophia', 'Carter',   true, '2025-01-04'),
  ('00000000-0000-4000-8000-000000000005', 'javier@example.com',           'Javier', 'Castro',   true, '2025-01-05'),
  ('00000000-0000-4000-8000-000000000006', 'mark@example.com',             'Mark',   'Labella',  true, '2025-01-06'),
  ('00000000-0000-4000-8000-000000000007', 'bookkeeping.department02@gmail.com', 'Desiree', 'Morales', true, '2025-01-07');

insert into public.functional_assignment (user_email, assigned_role, additional_roles) values
  ('troy@reputationguardians.net',       'app_manager',                   '[]'::jsonb),
  ('ninaj1984@gmail.com',                'executive_director',            '["operations", "resident_services_coordinator"]'::jsonb),
  ('tikotikocaesther@gmail.com',         'office_manager',                '["resident_services_coordinator", "placement_agent", "accounting_manager"]'::jsonb),
  ('sophi.3c09@gmail.com',               'resident_services_coordinator', '[]'::jsonb),
  ('javier@example.com',                 'executive_director',            '[]'::jsonb),
  ('mark@example.com',                   'executive_director',            '[]'::jsonb),
  ('bookkeeping.department02@gmail.com', 'accounting_manager',            '["resident_services_coordinator", "placement_agent"]'::jsonb);
