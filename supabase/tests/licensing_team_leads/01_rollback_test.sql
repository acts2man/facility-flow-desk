-- Live proof for 20261207210500_licensing_team_leads_kinds_responsible.sql.
-- RUN: the migration text FIRST, then this block, in ONE statement batch. The block ALWAYS ends in
-- RAISE EXCEPTION, so the migration and every row it creates roll back. Nothing persists.
-- Seats are chosen by role at run time (no names, no emails are printed).

do $do$
declare
  res text[] := '{}';
  v_cm uuid;  v_ed uuid;  v_hd uuid;  v_pa uuid;  v_troy uuid := '41e48971-5109-4b7f-b81c-02177f6cf06a';
  v_it uuid;
  v_today date := (now() at time zone 'America/Los_Angeles')::date;
  v_orig_ids uuid[];  v_t0 int;  v_md0 text;  v_t1 int;  v_md1 text;  v_all_md0 text; v_i0 text; v_i1 text;
  a public.licensing_item;  b public.licensing_item;  c public.licensing_item;
  t public.task;  v_old uuid;  v_n int;  v_ok boolean;  v_msg text;
  function_exists boolean;
begin
  -- ── baseline (after the migration DDL, before any test row) ────────────────
  select array_agg(id order by id), count(*), md5(string_agg(x::text, '' order by id))
    into v_orig_ids, v_t0, v_md0 from public.task x where task_type = 'licensing_item';
  select md5(string_agg(x::text, '' order by id)) into v_i0 from public.licensing_item x;
  res := res || format('BASELINE licensing tasks=%s items=%s', v_t0, (select count(*) from public.licensing_item));

  select up.id into v_cm from public.user_profile up join public.functional_assignment fa on lower(fa.user_email)=lower(up.email) where fa.assigned_role='compliance_manager' and up.is_active order by up.id limit 1;
  select up.id into v_ed from public.user_profile up join public.functional_assignment fa on lower(fa.user_email)=lower(up.email) where fa.assigned_role='executive_director' and up.is_active order by up.id limit 1;
  select up.id into v_hd from public.user_profile up join public.functional_assignment fa on lower(fa.user_email)=lower(up.email) where fa.assigned_role='home_director' and up.is_active order by up.id limit 1;
  select up.id into v_pa from public.user_profile up join public.functional_assignment fa on lower(fa.user_email)=lower(up.email) where fa.assigned_role='placement_agent' and up.is_active order by up.id limit 1;
  select up.id into v_it from public.user_profile up join public.functional_assignment fa on lower(fa.user_email)=lower(up.email) where fa.assigned_role='it_department' order by up.id limit 1;

  -- ── TEST 1: a compliance_manager (Team Lead) ──────────────────────────────
  perform set_config('request.jwt.claims', json_build_object('sub', v_cm, 'role', 'authenticated')::text, true);
  set local role authenticated;
  res := res || format('T1 team lead is_licensing_access=%s  is_licensing_admin=%s', public.is_licensing_access(), public.is_licensing_admin());
  res := res || format('T1 team lead can read items=%s (expect 12)', (select count(*) from public.licensing_item));

  -- TEST 2: Appeals item, no responsible person
  a := public.licensing_item_create(jsonb_build_object('kind','appeal','nickname','ZZDRY appeal','stage_reached_on',v_today::text));
  select * into t from public.task where id = a.task_id;
  res := res || format('T2 appeal: stage=%s review_task=%s assigned_to=%s due_dow=%s (expect preparing / true / null / 1)',
                        a.stage, a.task_id is not null, coalesce(t.assigned_to::text,'null'), extract(isodow from t.due_date));
  b := public.licensing_item_create(jsonb_build_object('kind','annual_visit','nickname','ZZDRY visit','stage_reached_on',v_today::text));
  res := res || format('T2 annual_visit: stage=%s review_task=%s (expect scheduled / true)', b.stage, b.task_id is not null);
  res := res || format('T2 old kinds still work: %s',
     (public.licensing_item_create(jsonb_build_object('kind','enforcement','nickname','ZZDRY enf'))).stage);

  -- Team lead can log update, move stage, resolve; cannot remove
  perform public.licensing_item_log_update(a.id, 'dry run note');
  perform public.licensing_item_move_stage(a.id, 'filed');
  res := res || format('T1 team lead log_update + move_stage ok, stage now %s', (select stage from public.licensing_item where id = a.id));
  begin
    perform public.licensing_item_remove(a.id, 'x'); res := res || 'T1 FAIL: team lead removed an item';
  exception when others then res := res || format('T1 team lead Remove refused: %s (expect 42501)', sqlstate); end;
  begin
    update public.licensing_item set next_deadline_date = v_today where id = a.id;
    res := res || 'T3 FAIL: direct date edit allowed';
  exception when others then res := res || format('T3 direct deadline edit refused: %s (expect 42501)', sqlstate); end;

  -- ── TEST 3: CRM person chosen (executive_director) with both dates ────────
  c := public.licensing_item_update(b.id, jsonb_build_object(
         'responsible_user_id', v_ed, 'next_deadline_date', (v_today+10)::text, 'target_date', (v_today+20)::text));
  select * into t from public.task where id = c.task_id;
  res := res || format('T3 CRM person: review assigned_to=person %s, due_dow=%s, status=%s, responsible_person set=%s (expect true / 1 / pending / true)',
                        t.assigned_to = v_ed, extract(isodow from t.due_date), t.status, c.responsible_person is not null);
  select * into t from public.task where id = c.deadline_task_id;
  res := res || format('T3 deadline task: due=today+10 %s assigned=person %s title=%s',
                        t.due_date = v_today+10, t.assigned_to = v_ed, t.title);
  v_old := c.deadline_task_id;
  select * into t from public.task where id = c.target_task_id;
  res := res || format('T3 target task: due=today+20 %s assigned=person %s title=%s',
                        t.due_date = v_today+20, t.assigned_to = v_ed, t.title);

  -- change the date -> SAME task moves
  c := public.licensing_item_update(b.id, jsonb_build_object('next_deadline_date', (v_today+12)::text));
  select * into t from public.task where id = c.deadline_task_id;
  res := res || format('T3 date changed: same task=%s due now today+12 %s status=%s', c.deadline_task_id = v_old, t.due_date = v_today+12, t.status);
  -- clear the date -> task cancelled
  c := public.licensing_item_update(b.id, jsonb_build_object('next_deadline_date', null));
  select * into t from public.task where id = v_old;
  res := res || format('T3 date cleared: task status=%s (expect cancelled)', t.status);
  -- set again -> a NEW open task
  c := public.licensing_item_update(b.id, jsonb_build_object('next_deadline_date', (v_today+15)::text));
  res := res || format('T3 date re-set: new task=%s open=%s', c.deadline_task_id is distinct from v_old,
                        (select status from public.task where id = c.deadline_task_id));
  -- change the person -> all three reassigned
  c := public.licensing_item_update(b.id, jsonb_build_object('responsible_user_id', v_hd));
  select count(*) into v_n from public.task where id in (c.task_id, c.deadline_task_id, c.target_task_id) and assigned_to = v_hd and status = 'pending';
  res := res || format('T3 person changed: %s of 3 open tasks now on the new person (expect 3)', v_n);
  res := res || format('T3 task_event rows on this item''s tasks: %s',
                        (select count(*) from public.task_event where task_id in (c.task_id, c.deadline_task_id, c.target_task_id, v_old)));
  -- "Other": typed name, no assignment anywhere
  c := public.licensing_item_update(b.id, jsonb_build_object('responsible_user_id', null, 'responsible_person', 'Typed Person'));
  select count(*) into v_n from public.task where id in (c.task_id, c.deadline_task_id, c.target_task_id) and assigned_to is not null and status in ('pending','rework');
  res := res || format('T3 Other: responsible_person=%s user=%s open tasks with an assignee=%s (expect Typed Person / null / 0); dated tasks status=%s,%s',
                        c.responsible_person, coalesce(c.responsible_user_id::text,'null'), v_n,
                        (select status from public.task where id = c.deadline_task_id), (select status from public.task where id = c.target_task_id));
  select * into t from public.task where id = c.task_id;
  res := res || format('T3 Other: review task still open and shared: status=%s assigned_to=%s', t.status, coalesce(t.assigned_to::text,'null'));

  -- ── TEST 4: who may be named ───────────────────────────────────────────────
  begin
    perform public.licensing_item_update(b.id, jsonb_build_object('responsible_user_id', v_troy));
    res := res || 'T4 FAIL: app_manager accepted';
  exception when others then res := res || format('T4 app_manager as responsible refused: %s (expect 22023)', sqlstate); end;
  if v_it is not null then
    res := res || format('T4 it_department assignable=%s (expect false)', public.licensing_assignable_user(v_it));
  end if;
  res := res || format('T4 assignable: app_manager=%s ed=%s hd=%s cm=%s placement_agent=%s (expect false/true/true/true/false)',
     public.licensing_assignable_user(v_troy), public.licensing_assignable_user(v_ed), public.licensing_assignable_user(v_hd),
     public.licensing_assignable_user(v_cm), public.licensing_assignable_user(v_pa));
  reset role;
  res := res || format('T4 every active assignable login by role: %s',
     (select string_agg(distinct fa.assigned_role, ',') from public.user_profile up join public.functional_assignment fa on lower(fa.user_email)=lower(up.email)
       where up.is_active and public.licensing_assignable_user(up.id)));

  -- ── TEST 5: resolve closes dated tasks (team lead), remove cancels them (exec) ──
  perform set_config('request.jwt.claims', json_build_object('sub', v_cm, 'role', 'authenticated')::text, true);
  set local role authenticated;
  c := public.licensing_item_update(b.id, jsonb_build_object('responsible_user_id', v_ed, 'next_deadline_date', (v_today+3)::text, 'target_date', (v_today+4)::text));
  perform public.licensing_item_resolve(b.id, 'closed', 'dry run');
  select count(*) into v_n from public.task where id in (c.task_id, c.deadline_task_id, c.target_task_id) and status = 'approved';
  res := res || format('T5 resolve by team lead: %s of 3 tasks approved (expect 3)', v_n);
  c := public.licensing_item_update(a.id, jsonb_build_object('responsible_user_id', v_ed, 'next_deadline_date', (v_today+3)::text));
  reset role;
  perform set_config('request.jwt.claims', json_build_object('sub', v_ed, 'role', 'authenticated')::text, true);
  set local role authenticated;
  perform public.licensing_item_remove(a.id, 'dry run');
  select count(*) into v_n from public.task where id in (c.task_id, c.deadline_task_id) and status = 'cancelled';
  res := res || format('T5 remove by executive: %s of 2 tasks cancelled (expect 2)', v_n);
  reset role;

  -- ── TEST 6: no access for a placement agent ────────────────────────────────
  perform set_config('request.jwt.claims', json_build_object('sub', v_pa, 'role', 'authenticated')::text, true);
  set local role authenticated;
  res := res || format('T6 placement agent: is_licensing_access=%s rows visible=%s (expect false / 0)', public.is_licensing_access(), (select count(*) from public.licensing_item));
  begin
    perform public.licensing_item_create(jsonb_build_object('kind','appeal','nickname','nope')); res := res || 'T6 FAIL: placement agent created an item';
  exception when others then res := res || format('T6 placement agent create refused: %s (expect 42501)', sqlstate); end;
  reset role;

  -- ── TEST 7: the 12 existing tasks / items are untouched ────────────────────
  select count(*), md5(string_agg(x::text, '' order by id)) into v_t1, v_md1 from public.task x where id = any (v_orig_ids);
  res := res || format('T7 original licensing tasks: before=%s after=%s identical=%s', v_t0, v_t1, v_md0 = v_md1);
  select md5(string_agg(x::text, '' order by id)) into v_i1 from public.licensing_item x where id not in (a.id, b.id, (select id from public.licensing_item where nickname='ZZDRY enf'));
  res := res || format('T7 original items identical=%s', v_i0 = v_i1);
  res := res || format('T7 licensing tasks now (incl. test rows)=%s', (select count(*) from public.task where task_type='licensing_item'));

  raise exception E'ROLLBACK-PROOF\n%', array_to_string(res, E'\n');
end
$do$;
