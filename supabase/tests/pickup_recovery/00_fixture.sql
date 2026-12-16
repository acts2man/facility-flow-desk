-- Minimal stand-in for the live objects 20261201201800 touches, so the proof
-- runs on a throwaway cluster with no Supabase and no production data.
create schema if not exists auth;
create role anon;
create role authenticated;
create role service_role;
grant usage on schema public to anon, authenticated, service_role;

create table public.ai_developer_thread (
  id uuid primary key default gen_random_uuid(),
  ticket_id uuid,
  engineering_status text default 'discussing',
  updated_at timestamptz default now());

create table public.ai_developer_message (
  id uuid primary key default gen_random_uuid(),
  thread_id uuid, author_kind text, kind text, body text,
  created_at timestamptz default now());

create table public.ai_developer_github_link (
  id uuid primary key default gen_random_uuid(),
  thread_id uuid not null,
  ref uuid default gen_random_uuid(),
  seq integer not null default 1,
  kind text not null,
  status text not null default 'sent',
  status_source text,
  issue_number integer,
  pr_number integer,
  failure text,
  created_at timestamptz default now(),
  sent_at timestamptz default now(),
  last_event_at timestamptz default now());

create table public.ai_developer_github_config (
  id boolean primary key default true,
  enabled boolean not null default false,
  agent_logins text[] default '{}',
  repo text default 'acts2man/facility-flow-desk');

insert into public.ai_developer_github_config (id, enabled, agent_logins)
values (true, true, array['acts2man']);
