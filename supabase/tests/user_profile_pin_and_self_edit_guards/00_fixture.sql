-- Throwaway model of public.user_profile as live stands BEFORE the migration under test (columns, defaults and triggers re-read from live 2026-12-02):
--   26 columns exactly as live has them, policy authenticated_all (FOR ALL, true/true), the three triggers, the two RPCs in their live
--   (SECURITY INVOKER, no check) form.
-- REAL files loaded, not re-typed, IN LIVE ORDER:
--   :mig_roleemail  20261009021721  role / email / is_admin guard + is_role_admin()
--   :mig_account    20261009030049  account-field guard (the OLD version) + can_administer_user_accounts()
--   :mig_mfa        20261124013238  mfa_required default true + the account-field guard as LIVE has it NOW (replaces the old one)
-- 01_proof.sql asserts that the loaded guard_user_profile_account_fields / guard_user_profile_role_email / can_administer_user_accounts /
-- is_role_admin bodies equal the md5(prosrc) read from live on 2026-12-02, so "the fixture is the live rule" is checked, not claimed.
-- NOT real: trg_user_profile_is_active_lock's function is a stub that logs that it fired (the real one needs auth.users bans and the
-- auth_lock_request queue, unrelated to this change).
-- :mig_roleemail, :mig_account and :mig_mfa are passed by the runner script.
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

-- the 26 live columns, same order, types, nullability and defaults. mfa_required is created with its OLD default (false): the real file
-- 20261124013238 flips it to true, and the proof asserts that it did.
create table public.user_profile (
  id uuid primary key,
  email text not null,
  first_name text,
  last_name text,
  role text default 'staff',
  profile_photo_url text,
  is_active boolean default true,
  created_at timestamptz default now(),
  updated_at timestamptz default now(),
  is_admin boolean default false,
  display_name text,
  departments jsonb default '[]'::jsonb,
  department text,
  inbox_email text,
  tab_access jsonb default '[]'::jsonb,
  approval_status text default 'approved',
  approved_by text,
  approved_at timestamptz,
  denial_reason text,
  ssn_pin_hash text,
  ssn_pin_attempts integer default 0,
  ssn_pin_locked_until timestamptz,
  email_signature text,
  mfa_required boolean not null default false,
  theme text,
  exclude_from_task_assignment boolean not null default false);
create table public.functional_assignment (id uuid primary key default gen_random_uuid(), user_email text, assigned_role text, additional_roles text[]);
grant usage on schema public to anon, authenticated, service_role;
grant select, insert, update, delete on public.user_profile, public.functional_assignment to authenticated;
grant all on public.user_profile, public.functional_assignment to service_role;
alter table public.user_profile enable row level security;
create policy authenticated_all on public.user_profile as permissive for all to authenticated using (true) with check (true);

\i :mig_roleemail
\i :mig_account
\i :mig_mfa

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

-- seats. Synthetic ids and e-mails only; the SHAPES are what live has (read 2026-12-02, counts and roles only):
--   live today: exactly four logins pass can_administer_user_accounts(): the app_manager seat, and Nina, Mark and Javier, each an ACTIVE
--   login with platform role 'admin' and functional role 'executive_director' (they pass through the PLATFORM-ROLE arm, not through app_manager).
-- 1 app_manager via the functional arm only, 2 platform admin with no functional role, 3 caregiver A, 4 caregiver B (the victim),
-- 5 office_manager, 6 INACTIVE app_manager, 7 it_department,
-- 8 Nina-shaped, 9 Mark-shaped, 10 Javier-shaped (platform admin + executive_director),
-- 11 compliance_manager (reaches /user-management, not an account administrator),
-- 12 executive_director WITHOUT platform admin (the functional role alone is not the rule)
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
select pg_temp.mk(8, 'nina-shape@x.test', 'executive_director', true, 'admin');
select pg_temp.mk(9, 'mark-shape@x.test', 'executive_director', true, 'admin');
select pg_temp.mk(10, 'javier-shape@x.test', 'executive_director', true, 'admin');
select pg_temp.mk(11, 'compliance@x.test', 'compliance_manager');
select pg_temp.mk(12, 'exec-no-admin@x.test', 'executive_director');
-- victim B holds a (pretend) legacy hash so "change" and "clear" are both testable
update public.user_profile set ssn_pin_hash = 'seeded-hash', ssn_pin_attempts = 2 where id = '00000000-0000-0000-0000-000000000004';
