-- Local PG16 proof for chat v1 (stubs for objects owned by Supabase). Prints PASS; raises on FAIL.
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
\i supabase/migrations/20270104123000_chat_v1_messages_groups_files.sql
insert into public.user_profile values
 ('00000000-0000-0000-0000-00000000000a','a@x.com','Ann','Aa',true),('00000000-0000-0000-0000-00000000000b','b@x.com','Bob','Bb',true),
 ('00000000-0000-0000-0000-00000000000c','c@x.com','Cy','Cc',true),('00000000-0000-0000-0000-00000000000d','d@x.com','Dee','Dd',false);
insert into public.phones values ('00000000-0000-0000-0000-00000000000b'),('00000000-0000-0000-0000-00000000000c');
insert into public.communication_thread(id,notes,assigned_to,source_channel,subject) values
 ('11111111-0000-0000-0000-000000000001','{"is_group":true,"participant_ids":["00000000-0000-0000-0000-00000000000a","00000000-0000-0000-0000-00000000000b"]}','00000000-0000-0000-0000-00000000000a','internal','Team');
grant usage on schema public, auth to authenticated;
grant execute on all functions in schema public to authenticated; -- only the screen-facing ones are granted by the migration; the rest were revoked, so re-apply below
\i supabase/migrations/20270104123000_chat_v1_messages_groups_files.sql
create trigger t after insert on public.communication_message for each row when (new.direction='internal') execute function public.chat_push_on_message();
create view public.chat_test_msg as select id from public.communication_message limit 1; grant select on public.chat_test_msg to authenticated;
set role authenticated;
set test.uid = '00000000-0000-0000-0000-00000000000b';
do $$ declare r record; n int; begin
  -- mention: Ann sends "@Bob Bb"
  reset role; insert into public.communication_message(thread_id,direction,from_email,from_name,body_text) values ('11111111-0000-0000-0000-000000000001','internal','a@x.com','Ann Aa','hi @Bob Bb look');
  if (select body from public.task_push_queue) <> 'You were mentioned in a chat. Open the CRM.' then raise exception 'FAIL mention sentence'; end if;
  if (select count(*) from public.chat_message_mention) <> 1 then raise exception 'FAIL mention row'; end if;
  if (select count(*) from net_calls) <> 1 then raise exception 'FAIL instant send'; end if;
  raise notice 'PASS mention queues the mention sentence once, instantly';
end $$;
set role authenticated; set test.uid = '00000000-0000-0000-0000-00000000000b';
do $$ declare m uuid; begin
  select id into m from public.chat_test_msg;
  begin perform public.chat_edit_message(m,'changed'); raise exception 'FAIL non-sender edited'; exception when insufficient_privilege then null; end;
  raise notice 'PASS only the sender may edit';
end $$;
set test.uid = '00000000-0000-0000-0000-00000000000a';
do $$ declare m uuid; begin
  select id into m from public.chat_test_msg;
  perform public.chat_edit_message(m,'edited text');
  if (select count(*) from public.chat_message_meta('11111111-0000-0000-0000-000000000001') where edited_body='edited text') <> 1 then raise exception 'FAIL edit meta'; end if;
  perform public.chat_delete_message(m);
  if (select count(*) from public.chat_search('edited')) <> 0 then raise exception 'FAIL deleted message searchable'; end if;
  reset role; if (select body_text from public.communication_message where id=m) not like 'hi @Bob%' then raise exception 'FAIL original changed'; end if;
  if (select count(*) from public.chat_audit) <> 2 then raise exception 'FAIL audit rows'; end if;
  set role authenticated; set test.uid = '00000000-0000-0000-0000-00000000000a';
  raise notice 'PASS edit keeps original, delete hides it and search skips it, 2 audit rows';
end $$;
do $$ begin
  begin update public.chat_audit set action='edit'; raise exception 'FAIL audit updatable'; exception when insufficient_privilege then null; end;
  raise notice 'PASS audit table closed to signed-in logins';
end $$;
-- group: add Cy, remove Bob
do $$ begin
  perform public.chat_group_update('11111111-0000-0000-0000-000000000001','Ops team','{00000000-0000-0000-0000-00000000000c}','{00000000-0000-0000-0000-00000000000b}');
  reset role;
  if (select subject from public.communication_thread) <> 'Ops team' then raise exception 'FAIL rename'; end if;
  if not (select notes::jsonb->'participant_ids' @> '"00000000-0000-0000-0000-00000000000c"' from public.communication_thread) then raise exception 'FAIL add'; end if;
  if (select notes::jsonb->'participant_ids' @> '"00000000-0000-0000-0000-00000000000b"' from public.communication_thread) then raise exception 'FAIL remove'; end if;
  raise notice 'PASS group rename, add, remove';
end $$;
set role authenticated; set test.uid = '00000000-0000-0000-0000-00000000000b';
do $$ begin
  if (select count(*) from public.chat_seen_by('11111111-0000-0000-0000-000000000001')) <> 0 then raise exception 'FAIL removed person still reads'; end if;
  begin perform public.chat_group_update('11111111-0000-0000-0000-000000000001','x','{}','{}'); raise exception 'FAIL outsider edited group'; exception when insufficient_privilege then null; end;
  raise notice 'PASS a removed person reads nothing and cannot change the group';
end $$;
set test.uid = '00000000-0000-0000-0000-00000000000d';
do $$ begin
  if (select count(*) from public.chat_search('Ops')) <> 0 then raise exception 'FAIL inactive search'; end if;
  raise notice 'PASS inactive login gets nothing';
end $$;
reset role; select 'private bucket' where (select public from storage.buckets where id='chat-attachments') is false;
