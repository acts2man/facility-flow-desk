-- ROLLBACK for 20261212191000_overseer_cover.sql (kept OUTSIDE supabase/migrations on purpose; run by hand only if the cover must be removed).
-- Puts the five functions back on overseer__my_homes() (the bodies are the live bodies read 2026-12-12), then removes the cover objects.
-- Dropping the table removes every cover window; the user_coverage rows the setter wrote are NOT removed (end them in the Tasks Coverage tab).

create or replace function public.overseer__home_ok(p_facility uuid) returns boolean
language sql stable security definer set search_path = public as $$
  select p_facility is not null and p_facility in (select public.overseer__my_homes())
$$;

create or replace function public.overseer_can_access_resident(p_resident text) returns boolean
language sql stable security definer set search_path = public as $$
  select public.overseer__is_overseer() and exists (
    select 1
    from public.resident r
    join public.assignment a on a.resident_id = r.id and a.status = 'active'
    join public.bed b on b.id = a.bed_id
    join public.room rm on rm.id = b.room_id
    where r.id::text = p_resident
      and r.status = 'active'
      and coalesce(r.is_soft_deleted, false) = false
      and rm.facility_id in (select public.overseer__my_homes()))
$$;

create or replace function public.overseer_portal_my_access() returns jsonb
language plpgsql stable security definer set search_path = public as $$
declare
  v_uid uuid := auth.uid(); v_over boolean; v_lead boolean; v_member boolean; v_primary boolean; v_homes jsonb;
begin
  if v_uid is null then raise exception 'Sign in first.' using errcode = '42501'; end if;
  v_over := public.overseer__is_overseer();
  v_lead := public.overseer__is_leadership();
  select true, coalesce(bool_or(m.is_primary), false) into v_member, v_primary
    from public.maintenance_group_member m where m.user_id = v_uid and m.active having count(*) > 0;
  v_member := coalesce(v_member, false); v_primary := coalesce(v_primary, false);
  if v_lead then
    select coalesce(jsonb_agg(jsonb_build_object('facility_id', f.id, 'home_number', f.home_number,
      'name', regexp_replace(f.name, '^#\d+\s*', '')) order by f.home_number::int), '[]'::jsonb) into v_homes
      from public.facility f where f.facility_type = 'main' and f.status = 'active' and f.home_number ~ '^\d+$';
  elsif v_over then
    select coalesce(jsonb_agg(jsonb_build_object('facility_id', f.id, 'home_number', f.home_number,
      'name', regexp_replace(f.name, '^#\d+\s*', '')) order by f.home_number::int), '[]'::jsonb) into v_homes
      from public.facility f where f.id in (select public.overseer__my_homes()) and f.home_number ~ '^\d+$';
  else
    v_homes := '[]'::jsonb;
  end if;
  return jsonb_build_object('ok', true, 'is_overseer', v_over, 'is_leadership', v_lead,
    'is_maintenance_member', v_member, 'is_primary', v_primary,
    'portal_open', public.overseer__portal_open(),
    'portal_opens_on', public.overseer__setting('portal_opens_on'),
    'holding_message', public.overseer__setting('holding_message'),
    'practice_access', v_over and public.overseer__practice_ok(),
    'resident_pages_open', coalesce(public.overseer__setting('resident_pages_open'), 'false') = 'true',
    'homes', v_homes,
    'settings', jsonb_build_object('route_to_home_admin_enabled', coalesce(public.overseer__setting('route_to_home_admin_enabled'), 'false') = 'true'));
end $$;

create or replace function public.overseer_schedule_homes()
returns uuid[]
language sql
stable
security definer
set search_path to 'public'
as $$
  select case when public.overseer__is_overseer()
              then coalesce(array(select public.overseer__my_homes()), '{}'::uuid[])
              else '{}'::uuid[] end
$$;

do $today$
declare d text; v_new text := 'f.id in (select public.overseer__my_homes())'; v_old text := 'f.id in (select public.overseer__work_homes())';
begin
  d := pg_get_functiondef('public.overseer_today(uuid)'::regprocedure);
  if (length(d) - length(replace(d, v_old, ''))) / length(v_old) <> 1 then
    raise exception 'overseer_today: expected exactly one "%"; nothing changed', v_old;
  end if;
  execute replace(d, v_old, v_new);
end $today$;

drop function if exists public.overseer_cover_set(uuid, uuid, date, date, text, boolean);
drop function if exists public.overseer_cover_end(uuid, boolean);
drop function if exists public.overseer__work_homes();
drop function if exists public.overseer__cover_homes();
drop function if exists public.overseer__own_homes_of(uuid);
drop table if exists public.overseer_cover;
notify pgrst, 'reload schema';
