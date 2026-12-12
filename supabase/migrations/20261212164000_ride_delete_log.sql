-- Ride delete log: one row for every deleted resident_transportation row (a ride / appointment).
--
-- WHY. A ride can be deleted from the Transportation tab by every seat that can open resident records AND by an Administrator
-- Overseer at her own homes. Nothing recorded who did it. This writes ONE row per deleted ride: who, when, which ride, which home,
-- which resident. It changes nobody's ability to delete, and it does not touch what a delete does to tasks (trg_appointment_overseer_tasks,
-- migration 20261212124900, is not edited).
--
-- HOW. An AFTER DELETE ... FOR EACH ROW trigger on public.resident_transportation. AFTER (not BEFORE) on purpose: if the delete is
-- refused (for example a ride whose driver payout is already recorded, which transport_ride_pni_sync refuses), no row is logged,
-- because nothing was deleted. There is no foreign key from a ride to its resident, so deleting a resident never deletes rides; a ride
-- whose resident row is gone still logs, with the resident name and home left empty.
--
-- WHO. deleted_by = public.effective_actor_uuid(auth.uid()), the attribution rule of CLAUDE.md ("who" uses the mapping, "may they"
-- uses the real id). deleted_by_name is a snapshot of that person's name, or 'System' when there is no signed-in login (cron, service
-- role, SQL). The mapping means the Executive Director seat's name is written, never the owner login's.
--
-- FAIL CLOSED, DELIBERATELY. The log insert is NOT wrapped in an exception handler. Every column but id / deleted_at / ride_id /
-- deleted_by_name is nullable and there is no foreign key, so a normal delete cannot fail on it; the one way it fails is the database
-- itself being unable to write, and then "every delete is logged" is worth more than the delete. (The task trigger, by contrast, swallows its
-- own faults so an appointment save never fails.)
--
-- WHAT IS STORED. Ids, the resident's name, the home's label, and the ride's date, time and status. NOT the purpose, destination,
-- notes or PCP note: those can hold clinical detail, and a log read by executives does not need them.
--
-- WHO CAN READ / WRITE (CLAUDE.md section 0B).
--   READ  : primary functional role executive_director or app_manager (public.can_view_resident_transportation_delete_log(), which
--           wraps public.batch_c_seat with no tab tokens), through ONE select policy.
--   WRITE : nobody signed in. No insert / update / delete policy and no grant for anon or authenticated. The only writer is the
--           SECURITY DEFINER trigger function below. UPDATE and DELETE of a log row are also refused by trigger for everyone, owner
--           included. TRUNCATE is NOT blocked for the table owner or service_role (no signed-in login can run it).
--   An Administrator Overseer, a caregiver and every other seat read zero rows.
--
-- No existing object is altered. Rollback: supabase/rollbacks/20261212164000_rollback_ride_delete_log.sql
-- (it drops the log table, so it destroys the log).

create table if not exists public.resident_transportation_delete_log (
  id               uuid primary key default gen_random_uuid(),
  deleted_at       timestamptz not null default now(),
  deleted_by       uuid,
  deleted_by_name  text not null,
  ride_id          uuid not null,
  resident_id      uuid,
  resident_name    text,
  facility_id      uuid,
  home_label       text,
  appointment_date date,
  appointment_time text,
  ride_status      text
);
-- No foreign keys on purpose: the ride, the resident and the home may all be gone later, and the log must outlive them.

create index if not exists resident_transportation_delete_log_deleted_at_idx
  on public.resident_transportation_delete_log (deleted_at desc);
create index if not exists resident_transportation_delete_log_ride_idx
  on public.resident_transportation_delete_log (ride_id);

alter table public.resident_transportation_delete_log enable row level security;

revoke all on table public.resident_transportation_delete_log from public, anon, authenticated;
grant select on table public.resident_transportation_delete_log to authenticated;

-- The read gate. public.batch_c_seat() is NOT executable by signed-in users (only postgres / service_role), and a policy expression
-- runs with the caller's privileges, so a policy cannot call it directly (the first version of this file did, and every read failed
-- with 42501 in the rolled-back proof). Existing gates wrap it the same way (can_open_resident_records()).
create or replace function public.can_view_resident_transportation_delete_log()
returns boolean
language sql
stable
security definer
set search_path = public, pg_temp
as $fn$
  select public.batch_c_seat(array['executive_director', 'app_manager'], array[]::text[]);
$fn$;

revoke all on function public.can_view_resident_transportation_delete_log() from public, anon;
grant execute on function public.can_view_resident_transportation_delete_log() to authenticated;

drop policy if exists resident_transportation_delete_log_select_exec on public.resident_transportation_delete_log;
create policy resident_transportation_delete_log_select_exec
  on public.resident_transportation_delete_log
  for select to authenticated
  using (public.can_view_resident_transportation_delete_log());

-- ── no UPDATE or DELETE of a log row, for anyone including the table owner (TRUNCATE by owner / service_role is not blocked) ──
create or replace function public.resident_transportation_delete_log_immutable()
returns trigger
language plpgsql
set search_path = public, pg_temp
as $fn$
begin
  raise exception 'The ride delete log is append-only: a row cannot be changed or removed.' using errcode = '42501';
end;
$fn$;

revoke all on function public.resident_transportation_delete_log_immutable() from public, anon, authenticated;

drop trigger if exists trg_resident_transportation_delete_log_immutable on public.resident_transportation_delete_log;
create trigger trg_resident_transportation_delete_log_immutable
  before update or delete on public.resident_transportation_delete_log
  for each row execute function public.resident_transportation_delete_log_immutable();

-- ── the writer ──
create or replace function public.log_resident_transportation_delete()
returns trigger
language plpgsql
security definer
set search_path = public, pg_temp
as $fn$
declare
  v_uid       uuid := public.effective_actor_uuid(auth.uid());
  v_by_name   text;
  v_res_name  text;
  v_fac       uuid;
  v_home      text;
begin
  if v_uid is null then
    v_by_name := 'System';
  else
    select coalesce(nullif(btrim(up.display_name), ''),
                    nullif(btrim(coalesce(up.first_name, '') || ' ' || coalesce(up.last_name, '')), ''))
      into v_by_name
      from public.user_profile up
     where up.id = v_uid;
    v_by_name := coalesce(v_by_name, 'A CRM user');
  end if;

  if old.resident_id is not null then
    select nullif(btrim(coalesce(r.first_name, '') || ' ' || coalesce(r.last_name, '')), '')
      into v_res_name
      from public.resident r
     where r.id = old.resident_id;

    -- The home is Assignment -> Bed -> Room -> Facility on the ACTIVE assignment (never resident.assigned_facility_id).
    select rm.facility_id
      into v_fac
      from public.assignment a
      join public.bed  b  on b.id  = a.bed_id
      join public.room rm on rm.id = b.room_id
     where a.resident_id = old.resident_id
       and a.status = 'active'
     order by a.start_date desc nulls last, a.id
     limit 1;

    if v_fac is not null then
      select coalesce('#' || nullif(btrim(f.home_number), '') || ' ', '')
             || coalesce(nullif(btrim(f.display_name), ''),
                         nullif(btrim(regexp_replace(coalesce(f.name, ''), '^#\d+\s*', '')), ''),
                         'Home')
        into v_home
        from public.facility f
       where f.id = v_fac;
    end if;
  end if;

  insert into public.resident_transportation_delete_log
    (deleted_by, deleted_by_name, ride_id, resident_id, resident_name,
     facility_id, home_label, appointment_date, appointment_time, ride_status)
  values
    (v_uid, v_by_name, old.id, old.resident_id, v_res_name,
     v_fac, v_home, old.appointment_date, old.appointment_time, old.status);

  return null;
end;
$fn$;

revoke all on function public.log_resident_transportation_delete() from public, anon, authenticated;

drop trigger if exists trg_resident_transportation_delete_log on public.resident_transportation;
create trigger trg_resident_transportation_delete_log
  after delete on public.resident_transportation
  for each row execute function public.log_resident_transportation_delete();
