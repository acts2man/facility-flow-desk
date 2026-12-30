-- Rollback of 20261230180000: restores the previous home_setup_read, drops the new save and the two new columns.
-- The old per-room settings were never changed, so nothing else needs restoring.
create or replace function public.home_setup_read(p_facility_id uuid)
returns jsonb
language plpgsql stable security definer
set search_path = public, pg_temp
as $$
declare v jsonb;
begin
  if auth.uid() is null or not public.maintenance_review_scope_ok(p_facility_id) then
    raise exception 'Not allowed for this home' using errcode = '42501';
  end if;
  select jsonb_build_object(
    'bathrooms', hs.bathrooms, 'living_rooms', hs.living_rooms, 'staff_rooms', hs.staff_rooms, 'other_notes', hs.other_notes,
    'rooms', coalesce((select jsonb_agg(jsonb_build_object(
        'id', r.id, 'room_number', r.room_number, 'room_type', r.room_type, 'capacity', r.capacity,
        'hospice_bedridden', r.hospice_bedridden, 'care_kind', r.care_kind, 'mobility', r.mobility) order by r.room_number)
      from public.room r
      where r.facility_id = p_facility_id and r.status is distinct from 'inactive'
        and r.room_type in ('private','shared_male','shared_female')), '[]'::jsonb),
    -- The home's current fire extinguisher expiration = the latest expiration on file (Operations > Fire Extinguishers).
    'fire_extinguisher_expires', (select max(f.expiration_date) from public.facility_fire_extinguisher_service f
                                   where f.facility_id = p_facility_id))
  into v
  from (select 1) x left join public.home_setup hs on hs.facility_id = p_facility_id;
  return v;
end $$;
revoke all on function public.home_setup_read(uuid) from public, anon;
grant execute on function public.home_setup_read(uuid) to authenticated, service_role;
drop function if exists public.home_setup_save_levels(uuid, int, int, int, text, jsonb, text);
alter table public.room drop column if exists room_level;
alter table public.home_setup drop column if exists hospice_waiver;
