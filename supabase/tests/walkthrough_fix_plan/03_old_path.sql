\set ON_ERROR_STOP 1
truncate public.task, public.task_event, public.overseer_repair_state, public.walkthrough_answer, public.walkthrough;
insert into public.walkthrough (id,facility_id,overseer_id,walkthrough_date,status,arrival_at,departure_at) values
 ('00000000-0000-0000-0000-0000000000bb','00000000-0000-0000-0000-00000000f001','00000000-0000-0000-0000-0000000000b1','2026-12-21','draft',now(),now());
insert into public.walkthrough_answer (walkthrough_id,item_id,status,maintenance_route) values
 ('00000000-0000-0000-0000-0000000000bb','00000000-0000-0000-0000-00000000e001','needs_attention',null),
 ('00000000-0000-0000-0000-0000000000bb','00000000-0000-0000-0000-00000000e002','not_met',null);
select set_config('test.uid','00000000-0000-0000-0000-0000000000b1',false);
select public.walkthrough_submit('00000000-0000-0000-0000-0000000000bb')->>'error' as undecided_refused;
update public.walkthrough_answer set maintenance_route='refer' where item_id='00000000-0000-0000-0000-00000000e002';
select public.walkthrough_submit('00000000-0000-0000-0000-0000000000bb')->>'tasks_created' as old_path_created;
select title, due_date, assigned_to from public.task order by title;
