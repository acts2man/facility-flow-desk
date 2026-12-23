-- Home setup: each bedroom can also be marked Ambulatory or Non-ambulatory (owner decision 2026-12-18).
-- room.mobility is separate from room.care_kind (hospice / bedridden): a hospice room can be either.
-- A bedridden room is always non-ambulatory, so saving "bedridden" stores non_ambulatory too.
-- The six-argument home_setup_save stays as it is (an open browser tab on the old screen keeps working and leaves
-- mobility untouched); the new screen calls the seven-argument version below.
alter table public.room add column if not exists mobility text check (mobility in ('ambulatory','non_ambulatory'));
comment on column public.room.mobility is
  'Home setup: ambulatory or non_ambulatory bedroom (NULL = not set). Written only by home_setup_save. A bedridden room is always non_ambulatory.';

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
        and r.room_type in ('private','shared_male','shared_female')), '[]'::jsonb))
  into v
  from (select 1) x left join public.home_setup hs on hs.facility_id = p_facility_id;
  return v;
end $$;

create or replace function public.home_setup_save(
  p_facility_id uuid, p_bathrooms int, p_living_rooms int, p_staff_rooms int, p_room_kinds jsonb, p_other_notes text,
  p_room_mobility jsonb
) returns jsonb
language plpgsql security definer
set search_path = public, pg_temp
as $$
begin
  if auth.uid() is null or not public.maintenance_review_scope_ok(p_facility_id) then
    raise exception 'Not allowed for this home' using errcode = '42501';
  end if;
  perform public.home_setup_save(p_facility_id, p_bathrooms, p_living_rooms, p_staff_rooms, p_room_kinds, p_other_notes);
  update public.room r set
    mobility = case
      when r.care_kind = 'bedridden' then 'non_ambulatory'
      else case coalesce(p_room_mobility ->> r.id::text, '')
        when 'ambulatory' then 'ambulatory' when 'non_ambulatory' then 'non_ambulatory' else null end
    end
  where r.facility_id = p_facility_id and r.room_type in ('private','shared_male','shared_female');
  return jsonb_build_object('ok', true);
end $$;

revoke all on function public.home_setup_read(uuid) from public, anon;
revoke all on function public.home_setup_save(uuid, int, int, int, jsonb, text, jsonb) from public, anon;
grant execute on function public.home_setup_read(uuid) to authenticated, service_role;
grant execute on function public.home_setup_save(uuid, int, int, int, jsonb, text, jsonb) to authenticated, service_role;
