-- The monthly job after the migration: one filter task AND one food / fire extinguisher task per home, once a month. Rolled back.
begin;
set client_min_messages = notice;
do $g$
declare pass int := 0; fail int := 0; v_n int; v_t text; v_d text;
begin
  select count(*) into v_n from public.generate_overseer_filter_tasks(true, date '2027-01-05');
  if exists (select 1 from public.generate_overseer_filter_tasks(true, date '2027-01-05') g where g.action like 'not a trigger day%')
  then pass := pass + 1; raise notice 'PASS: Jan 5 2027 is not a trigger day'; else fail := fail + 1; raise notice 'FAIL: Jan 5 ran'; end if;

  select string_agg(g.action || ':' || g.title, ' | ' order by g.title) into v_t from public.generate_overseer_filter_tasks(true, date '2027-01-04') g;
  if v_t = 'would create:Monthly filter check - Home #91 | would create:Monthly food and fire extinguisher check - Home #91'
  then pass := pass + 1; raise notice 'PASS: dry run on Mon Jan 4 2027 lists both tasks'; else fail := fail + 1; raise notice 'FAIL: dry run %', v_t; end if;
  if not exists (select 1 from public.task) then pass := pass + 1; raise notice 'PASS: the dry run wrote nothing'; else fail := fail + 1; raise notice 'FAIL: dry run wrote'; end if;

  perform public.generate_overseer_filter_tasks(false, date '2027-01-04');
  select count(*) into v_n from public.task where task_type in ('overseer_filter_change', 'overseer_monthly_food_safety');
  if v_n = 2 then pass := pass + 1; raise notice 'PASS: two tasks created'; else fail := fail + 1; raise notice 'FAIL: % tasks', v_n; end if;
  select t.description into v_d from public.task t where t.task_type = 'overseer_monthly_food_safety';
  if v_d like '%expiration date on all food in the fridge, freezer and pantry. Throw out anything expired.%'
     and v_d like '%make sure one is in the home%Missing: say so in a comment and make a maintenance request.%'
     and exists (select 1 from public.task t where t.task_type = 'overseer_monthly_food_safety'
                  and t.assigned_to = 'a0000000-0000-4000-8000-000000000001' and t.reviewer_id = t.assigned_to
                  and t.due_date = date '2027-01-06' and t.status = 'pending'
                  and t.facility_id = 'a0000000-0000-4000-8000-0000000000f1'
                  and t.title = 'Monthly food and fire extinguisher check - Home #91')
  then pass := pass + 1; raise notice 'PASS: food / extinguisher task text, assignee, reviewer, due Wed Jan 6, home'; else fail := fail + 1; raise notice 'FAIL: food task %', v_d; end if;
  if exists (select 1 from public.task t where t.task_type = 'overseer_filter_change' and t.title = 'Monthly filter check - Home #91'
              and t.acceptance_criteria like 'Every filter was checked.%')
  then pass := pass + 1; raise notice 'PASS: the filter task is unchanged'; else fail := fail + 1; raise notice 'FAIL: filter task'; end if;

  select string_agg(g.action, ',' order by g.title) into v_t from public.generate_overseer_filter_tasks(false, date '2027-01-04') g;
  select count(*) into v_n from public.task;
  if v_t = 'skipped: already created,skipped: already created' and v_n = 2
  then pass := pass + 1; raise notice 'PASS: a second run the same day makes nothing'; else fail := fail + 1; raise notice 'FAIL: re-run % / %', v_t, v_n; end if;

  perform public.generate_overseer_filter_tasks(false, date '2027-02-01');
  select count(*) into v_n from public.task where task_type = 'overseer_monthly_food_safety';
  if v_n = 2 then pass := pass + 1; raise notice 'PASS: February gets its own copy'; else fail := fail + 1; raise notice 'FAIL: Feb %', v_n; end if;

  -- the index refuses a duplicate even outside the function
  begin
    insert into public.task (title, task_type, assigned_to, source_entity_type, source_entity_id, status, due_date)
    select title, task_type, assigned_to, source_entity_type, source_entity_id, 'pending', due_date from public.task
     where task_type = 'overseer_monthly_food_safety' limit 1;
    fail := fail + 1; raise notice 'FAIL: a duplicate food task was accepted';
  exception when unique_violation then pass := pass + 1; raise notice 'PASS: the unique index refuses a second copy';
  end;

  raise notice 'SUMMARY: % pass, % fail', pass, fail;
end $g$;
rollback;
