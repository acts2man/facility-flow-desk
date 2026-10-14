-- Behaviour of 20261013202556_lead_tentative_status.sql (applied after #911's
-- migration and 02_behaviour.sql): status CHECKs (NULL paths explicit), the
-- label function, and the status landing in the SAME single audit row.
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

create temp table snap2 as
select 'assignment' t, count(*) n, md5(coalesce(string_agg(x::text, '|' order by x::text), '')) h from public.assignment x
union all select 'bed', count(*), md5(coalesce(string_agg(x::text, '|' order by x::text), '')) from public.bed x
union all select 'room', count(*), md5(coalesce(string_agg(x::text, '|' order by x::text), '')) from public.room x
union all select 'resident', count(*), md5(coalesce(string_agg(x::text, '|' order by x::text), '')) from public.resident x;

select set_config('request.jwt.claim.sub', '00000000-0000-0000-0000-0000000004a1', false);
create temp table audit_mark as select count(*) n from public.audit_log;

-- Existing rows got NULL status.
do $$ begin
  if exists (select 1 from public.lead where tentative_status is not null or tentative_status_other is not null)
  then raise exception 'FAIL: existing row got a status'; end if;
  raise notice 'ok: existing rows have NULL status';
end $$;

-- Every allowed value is accepted on a lead with a hold (Jane holds room 1).
do $$
declare v text;
begin
  foreach v in array array['pending_mastercare_approval','pending_discharge','waiting_move_out',
    'waiting_paperwork','move_in_confirmed','pending_loa','pending_transition_plan'] loop
    update public.lead set tentative_status = v where id = '00000000-0000-0000-0000-0000000005e1';
    if public.lead_tentative_status_label(v) is null then raise exception 'FAIL: no label for %', v; end if;
  end loop;
  raise notice 'ok: accepted — all 7 fixed values, each has a label';
end $$;
select pg_temp.expect_ok('other + text', $q$
  update public.lead set tentative_status = 'other', tentative_status_other = 'Waiting on POA'
  where id = '00000000-0000-0000-0000-0000000005e1' $q$);

select pg_temp.expect_refused('unknown value', $q$
  update public.lead set tentative_status = 'maybe', tentative_status_other = null where id = '00000000-0000-0000-0000-0000000005e1' $q$);
select pg_temp.expect_refused('other with NULL text', $q$
  update public.lead set tentative_status = 'other', tentative_status_other = null where id = '00000000-0000-0000-0000-0000000005e1' $q$);
select pg_temp.expect_refused('other with blank text', $q$
  update public.lead set tentative_status = 'other', tentative_status_other = '   ' where id = '00000000-0000-0000-0000-0000000005e1' $q$);
select pg_temp.expect_refused('text with a non-other status', $q$
  update public.lead set tentative_status = 'pending_loa', tentative_status_other = 'x' where id = '00000000-0000-0000-0000-0000000005e1' $q$);
select pg_temp.expect_refused('text with NULL status', $q$
  update public.lead set tentative_status = null, tentative_status_other = 'x' where id = '00000000-0000-0000-0000-0000000005e1' $q$);
select pg_temp.expect_refused('status with NULL room', $q$
  insert into public.lead (first_name, last_name, target_facility_id, tentative_status)
  values ('A','B','00000000-0000-0000-0000-0000000000f1','pending_loa') $q$);
select pg_temp.expect_refused('clearing the room while a status is set', $q$
  update public.lead set target_room_id = null, target_bed_id = null where id = '00000000-0000-0000-0000-0000000005e1' $q$);

-- One combined change (date + status) = ONE audit row carrying both fields.
truncate audit_mark; insert into audit_mark select count(*) from public.audit_log;
select pg_temp.expect_ok('date + status in one save', $q$
  update public.lead set expected_move_in_date = '2026-11-20', tentative_status = 'move_in_confirmed', tentative_status_other = null
  where id = '00000000-0000-0000-0000-0000000005e1' $q$);
do $$
declare r public.audit_log;
begin
  if (select count(*) from public.audit_log) - (select n from audit_mark) <> 1 then
    raise exception 'FAIL: expected exactly 1 audit row for a combined save, got %', (select count(*) from public.audit_log) - (select n from audit_mark);
  end if;
  select * into r from public.audit_log order by occurred_at desc, id desc limit 1;
  if not (r.field_changes ? 'tentative_status' and r.field_changes ? 'tentative_status_other' and r.field_changes ? 'expected_move_in_date') then
    raise exception 'FAIL: combined row missing fields: %', r.field_changes;
  end if;
  if r.notes not like '%status Move-in confirmed' then raise exception 'FAIL: note: %', r.notes; end if;
  raise notice 'ok: one audit row with date + status (%).', r.notes;
end $$;

-- A status-only change still writes one row; an unrelated edit writes none.
truncate audit_mark; insert into audit_mark select count(*) from public.audit_log;
update public.lead set tentative_status = 'pending_loa' where id = '00000000-0000-0000-0000-0000000005e1';
update public.lead set first_name = 'Janet' where id = '00000000-0000-0000-0000-0000000005e1';
do $$ begin
  if (select count(*) from public.audit_log) - (select n from audit_mark) <> 1 then raise exception 'FAIL: status-only / unrelated edit audit count'; end if;
  raise notice 'ok: status-only change = 1 row, unrelated edit = 0 rows';
end $$;

-- Clearing the whole hold (room, bed, date, status together) is allowed and logged as cleared.
select pg_temp.expect_ok('clear the whole hold', $q$
  update public.lead set target_room_id = null, target_bed_id = null, expected_move_in_date = null,
    tentative_status = null, tentative_status_other = null where id = '00000000-0000-0000-0000-0000000005e1' $q$);
do $$ begin
  if (select notes from public.audit_log order by occurred_at desc, id desc limit 1) not like 'Tentative hold cleared%' then
    raise exception 'FAIL: clear not logged'; end if;
  raise notice 'ok: clear logged';
end $$;

do $$
declare d text;
begin
  select string_agg(s.t, ',') into d from snap2 s join (
    select 'assignment' t, count(*) n, md5(coalesce(string_agg(x::text, '|' order by x::text), '')) h from public.assignment x
    union all select 'bed', count(*), md5(coalesce(string_agg(x::text, '|' order by x::text), '')) from public.bed x
    union all select 'room', count(*), md5(coalesce(string_agg(x::text, '|' order by x::text), '')) from public.room x
    union all select 'resident', count(*), md5(coalesce(string_agg(x::text, '|' order by x::text), '')) from public.resident x
  ) a on a.t = s.t where a.n <> s.n or a.h <> s.h;
  if d is not null then raise exception 'FAIL: changed: %', d; end if;
  raise notice 'ok: assignment, bed, room, resident identical (count + md5)';
end $$;

select 'lead_tentative_status: all passed' as passed;
