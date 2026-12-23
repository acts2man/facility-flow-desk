-- Home setup: each special bedroom is a hospice room OR a bedridden room (not just "either"), plus a free-text "other notes" box.
-- room.care_kind is the new answer; room.hospice_bedridden stays and is kept equal to (care_kind is not null) so nothing that reads it changes.
alter table public.room add column if not exists care_kind text check (care_kind in ('hospice','bedridden'));
update public.room set care_kind = 'hospice' where hospice_bedridden and care_kind is null;
alter table public.home_setup add column if not exists other_notes text check (char_length(other_notes) <= 2000);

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
        'hospice_bedridden', r.hospice_bedridden, 'care_kind', r.care_kind) order by r.room_number)
      from public.room r
      where r.facility_id = p_facility_id and r.status is distinct from 'inactive'
        and r.room_type in ('private','shared_male','shared_female')), '[]'::jsonb))
  into v
  from (select 1) x left join public.home_setup hs on hs.facility_id = p_facility_id;
  return v;
end $$;

drop function if exists public.home_setup_save(uuid, int, int, int, uuid[]);
create or replace function public.home_setup_save(
  p_facility_id uuid, p_bathrooms int, p_living_rooms int, p_staff_rooms int, p_room_kinds jsonb, p_other_notes text
) returns jsonb
language plpgsql security definer
set search_path = public, pg_temp
as $$
begin
  if auth.uid() is null or not public.maintenance_review_scope_ok(p_facility_id) then
    raise exception 'Not allowed for this home' using errcode = '42501';
  end if;
  insert into public.home_setup (facility_id, bathrooms, living_rooms, staff_rooms, other_notes, updated_by, updated_at)
  values (p_facility_id, p_bathrooms, p_living_rooms, p_staff_rooms, nullif(btrim(p_other_notes), ''), public.effective_actor_uuid(auth.uid()), now())
  on conflict (facility_id) do update set bathrooms = excluded.bathrooms, living_rooms = excluded.living_rooms,
    staff_rooms = excluded.staff_rooms, other_notes = excluded.other_notes, updated_by = excluded.updated_by, updated_at = now();
  update public.room r set
    care_kind = case coalesce(p_room_kinds ->> r.id::text, '') when 'hospice' then 'hospice' when 'bedridden' then 'bedridden' else null end,
    hospice_bedridden = coalesce(p_room_kinds ->> r.id::text, '') in ('hospice','bedridden')
  where r.facility_id = p_facility_id and r.room_type in ('private','shared_male','shared_female');
  return jsonb_build_object('ok', true);
end $$;

revoke all on function public.home_setup_read(uuid) from public, anon;
revoke all on function public.home_setup_save(uuid, int, int, int, jsonb, text) from public, anon;
grant execute on function public.home_setup_read(uuid) to authenticated, service_role;
grant execute on function public.home_setup_save(uuid, int, int, int, jsonb, text) to authenticated, service_role;
