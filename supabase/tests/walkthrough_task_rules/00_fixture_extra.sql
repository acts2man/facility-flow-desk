-- Extra fixture for 20261212190600_walkthrough_task_rules (throwaway cluster only; never run against live).
-- Added on top of supabase/tests/maintenance_proof/01_fixture.sql. The functions under test AND the live helpers they call are cut out of the
-- REAL migrations by scripts/verify-maintenance-proof-sql.sh. Stand-ins here: the tables those helpers read, and empty copies of the
-- tables that could carry an e-mail (so "no e-mail row was written" is a count, not a promise). Names are made up; emails are example.com.
alter table public.facility add column if not exists facility_type text default 'main';
alter table public.facility add column if not exists status text default 'active';
alter table public.task add column if not exists snoozed_until timestamptz;
alter table public.system_alert add column if not exists task_id uuid;
alter table public.system_alert add column if not exists resolved_by text;
alter table public.system_alert add column if not exists resolved_notes text;
alter table public.system_alert add column if not exists updated_at timestamptz;
alter table public.walkthrough_answer add column if not exists photo_paths text[] not null default '{}';

create table if not exists public.holidays (holiday_date date primary key, name text);
create table if not exists public.user_facility_access (user_id uuid, user_email text, facility_id uuid);
create table if not exists public.overseer_rule (key text primary key, value jsonb not null, note text, updated_at timestamptz not null default now(), updated_by uuid);
alter table public.overseer_rule enable row level security;
revoke all on public.overseer_rule from public, anon, authenticated;

-- empty stand-ins for every table that holds a queued or sent e-mail on live
create table if not exists public.overseer_urgent_outbox (id uuid primary key default gen_random_uuid(), note text);
create table if not exists public.timesheet_link_dispatch (id uuid primary key default gen_random_uuid(), note text);
create table if not exists public.email_delivery_event (id uuid primary key default gen_random_uuid(), note text);

-- ids by name, so the same checks can run on the throwaway cluster and in the rolled-back batch on live
create table if not exists public.proof_ids (k text primary key, v uuid not null);
grant all on public.proof_ids to public;
create or replace function public.pid(p_k text) returns uuid language sql stable as $$ select v from public.proof_ids where k = p_k $$;
grant execute on function public.pid(text) to public;
create or replace function public.expect(p_name text, p_got text, p_want text) returns void language sql as
$$ select public.chk(p_name, p_got is not distinct from p_want, 'got ' || coalesce(p_got, 'null') || ', want ' || coalesce(p_want, 'null')) $$;
grant execute on function public.expect(text, text, text) to public;

-- the live resolve_alert_tasks() as it is before 20261212190600 (read from live 2026-12-12; md5 of prosrc c104359760f20612d7677e098d49113a)
alter table public.task add column if not exists closed_at timestamptz;
alter table public.task add column if not exists review_note text;
alter table public.task add column if not exists last_activity_at timestamptz;
alter table public.task add column if not exists updated_at timestamptz;
create or replace function public.resolve_alert_tasks()
returns integer
language plpgsql
security definer
set search_path to 'public'
as $function$
declare
  v_closed integer := 0;
begin
  update public.task t
     set status           = 'cancelled',
         closed_at        = now(),
         review_note      = coalesce(
                              nullif(trim(a.resolved_notes), ''),
                              'Closed automatically: the system alert that raised this task was resolved.'),
         last_activity_at = now(),
         updated_at       = now()
    from public.system_alert a
   where a.task_id = t.id
     and a.resolved_at is not null
     and t.status not in ('approved', 'cancelled')
     and t.task_type is distinct from 'recurring_task';

  get diagnostics v_closed = row_count;
  return v_closed;
end;
$function$;
