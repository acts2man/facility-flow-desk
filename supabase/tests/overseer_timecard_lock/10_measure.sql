-- One measurement of public.timecard AS ONE LOGIN (or API role), stored in public.proof_snap. Run by the verify script once per seat per pass.
--   psql -v pass=1 -v seat=app_manager -v uid=<uuid or empty> -v role=authenticated -f 10_measure.sql
-- Everything between SET LOCAL ROLE and COMMIT runs with that role's real privileges and row security. Each write is tried inside a
-- sub-transaction that is always rolled back, so one measurement never changes what the next one sees.
\set ON_ERROR_STOP 1
begin;
select set_config('test.pass', :'pass', true), set_config('test.seat', :'seat', true), set_config('test.uid', :'uid', true),
       set_config('test.tcid', (select id::text from public.timecard order by id limit 1), true) \g /dev/null
set local role :"role";
do $m$
declare
  p int := current_setting('test.pass')::int; s text := current_setting('test.seat'); tc uuid := current_setting('test.tcid')::uuid;
  n bigint; h text; v_ins text; v_upd text; v_del text; v_lock text;
begin
  begin
    select count(*), md5(coalesce(string_agg(t::text, '|' order by t.id::text), '')) into n, h from public.timecard t;
    insert into public.proof_snap values (p, s, 'rows', n::text), (p, s, 'values', h);
  exception when others then
    insert into public.proof_snap values (p, s, 'rows', 'ERR ' || sqlstate), (p, s, 'values', 'ERR ' || sqlstate);
  end;
  begin
    insert into public.proof_snap
    select p, s, 'cols', md5(coalesce(string_agg(a.attname, ',' order by a.attnum), ''))
      from pg_attribute a where a.attrelid = 'public.timecard'::regclass and a.attnum > 0 and not a.attisdropped
       and has_column_privilege('public.timecard', a.attname, 'select');
  exception when others then insert into public.proof_snap values (p, s, 'cols', 'ERR ' || sqlstate); end;
  -- a function that runs AS THE CALLER and reads timecard (stand-in for the ten payout / scheduling functions on live)
  begin
    select count(*), md5(coalesce(string_agg(f::text, '|' order by f::text), '')) into n, h from public.proof_period_hours(date '2026-12-01', date '2026-12-31') f;
    insert into public.proof_snap values (p, s, 'fn_rows', n::text), (p, s, 'fn_values', h);
  exception when others then
    insert into public.proof_snap values (p, s, 'fn_rows', 'ERR ' || sqlstate), (p, s, 'fn_values', 'ERR ' || sqlstate);
  end;
  begin v_lock := public.overseer_lock_applies()::text; exception when others then v_lock := 'ERR ' || sqlstate; end;
  insert into public.proof_snap values (p, s, 'lock', v_lock);
  -- writes, each undone by a deliberate error (SQLSTATE P0990) so its effect is visible only through the variable
  begin
    insert into public.timecard (staff_id, facility_id, work_date, hours, status, entry_source)
    values ('20000000-0000-0000-0000-000000000001', 'f0000000-0000-0000-0000-00000000000a', date '2099-01-06', 1, 'pending', 'admin_manual');
    get diagnostics n = row_count; v_ins := 'inserted ' || n;
    raise exception 'undo' using errcode = 'P0990';
  exception when sqlstate 'P0990' then null; when others then v_ins := 'refused ' || sqlstate; end;
  begin
    update public.timecard set hours = hours where id = tc;
    get diagnostics n = row_count; v_upd := 'updated ' || n;
    raise exception 'undo' using errcode = 'P0990';
  exception when sqlstate 'P0990' then null; when others then v_upd := 'refused ' || sqlstate; end;
  begin
    delete from public.timecard where id = tc;
    get diagnostics n = row_count; v_del := 'deleted ' || n;
    raise exception 'undo' using errcode = 'P0990';
  exception when sqlstate 'P0990' then null; when others then v_del := 'refused ' || sqlstate; end;
  insert into public.proof_snap values (p, s, 'insert', v_ins), (p, s, 'update', v_upd), (p, s, 'delete', v_del);
end
$m$;
commit;
