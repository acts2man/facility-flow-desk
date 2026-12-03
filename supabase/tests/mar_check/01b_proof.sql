-- MAR check proof, part B. Runs directly AFTER the migration text, in the same batch. It always ends in RAISE EXCEPTION, so nothing persists.
-- It borrows real login rows, gives them test roles INSIDE the transaction, and acts through the real `authenticated` / `anon` roles.
-- The report is the text of the final exception: one line per check, then "RESULT: n PASS, m FAIL".
create temp table mc_res (n serial primary key, ok boolean, name text, detail text);
create or replace function pg_temp.chk(p_name text, p_ok boolean, p_detail text default '') returns void language sql as
  $$ insert into mc_res (ok, name, detail) values (coalesce(p_ok, false), p_name, p_detail) $$;
create or replace function pg_temp.callas(p_uid uuid, p_role text, p_sql text) returns jsonb language plpgsql as $$
declare r jsonb;
begin
  perform set_config('request.jwt.claims', case when p_uid is null then '{}' else json_build_object('sub', p_uid, 'role', p_role)::text end, true);
  execute format('set local role %I', p_role);
  begin
    execute p_sql into r;
  exception when others then
    reset role;
    return jsonb_build_object('err', sqlstate, 'msg', sqlerrm);
  end;
  reset role;
  return coalesce(r, '{}'::jsonb);
end $$;
create or replace function pg_temp.dml(p_uid uuid, p_sql text) returns jsonb language plpgsql as $$
declare n bigint;
begin
  perform set_config('request.jwt.claims', json_build_object('sub', p_uid, 'role', 'authenticated')::text, true);
  set local role authenticated;
  begin
    execute p_sql; get diagnostics n = row_count;
  exception when others then
    reset role;
    return jsonb_build_object('err', sqlstate, 'msg', sqlerrm);
  end;
  reset role;
  return jsonb_build_object('rows', n);
end $$;

do $proof$
declare
  ids uuid[]; ems text[]; u_a uuid; u_b uuid; u_lead uuid; u_comp uuid; u_hadm uuid; u_cg uuid; u_none uuid;
  f1 uuid; f2 uuid; mon date; today date; thu date;
  k1 uuid := gen_random_uuid(); kb uuid := gen_random_uuid(); kp uuid := gen_random_uuid();
  r jsonb; c1 uuid; cb uuid; cp uuid; n0 bigint; s text; fn text; tid uuid; wd int; v_u uuid; n1 bigint; d int; ca uuid; ans uuid; t0 record;
begin
  select array_agg(id), array_agg(email) into ids, ems from (
    select id, email from public.user_profile
     where coalesce(is_active, false) and email is not null and role is distinct from 'admin'
       and lower(email) not in (select lower(user_email) from public.functional_assignment where assigned_role = 'app_manager')
     order by created_at, id limit 7) s;
  u_a := ids[1]; u_b := ids[2]; u_lead := ids[3]; u_comp := ids[4]; u_hadm := ids[5]; u_cg := ids[6]; u_none := ids[7];
  delete from public.functional_assignment where lower(user_email) = any (select lower(x) from unnest(ems) x);
  insert into public.functional_assignment (user_email, assigned_role) values
    (ems[1], 'home_overseer'), (ems[2], 'home_overseer'), (ems[3], 'executive_director'), (ems[4], 'compliance_manager'),
    (ems[5], 'home_admin'), (ems[6], 'caregiver');
  select id into f1 from public.facility where facility_type = 'main' and status = 'active' and home_number ~ '^\d+$' order by home_number::int limit 1;
  select id into f2 from public.facility where facility_type = 'main' and status = 'active' and home_number ~ '^\d+$' order by home_number::int desc limit 1;
  delete from public.user_facility_access where user_id = any (ids) or lower(coalesce(user_email, '')) = any (select lower(x) from unnest(ems) x);
  insert into public.user_facility_access (user_id, user_email, facility_id) values (u_a, ems[1], f1), (u_b, ems[2], f2);
  insert into public.overseer_practice_access (user_id) values (u_a) on conflict do nothing;
  today := public.overseer__today(); mon := public.overseer__week_start(today); thu := public.overseer__thursday(mon);
  wd := extract(isodow from today)::int;
  -- rules for this proof (inside the transaction only): the window opens Monday, the first check week is two weeks ago
  insert into public.overseer_rule (key, value) values ('rhythm.mar_check', jsonb_build_object('weekday', 3, 'window_start_weekday', 1, 'holiday_shift', 'next', 'late1', 1, 'late2', 2))
    on conflict (key) do update set value = excluded.value;
  insert into public.overseer_rule (key, value) values ('mar_check_first_week', to_jsonb((mon - 14)::text))
    on conflict (key) do update set value = excluded.value;
  perform pg_temp.chk('setup: today ' || today || ', this Monday ' || mon || ', Thursday due date ' || thu, f1 is not null and f2 is not null and f1 <> f2 and u_none is not null);

  -- the five questions, exact
  select string_agg(question_text, ' | ' order by sort) into s from public.mar_check_item;
  perform pg_temp.chk('questions seeded exactly', s = 'what is on-site matches the med list | quantity left matches the dosage that should remain | nothing is expired | old prescriptions are disposed of | Fewest days of supply left on any medication in this home', s);
  perform pg_temp.chk('exactly 5 questions', (select count(*) from public.mar_check_item) = 5);
  r := pg_temp.callas(u_a, 'authenticated', 'select public.mar_check_items_list()');
  perform pg_temp.chk('items list to overseer: ok, 5 items, in order', (r->>'ok')::boolean and jsonb_array_length(r->'items') = 5 and r->'items'->0->>'code' = 'MAR1' and r->'items'->4->>'code' = 'MAR5'
    and r->'items'->4->>'answer_kind' = 'days' and r->'items'->0->>'answer_kind' = 'choice', r::text);
  r := pg_temp.callas(u_lead, 'authenticated', 'select public.mar_check_items_list()');
  perform pg_temp.chk('items list to leadership: ok', (r->>'ok')::boolean, r::text);
  r := pg_temp.callas(u_cg, 'authenticated', 'select public.mar_check_items_list()');
  perform pg_temp.chk('items list to caregiver: 42501', r->>'err' = '42501', r::text);
  r := pg_temp.callas(u_hadm, 'authenticated', 'select public.mar_check_items_list()');
  perform pg_temp.chk('items list to home admin: 42501', r->>'err' = '42501', r::text);

  -- (a) access grid
  r := pg_temp.callas(u_a, 'authenticated', format('select public.mar_check_start(%L, %L, %L)', f1, mon, k1));
  c1 := (r->'mar_check'->>'id')::uuid;
  perform pg_temp.chk('overseer A starts a check on her own home', (r->>'ok')::boolean and c1 is not null and r->'mar_check'->>'status' = 'draft', r::text);
  perform pg_temp.chk('due_date on the check = overseer__thursday(week)', (r->'mar_check'->>'due_date')::date = thu, r::text);
  r := pg_temp.callas(u_a, 'authenticated', format('select public.mar_check_start(%L, %L, %L)', f1, mon, k1));
  perform pg_temp.chk('same request key returns the same check', (r->'mar_check'->>'id')::uuid = c1, r::text);
  r := pg_temp.callas(u_a, 'authenticated', format('select public.mar_check_start(%L, %L, %L)', f1, mon, gen_random_uuid()));
  perform pg_temp.chk('a second key for the same home and week returns the first', (r->'mar_check'->>'id')::uuid = c1, r::text);
  perform pg_temp.chk('only one live row for that home and week', (select count(*) from public.mar_check where facility_id = f1 and week_start = mon) = 1);
  r := pg_temp.callas(u_a, 'authenticated', format('select public.mar_check_start(%L, %L, %L)', f2, mon, gen_random_uuid()));
  perform pg_temp.chk('overseer A on home B: 42501', r->>'err' = '42501', r::text);
  r := pg_temp.callas(u_b, 'authenticated', format('select public.mar_check_start(%L, %L, %L)', f1, mon, gen_random_uuid()));
  perform pg_temp.chk('overseer B on home A: 42501', r->>'err' = '42501', r::text);
  r := pg_temp.callas(u_a, 'authenticated', format('select public.mar_check_start(%L, %L, %L)', f2, mon, k1));
  perform pg_temp.chk('a request key reused for another home is refused, never returns another home''s check', r->>'err' = '42501', r::text);
  foreach s in array array['lead', 'comp', 'hadm', 'cg', 'none'] loop
    v_u := case s when 'lead' then u_lead when 'comp' then u_comp when 'hadm' then u_hadm when 'cg' then u_cg else u_none end;
    r := pg_temp.callas(v_u, 'authenticated', format('select public.mar_check_start(%L, %L, %L)', f1, mon, gen_random_uuid()));
    perform pg_temp.chk('start refused for ' || s || ': 42501', r->>'err' = '42501', r::text);
  end loop;
  r := pg_temp.callas(null, 'authenticated', format('select public.mar_check_start(%L, %L, %L)', f1, mon, gen_random_uuid()));
  perform pg_temp.chk('signed in with no identity: 42501', r->>'err' = '42501', r::text);
  r := pg_temp.callas(null, 'anon', format('select public.mar_check_start(%L, %L, %L)', f1, mon, gen_random_uuid()));
  perform pg_temp.chk('anon calling start: 42501', r->>'err' = '42501', r::text);
  r := pg_temp.callas(null, 'anon', format('select public.mar_check_get(%L)', c1));
  perform pg_temp.chk('anon calling get: 42501', r->>'err' = '42501', r::text);
  r := pg_temp.callas(u_lead, 'authenticated', format('select public.mar_check_get(%L)', c1));
  perform pg_temp.chk('leadership reads A''s check', (r->>'ok')::boolean, r::text);
  r := pg_temp.callas(u_comp, 'authenticated', format('select public.mar_check_get(%L)', c1));
  perform pg_temp.chk('Team Lead reads A''s check', (r->>'ok')::boolean, r::text);
  r := pg_temp.callas(u_lead, 'authenticated', format('select public.mar_check_save(%L, %L::jsonb)', c1, '[{"item_code":"MAR1","status":"met"}]'));
  perform pg_temp.chk('leadership save: 42501 (read only)', r->>'err' = '42501', r::text);
  r := pg_temp.callas(u_lead, 'authenticated', format('select public.mar_check_submit(%L)', c1));
  perform pg_temp.chk('leadership submit: 42501 (read only)', r->>'err' = '42501', r::text);
  r := pg_temp.callas(u_b, 'authenticated', format('select public.mar_check_get(%L)', c1));
  perform pg_temp.chk('overseer B reading A''s check: 42501', r->>'err' = '42501', r::text);
  r := pg_temp.callas(u_b, 'authenticated', format('select public.mar_check_save(%L, %L::jsonb)', c1, '[{"item_code":"MAR1","status":"met"}]'));
  perform pg_temp.chk('overseer B saving A''s check: 42501', r->>'err' = '42501', r::text);
  r := pg_temp.callas(u_cg, 'authenticated', format('select public.mar_check_get(%L)', c1));
  perform pg_temp.chk('caregiver get: 42501', r->>'err' = '42501', r::text);
  r := pg_temp.callas(u_hadm, 'authenticated', format('select public.mar_check_get(%L)', c1));
  perform pg_temp.chk('home admin get: 42501', r->>'err' = '42501', r::text);
  r := pg_temp.callas(u_hadm, 'authenticated', format('select public.mar_check_save(%L, %L::jsonb)', c1, '[{"item_code":"MAR1","status":"met"}]'));
  perform pg_temp.chk('home admin save: 42501', r->>'err' = '42501', r::text);
  r := pg_temp.callas(u_cg, 'authenticated', format('select public.mar_check_submit(%L)', c1));
  perform pg_temp.chk('caregiver submit: 42501', r->>'err' = '42501', r::text);

  -- (b) submit rules
  r := pg_temp.callas(u_a, 'authenticated', format('select public.mar_check_submit(%L)', c1));
  perform pg_temp.chk('submit with no answers: answer_missing (all five)', r->>'code' = 'answer_missing' and jsonb_array_length(r->'missing') = 5 and (r->>'ok')::boolean is false, r::text);
  r := pg_temp.callas(u_a, 'authenticated', format('select public.mar_check_save(%L, %L::jsonb)', c1,
    '[{"item_code":"MAR1","status":"met"},{"item_code":"MAR2","status":"needs_attention","note":"Count is two short"},{"item_code":"MAR3","status":"not_met"},{"item_code":"MAR4","status":"met"}]'));
  perform pg_temp.chk('save four answers', (r->>'ok')::boolean and (r->>'saved')::int = 4, r::text);
  r := pg_temp.callas(u_a, 'authenticated', format('select public.mar_check_submit(%L)', c1));
  perform pg_temp.chk('submit with four answers: answer_missing, names MAR5', r->>'code' = 'answer_missing' and r->'missing' = '["MAR5"]'::jsonb, r::text);
  perform pg_temp.chk('no task made by a refused submit', (select count(*) from public.task where task_type = 'mar_check_item') = 0);
  perform pg_temp.chk('check is still a draft after a refused submit', (select status from public.mar_check where id = c1) = 'draft');
  r := pg_temp.callas(u_a, 'authenticated', format('select public.mar_check_save(%L, %L::jsonb)', c1, '[{"item_code":"MAR5","days":10,"note":"Only 10 days left"},{"item_code":"MAR2","status":"needs_attention","note":"Count is two short"}]'));
  perform pg_temp.chk('save the fifth answer and re-save the second', (r->>'ok')::boolean, r::text);
  perform pg_temp.chk('five answer rows, no duplicates', (select count(*) from public.mar_check_answer where mar_check_id = c1) = 5);
  r := pg_temp.callas(u_a, 'authenticated', format('select public.mar_check_submit(%L)', c1));
  perform pg_temp.chk('submit: ok, 3 tasks (2 needs_attention + 1 not_met)', (r->>'ok')::boolean and (r->>'tasks_created')::int = 3 and (r->>'already_submitted')::boolean is false, r::text);
  perform pg_temp.chk('met answers made no task', (select count(*) from public.mar_check_answer where mar_check_id = c1 and status = 'met' and task_id is not null) = 0);
  perform pg_temp.chk('exactly one task per flagged answer, and each answer points at its task',
    (select count(*) from public.mar_check_answer where mar_check_id = c1 and status in ('needs_attention', 'not_met') and task_id is not null) = 3
    and (select count(*) from public.task where task_type = 'mar_check_item') = 3);
  perform pg_temp.chk('tasks: assignee is the overseer, due TODAY (Pacific, the day of the check), source auto, status pending, home set',
    (select count(*) from public.task where task_type = 'mar_check_item' and assigned_to = u_a and due_date = today and source = 'auto' and status = 'pending' and facility_id = f1) = 3);
  perform pg_temp.chk('tasks are NOT due on the Thursday (unless today is the Thursday)',
    (select count(*) from public.task where task_type = 'mar_check_item' and due_date <> today) = 0 and (today = thu or (select count(*) from public.task where task_type = 'mar_check_item' and due_date = thu) = 0));
  perform pg_temp.chk('task text: Medications category and the question',
    (select bool_and(description like 'Category: Medications%' and title like 'MAR check: %') from public.task where task_type = 'mar_check_item'));
  perform pg_temp.chk('one created event per task', (select count(*) from public.task_event e join public.task t on t.id = e.task_id where t.task_type = 'mar_check_item' and e.event = 'created') = 3);
  r := pg_temp.callas(u_a, 'authenticated', format('select public.mar_check_submit(%L)', c1));
  perform pg_temp.chk('second submit: ok, already_submitted, no new task', (r->>'ok')::boolean and (r->>'already_submitted')::boolean and (r->>'tasks_created')::int = 0
    and (select count(*) from public.task where task_type = 'mar_check_item') = 3, r::text);
  r := pg_temp.callas(u_a, 'authenticated', format('select public.mar_check_save(%L, %L::jsonb)', c1, '[{"item_code":"MAR1","status":"not_met"}]'));
  perform pg_temp.chk('save after submit: already_submitted', r->>'code' = 'already_submitted', r::text);
  perform pg_temp.chk('the submitted answer was not changed', (select status from public.mar_check_answer where mar_check_id = c1 and item_code = 'MAR1') = 'met');

  -- all met: no task
  r := pg_temp.callas(u_b, 'authenticated', format('select public.mar_check_start(%L, %L, %L)', f2, mon, kb));
  cb := (r->'mar_check'->>'id')::uuid;
  r := pg_temp.callas(u_b, 'authenticated', format('select public.mar_check_save(%L, %L::jsonb)', cb,
    '[{"item_code":"MAR1","status":"met"},{"item_code":"MAR2","status":"met"},{"item_code":"MAR3","status":"met"},{"item_code":"MAR4","status":"met"},{"item_code":"MAR5","days":20}]'));
  r := pg_temp.callas(u_b, 'authenticated', format('select public.mar_check_submit(%L)', cb));
  perform pg_temp.chk('all five met: submit ok and zero tasks', (r->>'ok')::boolean and (r->>'tasks_created')::int = 0 and (select count(*) from public.task where task_type = 'mar_check_item') = 3, r::text);

  -- Practice: no task
  n0 := (select count(*) from public.task);
  r := pg_temp.callas(u_a, 'authenticated', format('select public.mar_check_start(NULL, %L, %L)', mon, kp));
  cp := (r->'mar_check'->>'id')::uuid;
  perform pg_temp.chk('practice start: facility NULL and is_practice', (r->>'ok')::boolean and (r->'mar_check'->>'is_practice')::boolean and r->'mar_check'->>'facility_id' is null, r::text);
  r := pg_temp.callas(u_b, 'authenticated', format('select public.mar_check_start(NULL, %L, %L)', mon, gen_random_uuid()));
  perform pg_temp.chk('practice without practice access: 42501', r->>'err' = '42501', r::text);
  r := pg_temp.callas(u_a, 'authenticated', format('select public.mar_check_save(%L, %L::jsonb)', cp,
    '[{"item_code":"MAR1","status":"not_met"},{"item_code":"MAR2","status":"not_met"},{"item_code":"MAR3","status":"needs_attention"},{"item_code":"MAR4","status":"not_met"},{"item_code":"MAR5","days":3}]'));
  n1 := (select count(*) from public.system_alert);
  r := pg_temp.callas(u_a, 'authenticated', format('select public.mar_check_submit(%L)', cp));
  perform pg_temp.chk('practice submit: ok, practice, zero tasks, five flagged answers previewed', (r->>'ok')::boolean and (r->>'practice')::boolean and (r->>'tasks_created')::int = 0 and jsonb_array_length(r->'tasks') = 5, r::text);
  perform pg_temp.chk('practice added no task row at all', (select count(*) from public.task) = n0);
  perform pg_temp.chk('practice with 3 days left: the preview says urgent, but NO alert row is written', (r->'tasks'->4->>'urgent')::boolean and (r->>'urgent_alerts')::int = 0 and (select count(*) from public.system_alert) = n1, r::text);
  r := pg_temp.callas(u_lead, 'authenticated', format('select public.mar_check_get(%L)', cp));
  perform pg_temp.chk('leadership cannot read a Practice check', r->>'err' = '42501', r::text);

  -- save validation (nothing partial is written), on a fresh Practice draft
  r := pg_temp.callas(u_a, 'authenticated', format('select public.mar_check_start(NULL, %L, %L)', mon, gen_random_uuid()));
  c1 := (r->'mar_check'->>'id')::uuid;
  r := pg_temp.callas(u_a, 'authenticated', format('select public.mar_check_save(%L, %L::jsonb)', c1, '[{"item_code":"MAR1","status":"na"}]'));
  perform pg_temp.chk('status na is not allowed here: status_not_allowed', r->>'code' = 'status_not_allowed', r::text);
  r := pg_temp.callas(u_a, 'authenticated', format('select public.mar_check_save(%L, %L::jsonb)', c1, '[{"item_code":"MAR1","status":"maybe"}]'));
  perform pg_temp.chk('unknown status: status_not_allowed', r->>'code' = 'status_not_allowed', r::text);
  r := pg_temp.callas(u_a, 'authenticated', format('select public.mar_check_save(%L, %L::jsonb)', c1, '[{"item_code":"MAR9","status":"met"}]'));
  perform pg_temp.chk('unknown question: unknown_item', r->>'code' = 'unknown_item', r::text);
  r := pg_temp.callas(u_a, 'authenticated', format('select public.mar_check_save(%L, %L::jsonb)', c1, jsonb_build_array(jsonb_build_object('item_code', 'MAR1', 'status', 'met', 'note', repeat('x', 2001)))::text));
  perform pg_temp.chk('note over 2000 characters: invalid_value', r->>'code' = 'invalid_value', r::text);
  r := pg_temp.callas(u_a, 'authenticated', format('select public.mar_check_save(%L, %L::jsonb)', c1, '[{"item_code":"MAR1","status":"met"},{"item_code":"MAR2","status":"na"}]'));
  perform pg_temp.chk('a refused payload writes nothing (the valid first entry was not saved)', r->>'code' = 'status_not_allowed' and (select count(*) from public.mar_check_answer where mar_check_id = c1) = 0, r::text);
  r := pg_temp.callas(u_a, 'authenticated', format('select public.mar_check_save(%L, %L::jsonb)', c1, '{"item_code":"MAR1"}'));
  perform pg_temp.chk('answers that are not a list: 22023', r->>'err' = '22023', r::text);
  r := pg_temp.callas(u_a, 'authenticated', format('select public.mar_check_save(%L, %L::jsonb)', gen_random_uuid(), '[]'));
  perform pg_temp.chk('save on a check that does not exist: 42501', r->>'err' = '42501', r::text);

  -- (c) the task guard
  select t.id::text into fn from public.task t where t.task_type = 'mar_check_item' and t.assigned_to = u_a order by t.title limit 1;
  tid := fn::uuid;
  r := pg_temp.dml(u_cg, format('insert into public.task (task_type, title, assigned_to, status) values (''mar_check_item'', ''x'', %L, ''pending'')', u_cg));
  perform pg_temp.chk('guard: browser insert of a MAR check task refused (42501)', r->>'err' = '42501', r::text);
  r := pg_temp.dml(u_a, format('insert into public.task (task_type, title, assigned_to, status) values (''mar_check_item'', ''x'', %L, ''pending'')', u_a));
  perform pg_temp.chk('guard: even the overseer cannot insert one (42501)', r->>'err' = '42501', r::text);
  r := pg_temp.dml(u_a, format('delete from public.task where id = %L', tid));
  perform pg_temp.chk('guard: browser delete refused (42501)', r->>'err' = '42501', r::text);
  perform pg_temp.chk('guard: the task still exists after the delete attempt', exists (select 1 from public.task where id = tid));
  r := pg_temp.dml(u_a, format('update public.task set due_date = due_date + 1 where id = %L', tid));
  perform pg_temp.chk('guard: assignee cannot move the due date (42501)', r->>'err' = '42501', r::text);
  r := pg_temp.dml(u_a, format('update public.task set assigned_to = %L where id = %L', u_b, tid));
  perform pg_temp.chk('guard: assignee cannot reassign (42501)', r->>'err' = '42501', r::text);
  r := pg_temp.dml(u_a, format('update public.task set title = ''changed'' where id = %L', tid));
  perform pg_temp.chk('guard: assignee cannot rename (42501)', r->>'err' = '42501', r::text);
  r := pg_temp.dml(u_lead, format('update public.task set status = ''submitted'' where id = %L', tid));
  perform pg_temp.chk('guard: a non-assignee (leadership) cannot change it (42501, or the row is hidden from her and unchanged)',
    (r->>'err' = '42501' or (r->>'rows')::int = 0) and (select status from public.task where id = tid) = 'pending', r::text);
  r := pg_temp.dml(u_cg, format('update public.task set status = ''submitted'' where id = %L', tid));
  perform pg_temp.chk('guard: a caregiver cannot change it (42501, or hidden and unchanged)',
    (r->>'err' = '42501' or (r->>'rows')::int = 0) and (select status from public.task where id = tid) = 'pending', r::text);
  r := pg_temp.dml(u_a, format('update public.task set status = ''submitted'' where id = %L', tid));
  perform pg_temp.chk('guard: the assignee CAN change the status', (r->>'rows')::int = 1 and (select status from public.task where id = tid) = 'submitted', r::text);
  r := pg_temp.dml(u_cg, 'insert into public.task (task_type, title, assigned_to, status) values (''manual'', ''other task'', null, ''pending'')');
  perform pg_temp.chk('guard: another task type is not stopped by this guard (insert)', coalesce(r->>'msg', '') not like 'MAR check tasks%', r::text);
  r := pg_temp.dml(u_cg, 'delete from public.task where task_type = ''manual''');
  perform pg_temp.chk('guard: another task type is not stopped by this guard (delete)', coalesce(r->>'msg', '') not like 'MAR check tasks%', r::text);
  perform pg_temp.chk('Slice 1 guard FUNCTION is identical before and after (md5 of its definition)',
    (select v from mc_before where k = 'guard_fn') = md5(pg_get_functiondef('public.task_walkthrough_item_guard()'::regprocedure)),
    (select v from mc_before where k = 'guard_fn'));
  perform pg_temp.chk('Slice 1 guard TRIGGER is identical before and after',
    (select v from mc_before where k = 'guard_trigger') = (select string_agg(pg_get_triggerdef(t.oid), ' | ' order by t.tgname) from pg_trigger t
       where t.tgrelid = 'public.task'::regclass and t.tgname = 'trg_task_walkthrough_item_guard' and not t.tgisinternal),
    (select v from mc_before where k = 'guard_trigger'));
  perform pg_temp.chk('the only new trigger on task is trg_task_mar_check_item_guard',
    (select string_agg(t.tgname, ',' order by t.tgname) from pg_trigger t where t.tgrelid = 'public.task'::regclass and not t.tgisinternal)
      = (select string_agg(x, ',' order by x) from unnest(string_to_array((select v from mc_before where k = 'task_triggers'), ',') || array['trg_task_mar_check_item_guard']) x),
    (select string_agg(t.tgname, ',' order by t.tgname) from pg_trigger t where t.tgrelid = 'public.task'::regclass and not t.tgisinternal));

  -- (d) the window
  r := pg_temp.callas(u_a, 'authenticated', format('select public.mar_check_start(%L, %L, %L)', f1, mon + 1, gen_random_uuid()));
  perform pg_temp.chk('non-Monday week_start: wrong_week', r->>'code' = 'wrong_week', r::text);
  r := pg_temp.callas(u_a, 'authenticated', format('select public.mar_check_start(%L, %L, %L)', f1, mon - 21, gen_random_uuid()));
  perform pg_temp.chk('week before mar_check_first_week: window_closed (first-week sentence)', r->>'code' = 'window_closed' and r->>'error' like 'The MAR check starts the week of%', r::text);
  r := pg_temp.callas(u_a, 'authenticated', format('select public.mar_check_start(NULL, %L, %L)', mon - 21, gen_random_uuid()));
  -- Practice is exempt from the first-week rule and the window (owner decision). A real home one line above is still refused.
  perform pg_temp.chk('PRACTICE: a week before mar_check_first_week OPENS (exempt); the same week on a real home was refused just above',
    (r->>'ok')::boolean and (r->'mar_check'->>'is_practice')::boolean and (r->'mar_check'->>'week_start')::date = mon - 21, r::text);
  r := pg_temp.callas(u_a, 'authenticated', format('select public.mar_check_start(NULL, %L, %L)', mon - 7, gen_random_uuid()));
  perform pg_temp.chk('PRACTICE: last week (window over) opens', (r->>'ok')::boolean, r::text);
  r := pg_temp.callas(u_a, 'authenticated', format('select public.mar_check_start(NULL, %L, %L)', mon + 7, gen_random_uuid()));
  perform pg_temp.chk('PRACTICE: next week (not open yet) opens', (r->>'ok')::boolean, r::text);
  r := pg_temp.callas(u_a, 'authenticated', format('select public.mar_check_start(NULL, %L, %L)', mon - 20, gen_random_uuid()));
  perform pg_temp.chk('PRACTICE: a non-Monday is still wrong_week', r->>'code' = 'wrong_week', r::text);
  r := pg_temp.callas(u_a, 'authenticated', format('select public.mar_check_start(%L, %L, %L)', f1, mon - 7, gen_random_uuid()));
  perform pg_temp.chk('last week (after first week, window over): window_closed (closed sentence)', r->>'code' = 'window_closed' and r->>'error' like 'The window for this week%', r::text);
  r := pg_temp.callas(u_a, 'authenticated', format('select public.mar_check_start(%L, %L, %L)', f1, mon + 7, gen_random_uuid()));
  perform pg_temp.chk('next week (not open yet): window_closed (opens-on sentence)', r->>'code' = 'window_closed' and r->>'error' like 'This week''s MAR check opens on%', r::text);
  perform pg_temp.chk('refused real-home starts created no row', (select count(*) from public.mar_check where not is_practice and week_start in (mon + 7, mon - 7, mon - 21)) = 0);
  -- save after the window closed: move a real draft to last week
  -- A Practice draft moved to last week still saves (exempt); then the REAL home check (reset to a draft in this rolled-back batch) is refused.
  r := pg_temp.callas(u_a, 'authenticated', format('select public.mar_check_start(NULL, %L, %L)', mon, gen_random_uuid()));
  cp := (r->'mar_check'->>'id')::uuid;
  update public.mar_check set week_start = mon - 7 where id = cp;
  r := pg_temp.callas(u_a, 'authenticated', format('select public.mar_check_save(%L, %L::jsonb)', cp, '[{"item_code":"MAR1","status":"met"}]'));
  perform pg_temp.chk('PRACTICE: save after the window closed is allowed', (r->>'ok')::boolean, r::text);
  update public.mar_check set week_start = mon - 21 where id = cp;
  r := pg_temp.callas(u_a, 'authenticated', format('select public.mar_check_save(%L, %L::jsonb)', cp, '[{"item_code":"MAR2","status":"met"}]'));
  perform pg_temp.chk('PRACTICE: save for a week before the first allowed week is allowed', (r->>'ok')::boolean, r::text);
  select id into c1 from public.mar_check where overseer_id = u_a and facility_id = f1 and week_start = mon and not is_practice and status <> 'cancelled';
  update public.mar_check set status = 'draft', submitted_at = null where id = c1;
  update public.mar_check set week_start = mon - 7 where id = c1;
  r := pg_temp.callas(u_a, 'authenticated', format('select public.mar_check_save(%L, %L::jsonb)', c1, '[{"item_code":"MAR1","status":"met"}]'));
  perform pg_temp.chk('save after the window closed: window_closed', r->>'code' = 'window_closed', r::text);
  r := pg_temp.callas(u_a, 'authenticated', format('select public.mar_check_get(%L)', c1));
  perform pg_temp.chk('reading is never window-gated', (r->>'ok')::boolean, r::text);
  update public.mar_check set week_start = mon where id = c1;
  -- window_start_weekday: the window opens later in the week
  if wd < 7 then
    update public.overseer_rule set value = jsonb_build_object('weekday', 3, 'window_start_weekday', wd + 1, 'holiday_shift', 'next', 'late1', 1, 'late2', 2) where key = 'rhythm.mar_check';
    r := pg_temp.callas(u_a, 'authenticated', format('select public.mar_check_start(NULL, %L, %L)', mon, gen_random_uuid()));
    perform pg_temp.chk('PRACTICE: window opens tomorrow: Practice start is still allowed today', (r->>'ok')::boolean, r::text);
    r := pg_temp.callas(u_a, 'authenticated', format('select public.mar_check_start(%L, %L, %L)', f1, mon, gen_random_uuid()));
    perform pg_temp.chk('window opens tomorrow: real-home start refused today (opens-on sentence)', r->>'code' = 'window_closed' and r->>'error' like 'This week''s MAR check opens on%', r::text);
    r := pg_temp.callas(u_a, 'authenticated', format('select public.mar_check_save(%L, %L::jsonb)', c1, '[{"item_code":"MAR1","status":"met"}]'));
    perform pg_temp.chk('window opens tomorrow: save refused today too', r->>'code' = 'window_closed', r::text);
    update public.overseer_rule set value = jsonb_build_object('weekday', 3, 'window_start_weekday', wd, 'holiday_shift', 'next', 'late1', 1, 'late2', 2) where key = 'rhythm.mar_check';
    r := pg_temp.callas(u_a, 'authenticated', format('select public.mar_check_save(%L, %L::jsonb)', c1, '[{"item_code":"MAR1","status":"met"}]'));
    perform pg_temp.chk('window opens today: save allowed', (r->>'ok')::boolean, r::text);
  else
    perform pg_temp.chk('window-opens-tomorrow case skipped (today is Sunday)', true);
  end if;
  -- the first-week rule sits exactly on this Monday
  update public.overseer_rule set value = to_jsonb(mon::text) where key = 'mar_check_first_week';
  r := pg_temp.callas(u_a, 'authenticated', format('select public.mar_check_save(%L, %L::jsonb)', c1, '[{"item_code":"MAR2","status":"met"}]'));
  perform pg_temp.chk('first week = this Monday: this week is allowed', (r->>'ok')::boolean, r::text);
  update public.overseer_rule set value = to_jsonb((mon + 7)::text) where key = 'mar_check_first_week';
  r := pg_temp.callas(u_a, 'authenticated', format('select public.mar_check_start(NULL, %L, %L)', mon, gen_random_uuid()));
  perform pg_temp.chk('PRACTICE: first week = next Monday: Practice for this week still opens', (r->>'ok')::boolean, r::text);
  r := pg_temp.callas(u_a, 'authenticated', format('select public.mar_check_start(%L, %L, %L)', f1, mon, gen_random_uuid()));
  perform pg_temp.chk('first week = next Monday: this week is refused on a real home (first-week sentence)', r->>'code' = 'window_closed' and r->>'error' like 'The MAR check starts the week of%', r::text);
  delete from public.overseer_rule where key = 'mar_check_first_week';
  r := pg_temp.callas(u_a, 'authenticated', format('select public.mar_check_start(NULL, %L, %L)', mon, gen_random_uuid()));
  perform pg_temp.chk('PRACTICE: rule missing: Practice still opens', (r->>'ok')::boolean, r::text);
  r := pg_temp.callas(u_a, 'authenticated', format('select public.mar_check_start(%L, %L, %L)', f1, mon, gen_random_uuid()));
  perform pg_temp.chk('rule missing: real home refused (fails closed)', r->>'code' = 'window_closed' and r->>'error' = 'The MAR check has not started yet.', r::text);
  -- M2 names start and save only: a complete draft can still be submitted after its window closed
  update public.overseer_rule set value = to_jsonb((mon - 14)::text) where key = 'mar_check_first_week';
  if not exists (select 1 from public.overseer_rule where key = 'mar_check_first_week') then
    insert into public.overseer_rule (key, value) values ('mar_check_first_week', to_jsonb((mon - 14)::text));
  end if;
  update public.mar_check set week_start = mon - 7 where id = c1;
  insert into public.mar_check_answer (mar_check_id, item_code, status) select c1, code, 'met' from public.mar_check_item on conflict do nothing;
  r := pg_temp.callas(u_a, 'authenticated', format('select public.mar_check_submit(%L)', c1));
  perform pg_temp.chk('submit of a complete draft after its window closed is allowed (M2 gates start and save only)', (r->>'ok')::boolean, r::text);

  -- (e2) question 5 is a number: the database computes the answer, urgent under 7 days, tasks due today, one alert per urgent answer
  -- number validation, on a fresh Practice draft (nothing partial is written)
  r := pg_temp.callas(u_a, 'authenticated', format('select public.mar_check_start(NULL, %L, %L)', mon, gen_random_uuid()));
  c1 := (r->'mar_check'->>'id')::uuid;
  foreach s in array array['""', 'null', '"abc"', '12.5', '"12.5"', '-1', '"-1"', '"1e3"', '3651', '"12 days"', 'true', '[]', '{}'] loop
    r := pg_temp.callas(u_a, 'authenticated', format('select public.mar_check_save(%L, %L::jsonb)', c1,
      '[{"item_code":"MAR1","status":"met"},{"item_code":"MAR5","days":' || s || '}]'));
    perform pg_temp.chk('days = ' || s || ': invalid_value, nothing written', r->>'code' = 'invalid_value' and r->>'error' = 'Enter a whole number of days, 0 or more.'
      and (select count(*) from public.mar_check_answer where mar_check_id = c1) = 0, r::text);
  end loop;
  r := pg_temp.callas(u_a, 'authenticated', format('select public.mar_check_save(%L, %L::jsonb)', c1, '[{"item_code":"MAR5","status":"met"}]'));
  perform pg_temp.chk('days key missing (only a status sent): invalid_value', r->>'code' = 'invalid_value', r::text);
  foreach s in array array['12', '"12"', '" 12 "', '0', '3650', '"007"'] loop
    r := pg_temp.callas(u_a, 'authenticated', format('select public.mar_check_save(%L, %L::jsonb)', c1, '[{"item_code":"MAR5","days":' || s || '}]'));
    perform pg_temp.chk('days = ' || s || ' is accepted', (r->>'ok')::boolean, r::text);
  end loop;
  r := pg_temp.callas(u_a, 'authenticated', format('select public.mar_check_save(%L, %L::jsonb)', c1, '[{"item_code":"MAR5","status":"met","days":3}]'));
  perform pg_temp.chk('a status sent with the number is ignored: 3 days is No and urgent', (select status = 'not_met' and urgent and days_left = 3 from public.mar_check_answer where mar_check_id = c1 and item_code = 'MAR5'));
  r := pg_temp.callas(u_a, 'authenticated', format('select public.mar_check_save(%L, %L::jsonb)', c1, '[{"item_code":"MAR1","status":"met","days":2}]'));
  perform pg_temp.chk('a number sent to a Yes/No question is ignored', (select days_left is null and not urgent and status = 'met' from public.mar_check_answer where mar_check_id = c1 and item_code = 'MAR1'));
  r := pg_temp.callas(u_a, 'authenticated', format('select public.mar_check_get(%L)', c1));
  perform pg_temp.chk('get returns days and urgent for the number answer', (select (x->>'days')::int = 3 and (x->>'urgent')::boolean from jsonb_array_elements(r->'answers') x where x->>'item_code' = 'MAR5'), r::text);

  -- thresholds, end to end on a REAL home (each round: cancel the home's check for this week, start, save, submit)
  foreach d in array array[15, 14, 7, 6, 0] loop
    update public.mar_check set status = 'cancelled' where overseer_id = u_a and facility_id = f1 and week_start = mon and status <> 'cancelled';
    r := pg_temp.callas(u_a, 'authenticated', format('select public.mar_check_start(%L, %L, %L)', f1, mon, gen_random_uuid()));
    ca := (r->'mar_check'->>'id')::uuid;
    perform pg_temp.chk('days ' || d || ': a real-home check started', (r->>'ok')::boolean and ca is not null, r::text);
    r := pg_temp.callas(u_a, 'authenticated', format('select public.mar_check_save(%L, %L::jsonb)', ca,
      '[{"item_code":"MAR1","status":"met"},{"item_code":"MAR2","status":"met"},{"item_code":"MAR3","status":"met"},{"item_code":"MAR4","status":"met"},{"item_code":"MAR5","days":' || d || '}]'));
    perform pg_temp.chk('days ' || d || ': saved', (r->>'ok')::boolean, r::text);
    select a.id, a.status, a.urgent into t0 from public.mar_check_answer a where a.mar_check_id = ca and a.item_code = 'MAR5';
    ans := t0.id;
    perform pg_temp.chk('days ' || d || ' is stored as ' || case when d >= 15 then 'met' when d >= 7 then 'needs_attention' else 'not_met' end
      || case when d < 7 then ' and urgent' else ' and not urgent' end,
      t0.status = case when d >= 15 then 'met' when d >= 7 then 'needs_attention' else 'not_met' end and t0.urgent = (d < 7));
    r := pg_temp.callas(u_a, 'authenticated', format('select public.mar_check_submit(%L)', ca));
    perform pg_temp.chk('days ' || d || ': submit ok', (r->>'ok')::boolean, r::text);
    if d >= 15 then
      perform pg_temp.chk('days ' || d || ' (15 or more): Yes, so NO task and NO alert', (r->>'tasks_created')::int = 0 and (r->>'urgent_alerts')::int = 0
        and not exists (select 1 from public.mar_check_answer where id = ans and task_id is not null)
        and not exists (select 1 from public.system_alert where source_entity_id = ans::text), r::text);
    else
      perform pg_temp.chk('days ' || d || ': ONE task, due TODAY (the day of the check), not the Thursday unless today is Thursday',
        (r->>'tasks_created')::int = 1
        and (select t.due_date = today and t.assigned_to = u_a and t.task_type = 'mar_check_item' and t.source = 'auto' and t.facility_id = f1
                    and t.title = 'MAR check: Fewest days of supply left on any medication in this home'
                    and t.description like '%' || d || ' days of supply left%'
             from public.task t join public.mar_check_answer a on a.task_id = t.id where a.id = ans), r::text);
      perform pg_temp.chk('days ' || d || ': the task answer in the reply says due today', (r->'tasks'->0->>'due_date')::date = today, r::text);
      perform pg_temp.chk('days ' || d || ': priority ' || case when d < 7 then 'high' else 'normal' end,
        (select t.priority = case when d < 7 then 'high' else 'normal' end from public.task t join public.mar_check_answer a on a.task_id = t.id where a.id = ans));
      if d < 7 then
        perform pg_temp.chk('days ' || d || ' (under 7): exactly ONE critical alert for home director and team leads',
          (r->>'urgent_alerts')::int = 1
          and (select count(*) from public.system_alert where source_entity_id = ans::text) = 1
          and (select s2.alert_type = 'mar_check_urgent' and s2.alert_domain = 'mar_check' and s2.severity = 'critical' and s2.assigned_role = 'home_director'
                      and s2.notify_roles = array['home_director', 'compliance_manager'] and s2.facility_id = f1 and s2.source_entity_type = 'mar_check_answer'
                      and s2.context_key = 'mar_check_urgent:' || ans and s2.resolved_at is null
               from public.system_alert s2 where s2.source_entity_id = ans::text), r::text);
        r := pg_temp.callas(u_a, 'authenticated', format('select public.mar_check_submit(%L)', ca));
        perform pg_temp.chk('days ' || d || ': a second submit makes no second task and no second alert', (r->>'already_submitted')::boolean and (r->>'tasks_created')::int = 0
          and (select count(*) from public.system_alert where source_entity_id = ans::text) = 1
          and (select count(*) from public.task where id = (select task_id from public.mar_check_answer where id = ans)) = 1, r::text);
      else
        perform pg_temp.chk('days ' || d || ' (7 to 14): a task but NO alert', (r->>'urgent_alerts')::int = 0 and not exists (select 1 from public.system_alert where source_entity_id = ans::text), r::text);
      end if;
    end if;
  end loop;
  -- a Yes/No question still gets a task due today, and urgent alerts come only from the number question
  update public.mar_check set status = 'cancelled' where overseer_id = u_a and facility_id = f1 and week_start = mon and status <> 'cancelled';
  r := pg_temp.callas(u_a, 'authenticated', format('select public.mar_check_start(%L, %L, %L)', f1, mon, gen_random_uuid()));
  ca := (r->'mar_check'->>'id')::uuid;
  r := pg_temp.callas(u_a, 'authenticated', format('select public.mar_check_save(%L, %L::jsonb)', ca,
    '[{"item_code":"MAR1","status":"not_met"},{"item_code":"MAR2","status":"needs_attention"},{"item_code":"MAR3","status":"met"},{"item_code":"MAR4","status":"met"},{"item_code":"MAR5","days":4}]'));
  r := pg_temp.callas(u_a, 'authenticated', format('select public.mar_check_submit(%L)', ca));
  perform pg_temp.chk('Yes/No answers: tasks due today, normal priority; only the 4-day answer is urgent (3 tasks, 1 alert)',
    (r->>'tasks_created')::int = 3 and (r->>'urgent_alerts')::int = 1
    and (select count(*) from public.task t join public.mar_check_answer a on a.task_id = t.id where a.mar_check_id = ca and t.due_date = today) = 3
    and (select count(*) from public.task t join public.mar_check_answer a on a.task_id = t.id where a.mar_check_id = ca and a.item_code <> 'MAR5' and t.priority = 'normal') = 2, r::text);
  update public.mar_check set status = 'cancelled' where overseer_id = u_a and facility_id = f1 and week_start = mon and status <> 'cancelled';

  -- (f) locks
  foreach s in array array['mar_check_item', 'mar_check', 'mar_check_answer'] loop
    perform pg_temp.chk('row security ON: ' || s, (select relrowsecurity from pg_class where oid = ('public.' || s)::regclass));
    perform pg_temp.chk('no policy on ' || s, (select count(*) from pg_policies where schemaname = 'public' and tablename = s) = 0);
    perform pg_temp.chk('no privilege for anon / authenticated on ' || s,
      not exists (select 1 from unnest(array['select','insert','update','delete','truncate','references','trigger']) p
                  where has_table_privilege('anon', 'public.' || s, p) or has_table_privilege('authenticated', 'public.' || s, p)));
    perform pg_temp.chk('no PUBLIC grant on ' || s,
      not exists (select 1 from pg_class c, aclexplode(coalesce(c.relacl, acldefault('r', c.relowner))) a where c.oid = ('public.' || s)::regclass and a.grantee = 0));
  end loop;
  foreach fn in array array['mar_check_items_list()', 'mar_check_start(uuid,date,uuid)', 'mar_check_save(uuid,jsonb)', 'mar_check_submit(uuid)', 'mar_check_get(uuid)'] loop
    perform pg_temp.chk('anon cannot execute ' || fn, not has_function_privilege('anon', 'public.' || fn, 'execute'));
    perform pg_temp.chk('authenticated can execute ' || fn, has_function_privilege('authenticated', 'public.' || fn, 'execute'));
    perform pg_temp.chk('no PUBLIC execute on ' || fn,
      not exists (select 1 from pg_proc p, aclexplode(coalesce(p.proacl, acldefault('f', p.proowner))) a where p.oid = ('public.' || fn)::regprocedure and a.grantee = 0));
    perform pg_temp.chk('SECURITY DEFINER with a fixed search_path: ' || fn,
      (select p.prosecdef and p.proconfig @> array['search_path=public'] from pg_proc p where p.oid = ('public.' || fn)::regprocedure));
  end loop;
  foreach fn in array array['overseer__mar_check_gate(date,boolean)', 'overseer__mc_json(mar_check)', 'overseer__mc_answers_json(uuid)', 'overseer__mc_parse_days(jsonb)', 'overseer__mc_days_status(integer)'] loop
    perform pg_temp.chk('internal helper has no client grant: ' || fn,
      not has_function_privilege('anon', 'public.' || fn, 'execute') and not has_function_privilege('authenticated', 'public.' || fn, 'execute'));
  end loop;
  perform pg_temp.chk('no S7 function reads or writes a medication table',
    not exists (select 1 from pg_proc p where (p.proname like 'mar_check%' or p.proname like 'overseer__mc%' or p.proname = 'overseer__mar_check_gate')
                and p.prosrc ~* '(from|into|update|join)\s+public\.medication'));

  -- report
  select string_agg((case when ok then 'PASS ' else 'FAIL ' end) || name || case when ok then '' else ' :: ' || coalesce(detail, '') end, E'\n' order by n)
    into s from mc_res;
  raise exception E'\n%\nRESULT: % PASS, % FAIL', s, (select count(*) from mc_res where ok), (select count(*) from mc_res where not ok);
end $proof$;
