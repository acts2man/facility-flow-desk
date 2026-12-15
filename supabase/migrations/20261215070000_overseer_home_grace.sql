-- Administrator Overseer: a 7-day grace on a home she was moved off (owner decision, Troy, 2026-12-15).
--
-- WHAT IT DOES
--   When a login loses a home in Admin Users (a user_facility_access row is deleted), the removal is recorded.
--   For 7 days after that she still sees and can work that home exactly as before (finish a draft walkthrough,
--   read its residents, staff, reports), because overseer__my_homes() now returns her CURRENT homes plus any home
--   removed from her in the last 7 days. Every policy and function built on overseer__my_homes() /
--   overseer__work_homes() / overseer__home_ok() inherits that, with no per-feature copy of the rule.
--
-- WHAT IT DOES NOT DO
--   A grace home never gives her NEW duties. The five functions that decide who is RESPONSIBLE for a home (duty
--   reminders and late alerts, appointment tasks, past-due time-report tasks, birthday heads-up, the Tuesday /
--   Wednesday ranking) now ask overseer__current_homes(), today's rule with no grace, so the new overseer gets
--   the work and appointment tasks are not skipped as "two overseers". Their bodies are live's text with that one
--   call swapped (done below by an exact text replace that must hit each function at least once, or the migration
--   fails).
--
-- THE RECORD
--   user_facility_access_removal: one row per deleted user_facility_access row (who, which home, when, deleted by
--   whom), written only by the AFTER DELETE trigger. RLS on, no policy, no grant to anon or authenticated: only the
--   SECURITY DEFINER functions read it. Admin Users saves home access by deleting every row and re-creating the ones
--   still ticked, so an unchanged home is logged as removed and immediately held again; the union makes that a no-op.
--
-- WHO READS / WRITES: nobody signed in reads or writes the new table directly (proved by the grants below); the
--   trigger writes it as the owner. overseer__current_homes() has the same grants as overseer__my_homes()
--   (postgres, service_role), PUBLIC and anon revoked.
-- ROLLBACK: supabase/rollbacks/20261215070000_rollback_overseer_home_grace.sql

create table if not exists public.user_facility_access_removal (
  id          uuid primary key default gen_random_uuid(),
  user_id     uuid,
  user_email  text,
  facility_id uuid not null,
  removed_at  timestamptz not null default now(),
  removed_by  uuid
);
alter table public.user_facility_access_removal enable row level security;
revoke all on table public.user_facility_access_removal from public, anon, authenticated;
create index if not exists user_facility_access_removal_recent_idx
  on public.user_facility_access_removal (removed_at desc, facility_id);

create or replace function public.user_facility_access_log_removal() returns trigger
language plpgsql security definer set search_path = public, pg_temp as $$
begin
  insert into public.user_facility_access_removal (user_id, user_email, facility_id, removed_at, removed_by)
  values (old.user_id, old.user_email, old.facility_id, now(), auth.uid());
  return old;
end $$;
revoke all on function public.user_facility_access_log_removal() from public, anon, authenticated;

drop trigger if exists user_facility_access_log_removal on public.user_facility_access;
create trigger user_facility_access_log_removal
  after delete on public.user_facility_access
  for each row execute function public.user_facility_access_log_removal();

-- Today's rule, unchanged: the homes she holds right now.
create or replace function public.overseer__current_homes() returns setof uuid
language sql stable security definer set search_path = public, pg_temp as $$
  select distinct f.id
  from public.user_facility_access u
  join public.facility f on f.id = u.facility_id and f.facility_type = 'main' and f.status = 'active'
  where u.user_id = auth.uid()
     or lower(coalesce(u.user_email, '')) = lower(coalesce((select email from public.user_profile where id = auth.uid()), '~'))
$$;
revoke all on function public.overseer__current_homes() from public, anon, authenticated;
grant execute on function public.overseer__current_homes() to service_role;

-- Her homes for ACCESS: current + any home taken off her in the last 7 days.
create or replace function public.overseer__my_homes() returns setof uuid
language sql stable security definer set search_path = public, pg_temp as $$
  select c from public.overseer__current_homes() as c
  union
  select f.id
  from public.user_facility_access_removal r
  join public.facility f on f.id = r.facility_id and f.facility_type = 'main' and f.status = 'active'
  where r.removed_at > now() - interval '7 days'
    and (r.user_id = auth.uid()
         or lower(coalesce(r.user_email, '')) = lower(coalesce((select email from public.user_profile where id = auth.uid()), '~')))
$$;
revoke all on function public.overseer__my_homes() from public, anon, authenticated;
grant execute on function public.overseer__my_homes() to service_role;

-- Responsibility functions: current homes only (no grace). Live text with the one call swapped.
do $$
declare
  fn  text;
  def text;
  fns text[] := array[
    'public.overseer__duty_homes(uuid)',
    'public.appointment_task_overseer(uuid)',
    'public.generate_past_due_timesheet_tasks(boolean,date,timestamp with time zone)',
    'public.birthday_heads_up_homes(uuid)',
    'public.overseer_tuesday_ranking()'];
begin
  foreach fn in array fns loop
    if to_regprocedure(fn) is null then
      raise exception 'overseer home grace: % does not exist', fn;
    end if;
    def := pg_get_functiondef(to_regprocedure(fn));
    if position('overseer__my_homes()' in def) = 0 then
      raise exception 'overseer home grace: % no longer calls overseer__my_homes(); re-read it before re-stamping', fn;
    end if;
    execute replace(def, 'overseer__my_homes()', 'overseer__current_homes()');
  end loop;
end $$;

comment on function public.overseer__current_homes() is
  'Homes the signed-in login holds right now in user_facility_access (main, active). No grace. Used by functions that decide who is responsible for a home. Added 20261215070000.';
comment on function public.overseer__my_homes() is
  'Homes the signed-in overseer may see and work: overseer__current_homes() plus any home removed from her in the last 7 days (user_facility_access_removal). Changed 20261215070000.';
comment on table public.user_facility_access_removal is
  'One row per deleted user_facility_access row, written by trigger user_facility_access_log_removal. Drives the overseer 7-day grace. No client access. Added 20261215070000.';

notify pgrst, 'reload schema';
