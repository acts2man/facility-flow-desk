-- Minimal stand-in for the live objects 20261017040744_placement_type_follows_destination_home
-- touches or depends on. Column shapes copied from the live database
-- (ntkmjjfjlipdqxkykrtw) on 2026-10-17: facility, room, bed, resident,
-- assignment, move_history (only the columns these functions read or write).
--
-- transfer_resident() and sync_resident_from_assignment() below are the LIVE
-- definitions as read on 2026-10-17 (pg_get_functiondef), so the "before" proof
-- runs the real move path. generate_transfer_final_invoice is a stub: the real
-- one writes an invoice, and transfer_resident already wraps it so a failure
-- there can never roll the move back.
create extension if not exists pgcrypto;

create table public.facility (
  id uuid primary key default gen_random_uuid(),
  name text, llc_id text, home_number text, facility_type text, status text default 'active');

create table public.room (
  id uuid primary key default gen_random_uuid(),
  facility_id uuid references public.facility(id));

create table public.bed (
  id uuid primary key default gen_random_uuid(),
  room_id uuid references public.room(id),
  status text default 'vacant',
  updated_at timestamptz default now());

create table public.resident (
  id uuid primary key default gen_random_uuid(),
  first_name text, last_name text, status text default 'active',
  placement_type text,
  assigned_facility_id uuid, assigned_room_id uuid, assigned_bed_id uuid,
  llc_id text,
  updated_at timestamptz default now());

create table public.assignment (
  id uuid primary key default gen_random_uuid(),
  resident_id uuid references public.resident(id),
  bed_id uuid references public.bed(id),
  start_date date, end_date date,
  status text,
  created_at timestamptz default now(),
  updated_at timestamptz default now());

create table public.move_history (
  id uuid primary key default gen_random_uuid(),
  resident_id uuid, from_facility_id uuid, to_facility_id uuid,
  move_in_date date, transfer_type text,
  created_at timestamptz default now());

create function public.generate_transfer_final_invoice(p_resident_id uuid, p_old_facility_id uuid, p_transfer_date date)
returns jsonb language sql as $$ select jsonb_build_object('success', true, 'stub', true) $$;

-- ── LIVE sync_resident_from_assignment (before this migration) ──────────────
CREATE OR REPLACE FUNCTION public.sync_resident_from_assignment(p_resident_id text, p_bed_id text)
 RETURNS jsonb
 LANGUAGE plpgsql
AS $function$
declare
  v_facility_id uuid;
  v_room_id     uuid;
  v_llc_id      text;
begin
  if coalesce(p_resident_id,'') = '' or coalesce(p_bed_id,'') = '' then
    raise exception 'sync_resident_from_assignment requires resident_id and bed_id';
  end if;

  select f.id, r.id, f.llc_id
    into v_facility_id, v_room_id, v_llc_id
  from public.bed b
  join public.room r     on r.id = b.room_id
  join public.facility f on f.id = r.facility_id
  where b.id = p_bed_id::uuid;

  if v_facility_id is null then
    raise exception 'sync_resident_from_assignment: no facility resolved for bed %', p_bed_id;
  end if;

  update public.resident
     set assigned_facility_id = v_facility_id,
         assigned_room_id     = v_room_id,
         assigned_bed_id      = p_bed_id::uuid,
         llc_id               = v_llc_id,
         updated_at           = now()
   where id = p_resident_id::uuid;

  if not found then
    raise exception 'sync_resident_from_assignment: resident % not found', p_resident_id;
  end if;

  return jsonb_build_object(
    'status','synced',
    'resident_id', p_resident_id,
    'assigned_facility_id', v_facility_id,
    'assigned_room_id', v_room_id,
    'assigned_bed_id', p_bed_id,
    'llc_id', v_llc_id
  );
end;
$function$;

-- ── LIVE transfer_resident (unchanged by the migration) ─────────────────────
CREATE OR REPLACE FUNCTION public.transfer_resident(p_resident_id uuid, p_new_bed_id uuid, p_transfer_date date)
 RETURNS jsonb
 LANGUAGE plpgsql
AS $function$
declare
  v_last_day          date := p_transfer_date - 1;
  v_old_assignment    assignment%rowtype;
  v_old_bed_id        uuid;
  v_old_facility_id   uuid;
  v_old_fac_name      text;
  v_new_facility_id   uuid;
  v_new_fac_name      text;
  v_new_assignment_id uuid;
  v_is_same_facility  boolean;
  v_transfer_type     text;
  v_invoice_result    jsonb := null;
  v_history_status    text := 'written';
  v_active_count      int;
begin
  if p_resident_id is null or p_new_bed_id is null or p_transfer_date is null then
    raise exception 'transfer_resident: resident_id, new_bed_id and transfer_date are all required';
  end if;

  if not exists (select 1 from resident where id = p_resident_id) then
    raise exception 'transfer_resident: resident % not found', p_resident_id;
  end if;

  select count(*) into v_active_count
  from assignment where resident_id = p_resident_id and status = 'active';
  if v_active_count = 0 then
    raise exception 'transfer_resident: resident % has no active assignment to move from', p_resident_id;
  elsif v_active_count > 1 then
    raise exception 'transfer_resident: resident % has % active assignments (data error — expected 1)', p_resident_id, v_active_count;
  end if;

  select * into v_old_assignment
  from assignment where resident_id = p_resident_id and status = 'active'
  order by start_date desc limit 1;
  v_old_bed_id := v_old_assignment.bed_id;

  if p_transfer_date <= v_old_assignment.start_date then
    raise exception 'transfer_resident: transfer_date % must be after current placement start %',
      p_transfer_date, v_old_assignment.start_date;
  end if;

  if p_new_bed_id = v_old_bed_id then
    raise exception 'transfer_resident: destination bed is the same as the current bed';
  end if;

  select f.id, f.name into v_new_facility_id, v_new_fac_name
  from bed b join room rm on rm.id = b.room_id join facility f on f.id = rm.facility_id
  where b.id = p_new_bed_id;
  if v_new_facility_id is null then
    raise exception 'transfer_resident: destination bed % not found', p_new_bed_id;
  end if;

  if exists (select 1 from assignment where bed_id = p_new_bed_id and status = 'active') then
    raise exception 'transfer_resident: destination bed % is already occupied', p_new_bed_id;
  end if;

  select f.id, f.name into v_old_facility_id, v_old_fac_name
  from bed b join room rm on rm.id = b.room_id join facility f on f.id = rm.facility_id
  where b.id = v_old_bed_id;

  v_is_same_facility := (v_old_facility_id = v_new_facility_id);
  v_transfer_type    := case when v_is_same_facility then 'room_change' else 'cross_facility' end;

  update assignment set end_date = v_last_day, status = 'completed', updated_at = now()
   where id = v_old_assignment.id;
  update bed set status = 'vacant', updated_at = now() where id = v_old_bed_id;

  insert into assignment (resident_id, bed_id, start_date, status)
  values (p_resident_id, p_new_bed_id, p_transfer_date, 'active')
  returning id into v_new_assignment_id;
  update bed set status = 'occupied', updated_at = now() where id = p_new_bed_id;

  if not v_is_same_facility then
    begin
      v_invoice_result := generate_transfer_final_invoice(p_resident_id, v_old_facility_id, p_transfer_date);
    exception when others then
      v_invoice_result := jsonb_build_object('success', false, 'error', SQLERRM);
    end;
  else
    v_invoice_result := jsonb_build_object('success', true, 'skipped', 'same facility — no final invoice');
  end if;

  perform sync_resident_from_assignment(p_resident_id::text, p_new_bed_id::text);

  begin
    insert into move_history (resident_id, from_facility_id, to_facility_id, move_in_date, transfer_type)
    values (p_resident_id, v_old_facility_id, v_new_facility_id, p_transfer_date, v_transfer_type);
  exception when others then
    v_history_status := 'failed: ' || SQLERRM;
  end;

  return jsonb_build_object(
    'success', true,
    'resident_id', p_resident_id,
    'transfer_type', v_transfer_type,
    'old_facility', v_old_fac_name,
    'new_facility', v_new_fac_name,
    'transfer_date', to_char(p_transfer_date, 'YYYY-MM-DD'),
    'old_last_day',  to_char(v_last_day, 'YYYY-MM-DD'),
    'new_assignment_id', v_new_assignment_id,
    'final_invoice', v_invoice_result,
    'move_history', v_history_status
  );
end;
$function$;

-- ── Scenario rows ───────────────────────────────────────────────────────────
-- Homes: two bed-lease homes, two regular homes.
insert into public.facility (id, name, llc_id, home_number, facility_type) values
  ('f0000000-0000-0000-0000-000000000001', 'Northern Care Facility',             'LLC-0013', null, 'bed_lease'),
  ('f0000000-0000-0000-0000-000000000002', 'Share The Care',                     'LLC-0013', null, 'bed_lease'),
  ('f0000000-0000-0000-0000-000000000010', '#10 Golden Residence Senior Care II','LLC-0005', '10', 'main'),
  ('f0000000-0000-0000-0000-000000000021', '#21 Golden Legacy Elderly Care',     'LLC-0004', '21', 'main');

insert into public.room (id, facility_id)
select ('a0000000-0000-0000-0000-0000000000' || right(f.id::text, 2))::uuid, f.id from public.facility f;

-- Four beds per home: beds b...<home><n>.
insert into public.bed (id, room_id)
select ('b0000000-0000-0000-0000-0000000' || right(f.id::text, 2) || lpad(n::text, 3, '0'))::uuid,
       ('a0000000-0000-0000-0000-0000000000' || right(f.id::text, 2))::uuid
from public.facility f cross join generate_series(1, 4) n;

-- Residents:
--   robert   bed_lease, ALREADY at #10 (the live state: moved 10/14, value never updated)
--   bl_mover bed_lease in Northern Care  -> case 1: moves to a regular home
--   reg_null NULL      in #21            -> case 2: moves into a bed-lease home
--   reg_in   in_house  in #10            -> case 3: regular -> regular, value kept
--   reg_null2 NULL     in #21            -> case 3: regular -> regular, NULL kept
--   bl_bl    bed_lease in Northern Care  -> bed lease -> bed lease, value kept
insert into public.resident (id, first_name, last_name, placement_type) values
  ('0443cb07-fb93-46d9-af28-71d83ab9f9d0', 'Robert', 'Single',  'bed_lease'),
  ('c0000000-0000-0000-0000-000000000001', 'Bea',    'Mover',   'bed_lease'),
  ('c0000000-0000-0000-0000-000000000002', 'Ray',    'Null',    null),
  ('c0000000-0000-0000-0000-000000000003', 'Ina',    'House',   'in_house'),
  ('c0000000-0000-0000-0000-000000000004', 'Nola',   'Null',    null),
  ('c0000000-0000-0000-0000-000000000005', 'Bo',     'Lease',   'bed_lease');

insert into public.assignment (resident_id, bed_id, start_date, status) values
  ('0443cb07-fb93-46d9-af28-71d83ab9f9d0', 'b0000000-0000-0000-0000-000000010001', '2026-10-14', 'active'),
  ('c0000000-0000-0000-0000-000000000001', 'b0000000-0000-0000-0000-000000001001', '2026-03-01', 'active'),
  ('c0000000-0000-0000-0000-000000000002', 'b0000000-0000-0000-0000-000000021001', '2026-03-01', 'active'),
  ('c0000000-0000-0000-0000-000000000003', 'b0000000-0000-0000-0000-000000010002', '2026-03-01', 'active'),
  ('c0000000-0000-0000-0000-000000000004', 'b0000000-0000-0000-0000-000000021002', '2026-03-01', 'active'),
  ('c0000000-0000-0000-0000-000000000005', 'b0000000-0000-0000-0000-000000001002', '2026-03-01', 'active');

update public.bed set status = 'occupied' where id in (select bed_id from public.assignment);

update public.resident r
   set assigned_bed_id = a.bed_id, assigned_room_id = b.room_id, assigned_facility_id = rm.facility_id, llc_id = f.llc_id
  from public.assignment a join public.bed b on b.id = a.bed_id join public.room rm on rm.id = b.room_id join public.facility f on f.id = rm.facility_id
 where a.resident_id = r.id and a.status = 'active';
