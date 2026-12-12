-- A throwaway model of just enough of the CRM to exercise row security on public.task_sweep_send_failure:
--   * the API roles as on live (service_role and postgres carry BYPASSRLS; anon and authenticated do not),
--   * auth.uid(), user_profile, functional_assignment,
--   * the LIVE body of is_legal_exec() (read from live 2026-12-11, copied verbatim),
--   * a minimal public.task (only the primary key the new table points at),
--   * one login per seat.
\set ON_ERROR_STOP 1
create extension if not exists pgcrypto;
do $$ begin
  if not exists (select 1 from pg_roles where rolname = 'anon') then create role anon; end if;
  if not exists (select 1 from pg_roles where rolname = 'authenticated') then create role authenticated; end if;
  if not exists (select 1 from pg_roles where rolname = 'service_role') then create role service_role; end if;
end $$;
alter role service_role bypassrls;
-- Supabase gives service_role broad privileges on EVERY new public table (live default ACL read 2026-12-11: service_role=arwdDxtm, i.e.
-- including DELETE and TRUNCATE). A bare local cluster has no such default, which is how an earlier version of this proof passed
-- "service_role has no delete grant" without ever testing it. Simulate the default FIRST, before any table below (or the migration) is created.
alter default privileges in schema public grant select, insert, update, delete, truncate on tables to service_role;
create schema if not exists auth;
create table if not exists auth.users (id uuid primary key);
grant usage on schema auth to anon, authenticated, service_role;
create or replace function auth.uid() returns uuid language sql stable as
$$ select coalesce(nullif(current_setting('test.uid', true), ''), nullif(current_setting('request.jwt.claim.sub', true), ''))::uuid $$;

create table public.user_profile (id uuid primary key, email text, is_active boolean default true, role text);
create table public.functional_assignment (id uuid primary key default gen_random_uuid(), user_email text, assigned_role text, additional_roles text[]);
grant usage on schema public to anon, authenticated, service_role;
grant select on public.user_profile, public.functional_assignment to authenticated;

-- live body, verbatim
create or replace function public.is_legal_exec()
 returns boolean language sql stable security definer set search_path to 'public', 'pg_temp' as $function$
  select exists (
    select 1
    from public.user_profile up
    join public.functional_assignment fa on lower(fa.user_email) = lower(up.email)
    where up.id = auth.uid()
      and up.is_active
      and fa.assigned_role in ('executive_director', 'app_manager')
  );
$function$;
revoke all on function public.is_legal_exec() from public, anon;
grant execute on function public.is_legal_exec() to authenticated, service_role;

create table public.task (id uuid primary key);

create or replace function pg_temp.mk(p_n int, p_email text, p_role text, p_active boolean default true, p_platform text default 'user') returns void language plpgsql as $$
declare v_id uuid := ('00000000-0000-0000-0000-0000000000' || lpad(p_n::text, 2, '0'))::uuid;
begin
  insert into auth.users(id) values (v_id);
  insert into public.user_profile(id, email, is_active, role) values (v_id, p_email, p_active, p_platform);
  if p_role is not null then insert into public.functional_assignment(user_email, assigned_role) values (p_email, p_role); end if;
end $$;
select pg_temp.mk(1, 'ed@example.test',        'executive_director');   -- 01 executive seat
select pg_temp.mk(2, 'am@example.test',        'app_manager');          -- 02 executive seat
select pg_temp.mk(3, 'admin@example.test',     null, true, 'admin');    -- 03 platform admin, NO functional role (is_exec() would pass, is_legal_exec() does not)
select pg_temp.mk(4, 'hd@example.test',        'home_director');        -- 04
select pg_temp.mk(5, 'acct@example.test',      'accounting_manager');   -- 05
select pg_temp.mk(6, 'cg@example.test',        'caregiver');            -- 06
select pg_temp.mk(7, 'off@example.test',       'executive_director', false);  -- 07 inactive executive
select pg_temp.mk(8, 'tl@example.test',        'compliance_manager');   -- 08 team lead

-- probe: a brand-new public table, to show the simulated default really applied (run_local_proof.sh asserts this, then drops it)
create table public._default_priv_probe (id int);
