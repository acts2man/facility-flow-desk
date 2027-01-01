-- Proof for 20270103211700 and 20270103211800 on a throwaway cluster. Ends in RAISE EXCEPTION with the report.
do $$
declare
  ok int := 0; bad int := 0; log text := '';
  PA1 uuid := '00000000-0000-0000-0000-0000000000a1'; PA2 uuid := '00000000-0000-0000-0000-0000000000a2';
  RSC uuid := '00000000-0000-0000-0000-0000000000a4'; ACCT uuid := '00000000-0000-0000-0000-0000000000a5';
  OM uuid := '00000000-0000-0000-0000-0000000000a6'; TL uuid := '00000000-0000-0000-0000-0000000000a7';
  P1 uuid := '00000000-0000-0000-0000-0000000000d1'; P2 uuid := '00000000-0000-0000-0000-0000000000d2';
  E1 uuid := '00000000-0000-0000-0000-0000000000e1'; E2 uuid := '00000000-0000-0000-0000-0000000000e2';
  s text; n int;
  procedure_note text;
begin
  -- 1. Old six-copy plan: only the two Placement agents keep open copies; extras closed with a note, nothing deleted.
  select string_agg(assigned_to::text || ':' || status, ',' order by assigned_to) into s from task where source_entity_id = P1;
  if (select count(*) from task where source_entity_id = P1) = 6
     and (select array_agg(assigned_to order by assigned_to) from task where source_entity_id = P1 and status = 'pending') = array[PA1, PA2]
     and (select count(*) from task where source_entity_id = P1 and status = 'cancelled'
            and review_note like 'Closed: backfill tasks go to Placement only%') = 3
     and exists (select 1 from task where source_entity_id = P1 and assigned_to = TL and status = 'approved' and review_note = 'done earlier') then
    ok := ok + 1; log := log || E'\nPASS old plan: 6 rows kept, open only for the 2 Placement agents, 3 extras cancelled with note, the closed one untouched';
  else bad := bad + 1; log := log || E'\nFAIL old plan: ' || s; end if;

  -- 2. Plan where a Placement agent had no copy: one extra copy is MOVED to them, the rest cancelled.
  select string_agg(assigned_to::text || ':' || status, ',' order by assigned_to) into s from task where source_entity_id = P2;
  if (select array_agg(assigned_to order by assigned_to) from task where source_entity_id = P2 and status = 'pending') = array[PA1, PA2]
     and exists (select 1 from task where source_entity_id = P2 and assigned_to = PA2 and reviewer_id = PA2 and status = 'pending')
     and (select count(*) from task where source_entity_id = P2) = 5 then
    ok := ok + 1; log := log || E'\nPASS plan missing a Placement copy: an extra copy was handed to that agent (reviewer too), no row deleted';
  else bad := bad + 1; log := log || E'\nFAIL move case: ' || s; end if;

  -- 3. A new plan makes tasks for the two active Placement agents only.
  insert into backfill_plan values ('00000000-0000-0000-0000-0000000000d3','00000000-0000-0000-0000-0000000000b1',E1,current_date+5,'planned',null);
  if (select array_agg(assigned_to order by assigned_to) from task where source_entity_id = '00000000-0000-0000-0000-0000000000d3') = array[PA1, PA2] then
    ok := ok + 1; log := log || E'\nPASS new plan: tasks only to the 2 active Placement agents (not the inactive one, not the 4 backups)';
  else bad := bad + 1; log := log || E'\nFAIL new plan recipients'; end if;

  -- 4. No active Placement agent: backups get it, minus an excluded login.
  update user_profile set is_active = false where id in (PA1, PA2);
  update user_profile set exclude_from_task_assignment = true where id = OM;
  insert into backfill_plan values ('00000000-0000-0000-0000-0000000000d4','00000000-0000-0000-0000-0000000000b1',E1,current_date+5,'planned',null);
  if (select array_agg(assigned_to order by assigned_to) from task where source_entity_id = '00000000-0000-0000-0000-0000000000d4') = array[RSC, ACCT, TL] then
    ok := ok + 1; log := log || E'\nPASS no active Placement agent: backup holders get it, excluded login skipped';
  else bad := bad + 1; log := log || E'\nFAIL backup fallback'; end if;
  update user_profile set is_active = true where id in (PA1, PA2);
  update user_profile set exclude_from_task_assignment = false where id = OM;

  -- 5. Discharge: RSC gets one task, no RSC FYI alert; Placement still gets its FYI.
  update resident set status = 'discharged', discharge_date = current_date, discharge_type = 'self_discharge' where id = E2;
  if (select array_agg(assigned_to order by assigned_to) from task where task_type = 'resident_moved_out' and source_entity_id = E2) = array[RSC, TL]
     and exists (select 1 from task where task_type = 'resident_moved_out' and source_entity_id = E2 and assigned_to = RSC
                   and reviewer_id = RSC and status = 'pending' and source = 'auto' and department = 'resident_services'
                   and title = 'Resident moved out: Ben Two (' || to_char(current_date, 'Mon FMDD') || ')'
                   and description like '%Mark this task completed once you have seen it.' and description !~ '\$'
                   and due_date = current_date) then
    ok := ok + 1; log := log || E'\nPASS discharge: "Resident moved out" task to the main-role RSC AND the dual-role holder (Team Lead), nobody else';
  else bad := bad + 1; log := log || E'\nFAIL RSC task: ' || coalesce((select string_agg(assigned_to::text||' '||title, '; ') from task where task_type = 'resident_moved_out'), '(none)'); end if;
  if not exists (select 1 from system_alert where alert_type = 'resident_discharged_fyi' and alert_domain = 'compliance')
     and (select count(*) from system_alert where alert_type = 'resident_discharged_fyi' and alert_domain = 'placement' and source_entity_id = E2::text) = 2 then
    ok := ok + 1; log := log || E'\nPASS no RSC FYI alert any more; Placement FYI still goes to the 2 Placement agents';
  else bad := bad + 1; log := log || E'\nFAIL alerts after discharge'; end if;

  -- 6. Re-fire for the same discharge date writes nothing new.
  update resident set status = 'active' where id = E2;
  update resident set status = 'discharged' where id = E2;
  if (select count(*) from task where task_type = 'resident_moved_out' and source_entity_id = E2) = 2 then
    ok := ok + 1; log := log || E'\nPASS re-fire on the same date: no extra copies';
  else bad := bad + 1; log := log || E'\nFAIL duplicate RSC task'; end if;

  -- 6b. Shared: the RSC marks hers done, the dual-role holder's copy closes with a note and an event.
  update task set status = 'approved' where task_type = 'resident_moved_out' and source_entity_id = E2 and assigned_to = RSC;
  if exists (select 1 from task where task_type = 'resident_moved_out' and source_entity_id = E2 and assigned_to = TL
               and status = 'approved' and closed_at is not null and review_note like 'Closed automatically - done by%')
     and (select count(*) from task_event where detail like 'Closed automatically%') = 1 then
    ok := ok + 1; log := log || E'\nPASS shared: one Mark done closed the other copy (note + one event), other tasks untouched';
  else bad := bad + 1; log := log || E'\nFAIL shared close'; end if;
  if (select count(*) from task where source_entity_id = P1 and status = 'pending') = 2 then
    ok := ok + 1; log := log || E'\nPASS sibling close leaves other task types alone';
  else bad := bad + 1; log := log || E'\nFAIL sibling close touched other tasks'; end if;

  -- 7. No active main-role RSC: the backup RSC holders get it (excluded skipped).
  update user_profile set is_active = false where id = RSC;
  update user_profile set exclude_from_task_assignment = true where id = TL;
  update resident set status = 'deceased', discharge_date = current_date where id = E1;
  if (select array_agg(assigned_to order by assigned_to) from task where task_type = 'resident_moved_out' and source_entity_id = E1) = array[ACCT, OM] then
    ok := ok + 1; log := log || E'\nPASS no active RSC: backup RSC holders get the task, the excluded dual-role login skipped';
  else bad := bad + 1; log := log || E'\nFAIL RSC backup fallback'; end if;

  -- 8. Grants.
  if not has_function_privilege('authenticated', 'public.backfill_plan_make_tasks(uuid)', 'execute')
     and not has_function_privilege('anon', 'public.backfill_plan_make_tasks(uuid)', 'execute')
     and not has_function_privilege('authenticated', 'public.discharge_fyi_notify()', 'execute')
     and not has_function_privilege('authenticated', 'public.task_close_moved_out_siblings()', 'execute') then
    ok := ok + 1; log := log || E'\nPASS signed-in and signed-out callers cannot run either function';
  else bad := bad + 1; log := log || E'\nFAIL grants'; end if;

  raise exception '%', log || E'\nRESULT: ' || ok || ' PASS, ' || bad || ' FAIL';
end $$;
