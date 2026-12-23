\set ON_ERROR_STOP 0
select code, active from public.walkthrough_item where code in ('F01','F02') order by code;
select count(*) filter (where code like 'F01-%') resident_forms, count(*) filter (where code like 'F02-%') caregiver_items,
       bool_and(per_resident and category='files' and section='forms' and bucket='licensing_compliance' and active) all_ok
  from public.walkthrough_item where code like 'F01-%' or code like 'F02-%';
select set_config('test.uid','00000000-0000-0000-0000-0000000000b1',false);
-- a bad choice is refused
select public.walkthrough_save_answers('00000000-0000-0000-0000-0000000000aa',
  jsonb_build_array(jsonb_build_object('item_id',(select id from public.walkthrough_item where code='F01-602'),'status','not_met','resident_label','Raymond','form_issue','lost'))) as bad_choice;
-- the real answers
select public.walkthrough_save_answers('00000000-0000-0000-0000-0000000000aa', jsonb_build_array(
  jsonb_build_object('item_id',(select id from public.walkthrough_item where code='F01-602'),'status','not_met','resident_label','Raymond','form_issue','out_of_date'),
  jsonb_build_object('item_id',(select id from public.walkthrough_item where code='F01-625'),'status','not_met','resident_label','Raymond','form_issue','missing'),
  jsonb_build_object('item_id',(select id from public.walkthrough_item where code='F01-604A'),'status','needs_attention','resident_label','Candy','form_issue','worn'),
  jsonb_build_object('item_id',(select id from public.walkthrough_item where code='F01-601'),'status','met','resident_label','Candy','form_issue','worn'),
  jsonb_build_object('item_id',(select id from public.walkthrough_item where code='F02-CPR'),'status','not_met','resident_label','Kirk','form_issue','out_of_date'),
  jsonb_build_object('item_id',(select id from public.walkthrough_item where code='F02-TB'),'status','na','resident_label','Kirk','form_issue','missing'),
  jsonb_build_object('item_id','00000000-0000-0000-0000-00000000e001','status','needs_attention','form_issue','worn'))) as saved;
select i.code, a.resident_label, a.status, a.form_issue from public.walkthrough_answer a join public.walkthrough_item i on i.id=a.item_id order by i.code, a.resident_label;
-- an inactive old question is refused
select public.walkthrough_save_answers('00000000-0000-0000-0000-0000000000aa',
  jsonb_build_array(jsonb_build_object('item_id',(select id from public.walkthrough_item where code='F01'),'status','met','resident_label','Raymond'))) as old_f01;
-- walkthrough_get returns the choice
select x->>'code' code, x->>'resident_label' who, x->>'form_issue' form_issue
  from jsonb_array_elements(public.walkthrough_get('00000000-0000-0000-0000-0000000000aa')->'answers') x order by 1, 2;
-- submit: titles name the file and the choice
select public.walkthrough_submit('00000000-0000-0000-0000-0000000000aa')->>'tasks_created' as created;
select title, description from public.task order by title;
