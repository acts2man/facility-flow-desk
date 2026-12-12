-- The rest of what the rule promises, on top of the matrix:
--   A  a 'required_if_problem' item answered Not met with no photo BLOCKS, and the same walkthrough submits once the
--      answer is changed to Met - with the empty photo list untouched (nothing here adds a photo).
--   B  a photo already taken on a problem answer is STILL THERE after the answer becomes Met (photo_paths is not cleared).
--   C  the rest of the function still works: a Not met answer with its photo submits and creates its task.
--   D  the CHECK refuses a value that is not one of the three.
-- Prints PASS/FAIL lines and a SUMMARY. Always rolled back.
begin;
set client_min_messages = warning;
select set_config('request.jwt.claim.sub', 'a0000000-0000-4000-8000-000000000001', false);

do $p$
declare
  v_fac uuid := 'a0000000-0000-4000-8000-0000000000f1';
  v_ov  uuid := 'a0000000-0000-4000-8000-000000000001';
  res text[] := '{}';
  ok boolean;
  v_item uuid; v_w uuid; v_a uuid; v_res jsonb; v_paths text[]; n integer;
  procedure_note text;
begin
  insert into public.walkthrough_item (code, section, section_label, sort, label, category, ask_urgent, photo_requirement, bucket)
  values ('ZL_ifp', 'physical_plant', 'Physical plant', 901, 'Lift test item', 'safety', false, 'required_if_problem', 'other')
  returning id into v_item;

  -- A: blocked on Not met with no photo, allowed once it is Met
  insert into public.walkthrough (facility_id, overseer_id, client_key, walkthrough_date, week_start, status, arrival_at, departure_at)
  values (v_fac, v_ov, gen_random_uuid(), date '2026-02-02', date '2026-02-02', 'draft', timestamptz '2026-02-02 09:00', timestamptz '2026-02-02 10:00')
  returning id into v_w;
  insert into public.walkthrough_answer (walkthrough_id, item_id, status, photo_paths)
  values (v_w, v_item, 'not_met', '{}') returning id into v_a;

  v_res := public.walkthrough_submit(v_w);
  ok := coalesce((v_res ->> 'ok')::boolean, true) = false and v_res ->> 'error' = 'A photo is required on one of the items you answered.';
  res := res || (case when ok then 'PASS' else 'FAIL' end || '|A1 Not met with no photo is refused with the photo message');

  select status into procedure_note from public.walkthrough where id = v_w;
  ok := procedure_note = 'draft';
  res := res || (case when ok then 'PASS' else 'FAIL' end || '|A2 the refused walkthrough is still a draft');

  update public.walkthrough_answer set status = 'met' where id = v_a;
  v_res := public.walkthrough_submit(v_w);
  ok := coalesce((v_res ->> 'ok')::boolean, false);
  res := res || (case when ok then 'PASS' else 'FAIL' end || '|A3 changing the answer to Met lifts the requirement and it submits: ' || coalesce(v_res ->> 'error', 'ok'));
  select photo_paths into v_paths from public.walkthrough_answer where id = v_a;
  ok := cardinality(v_paths) = 0;
  res := res || (case when ok then 'PASS' else 'FAIL' end || '|A4 no photo was invented');
  ok := coalesce((v_res ->> 'tasks_created')::int, -1) = 0;
  res := res || (case when ok then 'PASS' else 'FAIL' end || '|A5 a Met answer makes no task');

  -- B: a photo taken on a problem answer survives the change to Met
  insert into public.walkthrough (facility_id, overseer_id, client_key, walkthrough_date, week_start, status, arrival_at, departure_at)
  values (v_fac, v_ov, gen_random_uuid(), date '2026-02-09', date '2026-02-09', 'draft', timestamptz '2026-02-09 09:00', timestamptz '2026-02-09 10:00')
  returning id into v_w;
  insert into public.walkthrough_answer (walkthrough_id, item_id, status, photo_paths)
  values (v_w, v_item, 'needs_attention', array[v_w::text || '/aaaaaaaa-bbbb-cccc-dddd-eeeeeeeeeeee.jpg']) returning id into v_a;
  update public.walkthrough_answer set status = 'met' where id = v_a;
  select photo_paths into v_paths from public.walkthrough_answer where id = v_a;
  ok := cardinality(v_paths) = 1;
  res := res || (case when ok then 'PASS' else 'FAIL' end || '|B1 the photo already taken is kept when the answer becomes Met');
  v_res := public.walkthrough_submit(v_w);
  ok := coalesce((v_res ->> 'ok')::boolean, false);
  res := res || (case when ok then 'PASS' else 'FAIL' end || '|B2 it submits: ' || coalesce(v_res ->> 'error', 'ok'));

  -- C: the rest of the function still works - a problem answer with its photo creates its task
  insert into public.walkthrough (facility_id, overseer_id, client_key, walkthrough_date, week_start, status, arrival_at, departure_at)
  values (v_fac, v_ov, gen_random_uuid(), date '2026-02-16', date '2026-02-16', 'draft', timestamptz '2026-02-16 09:00', timestamptz '2026-02-16 10:00')
  returning id into v_w;
  insert into public.walkthrough_answer (walkthrough_id, item_id, status, photo_paths)
  values (v_w, v_item, 'not_met', array[v_w::text || '/aaaaaaaa-bbbb-cccc-dddd-eeeeeeeeeeee.jpg']) returning id into v_a;
  v_res := public.walkthrough_submit(v_w);
  ok := coalesce((v_res ->> 'ok')::boolean, false) and (v_res ->> 'tasks_created')::int = 1;
  res := res || (case when ok then 'PASS' else 'FAIL' end || '|C1 Not met with a photo submits and creates one task: ' || coalesce(v_res ->> 'error', v_res ->> 'tasks_created'));
  select count(*) into n from public.task t join public.walkthrough_answer a on a.task_id = t.id
   where a.id = v_a and t.task_type = 'walkthrough_item' and t.assigned_to = v_ov;
  ok := n = 1;
  res := res || (case when ok then 'PASS' else 'FAIL' end || '|C2 the task is the overseer''s walkthrough_item task');

  -- D: the CHECK still fails closed
  begin
    insert into public.walkthrough_item (code, section, section_label, sort, label, category, photo_requirement, bucket)
    values ('ZL_bad', 'physical_plant', 'Physical plant', 902, 'Bad value', 'safety', 'required_sometimes', 'other');
    res := res || ('FAIL|D1 an unknown photo_requirement was accepted')::text;
  exception when check_violation then
    res := res || ('PASS|D1 an unknown photo_requirement is refused by the CHECK')::text;
  end;

  create temp table pl_out (line text) on commit drop;
  insert into pl_out select x from unnest(res) x;
  insert into pl_out select 'SUMMARY: ' || (select count(*) from unnest(res) y where y like 'PASS|%')::text
    || ' pass, ' || (select count(*) from unnest(res) y where y like 'FAIL|%')::text || ' fail';
end $p$;
select line from pl_out;
rollback;
