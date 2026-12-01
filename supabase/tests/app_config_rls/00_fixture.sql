-- A throwaway model of just enough of the CRM to exercise RLS on public.app_config: the table in its CURRENT live shape
-- (one policy, authenticated_all, FOR ALL, true / true; anon and authenticated holding every table privilege), the two
-- user tables the predicate reads, and one login per seat.
\set ON_ERROR_STOP 1
create extension if not exists pgcrypto;
do $$ begin
  if not exists (select 1 from pg_roles where rolname = 'anon') then create role anon; end if;
  if not exists (select 1 from pg_roles where rolname = 'authenticated') then create role authenticated; end if;
  if not exists (select 1 from pg_roles where rolname = 'service_role') then create role service_role; end if;
end $$;
-- Live: service_role and postgres carry BYPASSRLS (read from the catalogue); anon and authenticated do not.
alter role service_role bypassrls;
create schema if not exists auth;
create table if not exists auth.users (id uuid primary key);
-- Live's auth.uid() reads request.jwt.claim(s); 02_live_dry_run.sql sets request.jwt.claim.sub, so the fixture honours both.
create or replace function auth.uid() returns uuid language sql stable as
$$ select coalesce(nullif(current_setting('test.uid', true), ''), nullif(current_setting('request.jwt.claim.sub', true), ''))::uuid $$;

create table public.user_profile (id uuid primary key, email text, is_active boolean default true, role text);
create table public.functional_assignment (id uuid primary key default gen_random_uuid(), user_email text, assigned_role text, additional_roles text[]);

create table public.app_config (key text primary key, value text, updated_at timestamptz default now());
insert into public.app_config (key, value) values ('email_sandbox', 'off'), ('payout_require_approved_timecard', 'on'), ('support_manager_email', 'x@example.test');
alter table public.app_config enable row level security;
create policy authenticated_all on public.app_config for all to authenticated using (true) with check (true);
grant all on public.app_config to anon, authenticated, service_role;   -- live: INSERT,SELECT,UPDATE,DELETE,TRUNCATE,REFERENCES,TRIGGER

-- One login per seat. Ids are fixed so the proof can name them.
create or replace function pg_temp.mk(p_n int, p_email text, p_role text, p_active boolean default true, p_platform text default 'user') returns void language plpgsql as $$
declare v_id uuid := ('00000000-0000-0000-0000-0000000000' || lpad(p_n::text, 2, '0'))::uuid;
begin
  insert into auth.users(id) values (v_id);
  insert into public.user_profile(id, email, is_active, role) values (v_id, p_email, p_active, p_platform);
  if p_role is not null then insert into public.functional_assignment(user_email, assigned_role) values (p_email, p_role); end if;
end $$;
select pg_temp.mk(1,  'exec@x.test',       'executive_director');
select pg_temp.mk(2,  'appmgr@x.test',     'app_manager');
select pg_temp.mk(3,  'officemgr@x.test',  'office_manager');
select pg_temp.mk(4,  'compliance@x.test', 'compliance_manager');
select pg_temp.mk(5,  'acct@x.test',       'accounting_manager');
select pg_temp.mk(6,  'rsc@x.test',        'resident_services_coordinator');
select pg_temp.mk(7,  'placement@x.test',  'placement_agent');
select pg_temp.mk(8,  'homedir@x.test',    'home_director');
select pg_temp.mk(9,  'homeadm@x.test',    'home_admin');
select pg_temp.mk(10, 'caregiver@x.test',  'caregiver');
select pg_temp.mk(11, 'it@x.test',         'it_department');
select pg_temp.mk(12, 'inactive-exec@x.test', 'executive_director', false);
select pg_temp.mk(13, 'platformadmin@x.test', null, true, 'admin');   -- platform admin, NO functional role
select pg_temp.mk(14, 'norole@x.test',     null);
select pg_temp.mk(15, 'noassign-exec@x.test', null, true, 'user');
