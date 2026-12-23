-- Home setup: how many bathrooms / living rooms / staff rooms a home has, and which bedrooms are hospice or bedridden rooms.
-- Read and written only through the two functions below (table has RLS on and no client grant).
-- Who: anyone maintenance_review_scope_ok(home) allows (leadership and Maintenance members for every home, an overseer for her own homes).

alter table public.room add column if not exists hospice_bedridden boolean not null default false;

create table if not exists public.home_setup (
  facility_id uuid primary key references public.facility(id) on delete cascade,
  bathrooms smallint check (bathrooms between 0 and 20),
  living_rooms smallint check (living_rooms between 0 and 5),
  staff_rooms smallint check (staff_rooms between 0 and 5),
  updated_by uuid,
  updated_at timestamptz not null default now()
);
alter table public.home_setup enable row level security;
revoke all on public.home_setup from anon, authenticated, public;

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
    'bathrooms', hs.bathrooms, 'living_rooms', hs.living_rooms, 'staff_rooms', hs.staff_rooms,
    'rooms', coalesce((select jsonb_agg(jsonb_build_object(
        'id', r.id, 'room_number', r.room_number, 'room_type', r.room_type, 'capacity', r.capacity,
        'hospice_bedridden', r.hospice_bedridden) order by r.room_number)
      from public.room r
      where r.facility_id = p_facility_id and r.status is distinct from 'inactive'
        and r.room_type in ('private','shared_male','shared_female')), '[]'::jsonb))
  into v
  from (select 1) x left join public.home_setup hs on hs.facility_id = p_facility_id;
  return v;
end $$;

create or replace function public.home_setup_save(
  p_facility_id uuid, p_bathrooms int, p_living_rooms int, p_staff_rooms int, p_hospice_room_ids uuid[]
) returns jsonb
language plpgsql security definer
set search_path = public, pg_temp
as $$
begin
  if auth.uid() is null or not public.maintenance_review_scope_ok(p_facility_id) then
    raise exception 'Not allowed for this home' using errcode = '42501';
  end if;
  insert into public.home_setup (facility_id, bathrooms, living_rooms, staff_rooms, updated_by, updated_at)
  values (p_facility_id, p_bathrooms, p_living_rooms, p_staff_rooms, public.effective_actor_uuid(auth.uid()), now())
  on conflict (facility_id) do update set bathrooms = excluded.bathrooms, living_rooms = excluded.living_rooms,
    staff_rooms = excluded.staff_rooms, updated_by = excluded.updated_by, updated_at = now();
  update public.room r set hospice_bedridden = (r.id = any(coalesce(p_hospice_room_ids, '{}')))
  where r.facility_id = p_facility_id and r.room_type in ('private','shared_male','shared_female')
    and r.hospice_bedridden is distinct from (r.id = any(coalesce(p_hospice_room_ids, '{}')));
  return jsonb_build_object('ok', true);
end $$;

revoke all on function public.home_setup_read(uuid) from public, anon;
revoke all on function public.home_setup_save(uuid, int, int, int, uuid[]) from public, anon;
grant execute on function public.home_setup_read(uuid) to authenticated, service_role;
grant execute on function public.home_setup_save(uuid, int, int, int, uuid[]) to authenticated, service_role;
