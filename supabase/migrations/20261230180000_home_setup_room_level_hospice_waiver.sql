-- Home Setup: one question per house (does this house have a hospice waiver?) and ONE setting per bedroom
-- (Bedridden, Ambulatory or Non-ambulatory; never two of them). Owner decision 2026-12-30: the hospice waiver belongs to the house,
-- not to a room, and a room is only ever one of the three.
--   * home_setup.hospice_waiver: 'yes' / 'no', NULL = not answered. Nothing is guessed from the old per-room hospice tick: every
--     house starts unanswered.
--   * room.room_level: 'bedridden' / 'ambulatory' / 'non_ambulatory', NULL = not set. Carried over from what homes already saved:
--     care_kind 'bedridden' -> bedridden, else the room's mobility (ambulatory / non_ambulatory). A room that was only a "hospice
--     room" with no mobility stays NOT SET (the hospice answer moved to the house).
--   * The old columns (room.care_kind, room.hospice_bedridden, room.mobility) are left exactly as they are, no longer written by the
--     new screen. Nothing else reads them (checked in src/, supabase/migrations and the walkthrough code 2026-12-30).
--   * home_setup_save_levels(...) is the new save; home_setup_save (6 and 7 arguments) is untouched so an open old browser tab
--     keeps working. home_setup_read gains hospice_waiver and room_level (everything it returned before is still returned).
set local lock_timeout = '3s';

alter table public.home_setup add column if not exists hospice_waiver text check (hospice_waiver in ('yes', 'no'));
comment on column public.home_setup.hospice_waiver is
  'Does this house have a hospice waiver? yes / no, NULL = not answered. Written only by home_setup_save_levels.';

alter table public.room add column if not exists room_level text check (room_level in ('bedridden', 'ambulatory', 'non_ambulatory'));
comment on column public.room.room_level is
  'Home Setup: this bedroom is bedridden, ambulatory or non_ambulatory (one only; NULL = not set). Written only by home_setup_save_levels.';

update public.room set room_level = case when care_kind = 'bedridden' then 'bedridden' else mobility end
 where room_level is null and (care_kind = 'bedridden' or mobility is not null);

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
    'hospice_waiver', hs.hospice_waiver,
    'rooms', coalesce((select jsonb_agg(jsonb_build_object(
        'id', r.id, 'room_number', r.room_number, 'room_type', r.room_type, 'capacity', r.capacity,
        'hospice_bedridden', r.hospice_bedridden, 'care_kind', r.care_kind, 'mobility', r.mobility,
        'room_level', r.room_level) order by r.room_number)
      from public.room r
      where r.facility_id = p_facility_id and r.status is distinct from 'inactive'
        and r.room_type in ('private','shared_male','shared_female')), '[]'::jsonb),
    'fire_extinguisher_expires', (select max(f.expiration_date) from public.facility_fire_extinguisher_service f
                                   where f.facility_id = p_facility_id))
  into v
  from (select 1) x left join public.home_setup hs on hs.facility_id = p_facility_id;
  return v;
end $$;

create or replace function public.home_setup_save_levels(
  p_facility_id uuid, p_bathrooms int, p_living_rooms int, p_staff_rooms int, p_hospice_waiver text,
  p_room_levels jsonb, p_other_notes text
) returns jsonb
language plpgsql security definer
set search_path = public, pg_temp
as $$
begin
  if auth.uid() is null or not public.maintenance_review_scope_ok(p_facility_id) then
    raise exception 'Not allowed for this home' using errcode = '42501';
  end if;
  if coalesce(p_hospice_waiver, '') not in ('', 'yes', 'no') then
    return jsonb_build_object('ok', false, 'error', 'Pick Yes or No for the hospice waiver.');
  end if;
  insert into public.home_setup (facility_id, bathrooms, living_rooms, staff_rooms, other_notes, hospice_waiver, updated_by, updated_at)
  values (p_facility_id, p_bathrooms, p_living_rooms, p_staff_rooms, nullif(btrim(p_other_notes), ''),
          nullif(p_hospice_waiver, ''), public.effective_actor_uuid(auth.uid()), now())
  on conflict (facility_id) do update set bathrooms = excluded.bathrooms, living_rooms = excluded.living_rooms,
    staff_rooms = excluded.staff_rooms, other_notes = excluded.other_notes, hospice_waiver = excluded.hospice_waiver,
    updated_by = excluded.updated_by, updated_at = now();
  update public.room r set
    room_level = case coalesce(p_room_levels ->> r.id::text, '')
      when 'bedridden' then 'bedridden' when 'ambulatory' then 'ambulatory' when 'non_ambulatory' then 'non_ambulatory' else null end
  where r.facility_id = p_facility_id and r.room_type in ('private','shared_male','shared_female');
  return jsonb_build_object('ok', true);
end $$;

revoke all on function public.home_setup_read(uuid) from public, anon;
revoke all on function public.home_setup_save_levels(uuid, int, int, int, text, jsonb, text) from public, anon;
grant execute on function public.home_setup_read(uuid) to authenticated, service_role;
grant execute on function public.home_setup_save_levels(uuid, int, int, int, text, jsonb, text) to authenticated, service_role;
