do $$ begin create role anon; exception when duplicate_object then null; end $$; do $$ begin create role authenticated; exception when duplicate_object then null; end $$; do $$ begin create role service_role; exception when duplicate_object then null; end $$;
create schema auth; create function auth.uid() returns uuid language sql stable as $$ select nullif(current_setting('test.uid', true), '')::uuid $$;
create table user_profile(id uuid primary key, email text, is_active boolean);
create table communication_thread(id uuid primary key, notes text, assigned_to uuid, source_channel text);
create table communication_message(id uuid primary key default gen_random_uuid(), thread_id text, direction text, from_email text, created_at timestamptz default now());
\i supabase/migrations/20270104083100_chat_read_state.sql
insert into user_profile values ('00000000-0000-0000-0000-00000000000a','a@x.com',true),('00000000-0000-0000-0000-00000000000b','b@x.com',true),
 ('00000000-0000-0000-0000-00000000000c','c@x.com',true),('00000000-0000-0000-0000-00000000000d','d@x.com',false);
insert into communication_thread values ('11111111-0000-0000-0000-000000000001','{"participant_ids":["00000000-0000-0000-0000-00000000000a","00000000-0000-0000-0000-00000000000b","00000000-0000-0000-0000-00000000000d"]}','00000000-0000-0000-0000-00000000000a','internal');
insert into communication_message(thread_id,direction,from_email) values ('11111111-0000-0000-0000-000000000001','internal','a@x.com'),('11111111-0000-0000-0000-000000000001','internal','a@x.com');
do $$ declare n int; begin
 set local test.uid = '00000000-0000-0000-0000-00000000000b';
 select unread into n from chat_unread_counts(); if n is distinct from 2 then raise exception 'FAIL b expected 2 got %', n; end if; raise notice 'PASS recipient sees 2 unread';
 set local test.uid = '00000000-0000-0000-0000-00000000000a';
 if exists (select 1 from chat_unread_counts()) then raise exception 'FAIL sender sees own'; end if; raise notice 'PASS sender has none';
 set local test.uid = '00000000-0000-0000-0000-00000000000c';
 if exists (select 1 from chat_unread_counts()) then raise exception 'FAIL non-participant'; end if;
 perform chat_mark_read('11111111-0000-0000-0000-000000000001');
 if exists (select 1 from chat_read_state where user_id='00000000-0000-0000-0000-00000000000c') then raise exception 'FAIL non-participant marked'; end if; raise notice 'PASS non-participant: nothing, cannot mark';
 set local test.uid = '00000000-0000-0000-0000-00000000000d';
 if exists (select 1 from chat_unread_counts()) then raise exception 'FAIL inactive'; end if; raise notice 'PASS inactive gets nothing';
 set local test.uid = '00000000-0000-0000-0000-00000000000b';
 perform chat_mark_read('11111111-0000-0000-0000-000000000001');
 if exists (select 1 from chat_unread_counts()) then raise exception 'FAIL after read'; end if; raise notice 'PASS cleared after opening';
 set local test.uid = '';
 begin perform chat_unread_counts(); raise exception 'FAIL anon'; exception when sqlstate '42501' then raise notice 'PASS signed-out refused'; end;
end $$;
