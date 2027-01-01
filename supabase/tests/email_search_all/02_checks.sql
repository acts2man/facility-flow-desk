\set ON_ERROR_STOP off
create function pg_temp.chk(name text, ok boolean) returns void language plpgsql as $$ begin raise notice '% %', case when ok then 'PASS' else 'FAIL' end, name; end $$;
select pg_temp.chk('backfill filled every existing message', (select count(*) from public.communication_message_search) = (select count(*) from public.communication_message));
set role authenticated; set app.uid='11111111-1111-1111-1111-111111111111'; set app.dept = 'billing';
select pg_temp.chk('billing user: all-words search finds the 2 billing threads (any word order)',
  (select count(*) from public.communication_search_threads('bill DOE jane')) = 2);
select pg_temp.chk('billing user never sees the placement thread',
  not exists (select 1 from public.communication_search_threads('jane doe bill') where department_key = 'placement'));
select pg_temp.chk('thread with only one of the words is not returned',
  not exists (select 1 from public.communication_search_threads('jane doe bill') where id = '00000000-0000-0000-0000-000000000003'));
select pg_temp.chk('department scope narrows', (select count(*) from public.communication_search_threads('jane doe bill', 'team', 'billing')) = 2);
select pg_temp.chk('newest first', (select id from public.communication_search_threads('jane doe bill') limit 1) = '00000000-0000-0000-0000-000000000002');
select pg_temp.chk('paging: limit 1 offset 1 gives the older one', (select id from public.communication_search_threads('jane doe bill', null,null,null,null,1,1)) = '00000000-0000-0000-0000-000000000001');
select pg_temp.chk('a one-letter word must stand alone (J. matches, Jane alone does not)', (select array_agg(id::text) from public.communication_search_threads('j doe bill')) = array['00000000-0000-0000-0000-000000000001']);
select pg_temp.chk('blank query returns nothing', (select count(*) from public.communication_search_threads('   ')) = 0);
select pg_temp.chk('percent and underscore are literal, not wildcards', (select count(*) from public.communication_search_threads('%_%')) = 0);
set app.dept = 'placement';
select pg_temp.chk('placement user sees only the placement match', (select count(*) from public.communication_search_threads('jane doe bill')) = 1);
set app.dept = '';
select pg_temp.chk('user with no inbox sees nothing', (select count(*) from public.communication_search_threads('jane doe bill')) = 0);
select pg_temp.chk('helper table is not readable by a signed-in user', not has_table_privilege('authenticated','public.communication_message_search','select'));
set app.uid=''; select pg_temp.chk('no signed-in user id: nothing', (select count(*) from public.communication_search_threads('jane doe bill')) = 0);
reset role;
set role anon;
select pg_temp.chk('anon cannot run the search', (select count(*) from pg_catalog.has_function_privilege('anon','public.communication_search_threads(text,text,text,text,text,integer,integer)','execute') where has_function_privilege) = 0);
reset role;
-- trigger keeps it current
insert into public.communication_message (thread_id, from_name, subject, body_text) values ('00000000-0000-0000-0000-000000000003','X','late','Jane Doe bill arrived later');
set role authenticated; set app.uid='11111111-1111-1111-1111-111111111111'; set app.dept = 'billing';
select pg_temp.chk('new message is searchable at once', (select count(*) from public.communication_search_threads('jane doe bill')) = 3);
reset role;
delete from public.communication_message where body_text = 'Jane Doe bill arrived later';
set role authenticated; set app.uid='11111111-1111-1111-1111-111111111111'; set app.dept = 'billing';
select pg_temp.chk('deleted message leaves the search', (select count(*) from public.communication_search_threads('jane doe bill')) = 2);
reset role;
-- speed at full size (36000 messages): plan uses the trigram index
\timing on
set role authenticated; set app.uid='11111111-1111-1111-1111-111111111111'; set app.dept = 'billing';
select count(*) from public.communication_search_threads('jane doe bill');
select count(*) from public.communication_search_threads('zzzznotthere');
reset role;
\timing off
explain (costs off) select thread_id from public.communication_message_search where h like all (array['%jane%','%doe%','%bill%']);
