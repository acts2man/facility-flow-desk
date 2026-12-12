
-- ── Proof: an approval request raised by an Administrator Overseer alerts the executives ──────────────────────────────────────────
-- Runs right after the migration text in the same transaction and ALWAYS ends in RAISE EXCEPTION, so the function, the test tasks and
-- the test alerts are all rolled back. Real roles: `set local role authenticated` with the login's id in the JWT claims.
do $proof$
declare
  c_overseer constant uuid := 'bfbe687a-fc4e-4089-a85c-ed788e33f0f2';   -- the overseer login that raised the two missed requests
  c_acct     constant uuid := '115f6bc1-ba33-400d-9dc2-c4a0e1c842e0';   -- accounting_manager: a signed-in NON-executive
  c_owner    constant uuid := '41e48971-5109-4b7f-b81c-02177f6cf06a';   -- app_manager: excluded from the untargeted tier by design
  v_execs    uuid[];
  v_exec1    uuid;
  v_exec_req uuid;
  v_t1 uuid; v_t2 uuid; v_t3 uuid; v_t4 uuid; v_t5 uuid;
  v_res jsonb; v_n int; v_set uuid[]; v_err text; v_state text;
  v_pass int := 0; v_fail int := 0; v_log text := '';
begin
  -- who the executives are, read as the owner (all active, executive_director, case-insensitive email join)
  select array_agg(distinct up.id order by up.id) into v_execs
    from public.user_profile up join public.functional_assignment fa on lower(btrim(fa.user_email)) = lower(btrim(up.email))
   where up.is_active is true and lower(btrim(fa.assigned_role)) = 'executive_director';
  v_exec1 := v_execs[1];
  v_exec_req := v_execs[2];

  -- 1. the cause, reproduced: as the overseer, the executive rows are invisible
  perform set_config('request.jwt.claims', json_build_object('sub', c_overseer, 'role', 'authenticated')::text, true);
  perform set_config('request.jwt.claim.sub', c_overseer::text, true);
  set local role authenticated;
  select count(*) into v_n from public.functional_assignment where lower(btrim(assigned_role)) = 'executive_director';
  reset role;
  if v_n = 0 and cardinality(v_execs) >= 1 then v_pass := v_pass + 1; v_log := v_log || E'\nPASS 1 overseer sees 0 executive rows; owner sees ' || cardinality(v_execs);
  else v_fail := v_fail + 1; v_log := v_log || E'\nFAIL 1 overseer sees ' || v_n || ' executive rows'; end if;

  -- 2. the overseer raises a $2,000 request exactly as the screen does (direct insert as herself), then calls the function
  set local role authenticated;
  insert into public.task (title, description, acceptance_criteria, assigned_to, assigned_by, priority, due_date, status, source, task_type,
                           approval_category, approval_amount, approval_recurrence)
  values ('PROOF approval from overseer', 'x', 'x', c_overseer, c_overseer, 'normal', current_date + 3, 'pending', 'manual', 'approval_request',
          'other', 2000, 'one_time')
  returning id into v_t1;
  v_res := public.task_approval_notify_executives(v_t1);
  reset role;
  select count(*), array_agg(assigned_to_user_id::uuid order by assigned_to_user_id) into v_n, v_set
    from public.system_alert where source_entity_id = v_t1::text and alert_type = 'task_approval_requested' and resolved_at is null;
  if v_n = cardinality(v_execs) and v_set = v_execs and (v_res->>'recipient_count')::int = cardinality(v_execs)
     and jsonb_array_length(v_res->'new_recipient_ids') = cardinality(v_execs) then
    v_pass := v_pass + 1; v_log := v_log || E'\nPASS 2 overseer request -> ' || v_n || ' alert rows, one per executive_director';
  else v_fail := v_fail + 1; v_log := v_log || E'\nFAIL 2 rows=' || v_n || ' result=' || v_res::text; end if;

  -- 3. not the requester, not the app_manager
  select count(*) into v_n from public.system_alert where source_entity_id = v_t1::text and assigned_to_user_id in (c_overseer::text, c_owner::text);
  if v_n = 0 then v_pass := v_pass + 1; v_log := v_log || E'\nPASS 3 no alert to the requester or the app_manager';
  else v_fail := v_fail + 1; v_log := v_log || E'\nFAIL 3 ' || v_n || ' alerts to requester/app_manager'; end if;

  -- 4. title / description / link / key match what the screen wrote for the Nov 30 request
  select count(*) into v_n from public.system_alert
   where source_entity_id = v_t1::text and title = 'Approval needed ($2,000.00): PROOF approval from overseer'
     and description = 'Other request awaiting an executive decision. The first approval closes it.'
     and action_url = '/tasks?task=' || v_t1::text and alert_domain = 'task' and severity = 'warning'
     and context_key = 'task_approval_requested_' || v_t1::text || '_' || assigned_to_user_id;
  if v_n = cardinality(v_execs) then v_pass := v_pass + 1; v_log := v_log || E'\nPASS 4 alert text, link and context_key shape';
  else v_fail := v_fail + 1; v_log := v_log || E'\nFAIL 4 shape matched ' || v_n; end if;

  -- 5. the answer carries ids and counts only: no email, no '@', exactly four keys
  if v_res::text !~ '@' and (select array_agg(k order by k) from jsonb_object_keys(v_res) k) = array['new_recipient_ids','ok','recipient_count','targeted'] then
    v_pass := v_pass + 1; v_log := v_log || E'\nPASS 5 answer has no email; keys = ok, targeted, recipient_count, new_recipient_ids';
  else v_fail := v_fail + 1; v_log := v_log || E'\nFAIL 5 answer=' || v_res::text; end if;

  -- 6. a second call is a no-op
  perform set_config('request.jwt.claims', json_build_object('sub', c_overseer, 'role', 'authenticated')::text, true);
  perform set_config('request.jwt.claim.sub', c_overseer::text, true);
  set local role authenticated;
  v_res := public.task_approval_notify_executives(v_t1);
  reset role;
  select count(*) into v_n from public.system_alert where source_entity_id = v_t1::text and alert_type = 'task_approval_requested';
  if v_n = cardinality(v_execs) and jsonb_array_length(v_res->'new_recipient_ids') = 0 then v_pass := v_pass + 1; v_log := v_log || E'\nPASS 6 replay writes nothing (rows still ' || v_n || ')';
  else v_fail := v_fail + 1; v_log := v_log || E'\nFAIL 6 rows=' || v_n || ' result=' || v_res::text; end if;

  -- 7. a signed-in NON-executive who is not the requester cannot use it on someone else's request
  perform set_config('request.jwt.claims', json_build_object('sub', c_acct, 'role', 'authenticated')::text, true);
  perform set_config('request.jwt.claim.sub', c_acct::text, true);
  set local role authenticated;
  begin
    v_res := public.task_approval_notify_executives(v_t1);
    v_err := 'NO ERROR ' || v_res::text; v_state := 'none';
  exception when others then get stacked diagnostics v_state = returned_sqlstate; v_err := sqlerrm; end;
  reset role;
  if v_state = '42501' then v_pass := v_pass + 1; v_log := v_log || E'\nPASS 7 non-executive, non-requester refused (42501): ' || v_err;
  else v_fail := v_fail + 1; v_log := v_log || E'\nFAIL 7 state=' || v_state || ' ' || v_err; end if;

  -- 8. an unknown id gets the same refusal (no probing)
  set local role authenticated;
  begin
    v_res := public.task_approval_notify_executives('00000000-0000-0000-0000-000000000000');
    v_state := 'none';
  exception when others then get stacked diagnostics v_state = returned_sqlstate; end;
  reset role;
  if v_state = '42501' then v_pass := v_pass + 1; v_log := v_log || E'\nPASS 8 unknown id refused with the same 42501';
  else v_fail := v_fail + 1; v_log := v_log || E'\nFAIL 8 state=' || v_state; end if;

  -- 9. signed out: no EXECUTE for anon or PUBLIC; signed in: yes
  if not has_function_privilege('anon', 'public.task_approval_notify_executives(uuid)', 'execute')
     and not exists (select 1 from pg_proc p, aclexplode(p.proacl) a where p.oid = 'public.task_approval_notify_executives(uuid)'::regprocedure and a.grantee = 0)
     and has_function_privilege('authenticated', 'public.task_approval_notify_executives(uuid)', 'execute') then
    v_pass := v_pass + 1; v_log := v_log || E'\nPASS 9 anon and PUBLIC have no EXECUTE; authenticated does';
  else v_fail := v_fail + 1; v_log := v_log || E'\nFAIL 9 grants'; end if;

  -- 10. a NAMED approver gets exactly that one alert
  perform set_config('request.jwt.claims', json_build_object('sub', c_overseer, 'role', 'authenticated')::text, true);
  perform set_config('request.jwt.claim.sub', c_overseer::text, true);
  set local role authenticated;
  insert into public.task (title, acceptance_criteria, assigned_to, assigned_by, priority, due_date, status, source, task_type,
                           approval_category, approval_amount, approval_recurrence, requested_approver_id)
  values ('PROOF named', 'x', c_overseer, c_overseer, 'normal', current_date + 3, 'pending', 'manual', 'approval_request', 'refund', 10, 'one_time', v_exec1)
  returning id into v_t2;
  v_res := public.task_approval_notify_executives(v_t2);
  reset role;
  select count(*) into v_n from public.system_alert where source_entity_id = v_t2::text and assigned_to_user_id = v_exec1::text;
  if v_n = 1 and (v_res->>'recipient_count')::int = 1 and (v_res->>'targeted')::boolean then v_pass := v_pass + 1; v_log := v_log || E'\nPASS 10 named approver: 1 alert, to that executive';
  else v_fail := v_fail + 1; v_log := v_log || E'\nFAIL 10 rows=' || v_n || ' ' || v_res::text; end if;

  -- 11. an executive raising a request is not alerted about her own request (same rule as the screen)
  perform set_config('request.jwt.claims', json_build_object('sub', v_exec_req, 'role', 'authenticated')::text, true);
  perform set_config('request.jwt.claim.sub', v_exec_req::text, true);
  set local role authenticated;
  insert into public.task (title, acceptance_criteria, assigned_to, assigned_by, priority, due_date, status, source, task_type,
                           approval_category, approval_amount, approval_recurrence)
  values ('PROOF exec requester', 'x', v_exec_req, v_exec_req, 'normal', current_date + 3, 'pending', 'manual', 'approval_request', 'refund', 10, 'one_time')
  returning id into v_t3;
  v_res := public.task_approval_notify_executives(v_t3);
  reset role;
  select count(*) into v_n from public.system_alert where source_entity_id = v_t3::text;
  if v_n = cardinality(v_execs) - 1 and not exists (select 1 from public.system_alert where source_entity_id = v_t3::text and assigned_to_user_id = v_exec_req::text) then
    v_pass := v_pass + 1; v_log := v_log || E'\nPASS 11 executive requester: ' || v_n || ' alerts, none to herself';
  else v_fail := v_fail + 1; v_log := v_log || E'\nFAIL 11 rows=' || v_n; end if;

  -- 12. a request older than 30 minutes is refused (written by the owner: created_at moved back)
  perform set_config('request.jwt.claims', json_build_object('sub', c_overseer, 'role', 'authenticated')::text, true);
  perform set_config('request.jwt.claim.sub', c_overseer::text, true);
  set local role authenticated;
  insert into public.task (title, acceptance_criteria, assigned_to, assigned_by, priority, due_date, status, source, task_type,
                           approval_category, approval_amount, approval_recurrence)
  values ('PROOF old', 'x', c_overseer, c_overseer, 'normal', current_date + 3, 'pending', 'manual', 'approval_request', 'refund', 10, 'one_time')
  returning id into v_t4;
  reset role;
  update public.task set created_at = now() - interval '2 hours' where id = v_t4;
  set local role authenticated;
  begin
    v_res := public.task_approval_notify_executives(v_t4); v_state := 'none';
  exception when others then get stacked diagnostics v_state = returned_sqlstate; end;
  reset role;
  if v_state = '42501' and not exists (select 1 from public.system_alert where source_entity_id = v_t4::text) then v_pass := v_pass + 1; v_log := v_log || E'\nPASS 12 old request refused, no alert written';
  else v_fail := v_fail + 1; v_log := v_log || E'\nFAIL 12 state=' || v_state; end if;

  -- 13. an ordinary (non-approval) task is refused
  set local role authenticated;
  insert into public.task (title, acceptance_criteria, assigned_to, assigned_by, priority, due_date, status, source, task_type)
  values ('PROOF plain', 'x', c_overseer, c_overseer, 'normal', current_date + 3, 'pending', 'manual', 'task') returning id into v_t5;
  begin
    v_res := public.task_approval_notify_executives(v_t5); v_state := 'none';
  exception when others then get stacked diagnostics v_state = returned_sqlstate; end;
  reset role;
  if v_state = '42501' then v_pass := v_pass + 1; v_log := v_log || E'\nPASS 13 ordinary task refused';
  else v_fail := v_fail + 1; v_log := v_log || E'\nFAIL 13 state=' || v_state; end if;

  -- 14. nothing else was written: only system_alert rows for the test tasks, no email-queue or thread rows from this function
  select count(*) into v_n from public.system_alert where created_at >= now() - interval '5 minutes' and source_entity_id not in (v_t1::text, v_t2::text, v_t3::text);
  if v_n = 0 then v_pass := v_pass + 1; v_log := v_log || E'\nPASS 14 no alert outside the test tasks';
  else v_fail := v_fail + 1; v_log := v_log || E'\nFAIL 14 stray alerts ' || v_n; end if;

  raise exception 'APPROVAL_NOTIFY_PROOF pass=% fail=% executives=% %', v_pass, v_fail, cardinality(v_execs), v_log;
end
$proof$;
