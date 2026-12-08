-- Minimal stand-ins for the live objects 20261202201500 reads. Enough shape to
-- prove the gate; nothing here is the real schema.
create schema if not exists auth;
create table if not exists auth_session (uid uuid);
create or replace function auth.uid() returns uuid language sql stable as $$ select uid from auth_session limit 1 $$;

do $$ begin
  if not exists (select 1 from pg_roles where rolname = 'anon') then create role anon; end if;
  if not exists (select 1 from pg_roles where rolname = 'authenticated') then create role authenticated; end if;
  if not exists (select 1 from pg_roles where rolname = 'service_role') then create role service_role; end if;
end $$;

create table public.support_ticket (
  id uuid primary key default gen_random_uuid(),
  ticket_number text, subject text, status text default 'open',
  reporter_id uuid, reporter_name text, archived_at timestamptz);

create table public.ticket_message (
  id uuid primary key default gen_random_uuid(),
  ticket_id uuid references public.support_ticket(id),
  author_kind text, kind text default 'message', body text,
  is_internal boolean default false, metadata jsonb default '{}'::jsonb,
  created_at timestamptz default now());

create table public.ai_developer_thread (
  id uuid primary key default gen_random_uuid(),
  ticket_id uuid references public.support_ticket(id),
  awaiting_reporter_since timestamptz,
  created_at timestamptz default now());

create table public.ai_developer_assessment (
  id uuid primary key default gen_random_uuid(),
  thread_id uuid references public.ai_developer_thread(id),
  revision integer default 1, questions text[], created_at timestamptz default now());
