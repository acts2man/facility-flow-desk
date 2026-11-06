-- Stand-ins for the Supabase objects the AI Developer migrations touch (throwaway cluster only).
create role anon nologin;
create role authenticated nologin;
create schema auth;
create table auth.users (id uuid primary key);
create function auth.uid() returns uuid language sql stable as $$ select nullif(current_setting('request.jwt.claim.sub', true), '')::uuid $$;
grant usage on schema auth to anon, authenticated;
grant execute on function auth.uid() to anon, authenticated;
create table public.user_profile (id uuid primary key references auth.users(id), role text, is_active boolean);
grant select on public.user_profile to authenticated;
insert into auth.users values
  ('00000000-0000-0000-0000-00000000000a'), ('00000000-0000-0000-0000-00000000000b'),
  ('00000000-0000-0000-0000-00000000000c'), ('00000000-0000-0000-0000-00000000000d');
insert into public.user_profile values
  ('00000000-0000-0000-0000-00000000000a', 'admin', true),   -- the owner
  ('00000000-0000-0000-0000-00000000000b', 'admin', true),   -- another admin (not the requester)
  ('00000000-0000-0000-0000-00000000000c', 'user', true),    -- a staff login
  ('00000000-0000-0000-0000-00000000000d', 'admin', false);  -- an inactive admin
