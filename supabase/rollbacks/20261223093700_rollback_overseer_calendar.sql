-- Rollback for 20261223093700_overseer_calendar.sql. NOT a migration (kept outside supabase/migrations on purpose).
-- Run by hand only on the owner's say-so. It removes the calendar's own rows (activities, meetings, sharing): export them first.
-- Tasks the calendar made (task_type 'calendar_followup' / 'calendar_entry') are ordinary tasks and are left as they are.
begin;

-- overseer__role(): back to the body it had before (read on live 2026-12-22, md5(prosrc) b3eb3f512729d53731d3e286aed516e3)
create or replace function public.overseer__role() returns text
language sql stable security definer set search_path = public, pg_temp as $$
  select public.normalize_role(fa.assigned_role)
  from public.user_profile up
  join public.functional_assignment fa on lower(fa.user_email) = lower(up.email)
  where up.id = auth.uid() and coalesce(up.is_active, false)
  order by fa.created_at limit 1
$$;

drop function if exists public.calendar_home_residents(uuid);
drop function if exists public.calendar_share_set(uuid, boolean);
drop function if exists public.calendar_share_list();
drop function if exists public.calendar_entry_link_note(uuid, uuid);
drop function if exists public.calendar_entry_followup(uuid, date, text);
drop function if exists public.calendar_entry_check(uuid, text, text, numeric, numeric, numeric);
drop function if exists public.calendar_entry_cancel(uuid, text);
drop function if exists public.calendar_entry_save(uuid, text, text, uuid, uuid, timestamptz, timestamptz, text, uuid[], boolean);
drop function if exists public.calendar_read(date, date, uuid[]);
drop function if exists public.calendar_people();
drop function if exists public.calendar__make_task(public.calendar_entry, uuid, text, text, date, text);
drop function if exists public.calendar__entry_json(public.calendar_entry, uuid, text);
drop function if exists public.calendar__can_change(public.calendar_entry);
drop function if exists public.calendar__resident_name(uuid);
drop function if exists public.calendar__home_label(uuid);
drop function if exists public.calendar__person_name(uuid);
drop function if exists public.calendar__relation(uuid);
drop function if exists public.calendar__is_seat(uuid);
drop function if exists public.calendar__pt_date(timestamptz);
drop function if exists public.calendar__today();
drop table if exists public.calendar_share;
drop table if exists public.calendar_entry_person;
drop table if exists public.calendar_entry;
drop function if exists public.overseer__role_of(uuid);
delete from public.overseer_rule where key = 'page_open.calendar';

commit;
