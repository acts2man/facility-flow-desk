-- Behaviour of 20261012133304_lead_tentative_hold.sql: the CHECKs and the
-- validate trigger refuse every bad combination (NULLs included), accept the
-- good ones, the audit trigger logs set / changed / cleared, and NOTHING in
-- assignment, bed, room or resident changes.
\set ON_ERROR_STOP on

create or replace function pg_temp.expect_refused(label text, stmt text) returns void language plpgsql as $$
begin
  begin
    execute stmt;
  exception when check_violation then
    raise notice 'ok: refused — %', label;
    return;
  end;
  raise exception 'FAIL: accepted but should be refused — %', label;
end $$;

create or replace function pg_temp.expect_ok(label text, stmt text) returns void language plpgsql as $$
begin
  execute stmt;
  raise notice 'ok: accepted — %', label;
end $$;

create temp table snap as
select 'assignment' t, count(*) n, md5(coalesce(string_agg(x::text, '|' order by x::text), '')) h from public.assignment x
union all select 'bed', count(*), md5(coalesce(string_agg(x::text, '|' order by x::text), '')) from public.bed x
union all select 'room', count(*), md5(coalesce(string_agg(x::text, '|' order by x::text), '')) from public.room x
union all select 'resident', count(*), md5(coalesce(string_agg(x::text, '|' order by x::text), '')) from public.resident x;

-- Act as a signed-in user so the audit row has an actor.
select set_config('request.jwt.claim.sub', '00000000-0000-0000-0000-0000000004a1', false);

-- 0. Existing rows: new columns null.
do $$ begin
  if exists (select 1 from public.lead where target_room_id is not null or target_bed_id is not null or expected_move_in_date is not null)
  then raise exception 'FAIL: existing row got a hold'; end if;
  raise notice 'ok: existing rows untouched, new columns null';
end $$;

-- 1. Good holds.
select pg_temp.expect_ok('bed hold on a vacant bed', $q$
  update public.lead set target_room_id = '00000000-0000-0000-0000-000000000101',
    target_bed_id = '00000000-0000-0000-0000-0000000001a1', expected_move_in_date = '2026-11-03'
  where id = '00000000-0000-0000-0000-0000000005e1' $q$);
select pg_temp.expect_ok('second lead on the SAME bed (allowed, not blocked)', $q$
  update public.lead set target_room_id = '00000000-0000-0000-0000-000000000101',
    target_bed_id = '00000000-0000-0000-0000-0000000001a1', expected_move_in_date = '2026-11-10'
  where id = '00000000-0000-0000-0000-0000000005e2' $q$);
select pg_temp.expect_ok('change to the OCCUPIED bed', $q$
  update public.lead set target_bed_id = '00000000-0000-0000-0000-0000000001a2'
  where id = '00000000-0000-0000-0000-0000000005e2' $q$);
select pg_temp.expect_ok('room-only hold (no bed)', $q$
  insert into public.lead (first_name, last_name, target_facility_id, target_room_id, expected_move_in_date)
  values ('Room', 'Only', '00000000-0000-0000-0000-0000000000f1', '00000000-0000-0000-0000-000000000102', '2026-12-01') $q$);
select pg_temp.expect_ok('hold without a date', $q$
  insert into public.lead (first_name, last_name, target_facility_id, target_room_id)
  values ('No', 'Date', '00000000-0000-0000-0000-0000000000f1', '00000000-0000-0000-0000-000000000102') $q$);

-- 2. Bad holds (each NULL path explicitly).
select pg_temp.expect_refused('bed with NULL room', $q$
  insert into public.lead (first_name, last_name, target_facility_id, target_bed_id)
  values ('A','B','00000000-0000-0000-0000-0000000000f1','00000000-0000-0000-0000-0000000001a1') $q$);
select pg_temp.expect_refused('room with NULL target home', $q$
  insert into public.lead (first_name, last_name, target_room_id)
  values ('A','B','00000000-0000-0000-0000-000000000101') $q$);
select pg_temp.expect_refused('bed + room with NULL target home', $q$
  insert into public.lead (first_name, last_name, target_room_id, target_bed_id)
  values ('A','B','00000000-0000-0000-0000-000000000101','00000000-0000-0000-0000-0000000001a1') $q$);
select pg_temp.expect_refused('room in a different home', $q$
  insert into public.lead (first_name, last_name, target_facility_id, target_room_id)
  values ('A','B','00000000-0000-0000-0000-0000000000f1','00000000-0000-0000-0000-000000000103') $q$);
select pg_temp.expect_refused('bed not in that room', $q$
  insert into public.lead (first_name, last_name, target_facility_id, target_room_id, target_bed_id)
  values ('A','B','00000000-0000-0000-0000-0000000000f1','00000000-0000-0000-0000-000000000101','00000000-0000-0000-0000-0000000001b1') $q$);
select pg_temp.expect_refused('changing the target home away from the held room', $q$
  update public.lead set target_facility_id = '00000000-0000-0000-0000-0000000000f2'
  where id = '00000000-0000-0000-0000-0000000005e1' $q$);
select pg_temp.expect_refused('clearing the target home while a room is held', $q$
  update public.lead set target_facility_id = null
  where id = '00000000-0000-0000-0000-0000000005e1' $q$);
select pg_temp.expect_refused('clearing the room while a bed is held', $q$
  update public.lead set target_room_id = null
  where id = '00000000-0000-0000-0000-0000000005e1' $q$);

-- 3. Clear a hold.
select pg_temp.expect_ok('clear the hold', $q$
  update public.lead set target_room_id = null, target_bed_id = null, expected_move_in_date = null
  where id = '00000000-0000-0000-0000-0000000005e2' $q$);
select pg_temp.expect_ok('unrelated lead edit (no audit row expected)', $q$
  update public.lead set first_name = 'Janet' where id = '00000000-0000-0000-0000-0000000005e1' $q$);
select pg_temp.expect_ok('re-save the same hold values (no audit row expected)', $q$
  update public.lead set target_room_id = target_room_id, target_bed_id = target_bed_id
  where id = '00000000-0000-0000-0000-0000000005e1' $q$);

-- 4. Audit rows: set (Jane), set + changed + cleared (Sam), set (Room Only, No Date) = 6.
do $$
declare v_n int; v_kinds text;
begin
  select count(*), string_agg(substring(notes from '^Tentative hold (\w+)'), ',' order by occurred_at, notes)
    into v_n, v_kinds from public.audit_log;
  if v_n <> 6 then raise exception 'FAIL: expected 6 audit rows, got % (%)', v_n, v_kinds; end if;
  if (select count(*) from public.audit_log where notes like 'Tentative hold set%') <> 4
     or (select count(*) from public.audit_log where notes like 'Tentative hold changed%') <> 1
     or (select count(*) from public.audit_log where notes like 'Tentative hold cleared%') <> 1
  then raise exception 'FAIL: wrong set/changed/cleared mix: %', v_kinds; end if;
  if exists (select 1 from public.audit_log where actor_id is distinct from '00000000-0000-0000-0000-0000000004a1'
             or actor_name <> 'Pat Placer' or entity_type <> 'lead' or source <> 'user') then
    raise exception 'FAIL: audit actor/entity wrong';
  end if;
  if not exists (select 1 from public.audit_log where notes = 'Tentative hold set for lead Jane Doe: Oak Rm 1 Bed A, expected Nov 3, 2026')
  then raise exception 'FAIL: set note text: %', (select string_agg(notes, ' / ') from public.audit_log); end if;
  if not exists (select 1 from public.audit_log where notes like 'Tentative hold changed%'
     and field_changes ? 'target_bed_id' and not field_changes ? 'target_room_id') then
    raise exception 'FAIL: changed row should carry only the changed column';
  end if;
  raise notice 'ok: audit rows = 6 (4 set, 1 changed, 1 cleared), actor Pat Placer';
end $$;

-- 5. Nothing else moved.
do $$
declare d text;
begin
  select string_agg(s.t, ',') into d from snap s join (
    select 'assignment' t, count(*) n, md5(coalesce(string_agg(x::text, '|' order by x::text), '')) h from public.assignment x
    union all select 'bed', count(*), md5(coalesce(string_agg(x::text, '|' order by x::text), '')) from public.bed x
    union all select 'room', count(*), md5(coalesce(string_agg(x::text, '|' order by x::text), '')) from public.room x
    union all select 'resident', count(*), md5(coalesce(string_agg(x::text, '|' order by x::text), '')) from public.resident x
  ) a on a.t = s.t where a.n <> s.n or a.h <> s.h;
  if d is not null then raise exception 'FAIL: changed: %', d; end if;
  raise notice 'ok: assignment, bed, room, resident identical (count + md5)';
end $$;

-- 6. Deleting the held bed nulls only the lead's bed (room hold remains).
select pg_temp.expect_ok('delete a held bed', $q$
  delete from public.bed where id = '00000000-0000-0000-0000-0000000001a1' $q$);
do $$ begin
  if not exists (select 1 from public.lead where id = '00000000-0000-0000-0000-0000000005e1'
                 and target_bed_id is null and target_room_id = '00000000-0000-0000-0000-000000000101')
  then raise exception 'FAIL: bed delete did not leave a room-only hold'; end if;
  raise notice 'ok: deleting the bed leaves a room-only hold';
end $$;

select 'lead_tentative_hold: all passed' as passed;
