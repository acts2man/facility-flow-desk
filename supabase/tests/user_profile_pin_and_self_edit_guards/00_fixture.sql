-- Throwaway model of public.user_profile exactly as live stands BEFORE 20261201054500 (read from live 2026-11-30):
--   policy authenticated_all (FOR ALL, true/true), the three triggers, the two RPCs in their live (SECURITY INVOKER, no check) form.
-- REAL files loaded, not re-typed: 20261009021721 (role/email guard + is_role_admin) and 20261009030049 (account-field guard +
-- can_administer_user_accounts). NOT real: trg_user_profile_is_active_lock's function is a stub that logs that it fired (the real one needs
-- auth.users bans and the auth_lock_request queue, unrelated to this change).
-- :mig_roleemail and :mig_account are passed by the runner script.
\set ON_ERROR_STOP 1
create extension if not exists pgcrypto;
do $$ begin
  if not exists (select 1 from pg_roles where rolname = 'anon') then create role anon; end if;
  if not exists (select 1 from pg_roles where rolname = 'authenticated') then create role authenticated; end if;
  if not exists (select 1 from pg_roles where rolname = 'service_role') then create role service_role; end if;
end $$;
alter role service_role bypassrls;
create schema if not exists auth;
grant usage on schema auth to anon, authenticated, service_role;
create or replace function auth.uid() returns uuid language sql stable as
$$ select nullif(current_setting('test.uid', true), '')::uuid $$;
create or replace function auth.jwt() returns jsonb language sql stable as
$$ select jsonb_build_object('email', nullif(current_setting('test.email', true), '')) $$;
grant execute on function auth.uid(), auth.jwt() to anon, authenticated, service_role;

create table public.user_profile (
  id uuid primary key, email text, role text default 'user', is_admin boolean default false, is_active boolean default true,
  approval_status text default 'approved', approved_by uuid, approved_at timestamptz, denial_reason text,
  departments jsonb default '[]'::jsonb, department text, tab_access jsonb default '[]'::jsonb, inbox_email text,
  mfa_required boolean default false, exclude_from_task_assignment boolean default false,
  first_name text, last_name text, profile_photo_url text, updated_at timestamptz,
  ssn_pin_hash text, ssn_pin_attempts integer default 0, ssn_pin_locked_until timestamptz);
create table public.functional_assignment (id uuid primary key default gen_random_uuid(), user_email text, assigned_role text, additional_roles text[]);
grant usage on schema public to anon, authenticated, service_role;
grant select, insert, update, delete on public.user_profile, public.functional_assignment to authenticated;
grant all on public.user_profile, public.functional_assignment to service_role;
alter table public.user_profile enable row level security;
create policy authenticated_all on public.user_profile as permissive for all to authenticated using (true) with check (true);

\i :mig_roleemail
\i :mig_account

create table public.is_active_fired (user_id uuid, at timestamptz default now());
create or replace function public.user_profile_is_active_lock() returns trigger language plpgsql security definer as
$$ begin insert into public.is_active_fired(user_id) values (new.id); return new; end $$;
create trigger trg_user_profile_is_active_lock after update of is_active on public.user_profile
  for each row when (old.is_active is distinct from new.is_active) execute function public.user_profile_is_active_lock();

-- the two RPCs as live has them: SECURITY INVOKER, no check, default PUBLIC execute (LF here, CRLF on live; same text)
create or replace function public.update_user_name(p_user_id uuid, p_first_name text, p_last_name text, p_full_name text default null::text)
 returns jsonb language plpgsql as $function$
begin
  update user_profile
    set first_name = p_first_name, last_name = p_last_name, updated_at = now()
    where id = p_user_id;
  if not found then return jsonb_build_object('error','user_not_found'); end if;
  return jsonb_build_object('success', true);
end; $function$;
create or replace function public.update_user_profile_picture(p_user_id uuid, p_profile_picture_url text)
 returns jsonb language plpgsql as $function$
begin
  update user_profile
    set profile_photo_url = p_profile_picture_url, updated_at = now()
    where id = p_user_id;
  if not found then return jsonb_build_object('error','user_not_found'); end if;
  return jsonb_build_object('success', true);
end; $function$;
grant execute on function public.can_administer_user_accounts(), public.is_role_admin() to authenticated, service_role;

-- seats. 1 app_manager, 2 platform admin (no functional role), 3 caregiver A, 4 caregiver B (the victim), 5 office_manager,
-- 6 INACTIVE app_manager, 7 it_department
create or replace function pg_temp.mk(p_n int, p_email text, p_role text, p_active boolean default true, p_platform text default 'user') returns void language plpgsql as $$
declare v_id uuid := ('00000000-0000-0000-0000-0000000000' || lpad(p_n::text, 2, '0'))::uuid;
begin
  insert into public.user_profile(id, email, is_active, role, first_name, last_name) values (v_id, p_email, p_active, p_platform, 'First' || p_n, 'Last' || p_n);
  if p_role is not null then insert into public.functional_assignment(user_email, assigned_role) values (p_email, p_role); end if;
end $$;
select pg_temp.mk(1, 'appmgr@x.test', 'app_manager');
select pg_temp.mk(2, 'platformadmin@x.test', null, true, 'admin');
select pg_temp.mk(3, 'cg-a@x.test', 'caregiver');
select pg_temp.mk(4, 'cg-b@x.test', 'caregiver');
select pg_temp.mk(5, 'officemgr@x.test', 'office_manager');
select pg_temp.mk(6, 'inactive-appmgr@x.test', 'app_manager', false);
select pg_temp.mk(7, 'it@x.test', 'it_department');
-- victim B holds a (pretend) legacy hash so "change" and "clear" are both testable
update public.user_profile set ssn_pin_hash = 'seeded-hash', ssn_pin_attempts = 2 where id = '00000000-0000-0000-0000-000000000004';
