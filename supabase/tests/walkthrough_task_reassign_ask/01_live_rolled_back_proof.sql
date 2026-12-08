-- walkthrough_task_reassign / walkthrough_task_ask: ROLLED-BACK proof for the LIVE database.
-- Run as ONE call: the text of supabase/migrations/20261207222000_walkthrough_task_reassign_and_ask.sql first, then this file
-- (assemble.sh builds the batch). It ALWAYS ends in RAISE EXCEPTION, so nothing persists. Never apply_migration, never commit.
-- The report is the exception text. Real active logins are only borrowed as the signed-in caller (by role, never by name); every fixture
-- row is inserted inside the transaction. Two throwaway pg_temp helpers are created first; the checks are one DO block.

create function pg_temp.call_as(p_uid uuid, p_role text, p_sql text) returns text language plpgsql as $$
declare v text;
begin
  perform set_config('request.jwt.claim.sub', coalesce(p_uid::text, ''), true);
  perform set_config('request.jwt.claims', json_build_object('sub', p_uid, 'role', p_role)::text, true);
  execute 'set local role ' || quote_ident(p_role);
  begin execute p_sql into v;
  exception when others then reset role; return 'err:' || sqlstate; end;
  reset role;
  return v;
end $$;

create function pg_temp.qstate(p_uid uuid, p_task uuid) returns text language sql as $$
  select pg_temp.call_as(p_uid, 'authenticated', format(
    'select r->>''question_state'' || ''/'' || (r->>''mine'') from jsonb_array_elements((public.maintenance_repair_list(''open''))->''repairs'') r where r->>''task_id'' = %L', p_task))
$$;

do $proof$
declare
  v_exec uuid; v_tl uuid; v_prim uuid; v_t1 uuid; v_t2 uuid; v_acct uuid; v_ovs uuid; v_plain uuid; v_nonmem uuid; v_inact uuid; v_sub uuid;
  v_fac uuid; v_ans uuid; v_f1 uuid; v_f2 uuid; v_f3 uuid; v_f4 uuid; v_f5 uuid; v_f6 uuid; v_f7 uuid; v_f8 uuid; v_f9 uuid;
  v text; snap text; rep text := ''; npass int := 0; nfail int := 0;
begin
  create temp table seat on commit drop as
    select public.normalize_role(fa.assigned_role) as role, up.id
      from public.functional_assignment fa join public.user_profile up on lower(up.email) = lower(fa.user_email) and coalesce(up.is_active, false);
  select id into v_exec from seat where role = 'executive_director' and id not in (select user_id from public.maintenance_group_member) order by id limit 1;
  select id into v_tl from seat where role = 'compliance_manager' order by id limit 1;
  select id into v_acct from seat where role = 'accounting_manager' order by id limit 1;
  select id into v_ovs from seat where role = 'home_overseer' order by id limit 1;
  select m.user_id into v_prim from public.maintenance_group_member m join public.user_profile up on up.id = m.user_id
   where m.active and m.is_primary and coalesce(up.is_active, false) limit 1;
  select m.user_id into v_t1 from public.maintenance_group_member m join public.user_profile up on up.id = m.user_id
   where m.active and coalesce(up.is_active, false) and m.user_id <> v_prim order by m.user_id limit 1;
  select m.user_id into v_t2 from public.maintenance_group_member m join public.user_profile up on up.id = m.user_id
   where m.active and coalesce(up.is_active, false) and m.user_id not in (v_prim, v_t1) order by m.user_id limit 1;
  v_t2 := coalesce(v_t2, v_prim);
  select id into v_plain from seat where role in ('placement_agent', 'resident_services_coordinator', 'home_admin')
     and id not in (select user_id from public.maintenance_group_member) order by id limit 1;
  select up.id into v_nonmem from public.user_profile up where coalesce(up.is_active, false)
     and up.id not in (select user_id from public.maintenance_group_member) and up.id not in (v_exec, v_tl, v_acct, v_ovs, v_plain) order by up.id limit 1;
  v_sub := v_ovs;
  select t.facility_id, s.answer_id into v_fac, v_ans from public.overseer_repair_state s join public.task t on t.id = s.task_id limit 1;
  if num_nulls(v_exec, v_tl, v_acct, v_ovs, v_prim, v_t1, v_plain, v_nonmem, v_fac, v_ans) > 0 then
    raise exception 'PROOF SETUP FAILED: exec %, tl %, acct %, ovs %, prim %, t1 %, plain %, nonmem %, fac %, ans %', v_exec, v_tl, v_acct, v_ovs, v_prim, v_t1, v_plain, v_nonmem, v_fac, v_ans;
  end if;
  -- inside the transaction only: accounting becomes a NON-leadership member; one inactive member row
  insert into public.maintenance_group_member (user_id, added_by) values (v_acct, v_prim) on conflict (user_id) do update set active = true;
  select id into v_inact from seat where role = 'home_director' order by id limit 1;
  v_inact := coalesce(v_inact, v_nonmem);
  insert into public.maintenance_group_member (user_id, added_by, active) values (v_inact, v_prim, false) on conflict (user_id) do update set active = false;
  -- fixtures
  insert into public.task (task_type, title, description, acceptance_criteria, due_date, assigned_to, assigned_by, priority, source, status, facility_id)
  select x.tt, 'PROOF ' || x.k, 'proof fixture', 'proof', current_date + 3, x.asg, x.byw, 'normal', 'auto', x.st, v_fac
    from (values ('f1','walkthrough_item',v_prim,v_sub,'pending'), ('f2','walkthrough_item',v_acct,v_sub,'pending'),
                 ('f3','walkthrough_item',v_prim,v_sub,'pending'), ('f4','task',v_prim,v_sub,'pending'), ('f5','task',v_prim,v_sub,'pending'),
                 ('f6','walkthrough_item',v_prim,v_sub,'approved'), ('f7','walkthrough_item',v_prim,v_sub,'submitted'),
                 ('f8','walkthrough_item',v_prim,v_prim,'pending'), ('f9','walkthrough_item',v_prim,v_sub,'rework')) x(k, tt, asg, byw, st);
  select id into v_f1 from public.task where title = 'PROOF f1'; select id into v_f2 from public.task where title = 'PROOF f2';
  select id into v_f3 from public.task where title = 'PROOF f3'; select id into v_f4 from public.task where title = 'PROOF f4';
  select id into v_f5 from public.task where title = 'PROOF f5'; select id into v_f6 from public.task where title = 'PROOF f6';
  select id into v_f7 from public.task where title = 'PROOF f7'; select id into v_f8 from public.task where title = 'PROOF f8';
  select id into v_f9 from public.task where title = 'PROOF f9';
  -- f3 has NO repair row; f4 is a plain task with none; f5 is a plain task WITH one
  insert into public.overseer_repair_state (task_id, answer_id) select id, v_ans from public.task where id in (v_f1, v_f2, v_f5, v_f6, v_f7, v_f8, v_f9);

  create temp table pr (n serial, label text, ok boolean, detail text) on commit drop;

  -- ═══ reassign: allowed ═══
  v := pg_temp.call_as(v_exec, 'authenticated', format('select (public.walkthrough_task_reassign(%L,%L))->>''ok''', v_f1, v_t1));
  insert into pr(label, ok, detail) values ('reassign: executive moves F1 to an active member', v = 'true', v);
  insert into pr(label, ok) select 'reassign: F1 now assigned to that member', assigned_to = v_t1 from public.task where id = v_f1;
  insert into pr(label, ok, detail) select 'reassign: one task_event reassigned, detail carries from_user and to_user',
    count(*) = 1 and bool_and(detail like '%from_user=' || v_prim::text || '%' and detail like '%to_user=' || v_t1::text || '%'), string_agg(detail, ' | ')
    from public.task_event where task_id = v_f1 and event = 'reassigned';
  v := pg_temp.call_as(v_tl, 'authenticated', format('select (public.walkthrough_task_reassign(%L,%L))->>''ok''', v_f1, v_t2));
  insert into pr(label, ok, detail) values ('reassign: Team Lead (compliance_manager) moves F1 to another member', v = 'true', v);
  v := pg_temp.call_as(v_exec, 'authenticated', format('select (public.walkthrough_task_reassign(%L,%L))->>''ok''', v_f9, v_t1));
  insert into pr(label, ok, detail) values ('reassign: status rework is allowed (F9)', v = 'true', v);
  -- ═══ reassign: refused ═══
  insert into pr(label, ok, detail)
  select x.label, pg_temp.call_as(v_exec, 'authenticated', format('select (public.walkthrough_task_reassign(%L,%L))->>''ok''', x.tk, x.tgt)) = 'false', x.label
    from (values ('refused: target not in the Maintenance group', v_f1, v_nonmem), ('refused: target is an inactive member row', v_f1, v_inact),
                 ('refused: target NULL', v_f1, null::uuid), ('refused: already assigned to that person', v_f1, v_t2),
                 ('refused: no overseer_repair_state row (F3)', v_f3, v_t1), ('refused: task_type task even with a repair row (F5)', v_f5, v_t1),
                 ('refused: plain task (F4)', v_f4, v_t1), ('refused: status approved (F6)', v_f6, v_t1), ('refused: status submitted (F7)', v_f7, v_t1),
                 ('refused: unknown task id', gen_random_uuid(), v_t1)) x(label, tk, tgt);
  insert into pr(label, ok, detail)
  select x.label, pg_temp.call_as(x.uid, x.rl, format('select (public.walkthrough_task_reassign(%L,%L))->>''ok''', v_f2, v_t1)) = 'err:42501', x.label
    from (values ('refused 42501: accounting manager (a member, not leadership)', v_acct, 'authenticated'),
                 ('refused 42501: the submitter (home overseer)', v_ovs, 'authenticated'),
                 ('refused 42501: a login with no group role', v_plain, 'authenticated'),
                 ('refused 42501: anon role', null::uuid, 'anon')) x(label, uid, rl);
  insert into pr(label, ok) select 'refusals changed nothing: F3-F7 keep the Primary, no reassigned event on them',
    (select count(*) from public.task where id in (v_f3, v_f6, v_f7) and assigned_to = v_prim) = 3
    and (select count(*) from public.task_event where task_id in (v_f3, v_f4, v_f5, v_f6, v_f7) and event = 'reassigned') = 0;
  -- ═══ the guard still blocks direct edits ═══
  v := pg_temp.call_as(v_acct, 'authenticated', format('with u as (update public.task set assigned_to = %L where id = %L returning 1) select count(*)::text from u', v_t1, v_f2));
  insert into pr(label, ok, detail) values ('guard: the assignee''s direct UPDATE of assigned_to is refused (42501)', v = 'err:42501', v);
  v := pg_temp.call_as(v_exec, 'authenticated', format('with u as (update public.task set assigned_to = %L where id = %L returning 1) select count(*)::text from u', v_t1, v_f2));
  insert into pr(label, ok, detail) values ('guard: leadership''s direct UPDATE of assigned_to does not succeed (error or 0 rows)', v in ('err:42501', '0'), v);
  insert into pr(label, ok) select 'guard: F2 still belongs to the accounting member', assigned_to = v_acct from public.task where id = v_f2;
  insert into pr(label, ok) select 'guard: task_walkthrough_item_guard source still carries its rule',
    pg_get_functiondef('public.task_walkthrough_item_guard()'::regprocedure) like '%The owner, due date and details of a walkthrough task cannot be changed here.%';
  -- ═══ ask ═══
  select to_jsonb(t)::text into snap from public.task t where id = v_f2;
  v := pg_temp.call_as(v_acct, 'authenticated', format('select (public.walkthrough_task_ask(%L, %L))->>''ok''', v_f2, 'Which bathroom is the hot water in?'));
  insert into pr(label, ok, detail) values ('ask: the assignee (non-leadership member) asks the submitter', v = 'true', v);
  insert into pr(label, ok) select 'ask: one comment of kind question by the asker with the text',
    count(*) = 1 and bool_and(author_id = v_acct and body = 'Which bathroom is the hot water in?') from public.task_comment where task_id = v_f2 and kind = 'question';
  insert into pr(label, ok) select 'ask: one task_event question_asked', count(*) = 1 from public.task_event where task_id = v_f2 and event = 'question_asked';
  insert into pr(label, ok, detail) select 'ask: exactly one alert, to task.assigned_by, with the question wording and no question text',
    count(*) = 1 and bool_and(assigned_to_user_id = v_sub::text and title like 'Question about your walkthrough finding:%' and description not like '%hot water%'
      and alert_type = 'walkthrough_task_question' and promotable = false and resolved_at is null), string_agg(title, ' | ')
    from public.system_alert where alert_type = 'walkthrough_task_question' and source_entity_id = v_f2::text;
  insert into pr(label, ok) select 'ask: the task row is identical afterwards (status, reviewed_at, assigned_to, updated_at, everything)', to_jsonb(t)::text = snap from public.task t where id = v_f2;
  insert into pr(label, ok) select 'ask: the approval-question trigger did not fire (question_pending_since null)', question_pending_since is null from public.task where id = v_f2;
  v := pg_temp.qstate(v_exec, v_f2);  insert into pr(label, ok, detail) values ('list: leadership sees F2 waiting, mine false', v = 'waiting/false', v);
  v := pg_temp.qstate(v_acct, v_f2);  insert into pr(label, ok, detail) values ('list: the assignee sees mine true', v = 'waiting/true', v);
  v := pg_temp.qstate(v_exec, v_f1);  insert into pr(label, ok, detail) values ('list: a repair with no question shows none', v like 'none/%', v);
  insert into public.task_comment (task_id, author_id, body, created_at) values (v_f2, v_acct, 'Still on it', clock_timestamp());
  v := pg_temp.qstate(v_exec, v_f2);  insert into pr(label, ok, detail) values ('answer rule: a comment by the asker does not answer it', v like 'waiting/%', v);
  v := pg_temp.call_as(v_sub, 'authenticated', format('with i as (insert into public.task_comment (task_id, author_id, body, created_at) values (%L, %L, ''The one off the hallway'', clock_timestamp()) returning 1) select count(*)::text from i', v_f2, v_sub));
  insert into pr(label, ok, detail) values ('answer rule: the submitter can comment as herself (signed-in insert)', v = '1', v);
  v := pg_temp.qstate(v_exec, v_f2);  insert into pr(label, ok, detail) values ('answer rule: after the submitter''s comment it shows answered', v like 'answered/%', v);
  v := pg_temp.call_as(v_exec, 'authenticated', format('select (public.walkthrough_task_ask(%L, %L))->>''ok''', v_f2, 'And is it the water heater itself?'));
  insert into pr(label, ok, detail) values ('ask: leadership may ask on a task it does not hold', v = 'true', v);
  v := pg_temp.qstate(v_exec, v_f2);  insert into pr(label, ok, detail) values ('answer rule: a newer question after the answer is waiting again', v like 'waiting/%', v);
  insert into pr(label, ok) select 'ask: each question made exactly one alert (2 now)', count(*) = 2 from public.system_alert where alert_type = 'walkthrough_task_question' and source_entity_id = v_f2::text;
  -- refusals
  insert into pr(label, ok, detail)
  select x.label, pg_temp.call_as(x.uid, x.rl, format('select (public.walkthrough_task_ask(%L,%L))->>''ok''', x.tk, x.q)) = x.expect, x.label
    from (values ('refused 42501: member who neither holds the task nor is leadership', v_acct, 'authenticated', v_f1, 'Is this fixed?', 'err:42501'),
                 ('refused 42501: the submitter (not in the group)', v_ovs, 'authenticated', v_f2, 'Hello there', 'err:42501'),
                 ('refused 42501: a login with no group role', v_plain, 'authenticated', v_f2, 'Hello there', 'err:42501'),
                 ('refused 42501: anon role', null::uuid, 'anon', v_f2, 'Hello there', 'err:42501'),
                 ('refused: the holder is the submitter (F8)', v_prim, 'authenticated', v_f8, 'Asking myself?', 'false'),
                 ('refused: question too short', v_acct, 'authenticated', v_f2, 'hi', 'false'),
                 ('refused: closed repair (F6)', v_exec, 'authenticated', v_f6, 'Is this fixed?', 'false'),
                 ('refused: no repair row (F3)', v_exec, 'authenticated', v_f3, 'Is this fixed?', 'false')) x(label, uid, rl, tk, q, expect);
  insert into pr(label, ok) select 'refused asks wrote nothing (F1, F3, F6, F8: no question comment, event or alert)',
    (select count(*) from public.task_comment where task_id in (v_f1, v_f3, v_f6, v_f8) and kind = 'question') = 0
    and (select count(*) from public.task_event where task_id in (v_f1, v_f3, v_f6, v_f8) and event = 'question_asked') = 0
    and (select count(*) from public.system_alert where alert_type = 'walkthrough_task_question' and source_entity_id in (v_f1::text, v_f3::text, v_f6::text, v_f8::text)) = 0;
  -- ═══ list + grants + scope ═══
  v := pg_temp.call_as(v_exec, 'authenticated', 'select jsonb_array_length((public.maintenance_repair_list(''all''))->''repairs'')::text');
  insert into pr(label, ok, detail) values ('list: still answers for leadership and returns every repair row', v::int = (select count(*) from public.overseer_repair_state), v);
  insert into pr(label, ok) select 'grants: both functions SECURITY DEFINER; authenticated yes; anon no; public no',
    bool_and(p.prosecdef) and bool_and(has_function_privilege('authenticated', p.oid, 'execute')) and not bool_or(has_function_privilege('anon', p.oid, 'execute'))
    and bool_and(not exists (select 1 from aclexplode(coalesce(p.proacl, acldefault('f', p.proowner))) a where a.grantee = 0))
    from pg_proc p where p.oid in ('public.walkthrough_task_reassign(uuid,uuid)'::regprocedure, 'public.walkthrough_task_ask(uuid,text)'::regprocedure);
  insert into pr(label, ok) select 'scope: the new functions name no money, billing or payout object',
    (pg_get_functiondef('public.walkthrough_task_reassign(uuid,uuid)'::regprocedure) || pg_get_functiondef('public.walkthrough_task_ask(uuid,text)'::regprocedure)) !~* '(invoice|payment|payout|billing|check_register)';

  insert into pr(label, ok) select 'grants: maintenance_repair_list keeps authenticated, no anon, no public',
    has_function_privilege('authenticated', p.oid, 'execute') and not has_function_privilege('anon', p.oid, 'execute')
    and not exists (select 1 from aclexplode(coalesce(p.proacl, acldefault('f', p.proowner))) a where a.grantee = 0)
    from pg_proc p where p.oid = 'public.maintenance_repair_list(text)'::regprocedure;

  select count(*) filter (where ok), count(*) filter (where not ok), string_agg(case when ok then 'PASS  ' else 'FAIL  ' end || label || coalesce(' [' || detail || ']', ''), E'\n' order by n)
    into npass, nfail, rep from pr;
  raise exception E'PROOF RESULT (rolled back): % pass, % fail\n%', npass, nfail, rep;
end
$proof$;
