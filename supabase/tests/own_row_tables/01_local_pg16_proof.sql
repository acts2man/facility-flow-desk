select 1;
create schema auth;
create function auth.uid() returns uuid language sql stable as $$ select nullif(current_setting('request.jwt.claims',true)::json->>'sub','')::uuid $$;
grant usage on schema auth to authenticated;
create table public.communication_draft(id uuid default gen_random_uuid() primary key, user_id text, subject text);
create table public.communication_thread_read_state(id uuid default gen_random_uuid() primary key, thread_id uuid, user_id uuid);
create table public.communication_folder(id uuid default gen_random_uuid() primary key, name text, created_by uuid);
create table public.communication_thread_folder(id uuid default gen_random_uuid() primary key, thread_id uuid, user_id uuid, folder_id uuid);
create table public.ticket_seen(ticket_id uuid, user_id uuid, last_seen_at timestamptz);
create table public.kb_acknowledgment(id uuid default gen_random_uuid() primary key, article_id uuid, user_id uuid);
do $$ declare t text; begin foreach t in array array['communication_draft','communication_thread_read_state','communication_folder','communication_thread_folder','ticket_seen','kb_acknowledgment'] loop
 execute format('alter table public.%I enable row level security', t);
 execute format('create policy authenticated_all on public.%I for all to authenticated using (true) with check (true)', t);
 execute format('grant all on public.%I to authenticated', t); end loop; end $$;
-- definer writer like mark_thread_read
create function public.mark_thread_read(p uuid) returns void language sql security definer as $$ insert into communication_thread_read_state(thread_id,user_id) values (p, auth.uid()) $$;
grant execute on function public.mark_thread_read(uuid) to authenticated;
insert into communication_draft(user_id,subject) values ('11111111-1111-1111-1111-111111111111','a'),('22222222-2222-2222-2222-222222222222','b');
insert into communication_thread_read_state(thread_id,user_id) values (gen_random_uuid(),'11111111-1111-1111-1111-111111111111'),(gen_random_uuid(),'22222222-2222-2222-2222-222222222222');
insert into ticket_seen values (gen_random_uuid(),'22222222-2222-2222-2222-222222222222',now());
\i supabase/migrations/20261216021000_own_row_tables_lock.sql
set request.jwt.claims = '{"sub":"11111111-1111-1111-1111-111111111111"}';
set role authenticated;
select 'own drafts visible' c, count(*) from communication_draft;
with q as (update communication_draft set subject='x' where user_id='22222222-2222-2222-2222-222222222222' returning 1) select 'other draft update rows', count(*) from q;
with q as (delete from communication_thread_read_state where user_id='22222222-2222-2222-2222-222222222222' returning 1) select 'other readstate delete rows', count(*) from q;
select 'other ticket_seen visible', count(*) from ticket_seen;
insert into communication_draft(user_id,subject) values ('11111111-1111-1111-1111-111111111111','own');
select 'own insert ok' c, count(*) from communication_draft;
select public.mark_thread_read(gen_random_uuid());
select 'definer write visible' c, count(*) from communication_thread_read_state;
\set ON_ERROR_STOP 0
insert into communication_draft(user_id,subject) values ('22222222-2222-2222-2222-222222222222','forged');
insert into kb_acknowledgment(article_id,user_id) values (gen_random_uuid(),'22222222-2222-2222-2222-222222222222');
reset role;
select 'drafts total after (owner view)' c, count(*) from communication_draft;
