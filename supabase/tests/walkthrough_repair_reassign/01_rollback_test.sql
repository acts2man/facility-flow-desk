-- 20261207222000_walkthrough_repair_reassign_and_question: the proof. ONE DO block that ALWAYS ends in RAISE EXCEPTION, so nothing persists.
-- Run it in the SAME batch as the migration text (assemble.sh builds that batch): the migration's functions exist only inside this
-- rolled-back transaction. Every call runs as a real signed-in login (set local role authenticated + the JWT claims), exactly as the
-- browser does, and only the setup steps run as the table owner. Logins are picked by ROLE, never by name; nothing prints a name.
--
-- Covers: leadership (executive_director, app_manager, home_director, compliance_manager) reassigns to an active member; refused for a
-- non-member target, an inactive member, a Team Lead whose seat is no longer active, a non-leadership login, a signed-out caller, a
-- non-repair task, a repair-less walkthrough task, a wrong status; task_walkthrough_item_guard is untouched and still blocks a direct
-- update of assigned_to; a question creates one comment, one event and one alert and leaves the task row byte-identical; the
-- waiting / answered rule; the list keeps every original key; grants.
do $proof$
declare
  v_pass int := 0; v_fail int := 0; v_log text := E'\n';
  v_ed uuid; v_ed2 uuid; v_am uuid; v_hd uuid; v_tl uuid; v_ovs uuid; v_ovs2 uuid;
  t1 uuid; t2 uuid; t_other uuid;
  t1_by uuid; t1_assignee uuid; m_a uuid; m_b uuid; m_c uuid;
  r jsonb; v_sqlstate text; v_msg text;
  v_before jsonb; v_after jsonb; n1 int; n2 int; n3 int; v_row jsonb; v_state text; v_asked timestamptz;
  v_comment uuid; v_alert record; v_ok boolean; c record; v_key text;
  v_guard_md5 constant text := '4d415fffeabd541dfb8d46e49213fdc6';   -- md5(prosrc) of task_walkthrough_item_guard, read from live 2026-12-07
begin
  -- two real repair tasks, both pending
  select t.id into t1 from public.task t join public.overseer_repair_state s on s.task_id = t.id
   where t.task_type = 'walkthrough_item' and t.status = 'pending' and t.assigned_by is not null order by t.created_at limit 1;
  select t.id into t2 from public.task t join public.overseer_repair_state s on s.task_id = t.id
   where t.task_type = 'walkthrough_item' and t.status = 'pending' and t.id <> t1 order by t.created_at limit 1;
  select t.id into t_other from public.task t where t.task_type is distinct from 'walkthrough_item' limit 1;
  if t1 is null or t2 is null or t_other is null then raise exception 'PROOF SETUP: need 2 pending repair tasks and 1 ordinary task'; end if;
  select assigned_by, assigned_to into t1_by, t1_assignee from public.task where id = t1;
  -- ── helpers as inline patterns ───────────────────────────────────────────────────────────────────────────────────────────
  -- find a login by PRIMARY role (the same first-assignment rule overseer__role() applies)
  select up.id into v_ed from public.user_profile up where coalesce(up.is_active, false)
    and public.normalize_role((select fa.assigned_role from public.functional_assignment fa where lower(fa.user_email) = lower(up.email) order by fa.created_at limit 1)) = 'executive_director' order by up.created_at limit 1;
  select up.id into v_am from public.user_profile up where coalesce(up.is_active, false)
    and public.normalize_role((select fa.assigned_role from public.functional_assignment fa where lower(fa.user_email) = lower(up.email) order by fa.created_at limit 1)) = 'app_manager' order by up.created_at limit 1;
  select up.id into v_hd from public.user_profile up where coalesce(up.is_active, false)
    and public.normalize_role((select fa.assigned_role from public.functional_assignment fa where lower(fa.user_email) = lower(up.email) order by fa.created_at limit 1)) = 'home_director' order by up.created_at limit 1;
  select up.id into v_tl from public.user_profile up where coalesce(up.is_active, false)
    and public.normalize_role((select fa.assigned_role from public.functional_assignment fa where lower(fa.user_email) = lower(up.email) order by fa.created_at limit 1)) = 'compliance_manager' order by up.created_at limit 1;
  select up.id into v_ovs from public.user_profile up where coalesce(up.is_active, false) and up.id <> t1_by
    and public.normalize_role((select fa.assigned_role from public.functional_assignment fa where lower(fa.user_email) = lower(up.email) order by fa.created_at limit 1)) = 'home_overseer'
    and not exists (select 1 from public.maintenance_group_member m where m.user_id = up.id) order by up.created_at limit 1;
  select up.id into v_ovs2 from public.user_profile up where coalesce(up.is_active, false) and up.id <> v_ovs and up.id <> t1_by
    and public.normalize_role((select fa.assigned_role from public.functional_assignment fa where lower(fa.user_email) = lower(up.email) order by fa.created_at limit 1)) = 'home_overseer'
    and not exists (select 1 from public.maintenance_group_member m where m.user_id = up.id) order by up.created_at limit 1;
  if v_ed is null or v_am is null or v_hd is null or v_tl is null or v_ovs is null or v_ovs2 is null then
    raise exception 'PROOF SETUP: a login is missing (ed %, am %, hd %, tl %, ovs %, ovs2 %)', v_ed, v_am, v_hd, v_tl, v_ovs, v_ovs2;
  end if;

  -- an executive who is NOT the submitter (the submitter may be the Executive Director seat when the owner submitted)
  select up.id into v_ed2 from public.user_profile up where coalesce(up.is_active, false) and up.id <> t1_by
    and public.normalize_role((select fa.assigned_role from public.functional_assignment fa where lower(fa.user_email) = lower(up.email) order by fa.created_at limit 1)) = 'executive_director' order by up.created_at limit 1;
  -- three active members; m_a is the one who is NOT the current assignee of t1 (target of the first reassign)
  select user_id into m_a from public.maintenance_group_member where active and user_id <> t1_assignee and not is_primary order by user_id limit 1;
  select user_id into m_b from public.maintenance_group_member where active and user_id <> t1_assignee and user_id <> m_a order by user_id limit 1;
  select user_id into m_c from public.maintenance_group_member where active and user_id = t1_assignee limit 1;
  if m_a is null or m_b is null or v_ed2 is null then raise exception 'PROOF SETUP: need 2 other active members and a non-submitter executive'; end if;
  v_log := v_log || format('setup: roles found (ed am hd tl ovs ovs2), 2 repair tasks, members m_a/m_b/m_c = %s/%s/%s%s', m_a is not null, m_b is not null, m_c is not null, E'\n');

  create temp table proof_calls (n text, u uuid, fn text, a1 uuid, a2 text, a3 uuid, expect text) on commit drop;

  -- ═══ A. refusals that must change NOTHING ═══════════════════════════════════════════════════════════════════════════════
  select to_jsonb(t) into v_before from public.task t where id = t1;
  select count(*) into n1 from public.task_event where task_id in (t1, t2);
  -- a Team Lead whose seat is no longer active is not leadership (the Team Lead "acting outside leadership" case)
  update public.user_profile set is_active = false where id = v_tl;
  -- a login that is only a Maintenance MEMBER (not leadership) and not the assignee
  insert into public.maintenance_group_member (user_id, is_primary, active) values (v_ovs2, false, true);

  insert into proof_calls values
   ('reassign: signed-out caller',                          null,  'reassign', t1, null, m_a, '42501'),
   ('reassign: overseer (not leadership, not a member)',    v_ovs, 'reassign', t1, null, m_a, '42501'),
   ('reassign: inactive Team Lead seat',                    v_tl,  'reassign', t1, null, m_a, '42501'),
   ('reassign: member who is not leadership',               v_ovs2,'reassign', t1, null, m_a, '42501'),
   ('reassign: target is not a member (an overseer)',       v_ed2, 'reassign', t1, null, v_ovs, 'false:active Maintenance group member'),
   ('reassign: target is the current assignee',             v_ed2, 'reassign', t1, null, t1_assignee, 'false:already assigned'),
   ('reassign: null target',                                v_ed2, 'reassign', t1, null, null, 'false:Choose a repair'),
   ('reassign: ordinary (non-walkthrough) task',            v_ed2, 'reassign', t_other, null, m_a, 'false:not found'),
   ('reassign: unknown task id',                            v_ed2, 'reassign', gen_random_uuid(), null, m_a, 'false:not found'),
   ('ask: signed-out caller',                               null,  'ask', t1, 'Is this still leaking?', null, '42501'),
   ('ask: overseer who is not the assignee',                v_ovs, 'ask', t1, 'Is this still leaking?', null, '42501'),
   ('ask: member who is neither assignee nor leadership',   v_ovs2,'ask', t1, 'Is this still leaking?', null, '42501'),
   ('ask: empty question',                                  v_ed2, 'ask', t1, '   ', null, 'false:Write your question'),
   ('ask: ordinary task',                                   v_ed2, 'ask', t_other, 'Is this still leaking?', null, 'false:not found');

  if v_tl is distinct from t1_assignee then   -- an assignee may always ask about her own repair, so this row only makes sense when she is not it
    insert into proof_calls values ('ask: inactive Team Lead seat', v_tl, 'ask', t1, 'Is this still leaking?', null, '42501');
  end if;
  for c in select * from proof_calls loop
    v_sqlstate := null; v_msg := null; r := null;
    perform set_config('request.jwt.claims', case when c.u is null then '' else json_build_object('sub', c.u, 'role', 'authenticated')::text end, true);
    perform set_config('request.jwt.claim.sub', coalesce(c.u::text, ''), true);
    execute 'set local role authenticated';
    begin
      if c.fn = 'reassign' then r := public.walkthrough_task_reassign(c.a1, c.a3);
      else r := public.walkthrough_task_ask(c.a1, c.a2); end if;
    exception when others then v_sqlstate := sqlstate; v_msg := sqlerrm;
    end;
    execute 'reset role';
    v_ok := case
      when c.expect = '42501' then v_sqlstate = '42501'
      when c.expect like 'false:%' then v_sqlstate is null and (r->>'ok') = 'false' and position(lower(substr(c.expect, 7)) in lower(coalesce(r->>'error', ''))) > 0
      else false end;
    v_log := v_log || case when v_ok then 'PASS  ' else 'FAIL  ' end || c.n || case when v_ok then '' else ' -> state ' || coalesce(v_sqlstate, '-') || ' ' || coalesce(r::text, v_msg, '') end || E'\n';
    if v_ok then v_pass := v_pass + 1; else v_fail := v_fail + 1; end if;
  end loop;
  delete from proof_calls;
  update public.user_profile set is_active = true where id = v_tl;
  delete from public.maintenance_group_member where user_id = v_ovs2;

  select to_jsonb(t) into v_after from public.task t where id = t1;
  v_ok := v_before = v_after and (select count(*) from public.task_event where task_id in (t1, t2)) = n1;
  v_log := v_log || case when v_ok then 'PASS  ' else 'FAIL  ' end || 'every refusal above left the task row and its events exactly as they were' || E'\n';
  if v_ok then v_pass := v_pass + 1; else v_fail := v_fail + 1; end if;

  -- wrong status: submitted and approved are refused, pending and rework are not (t2; restored afterwards)
  foreach v_key in array array['submitted', 'approved', 'cancelled'] loop
    update public.task set status = v_key where id = t2;
    perform set_config('request.jwt.claims', json_build_object('sub', v_ed2, 'role', 'authenticated')::text, true);
    perform set_config('request.jwt.claim.sub', v_ed2::text, true);
    execute 'set local role authenticated';
    r := public.walkthrough_task_reassign(t2, m_a);
    execute 'reset role';
    v_ok := (r->>'ok') = 'false' and (r->>'error') ilike '%already closed%';
    v_log := v_log || case when v_ok then 'PASS  ' else 'FAIL  ' end || 'reassign: status ' || v_key || ' is refused' || case when v_ok then '' else ' -> ' || r::text end || E'\n';
    if v_ok then v_pass := v_pass + 1; else v_fail := v_fail + 1; end if;
    execute 'set local role authenticated';
    r := public.walkthrough_task_ask(t2, 'Is this still leaking?');
    execute 'reset role';
    v_ok := (r->>'ok') = 'false' and (r->>'error') ilike '%already closed%';
    v_log := v_log || case when v_ok then 'PASS  ' else 'FAIL  ' end || 'ask: status ' || v_key || ' is refused' || case when v_ok then '' else ' -> ' || r::text end || E'\n';
    if v_ok then v_pass := v_pass + 1; else v_fail := v_fail + 1; end if;
  end loop;
  update public.task set status = 'pending' where id = t2;
  -- a walkthrough task with NO repair row ("I'll handle it" stays with the overseer): refused
  delete from public.overseer_repair_state where task_id = t2;
  perform set_config('request.jwt.claims', json_build_object('sub', v_ed2, 'role', 'authenticated')::text, true);
  perform set_config('request.jwt.claim.sub', v_ed2::text, true);
  execute 'set local role authenticated';
  r := public.walkthrough_task_reassign(t2, m_a);
  execute 'reset role';
  v_ok := (r->>'ok') = 'false' and (r->>'error') ilike '%not found%';
  v_log := v_log || case when v_ok then 'PASS  ' else 'FAIL  ' end || 'reassign: a walkthrough task with no repair row is refused' || case when v_ok then '' else ' -> ' || r::text end || E'\n';
  if v_ok then v_pass := v_pass + 1; else v_fail := v_fail + 1; end if;
  execute 'set local role authenticated';
  r := public.walkthrough_task_ask(t2, 'Is this still leaking?');
  execute 'reset role';
  v_ok := (r->>'ok') = 'false' and (r->>'error') ilike '%not found%';
  v_log := v_log || case when v_ok then 'PASS  ' else 'FAIL  ' end || 'ask: a walkthrough task with no repair row is refused' || case when v_ok then '' else ' -> ' || r::text end || E'\n';
  if v_ok then v_pass := v_pass + 1; else v_fail := v_fail + 1; end if;

  -- ═══ B. leadership reassigns: every leadership role, to an active member ════════════════════════════════════════════════
  n1 := 0;
  for c in select * from (values ('executive_director', v_ed2, m_a), ('compliance_manager (Team Lead)', v_tl, m_b), ('home_director', v_hd, m_a), ('app_manager', v_am, m_b)) x(role, uid, target) loop
    select to_jsonb(t) into v_before from public.task t where id = t1;
    select count(*) into n2 from public.task_event where task_id = t1 and event = 'reassigned';
    select count(*) into n3 from public.system_alert where source_entity_id = t1::text and alert_type = 'task_reassigned';
    perform set_config('request.jwt.claims', json_build_object('sub', c.uid, 'role', 'authenticated')::text, true);
    perform set_config('request.jwt.claim.sub', c.uid::text, true);
    execute 'set local role authenticated';
    begin r := public.walkthrough_task_reassign(t1, c.target); exception when others then r := jsonb_build_object('ok', false, 'error', sqlstate || ' ' || sqlerrm); end;
    execute 'reset role';
    select to_jsonb(t) into v_after from public.task t where id = t1;
    v_ok := (r->>'ok') = 'true'
      and (v_after->>'assigned_to')::uuid = c.target
      and v_after->>'status' = v_before->>'status'                                   -- status unchanged
      and (v_after->'acknowledged_at') = 'null'::jsonb                               -- read receipt restarted
      and (v_after - 'assigned_to' - 'acknowledged_at' - 'acknowledged_by' - 'updated_at') = (v_before - 'assigned_to' - 'acknowledged_at' - 'acknowledged_by' - 'updated_at')  -- nothing else touched
      and (select count(*) from public.task_event where task_id = t1 and event = 'reassigned') = n2 + 1
      and exists (select 1 from public.task_event where task_id = t1 and event = 'reassigned' and detail like '% -> % (reassigned by %)' and from_status = to_status)
      and (select count(*) from public.system_alert where source_entity_id = t1::text and alert_type = 'task_reassigned') = n3 + 1
      and exists (select 1 from public.system_alert where source_entity_id = t1::text and alert_type = 'task_reassigned' and assigned_to_user_id = c.target::text and resolved_at is null);
    v_log := v_log || case when v_ok then 'PASS  ' else 'FAIL  ' end || 'reassign by ' || c.role || ': moved, status/other columns untouched, one event, one alert' || case when v_ok then '' else ' -> ' || r::text end || E'\n';
    if v_ok then v_pass := v_pass + 1; else v_fail := v_fail + 1; end if;
  end loop;

  -- the list shows the new owner and keeps every ORIGINAL key
  perform set_config('request.jwt.claims', json_build_object('sub', v_ed2, 'role', 'authenticated')::text, true);
  perform set_config('request.jwt.claim.sub', v_ed2::text, true);
  execute 'set local role authenticated';
  r := public.maintenance_repair_list('open');
  execute 'reset role';
  select e into v_row from jsonb_array_elements(r->'repairs') e where e->>'task_id' = t1::text;
  v_ok := (r->>'ok') = 'true' and v_row is not null and (v_row->>'assigned_to')::uuid = m_b
    and v_row ?& array['task_id','facility_id','home_number','home_name','item_label','note','due_date','urgent','status','assigned_to','assigned_name','on_it_at','on_it_by_name','photo_count','created_at']
    and v_row ?& array['submitter_id','submitter_name','question_state','question_asked_at','question_answered_at','last_question']
    and v_row->>'question_state' = 'none';
  v_log := v_log || case when v_ok then 'PASS  ' else 'FAIL  ' end || 'list: new assignee shown, all original keys kept, six new keys present, no question yet = none' || E'\n';
  if v_ok then v_pass := v_pass + 1; else v_fail := v_fail + 1; end if;

  -- ═══ C. the guard is NOT loosened ═══════════════════════════════════════════════════════════════════════════════════════
  v_ok := (select md5(p.prosrc) from pg_proc p where p.pronamespace = 'public'::regnamespace and p.proname = 'task_walkthrough_item_guard') = v_guard_md5;
  v_log := v_log || case when v_ok then 'PASS  ' else 'FAIL  ' end || 'task_walkthrough_item_guard body is byte-identical to live (md5 ' || v_guard_md5 || ')' || E'\n';
  if v_ok then v_pass := v_pass + 1; else v_fail := v_fail + 1; end if;
  for c in select * from (values ('an executive (non-assignee)', v_ed2), ('the current assignee', m_b), ('a Team Lead', v_tl)) x(who, uid) loop
    v_sqlstate := null;
    perform set_config('request.jwt.claims', json_build_object('sub', c.uid, 'role', 'authenticated')::text, true);
    perform set_config('request.jwt.claim.sub', c.uid::text, true);
    execute 'set local role authenticated';
    begin update public.task set assigned_to = m_a where id = t1; exception when others then v_sqlstate := sqlstate; end;
    execute 'reset role';
    v_ok := (v_sqlstate = '42501' or (v_sqlstate is null and (select assigned_to from public.task where id = t1) = m_b));  -- refused, or invisible under row security (0 rows)
    v_ok := v_ok and (select assigned_to from public.task where id = t1) = m_b;
    v_log := v_log || case when v_ok then 'PASS  ' else 'FAIL  ' end || 'direct UPDATE of assigned_to by ' || c.who || ' does not move the task (' || coalesce(v_sqlstate, '0 rows') || ')' || E'\n';
    if v_ok then v_pass := v_pass + 1; else v_fail := v_fail + 1; end if;
  end loop;

  -- ═══ D. questions ═══════════════════════════════════════════════════════════════════════════════════════════════════════
  -- (1) a NON-leadership assignee may ask: make a plain member the assignee, then ask as that member
  insert into public.maintenance_group_member (user_id, is_primary, active) values (v_ovs2, false, true);
  update public.task set assigned_to = v_ovs2 where id = t1;                      -- owner write; the guard waves the owner through
  select to_jsonb(t) into v_before from public.task t where id = t1;
  select count(*) into n1 from public.task_comment where task_id = t1 and kind = 'question';
  select count(*) into n2 from public.task_event where task_id = t1 and event = 'question_asked';
  select count(*) into n3 from public.system_alert where source_entity_id = t1::text and alert_type = 'task_walkthrough_question';
  perform set_config('request.jwt.claims', json_build_object('sub', v_ovs2, 'role', 'authenticated')::text, true);
  perform set_config('request.jwt.claim.sub', v_ovs2::text, true);
  execute 'set local role authenticated';
  begin r := public.walkthrough_task_ask(t1, '  Which tap is it, kitchen or bathroom? zxqvmarker  '); exception when others then r := jsonb_build_object('ok', false, 'error', sqlstate || ' ' || sqlerrm); end;
  execute 'reset role';
  select to_jsonb(t) into v_after from public.task t where id = t1;
  v_comment := (r->>'comment_id')::uuid;
  v_ok := (r->>'ok') = 'true' and v_before = v_after;                              -- the WHOLE task row is untouched (status, reviewed_at, assigned_to, last_activity_at ...)
  v_log := v_log || case when v_ok then 'PASS  ' else 'FAIL  ' end || 'ask by a non-leadership ASSIGNEE: ok, and the task row is byte-identical afterwards (status, reviewed_at, assigned_to unchanged)' || case when v_ok then '' else ' -> ' || r::text end || E'\n';
  if v_ok then v_pass := v_pass + 1; else v_fail := v_fail + 1; end if;
  v_ok := (select count(*) from public.task_comment where task_id = t1 and kind = 'question') = n1 + 1
      and exists (select 1 from public.task_comment where id = v_comment and author_id = v_ovs2 and kind = 'question' and body = 'Which tap is it, kitchen or bathroom? zxqvmarker');
  v_log := v_log || case when v_ok then 'PASS  ' else 'FAIL  ' end || 'ask: one comment of kind question, text trimmed, author = the asker' || E'\n';
  if v_ok then v_pass := v_pass + 1; else v_fail := v_fail + 1; end if;
  v_ok := (select count(*) from public.task_event where task_id = t1 and event = 'question_asked') = n2 + 1
      and exists (select 1 from public.task_event where task_id = t1 and event = 'question_asked' and from_status = to_status and to_status = v_before->>'status');
  v_log := v_log || case when v_ok then 'PASS  ' else 'FAIL  ' end || 'ask: one question_asked event, from_status = to_status (no status change)' || E'\n';
  if v_ok then v_pass := v_pass + 1; else v_fail := v_fail + 1; end if;
  select * into v_alert from public.system_alert where source_entity_id = t1::text and alert_type = 'task_walkthrough_question' order by created_at desc limit 1;
  v_ok := (select count(*) from public.system_alert where source_entity_id = t1::text and alert_type = 'task_walkthrough_question') = n3 + 1
      and v_alert.assigned_to_user_id = t1_by::text
      and v_alert.title like 'Question about your walkthrough finding:%'
      and position('zxqvmarker' in lower(coalesce(v_alert.description, '') || coalesce(v_alert.title, ''))) = 0     -- the question text is NOT in the alert
      and v_alert.promotable is false and v_alert.resolved_at is null;
  v_log := v_log || case when v_ok then 'PASS  ' else 'FAIL  ' end || 'ask: exactly one new alert, to task.assigned_by, "Question about your walkthrough finding", no question text in it' || E'\n';
  if v_ok then v_pass := v_pass + 1; else v_fail := v_fail + 1; end if;

  -- (2) waiting -> answered, by the submitter's own comment AFTER the question (timestamps set explicitly: one transaction = one now())
  update public.task_comment set created_at = now() + interval '1 minute' where id = v_comment;
  perform set_config('request.jwt.claims', json_build_object('sub', v_ed2, 'role', 'authenticated')::text, true);
  perform set_config('request.jwt.claim.sub', v_ed2::text, true);
  execute 'set local role authenticated';
  r := public.maintenance_repair_list('open');
  execute 'reset role';
  select e->>'question_state' into v_state from jsonb_array_elements(r->'repairs') e where e->>'task_id' = t1::text;
  v_ok := v_state = 'waiting' and (select e->>'last_question' from jsonb_array_elements(r->'repairs') e where e->>'task_id' = t1::text) = 'Which tap is it, kitchen or bathroom? zxqvmarker';
  v_log := v_log || case when v_ok then 'PASS  ' else 'FAIL  ' end || 'list: the question shows "waiting" (' || coalesce(v_state, 'null') || ')' || E'\n';
  if v_ok then v_pass := v_pass + 1; else v_fail := v_fail + 1; end if;
  -- a comment from someone who is NOT the submitter does not answer it
  insert into public.task_comment (task_id, author_id, body, kind, created_at) values (t1, v_ed2, 'FYI from leadership', 'comment', now() + interval '2 minutes');
  perform set_config('request.jwt.claims', json_build_object('sub', v_ed2, 'role', 'authenticated')::text, true);
  execute 'set local role authenticated';
  r := public.maintenance_repair_list('open');
  execute 'reset role';
  select e->>'question_state' into v_state from jsonb_array_elements(r->'repairs') e where e->>'task_id' = t1::text;
  v_ok := v_state = 'waiting';
  v_log := v_log || case when v_ok then 'PASS  ' else 'FAIL  ' end || 'list: a comment from someone other than the submitter leaves it waiting (' || v_state || ')' || E'\n';
  if v_ok then v_pass := v_pass + 1; else v_fail := v_fail + 1; end if;
  -- the submitter's comment BEFORE the question does not answer it; AFTER it does
  insert into public.task_comment (task_id, author_id, body, kind, created_at) values (t1, t1_by, 'older note from the submitter', 'comment', now() + interval '30 seconds');
  execute 'set local role authenticated';
  r := public.maintenance_repair_list('open');
  execute 'reset role';
  select e->>'question_state' into v_state from jsonb_array_elements(r->'repairs') e where e->>'task_id' = t1::text;
  v_ok := v_state = 'waiting';
  v_log := v_log || case when v_ok then 'PASS  ' else 'FAIL  ' end || 'list: a submitter comment written BEFORE the question does not count (' || v_state || ')' || E'\n';
  if v_ok then v_pass := v_pass + 1; else v_fail := v_fail + 1; end if;
  insert into public.task_comment (task_id, author_id, body, kind, created_at) values (t1, t1_by, 'It is the kitchen tap.', 'comment', now() + interval '3 minutes');
  execute 'set local role authenticated';
  r := public.maintenance_repair_list('open');
  execute 'reset role';
  select e->>'question_state' into v_state from jsonb_array_elements(r->'repairs') e where e->>'task_id' = t1::text;
  v_ok := v_state = 'answered' and (select e->>'question_answered_at' from jsonb_array_elements(r->'repairs') e where e->>'task_id' = t1::text) is not null;
  v_log := v_log || case when v_ok then 'PASS  ' else 'FAIL  ' end || 'list: the submitter''s comment after the question marks it answered (' || v_state || ')' || E'\n';
  if v_ok then v_pass := v_pass + 1; else v_fail := v_fail + 1; end if;
  -- a NEW question after the answer puts it back to waiting; leadership (non-assignee) may ask
  perform set_config('request.jwt.claims', json_build_object('sub', v_hd, 'role', 'authenticated')::text, true);
  perform set_config('request.jwt.claim.sub', v_hd::text, true);
  execute 'set local role authenticated';
  begin r := public.walkthrough_task_ask(t1, 'Thanks. Is the shut-off valve also stuck?'); exception when others then r := jsonb_build_object('ok', false, 'error', sqlstate || ' ' || sqlerrm); end;
  execute 'reset role';
  update public.task_comment set created_at = now() + interval '4 minutes' where id = (r->>'comment_id')::uuid;
  perform set_config('request.jwt.claims', json_build_object('sub', v_ed2, 'role', 'authenticated')::text, true);
  execute 'set local role authenticated';
  r := public.maintenance_repair_list('open');
  execute 'reset role';
  select e->>'question_state' into v_state from jsonb_array_elements(r->'repairs') e where e->>'task_id' = t1::text;
  v_ok := v_state = 'waiting';
  v_log := v_log || case when v_ok then 'PASS  ' else 'FAIL  ' end || 'ask by leadership (home_director, not the assignee) works, and a second question puts it back to waiting (' || v_state || ')' || E'\n';
  if v_ok then v_pass := v_pass + 1; else v_fail := v_fail + 1; end if;
  -- the owner's own login is attributed to the Executive Director seat: when assigned_by is that seat, the owner's comment answers
  -- (covered by effective_actor_uuid in the rule; checked here by the function's text, not by a live owner login)
  v_ok := position('effective_actor_uuid(r.author_id)' in pg_get_functiondef('public.maintenance_repair_list(text)'::regprocedure)) > 0;
  v_log := v_log || case when v_ok then 'PASS  ' else 'FAIL  ' end || 'list rule uses effective_actor_uuid (the owner''s login counts as the seat it is attributed to)' || E'\n';
  if v_ok then v_pass := v_pass + 1; else v_fail := v_fail + 1; end if;

  -- ═══ E. grants ═══════════════════════════════════════════════════════════════════════════════════════════════════════════
  for c in select * from (values ('walkthrough_task_reassign(uuid,uuid)'), ('walkthrough_task_ask(uuid,text)'), ('maintenance_repair_list(text)')) x(sig) loop
    v_ok := not has_function_privilege('anon', ('public.' || c.sig)::regprocedure, 'execute')
        and has_function_privilege('authenticated', ('public.' || c.sig)::regprocedure, 'execute')
        and not exists (select 1 from aclexplode((select proacl from pg_proc where oid = ('public.' || c.sig)::regprocedure)) a where a.grantee = 0);   -- no PUBLIC grant
    v_log := v_log || case when v_ok then 'PASS  ' else 'FAIL  ' end || 'grants ' || c.sig || ': anon and PUBLIC revoked, authenticated kept' || E'\n';
    if v_ok then v_pass := v_pass + 1; else v_fail := v_fail + 1; end if;
  end loop;

  -- always roll back, whatever happened
  raise exception E'PROOF RESULT: % pass, % fail (everything rolled back)%', v_pass, v_fail, v_log;
end $proof$;
