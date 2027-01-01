\set ON_ERROR_STOP off
create or replace function pg_temp.chk(name text, ok boolean) returns void language plpgsql as $$ begin raise notice '% %', case when ok then 'PASS' else 'FAIL' end, name; end $$;
reset role;
insert into public.communication_thread (id, inbox_type, department_key, subject) values
 ('00000000-0000-0000-0000-0000000000e1','team','billing','Wells 1'),
 ('00000000-0000-0000-0000-0000000000e2','team','billing','Wells 2'),
 ('00000000-0000-0000-0000-0000000000e3','team','placement','Other inbox');
insert into public.communication_folder (id, name, created_by) values
 ('00000000-0000-0000-0000-0000000000f1','Wells Fargo','22222222-2222-2222-2222-222222222222'),
 ('00000000-0000-0000-0000-0000000000f2','Someone elses','33333333-3333-3333-3333-333333333333');
insert into public.communication_thread_folder (thread_id, user_id, folder_id) values
 ('00000000-0000-0000-0000-0000000000e1','22222222-2222-2222-2222-222222222222','00000000-0000-0000-0000-0000000000f1'),
 ('00000000-0000-0000-0000-0000000000e2','22222222-2222-2222-2222-222222222222','00000000-0000-0000-0000-0000000000f1'),
 ('00000000-0000-0000-0000-0000000000e3','22222222-2222-2222-2222-222222222222','00000000-0000-0000-0000-0000000000f1');
set app.uid = '22222222-2222-2222-2222-222222222222'; set app.dept = 'billing'; set role authenticated;
do $$ begin perform public.shared_folder_adopt_personal('00000000-0000-0000-0000-0000000000f2','billing'); raise notice 'FAIL adopt of another person''s folder allowed'; exception when others then raise notice 'PASS adopt of another person''s folder refused'; end $$;
do $$ begin perform public.shared_folder_adopt_personal('00000000-0000-0000-0000-0000000000f1','placement'); raise notice 'FAIL adopt into an inbox without access'; exception when others then raise notice 'PASS adopt into an inbox without access refused'; end $$;
create temp table ad as select public.shared_folder_adopt_personal('00000000-0000-0000-0000-0000000000f1','billing') as j;
select pg_temp.chk('two billing emails moved', ((select j from ad)->>'moved')::int = 2);
select pg_temp.chk('other-inbox email stays personal', ((select j from ad)->>'left_in_personal')::int = 1);
select pg_temp.chk('personal folder kept while it still holds an email', ((select j from ad)->>'personal_removed')::boolean = false);
select pg_temp.chk('shared folder holds both', (select count(*) from public.communication_shared_thread_folder where folder_id = ((select j from ad)->>'shared_folder_id')::uuid) = 2);
select pg_temp.chk('no email lost', (select count(*) from public.communication_thread) >= 3);
reset role;
