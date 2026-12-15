-- Rolled-back proof for 20261215231500. assemble.sh puts the migration text first.
-- Always ends in RAISE EXCEPTION, so nothing persists.
do $proof$
declare
  v_sa uuid; v_date date; v_n int; v_res timestamptz; v_desc text; v_free uuid; v_sched text;
  v_tc_before text; v_tc_after text; v_fail int := 0; v_log text := '';
begin
  -- a shift with a filed (paid) time report on the same date
  select tc.schedule_assignment_id, sa.service_date into v_sa, v_date
    from timecard tc join schedule_assignment sa on sa.id = tc.schedule_assignment_id
   where tc.work_date = sa.service_date and tc.status = 'paid'
   order by sa.service_date desc limit 1;
  select md5(string_agg(t::text, '|' order by t.id)) into v_tc_before from timecard t;

  -- 1. move the shift far ahead (a free slot) -> one critical alert
  update schedule_assignment set service_date = v_date + 400 where id = v_sa;
  select count(*), max(description) into v_n, v_desc from system_alert
   where context_key = 'timecard_shift_date_moved:' || v_sa and resolved_at is null;
  if v_n = 1 and v_desc like '%ALREADY BEEN PAID%' then v_log := v_log || E'PASS 1 alert raised on date move\n';
  else v_fail := v_fail + 1; v_log := v_log || E'FAIL 1 n=' || v_n || E'\n'; end if;

  -- 2. move again -> still one alert (upsert)
  update schedule_assignment set service_date = v_date + 401 where id = v_sa;
  select count(*) into v_n from system_alert where context_key = 'timecard_shift_date_moved:' || v_sa;
  if v_n = 1 then v_log := v_log || E'PASS 2 no duplicate alert\n';
  else v_fail := v_fail + 1; v_log := v_log || E'FAIL 2 n=' || v_n || E'\n'; end if;

  -- 3. move back -> alert closes itself
  update schedule_assignment set service_date = v_date where id = v_sa;
  select resolved_at into v_res from system_alert where context_key = 'timecard_shift_date_moved:' || v_sa;
  if v_res is not null then v_log := v_log || E'PASS 3 alert resolved when moved back\n';
  else v_fail := v_fail + 1; v_log := v_log || E'FAIL 3\n'; end if;

  -- 4. a shift with no time report -> no alert
  select sa.id into v_free from schedule_assignment sa
   where sa.service_date > (now() at time zone 'America/Los_Angeles')::date + 3 and sa.staff_id is not null
     and not exists (select 1 from timecard t where t.schedule_assignment_id = sa.id)
   limit 1;
  update schedule_assignment set service_date = service_date + 400 where id = v_free;
  select count(*) into v_n from system_alert where context_key = 'timecard_shift_date_moved:' || v_free;
  if v_n = 0 then v_log := v_log || E'PASS 4 no alert without a time report\n';
  else v_fail := v_fail + 1; v_log := v_log || E'FAIL 4\n'; end if;

  -- 5. no timecard row changed
  select md5(string_agg(t::text, '|' order by t.id)) into v_tc_after from timecard t;
  if v_tc_before = v_tc_after then v_log := v_log || E'PASS 5 timecards unchanged\n';
  else v_fail := v_fail + 1; v_log := v_log || E'FAIL 5 timecards changed\n'; end if;

  -- 6. trigger now listens to service_date
  if pg_get_triggerdef((select oid from pg_trigger where tgname = 'trg_timesheet_link_on_schedule_change'))
     like '%service_date%' then v_log := v_log || E'PASS 6 trigger columns\n';
  else v_fail := v_fail + 1; v_log := v_log || E'FAIL 6\n'; end if;

  -- 7. mismatch check runs (dry) and is hourly
  perform count(*) from public.check_mismatched_timesheet_links(true);
  select schedule into v_sched from cron.job where jobname = 'check-mismatched-timesheet-links';
  if v_sched = '32 * * * *' then v_log := v_log || E'PASS 7 hourly schedule\n';
  else v_fail := v_fail + 1; v_log := v_log || E'FAIL 7 ' || coalesce(v_sched,'null') || E'\n'; end if;

  raise exception 'PROOF (rolled back) failures=%\n%', v_fail, v_log;
end $proof$;
