-- Local PG16 proof (throwaway DB, stubs for the few objects the trigger reads). Ends in RAISE on failure; prints PASS lines.
create role anon; create role authenticated;
create table user_profile(id uuid primary key, email text, is_active boolean);
create table communication_thread(id uuid primary key, notes text, assigned_to uuid, source_channel text);
create table communication_message(id uuid primary key default gen_random_uuid(), thread_id uuid, direction text, from_email text);
create table task_push_queue(id uuid primary key default gen_random_uuid(), user_id uuid, body text, url text, created_at timestamptz default now(), claimed_at timestamptz,
  constraint b check (body ~ '^[A-Z][A-Za-z0-9 ,]+\. Open the CRM\.$'),
  constraint task_push_queue_url_tasks check (url ~ '^/tasks$'));
create table phones(user_id uuid);
create function push_devices_of(u uuid) returns jsonb language sql as $$ select case when exists(select 1 from phones where user_id=u) then '[{"id":1}]'::jsonb else '[]'::jsonb end $$;
\i supabase/migrations/20270104090100_chat_push_queue_url.sql
\i supabase/migrations/20270104090200_chat_push_on_message.sql
insert into user_profile values ('00000000-0000-0000-0000-00000000000a','a@x.com',true),('00000000-0000-0000-0000-00000000000b','b@x.com',true),
 ('00000000-0000-0000-0000-00000000000c','c@x.com',false),('00000000-0000-0000-0000-00000000000d','d@x.com',true);
insert into phones values ('00000000-0000-0000-0000-00000000000a'),('00000000-0000-0000-0000-00000000000b'),('00000000-0000-0000-0000-00000000000c');
insert into communication_thread values ('11111111-0000-0000-0000-000000000001',
 '{"participant_ids":["00000000-0000-0000-0000-00000000000a","00000000-0000-0000-0000-00000000000b","00000000-0000-0000-0000-00000000000c","00000000-0000-0000-0000-00000000000d"]}',
 '00000000-0000-0000-0000-00000000000a','internal');
insert into communication_message(thread_id,direction,from_email) values ('11111111-0000-0000-0000-000000000001','internal','a@x.com');
do $$ declare n int; begin
 select count(*) into n from task_push_queue;
 if n <> 1 then raise exception 'FAIL expected 1 row (b only), got %', n; end if;
 if (select user_id from task_push_queue) <> '00000000-0000-0000-0000-00000000000b' then raise exception 'FAIL wrong recipient'; end if;
 raise notice 'PASS sender, inactive (c) and no-phone (d) skipped';
end $$;
insert into communication_message(thread_id,direction,from_email) values ('11111111-0000-0000-0000-000000000001','internal','a@x.com');
do $$ begin if (select count(*) from task_push_queue) <> 1 then raise exception 'FAIL dedupe'; end if; raise notice 'PASS waiting sentence not queued twice'; end $$;
update communication_thread set notes='not json';
delete from task_push_queue;
insert into communication_message(thread_id,direction,from_email) values ('11111111-0000-0000-0000-000000000001','internal','b@x.com');
do $$ begin if (select count(*) from task_push_queue) <> 1 then raise exception 'FAIL creator fallback with bad notes'; end if; raise notice 'PASS bad notes never blocks the send; creator still notified'; end $$;
insert into communication_message(thread_id,direction,from_email) values ('11111111-0000-0000-0000-000000000001','inbound','b@x.com');
do $$ begin if (select count(*) from task_push_queue) <> 1 then raise exception 'FAIL non-internal'; end if; raise notice 'PASS non-internal messages ignored'; end $$;
