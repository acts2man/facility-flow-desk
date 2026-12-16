-- Rolled-back proof for 20261216080000_mc_lt_navigator_rules.sql. Run the migration text first in the same call
-- (on live, without its "drop trigger if exists" line: the trigger does not exist there yet), then this block.
-- It always ends in RAISE EXCEPTION, so nothing is kept.
do $proof$
declare
  v_exec uuid := '7c46209b-2489-4f63-a2eb-8dacb8e0f1a0';
  v_lead uuid := '157b1955-0485-4c00-897a-138f4780416f';
  v_other uuid := (select id from public.user_profile where is_active and id <> '7c46209b-2489-4f63-a2eb-8dacb8e0f1a0' order by id limit 1);
  v_track uuid; v_due date; v_key uuid; v_task uuid; v_n int; v_fail int := 0; v_out text := ''; r jsonb;
begin
  select id into v_track from public.mc_lt_track where lead_id = v_lead;
  if v_track is null then
    insert into public.mc_lt_track (lead_id, stage) values (v_lead, 'wrap_packet') returning id into v_track;
  end if;
  update public.mc_lt_track set stage = 'wrap_packet',
         referral_sent_at = now() - interval '30 days', referral_sent_by = v_exec,
         referral_accepted_at = now() - interval '20 days', referral_accepted_by = v_exec,
         wrap_submitted_at = now() - interval '1 day', wrap_submitted_by = v_exec,
         navigator_known_at = null, navigator_name = null, wrap_approved_at = null, wrap_approved_by = null
   where id = v_track;

  -- 1. approval refused without a Navigator
  perform set_config('request.jwt.claims', json_build_object('sub', v_exec, 'role', 'authenticated', 'aal', 'aal2')::text, true);
  set local role authenticated;
  begin
    r := public.mc_lt_record_decision(v_lead, 'wrap_approved', true);
    v_fail := v_fail + 1; v_out := v_out || 'FAIL approval allowed without navigator; ';
  exception when sqlstate '22023' then
    if sqlerrm like '%Navigator%' then v_out := v_out || 'PASS approval needs navigator; ';
    else v_fail := v_fail + 1; v_out := v_out || 'FAIL wrong error ' || sqlerrm || '; '; end if;
  end;
  reset role;

  -- 2. find_navigator due = wrap submitted + 10 work days
  select s.due_date, s.followup_key into v_due, v_key from public.mc_lt_followup_state(null) s where s.track_id = v_track and s.kind = 'find_navigator';
  if v_due = public.add_work_days(((now() - interval '1 day') at time zone 'America/Los_Angeles')::date, 10)
  then v_out := v_out || 'PASS find_navigator +10 work days (' || v_due || '); ';
  else v_fail := v_fail + 1; v_out := v_out || 'FAIL due ' || coalesce(v_due::text, 'null') || '; '; end if;

  -- 3. with a Navigator: dry-run approval passes
  update public.mc_lt_track set navigator_known_at = now() - interval '10 days', navigator_name = 'ZZ Test Navigator' where id = v_track;
  set local role authenticated;
  r := public.mc_lt_record_decision(v_lead, 'wrap_approved', true);
  reset role;
  if (r->>'ok')::boolean then v_out := v_out || 'PASS approval with navigator; ';
  else v_fail := v_fail + 1; v_out := v_out || 'FAIL approval with navigator; '; end if;

  -- 4. Mark done on an agent task (still current) logs one attempt; on the RSC chase copy it logs nothing
  select s.followup_key into v_key from public.mc_lt_followup_state(null) s where s.track_id = v_track;
  insert into public.task (title, due_date, priority, source, task_type, assigned_to, reviewer_id, status,
                           source_entity_type, source_entity_id, department, last_activity_at, acceptance_criteria)
  values ('ZZ chase', current_date, 'normal', 'auto', 'mc_lt_followup', v_other, v_other, 'pending', 'mc_lt_followup', v_key,
          'resident_services', now(), 'Ask MasterCare.') returning id into v_task;
  update public.task set status = 'approved', closed_at = now() where id = v_task;
  select count(*) into v_n from public.mc_lt_track_event where track_id = v_track and event_type = 'followup_attempt' and metadata->>'via' = 'task_done';
  if v_n = 0 then v_out := v_out || 'PASS chase copy logs nothing; '; else v_fail := v_fail + 1; v_out := v_out || 'FAIL chase logged; '; end if;
  insert into public.task (title, due_date, priority, source, task_type, assigned_to, reviewer_id, status,
                           source_entity_type, source_entity_id, last_activity_at, acceptance_criteria)
  values ('ZZ agent', current_date, 'normal', 'auto', 'mc_lt_followup', v_exec, v_exec, 'pending', 'mc_lt_followup', v_key, now(), 'Ask MasterCare.')
  returning id into v_task;
  update public.task set status = 'approved', closed_at = now(), review_note = 'Called MasterCare' where id = v_task;
  select count(*) into v_n from public.mc_lt_track_event where track_id = v_track and event_type = 'followup_attempt'
     and metadata->>'via' = 'task_done' and notes like '%Called MasterCare%';
  if v_n = 1 then v_out := v_out || 'PASS agent Mark done logs an attempt; '; else v_fail := v_fail + 1; v_out := v_out || 'FAIL agent logged ' || v_n || '; '; end if;
  -- the next check-in is now scheduled from today (a new key)
  if exists (select 1 from public.mc_lt_followup_state(null) s where s.track_id = v_track and s.followup_key <> v_key)
  then v_out := v_out || 'PASS next follow-up rescheduled; '; else v_fail := v_fail + 1; v_out := v_out || 'FAIL not rescheduled; '; end if;

  raise exception 'ROLLED BACK: % failed. %', v_fail, v_out;
end $proof$;
