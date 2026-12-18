\set ON_ERROR_STOP 0
-- wrong user refused
select set_config('test.uid','00000000-0000-0000-0000-0000000000d1',false);
select public.walkthrough_set_fix_plan('00000000-0000-0000-0000-0000000000aa','[]','[]');
select set_config('test.uid','00000000-0000-0000-0000-0000000000b1',false);
-- bad inputs
select public.walkthrough_set_fix_plan('00000000-0000-0000-0000-0000000000aa','[{"item_id":"00000000-0000-0000-0000-00000000e001","fix_by":"nobody"}]','[]') as bad_fix;
select public.walkthrough_set_fix_plan('00000000-0000-0000-0000-0000000000aa','[{"item_id":"00000000-0000-0000-0000-00000000e001","fix_by":"caregiver","due_date":"2026-12-01"}]','[]') as past_due;
select public.walkthrough_set_fix_plan('00000000-0000-0000-0000-0000000000aa','[{"item_id":"00000000-0000-0000-0000-00000000e006","fix_by":"caregiver"}]','[]') as met_item;
select public.walkthrough_set_fix_plan('00000000-0000-0000-0000-0000000000aa','[{"item_id":"00000000-0000-0000-0000-00000000e003","fix_by":"caregiver"}]','[]') as wrong_label;
select public.walkthrough_set_fix_plan('00000000-0000-0000-0000-0000000000aa','[{"item_id":"zz","fix_by":"caregiver"}]','[]') as bad_uuid;
-- the real plan
select public.walkthrough_set_fix_plan('00000000-0000-0000-0000-0000000000aa','[
 {"item_id":"00000000-0000-0000-0000-00000000e001","fix_by":"caregiver","due_date":"2026-12-22"},
 {"item_id":"00000000-0000-0000-0000-00000000e002","fix_by":"leadership"},
 {"item_id":"00000000-0000-0000-0000-00000000e003","resident_label":"candy ","fix_by":"caregiver"},
 {"item_id":"00000000-0000-0000-0000-00000000e004","fix_by":"leadership"},
 {"item_id":"00000000-0000-0000-0000-00000000e005","fix_by":"self","due_date":"2026-12-26"}]',
 '[{"text":"Wipe patio table","due_date":"2026-12-23"},{"text":"   "}]') as plan;
select i.code, a.fix_by, a.fix_due, a.maintenance_route from public.walkthrough_answer a join public.walkthrough_item i on i.id=a.item_id order by i.code;
select caregiver_extras from public.walkthrough;
select public.walkthrough_submit('00000000-0000-0000-0000-0000000000aa')->>'tasks_created' as created;
select t.title, t.due_date, up.first_name as assignee, t.description from public.task t left join public.user_profile up on up.id=t.assigned_to order by t.title;
select count(*) repair_states from public.overseer_repair_state;
select detail from public.task_event order by detail;
-- after submit, plan refused
select public.walkthrough_set_fix_plan('00000000-0000-0000-0000-0000000000aa','[]','[]') as after_submit;
