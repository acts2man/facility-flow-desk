-- Live proof for 20261215193500_mc_lt_followup_tasks.sql. Run as ONE batch:
--   begin; <migration text>; <this file>
-- It always ends in RAISE EXCEPTION, so nothing persists.
do $$
declare
  v_res   jsonb;
  v_n     integer;
  v_fail  integer := 0;
  v_log   text := '';
  v_track uuid;
  v_lead  uuid;
begin
  -- A. dry run writes nothing
  select count(*) into v_n from public.task where task_type = 'mc_lt_followup';
  v_res := public.mc_lt_followup_sync(true);
  v_log := v_log || 'A dry: ' || v_res::text || E'\n';
  if (select count(*) from public.task where task_type = 'mc_lt_followup') <> v_n then
    v_fail := v_fail + 1; v_log := v_log || 'FAIL A: dry run wrote tasks' || E'\n'; end if;

  -- B. real run creates what the dry run said, a second run creates nothing
  v_res := public.mc_lt_followup_sync(false);
  v_log := v_log || 'B real: ' || v_res::text || E'\n';
  select count(*) into v_n from public.task where task_type = 'mc_lt_followup';
  if v_n = 0 then v_fail := v_fail + 1; v_log := v_log || 'FAIL B: no tasks created' || E'\n'; end if;
  if exists (select 1 from public.task where task_type = 'mc_lt_followup' and (reviewer_id is distinct from assigned_to or assigned_to is null)) then
    v_fail := v_fail + 1; v_log := v_log || 'FAIL B: reviewer must equal assignee' || E'\n'; end if;
  v_res := public.mc_lt_followup_sync(false);
  if (v_res->>'tasks_created')::int <> 0 or (v_res->>'alerts_raised')::int <> 0 then
    v_fail := v_fail + 1; v_log := v_log || 'FAIL B2: second run not idempotent ' || v_res::text || E'\n'; end if;
  v_log := v_log || 'B tasks=' || v_n || ' alerts=' ||
    (select count(*) from public.system_alert where alert_type = 'mc_lt_followup_overdue' and resolved_at is null) || E'\n';
  if exists (select 1 from public.system_alert where alert_type = 'mc_lt_followup_overdue'
              and (assigned_to_user_id is null or promotable or task_id is not null)) then
    v_fail := v_fail + 1; v_log := v_log || 'FAIL B3: alert shape' || E'\n'; end if;

  -- C. a logged attempt closes that lead's open tasks and resolves its alerts at once (trigger)
  select s.track_id, s.lead_id into v_track, v_lead from public.mc_lt_followup_state() s
   where s.due_date <= (now() at time zone 'America/Los_Angeles')::date limit 1;
  if v_track is not null then
    insert into public.mc_lt_track_event (track_id, event_type, notes) values (v_track, 'followup_attempt', 'proof attempt');
    select count(*) into v_n from public.task t
     where t.task_type = 'mc_lt_followup' and t.status = 'pending' and t.description like '%/leads/' || v_lead || '%';
    if v_n <> 0 then v_fail := v_fail + 1; v_log := v_log || 'FAIL C: ' || v_n || ' tasks still open after attempt' || E'\n'; end if;
    select count(*) into v_n from public.system_alert
     where alert_type = 'mc_lt_followup_overdue' and resolved_at is null and action_url = '/leads/' || v_lead;
    if v_n <> 0 then v_fail := v_fail + 1; v_log := v_log || 'FAIL C2: alerts still open' || E'\n'; end if;
    if exists (select 1 from public.mc_lt_followup_state() s where s.track_id = v_track
                and s.due_date <= (now() at time zone 'America/Los_Angeles')::date) then
      v_fail := v_fail + 1; v_log := v_log || 'FAIL C3: due date did not move' || E'\n'; end if;
    v_log := v_log || 'C closed for lead ' || v_lead || ', next due ' ||
      coalesce((select s.due_date::text from public.mc_lt_followup_state() s where s.track_id = v_track), 'none') || E'\n';
  else
    v_log := v_log || 'C skipped: nothing due' || E'\n';
  end if;

  -- D. no client role may run the functions
  if has_function_privilege('authenticated', 'public.mc_lt_followup_sync(boolean,date)', 'execute')
     or has_function_privilege('anon', 'public.mc_lt_followup_sync(boolean,date)', 'execute')
     or has_function_privilege('authenticated', 'public.mc_lt_followup_state(date)', 'execute') then
    v_fail := v_fail + 1; v_log := v_log || 'FAIL D: client role can execute' || E'\n'; end if;

  -- E. the job exists and is active
  if not exists (select 1 from cron.job where jobname = 'mc-lt-followup-daily' and active) then
    v_fail := v_fail + 1; v_log := v_log || 'FAIL E: cron job missing' || E'\n'; end if;

  raise exception E'PROOF RESULT (rolled back): % failed\n%', v_fail, v_log;
end $$;
