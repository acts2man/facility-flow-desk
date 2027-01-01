\set ON_ERROR_STOP off
create or replace function pg_temp.chk(name text, ok boolean) returns void language plpgsql as $$ begin raise notice '% %', case when ok then 'PASS' else 'FAIL' end, name; end $$;
reset role;
insert into public.communication_thread (id, inbox_type, department_key, department_inbox_id, subject) values
 ('00000000-0000-0000-0000-0000000000d1','team','workforce','LLC-0001','Time report A'),
 ('00000000-0000-0000-0000-0000000000d2','team','workforce','LLC-0001:general','General A'),
 ('00000000-0000-0000-0000-0000000000d3','team','workforce','LLC-0002:general','General B');
insert into public.communication_message (thread_id, from_email, direction, subject) values
 ('00000000-0000-0000-0000-0000000000d1','a@vendor.com','inbound','Time report A'),
 ('00000000-0000-0000-0000-0000000000d2','b@vendor.com','inbound','General A'),
 ('00000000-0000-0000-0000-0000000000d3','c@vendor.com','inbound','General B');
set app.uid = '22222222-2222-2222-2222-222222222222';
set app.dept = 'workforce'; set role authenticated;
select pg_temp.chk('LLC inbox key ok', public.shared_folder_dept_ok('workforce:LLC-0001:general'));
select pg_temp.chk('unknown LLC inbox refused', not public.shared_folder_dept_ok('workforce:LLC-9999'));
select pg_temp.chk('odd colon key refused', not public.shared_folder_dept_ok('billing:x'));
create temp table lf as select public.shared_folder_create('workforce:LLC-0001:general','Vendors') as f;
select pg_temp.chk('LLC folder created', (select f from lf) is not null);
select pg_temp.chk('same name in other LLC is a different folder', public.shared_folder_create('workforce:LLC-0002:general','Vendors') <> (select f from lf));
select pg_temp.chk('preview counts only that LLC inbox', public.shared_rule_preview((select f from lf),'from_domain','vendor.com')=1);
create temp table lr as select public.shared_rule_create((select f from lf),'from_domain','vendor.com',true) as j;
select pg_temp.chk('rule moved only its inbox thread', ((select j from lr)->>'moved')::int=1);
select pg_temp.chk('other LLC thread not filed', not exists (select 1 from public.communication_shared_thread_folder where thread_id='00000000-0000-0000-0000-0000000000d3'));
select pg_temp.chk('sibling LLC-0001 time report not filed', not exists (select 1 from public.communication_shared_thread_folder where thread_id='00000000-0000-0000-0000-0000000000d1'));
select pg_temp.chk('bulk move refuses a thread of another LLC inbox', public.bulk_set_thread_folder(array['00000000-0000-0000-0000-0000000000d3'::uuid], (select f from lf))=0);
select pg_temp.chk('bulk move accepts its own', public.bulk_set_thread_folder(array['00000000-0000-0000-0000-0000000000d2'::uuid], (select f from lf))=1);
reset role;
insert into public.communication_thread (id, inbox_type, department_key, department_inbox_id, subject) values ('00000000-0000-0000-0000-0000000000d4','team','workforce','LLC-0001:general','New');
insert into public.communication_message (thread_id, from_email, direction, subject) values ('00000000-0000-0000-0000-0000000000d4','n@vendor.com','inbound','New');
select pg_temp.chk('new mail in that LLC inbox auto-filed', exists(select 1 from public.communication_shared_thread_folder where thread_id='00000000-0000-0000-0000-0000000000d4'));
insert into public.communication_thread (id, inbox_type, department_key, department_inbox_id, subject) values ('00000000-0000-0000-0000-0000000000d5','team','workforce','LLC-0002:general','New2');
insert into public.communication_message (thread_id, from_email, direction, subject) values ('00000000-0000-0000-0000-0000000000d5','n@vendor.com','inbound','New2');
select pg_temp.chk('same sender in another LLC inbox not filed', not exists(select 1 from public.communication_shared_thread_folder where thread_id='00000000-0000-0000-0000-0000000000d5'));
set app.dept = 'billing'; set role authenticated;
select pg_temp.chk('people without the LLC inbox see no LLC folders', (select count(*) from public.communication_shared_folder where department_key like 'workforce:%')=0);
select pg_temp.chk('and cannot create one', not public.shared_folder_dept_ok('workforce:LLC-0001:general'));
do $$ begin perform public.shared_folder_delete((select id from (select id from public.communication_shared_folder limit 1) x)); exception when others then null; end $$;
reset role; set app.dept = 'workforce'; set role authenticated;
select pg_temp.chk('delete LLC folder', public.shared_folder_delete((select f from lf))>=1);
reset role;
select pg_temp.chk('scope key for team inbox unchanged', public.shared_folder_scope_of('billing','x')='billing' and public.shared_folder_scope_of('workforce',null)='workforce');
select pg_temp.chk('anon cannot execute scope fn', not has_function_privilege('anon','public.shared_folder_scope_of(text,text)','execute'));
