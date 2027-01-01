-- Local PG16 proof for the Teams-style chat (reactions, replies, favorites, activity) (stubs for objects owned by Supabase). Prints PASS; raises on FAIL.
create role anon; create role authenticated; create role service_role;
create schema auth; create function auth.uid() returns uuid language sql stable as $$ select nullif(current_setting('test.uid', true),'')::uuid $$;
create schema storage; create table storage.buckets(id text primary key, name text, public boolean, file_size_limit bigint);
create table storage.objects(bucket_id text, name text); alter table storage.objects enable row level security;
create schema net; create function net.http_post(url text, headers jsonb, body jsonb) returns bigint language plpgsql as $$ begin create table if not exists net_calls(b jsonb); insert into net_calls values (body); return 1; end $$;
create schema vault; create table vault.decrypted_secrets(name text, decrypted_secret text); insert into vault.decrypted_secrets values ('timesheet_cron_token','<tok>');
create function public.effective_actor_uuid(u uuid default null) returns uuid language sql as $$ select u $$;
create table public.user_profile(id uuid primary key, email text, first_name text, last_name text, is_active boolean);
create table public.communication_thread(id uuid primary key default gen_random_uuid(), notes text, assigned_to text, source_channel text, subject text);
create table public.communication_message(id uuid primary key default gen_random_uuid(), thread_id text, direction text, from_email text, from_name text, body_text text, created_at timestamptz default now());
create table public.task_push_queue(id uuid primary key default gen_random_uuid(), user_id uuid, body text, url text, created_at timestamptz default now(), claimed_at timestamptz,
  constraint b check (body ~ '^[A-Z][A-Za-z0-9 ,]+\. Open the CRM\.$'));
create table public.phones(user_id uuid);
create function public.push_devices_of(u uuid) returns jsonb language sql as $$ select case when exists(select 1 from public.phones where user_id=u) then '[{"id":1}]'::jsonb else '[]'::jsonb end $$;
\i supabase/migrations/20270104093000_chat_read_state.sql
\i supabase/migrations/20270104130200_chat_v1_messages_groups_files.sql
\i supabase/migrations/20270105211700_chat_teams_style.sql
\i supabase/migrations/20270105211700_chat_teams_style.sql
grant usage on schema public, auth to authenticated, anon;
insert into public.user_profile values
 ('00000000-0000-0000-0000-00000000000a','a@x.com','Ann','Aa',true),('00000000-0000-0000-0000-00000000000b','b@x.com','Bob','Bb',true),
 ('00000000-0000-0000-0000-00000000000c','c@x.com','Cy','Cc',true),('00000000-0000-0000-0000-00000000000d','d@x.com','Dee','Dd',false);
insert into public.communication_thread(id,notes,assigned_to,source_channel,subject) values
 ('11111111-0000-0000-0000-000000000001','{"is_group":true,"participant_ids":["00000000-0000-0000-0000-00000000000a","00000000-0000-0000-0000-00000000000b","00000000-0000-0000-0000-00000000000d"]}','00000000-0000-0000-0000-00000000000a','internal','Team'),
 ('11111111-0000-0000-0000-000000000002','{"participant_ids":["00000000-0000-0000-0000-00000000000a","00000000-0000-0000-0000-00000000000c"]}','00000000-0000-0000-0000-00000000000a','internal','Other');
create trigger t after insert on public.communication_message for each row when (new.direction='internal') execute function public.chat_push_on_message();
insert into public.communication_message(id,thread_id,direction,from_email,from_name,body_text,created_at) values
 ('22222222-0000-0000-0000-000000000001','11111111-0000-0000-0000-000000000001','internal','a@x.com','Ann Aa','first from Ann', now() - interval '5 min'),
 ('22222222-0000-0000-0000-000000000002','11111111-0000-0000-0000-000000000001','internal','b@x.com','Bob Bb','answer from Bob', now() - interval '4 min'),
 ('22222222-0000-0000-0000-000000000003','11111111-0000-0000-0000-000000000001','internal','b@x.com','Bob Bb','hey @Ann Aa look', now() - interval '3 min'),
 ('22222222-0000-0000-0000-000000000004','11111111-0000-0000-0000-000000000002','internal','c@x.com','Cy Cc','private to Ann and Cy', now() - interval '2 min');

-- every table closed, anon cannot call anything
do $$ declare t text; f text; begin
  foreach t in array array['chat_reaction','chat_reply','chat_favorite','chat_activity_seen'] loop
    if has_table_privilege('authenticated','public.'||t,'select,insert,update,delete') or has_table_privilege('anon','public.'||t,'select,insert,update,delete')
      or not (select relrowsecurity from pg_class where oid=('public.'||t)::regclass) then raise exception 'FAIL % open', t; end if;
  end loop;
  foreach f in array array['chat_react(uuid,text,boolean)','chat_reply_set(uuid,uuid)','chat_favorite_set(text,boolean)','chat_activity_mark_seen()','chat_thread_extras(text)','chat_list_extras()','chat_activity(text,int)','chat__message_for(uuid,uuid,text)'] loop
    if has_function_privilege('anon','public.'||f,'execute') then raise exception 'FAIL anon may run %', f; end if;
  end loop;
  if has_function_privilege('authenticated','public.chat__message_for(uuid,uuid,text)','execute') then raise exception 'FAIL helper open'; end if;
  raise notice 'PASS tables closed, anon may run nothing, helper internal';
end $$;

set role authenticated;
set test.uid = '00000000-0000-0000-0000-00000000000b';
do $$ begin
  perform public.chat_react('22222222-0000-0000-0000-000000000001','heart',true);
  perform public.chat_react('22222222-0000-0000-0000-000000000001','heart',true);
  perform public.chat_react('22222222-0000-0000-0000-000000000001','like',true);
  perform public.chat_react('22222222-0000-0000-0000-000000000001','like',false);
  perform public.chat_reply_set('22222222-0000-0000-0000-000000000002','22222222-0000-0000-0000-000000000001');
  perform public.chat_favorite_set('11111111-0000-0000-0000-000000000001',true);
  begin perform public.chat_react('22222222-0000-0000-0000-000000000001','bomb',true); raise exception 'FAIL odd reaction'; exception when invalid_parameter_value then null; end;
  begin perform public.chat_react('22222222-0000-0000-0000-000000000004','like',true); raise exception 'FAIL outsider reacted'; exception when insufficient_privilege then null; end;
  begin perform public.chat_favorite_set('11111111-0000-0000-0000-000000000002',true); raise exception 'FAIL outsider favorite'; exception when insufficient_privilege then null; end;
  begin perform public.chat_reply_set('22222222-0000-0000-0000-000000000001','22222222-0000-0000-0000-000000000002'); raise exception 'FAIL linked another person''s message'; exception when insufficient_privilege then null; end;
  begin perform public.chat_reply_set('22222222-0000-0000-0000-000000000003','22222222-0000-0000-0000-000000000004'); raise exception 'FAIL quoted another chat'; exception when insufficient_privilege then null; end;
  if (select count(*) from public.chat_list_extras()) <> 1 or not (select favorite from public.chat_list_extras()) then raise exception 'FAIL list'; end if;
  if (select last_snippet from public.chat_list_extras()) <> 'hey @Ann Aa look' or not (select last_mine from public.chat_list_extras()) then raise exception 'FAIL preview'; end if;
  if jsonb_array_length(public.chat_thread_extras('11111111-0000-0000-0000-000000000002')->'reactions') <> 0 then raise exception 'FAIL extras leak'; end if;
  if (select count(*) from public.chat_activity()) <> 0 then raise exception 'FAIL own actions are activity'; end if;
  raise notice 'PASS react, un-react, reply, favorite; outsiders refused; own actions are not activity';
end $$;

set test.uid = '00000000-0000-0000-0000-00000000000a';
do $$ declare e jsonb; begin
  if (select string_agg(kind, ',' order by kind) from public.chat_activity()) <> 'mention,reaction,reply' then raise exception 'FAIL activity %', (select string_agg(kind,',') from public.chat_activity()); end if;
  if (select actor_name||reaction||others||snippet from public.chat_activity() where kind='reaction') <> 'Bob Bbheart0first from Ann' then raise exception 'FAIL reaction row'; end if;
  if (select count(*) from public.chat_activity() where unread) <> 3 then raise exception 'FAIL unread'; end if;
  if (select count(*) from public.chat_activity('look')) <> 1 or (select count(*) from public.chat_activity('bob')) <> 3 or (select count(*) from public.chat_activity('%')) <> 0 then raise exception 'FAIL search'; end if;
  perform public.chat_activity_mark_seen();
  if (select count(*) from public.chat_activity() where unread) <> 0 then raise exception 'FAIL mark seen'; end if;
  e := public.chat_thread_extras('11111111-0000-0000-0000-000000000001');
  if e->'replies'->0->>'snippet' <> 'first from Ann' or (e->'reactions'->0->>'n') <> '1' or (e->'reactions'->0->>'mine')::boolean then raise exception 'FAIL extras %', e; end if;
  if (select favorite from public.chat_list_extras() where thread_id like '%1') then raise exception 'FAIL favorite is per person'; end if;
  -- deleting the message removes it from activity and hides the quoted text
  perform public.chat_delete_message('22222222-0000-0000-0000-000000000001');
  if (select string_agg(kind, ',') from public.chat_activity()) <> 'mention' then raise exception 'FAIL deleted message in activity'; end if;
  e := public.chat_thread_extras('11111111-0000-0000-0000-000000000001');
  if e->'replies'->0->>'snippet' is not null or not (e->'replies'->0->>'deleted')::boolean then raise exception 'FAIL deleted text quoted'; end if;
  begin perform public.chat_react('22222222-0000-0000-0000-000000000001','like',true); raise exception 'FAIL reacted to deleted'; exception when insufficient_privilege then null; end;
  raise notice 'PASS activity feed, search, seen marker, quote; deleted text is gone everywhere';
end $$;

-- inactive participant and a person who left the group
set test.uid = '00000000-0000-0000-0000-00000000000d';
do $$ begin
  if (select count(*) from public.chat_list_extras()) + (select count(*) from public.chat_activity()) <> 0 then raise exception 'FAIL inactive reads'; end if;
  begin perform public.chat_react('22222222-0000-0000-0000-000000000002','like',true); raise exception 'FAIL inactive reacted'; exception when insufficient_privilege then null; end;
  raise notice 'PASS inactive login gets nothing';
end $$;
set test.uid = '00000000-0000-0000-0000-00000000000b';
select public.chat_group_update('11111111-0000-0000-0000-000000000001',null,'{00000000-0000-0000-0000-00000000000c}','{00000000-0000-0000-0000-00000000000a}');
set test.uid = '00000000-0000-0000-0000-00000000000a';
do $$ begin
  if (select count(*) from public.chat_activity()) <> 0 then raise exception 'FAIL removed person still sees activity'; end if;
  raise notice 'PASS a removed person loses the activity of that chat';
end $$;
reset role;
set role anon;
do $$ begin begin perform public.chat_activity(); raise exception 'FAIL anon'; exception when insufficient_privilege then null; end; raise notice 'PASS anon refused'; end $$;
reset role;
