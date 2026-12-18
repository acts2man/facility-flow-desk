\set ON_ERROR_STOP 1
select set_config('test.uid','00000000-0000-0000-0000-0000000000b1',false);
-- Walkthrough on Mon 2026-12-21. 602 with no date picked: first Thursday at least 14 days later = Thu 2027-01-07.
-- 602 for Candy with a date she picked (2026-12-31): her date wins. 625 and 603A with no date: also 2027-01-07, with the renew line.
-- 604A: the list's Thursday (2026-12-24), no renew line. A repair with NO pick is refused at submit (as before). Then: repair M1 sent
-- to Leadership goes to the Maintenance Primary (the stub returns ...a1) with an overseer_repair_state row; repair M2 "I'll fix it"
-- stays with the overseer with no repair row. A cleaning item an old draft sent to "leadership" goes to the overseer.
select public.walkthrough_save_answers('00000000-0000-0000-0000-0000000000aa', jsonb_build_array(
  jsonb_build_object('item_id',(select id from public.walkthrough_item where code='F01-602'),'status','not_met','resident_label','Raymond','form_issue','out_of_date'),
  jsonb_build_object('item_id',(select id from public.walkthrough_item where code='F01-602'),'status','not_met','resident_label','Candy','form_issue','missing'),
  jsonb_build_object('item_id',(select id from public.walkthrough_item where code='F01-625'),'status','not_met','resident_label','Raymond','form_issue','out_of_date'),
  jsonb_build_object('item_id',(select id from public.walkthrough_item where code='F01-603A'),'status','needs_attention','resident_label','Raymond','form_issue','worn'),
  jsonb_build_object('item_id',(select id from public.walkthrough_item where code='F01-604A'),'status','not_met','resident_label','Raymond','form_issue','missing'),
  jsonb_build_object('item_id',(select id from public.walkthrough_item where code='K1'),'status','not_met'),
  jsonb_build_object('item_id',(select id from public.walkthrough_item where code='M1'),'status','needs_attention'),
  jsonb_build_object('item_id',(select id from public.walkthrough_item where code='M2'),'status','needs_attention'))) is not null as saved;
select case when (public.walkthrough_submit('00000000-0000-0000-0000-0000000000aa')->>'error') like '%Door closes and latches%'
             and (select count(*) from public.task) = 0
            then 'PASS a repair with no pick is refused, nothing created' else 'FAIL no-pick refusal' end as result;
select public.walkthrough_set_fix_plan('00000000-0000-0000-0000-0000000000aa', jsonb_build_array(
  jsonb_build_object('item_id',(select id from public.walkthrough_item where code='F01-602'),'resident_label','Raymond','fix_by','self','due_date',null),
  jsonb_build_object('item_id',(select id from public.walkthrough_item where code='F01-602'),'resident_label','Candy','fix_by','self','due_date','2026-12-31'),
  jsonb_build_object('item_id',(select id from public.walkthrough_item where code='F01-625'),'resident_label','Raymond','fix_by','self','due_date',null),
  jsonb_build_object('item_id',(select id from public.walkthrough_item where code='F01-603A'),'resident_label','Raymond','fix_by','self','due_date',null),
  jsonb_build_object('item_id',(select id from public.walkthrough_item where code='F01-604A'),'resident_label','Raymond','fix_by','self','due_date',null),
  jsonb_build_object('item_id',(select id from public.walkthrough_item where code='K1'),'resident_label',null,'fix_by','leadership','due_date',null),
  jsonb_build_object('item_id',(select id from public.walkthrough_item where code='M1'),'resident_label',null,'fix_by','leadership','due_date',null),
  jsonb_build_object('item_id',(select id from public.walkthrough_item where code='M2'),'resident_label',null,'fix_by','self','due_date',null)), '[]'::jsonb)->>'ok' as plan_ok;
select public.walkthrough_submit('00000000-0000-0000-0000-0000000000aa')->>'tasks_created' as created;
select title, due_date, assigned_to, (description like '%Compliance tab with Renew + Upload%') as says_renew from public.task order by title, due_date;
select case when count(*) filter (where title like 'Resident file: LIC 602%' and due_date = '2027-01-07') = 1
             and count(*) filter (where title like 'Resident file: LIC 602%' and due_date = '2026-12-31') = 1
             and count(*) filter (where title like 'Resident file: LIC 625%' and due_date = '2027-01-07' and description like '%Renew + Upload%') = 1
             and count(*) filter (where title like 'Resident file: LIC 603A%' and due_date = '2027-01-07' and description like '%Renew + Upload%') = 1
             and count(*) filter (where title like 'Resident file: LIC 604A%' and description not like '%Renew + Upload%' and due_date = '2026-12-24') = 1
            then 'PASS due dates and renew line' else 'FAIL due dates' end as result
  from public.task;
select case when (select assigned_to from public.task where title = 'Door closes and latches') = '00000000-0000-0000-0000-0000000000a1'
             and (select count(*) from public.overseer_repair_state s join public.task t on t.id = s.task_id where t.title = 'Door closes and latches') = 1
             and (select description like '%Maintenance tab%' from public.task where title = 'Door closes and latches')
            then 'PASS repair sent to Leadership goes to the Maintenance Primary and shows on the Maintenance tab' else 'FAIL repair' end as result;
select case when (select assigned_to from public.task where title = 'Faucet drips') = '00000000-0000-0000-0000-0000000000b1'
             and (select count(*) from public.overseer_repair_state s join public.task t on t.id = s.task_id where t.title = 'Faucet drips') = 0
            then 'PASS repair she keeps (I''ll fix it) stays with the overseer' else 'FAIL self repair' end as result;
select case when (select assigned_to from public.task where title = 'Fridge dated') = '00000000-0000-0000-0000-0000000000b1'
             and (select count(*) from public.task where assigned_to = '00000000-0000-0000-0000-0000000000c1') = 0
             and (select count(*) from public.task where assigned_to not in ('00000000-0000-0000-0000-0000000000b1','00000000-0000-0000-0000-0000000000a1')) = 0
            then 'PASS non-repairs go to the overseer, nothing to the Home Director' else 'FAIL routing' end as result;
