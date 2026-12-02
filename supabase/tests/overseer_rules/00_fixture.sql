-- Throwaway-cluster fixture for the overseer rules proof. NOT for the live database.
-- Stands in for the Slice 1 / platform helpers the rules functions call. A session setting `t.role` picks the caller's seat.
create role anon nologin; create role authenticated nologin; create role service_role nologin bypassrls;
grant usage on schema public to anon, authenticated, service_role;

create or replace function public.effective_actor_uuid(p uuid default null) returns uuid language sql stable as $$ select p $$;
create or replace function public.overseer__is_overseer() returns boolean language sql stable as $$ select current_setting('t.role', true) = 'overseer' $$;
create or replace function public.overseer__is_leadership() returns boolean language sql stable as $$
  select current_setting('t.role', true) in ('executive_director', 'app_manager', 'home_director', 'compliance_manager') $$;
create or replace function public.is_role_admin() returns boolean language sql stable as $$
  select current_setting('t.role', true) in ('admin', 'app_manager') $$;
create schema auth;
grant usage on schema auth to anon, authenticated;
create or replace function auth.uid() returns uuid language sql stable as $$
  select nullif(nullif(current_setting('request.jwt.claims', true), '')::json ->> 'sub', '')::uuid $$;
