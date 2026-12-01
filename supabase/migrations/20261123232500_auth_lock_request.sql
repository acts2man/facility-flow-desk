-- ─────────────────────────────────────────────────────────────────────────────
-- Leaver-lock: when user_profile.is_active changes, record a lock request so the
-- login itself (Supabase Auth) is banned / un-banned, and refuse the two changes
-- that must never happen: deactivating the owner and deactivating the last
-- active administrator.
--
-- WHY. user_profile.is_active only gates the React shell (UnderConstruction) and
-- the SECURITY DEFINER role checks. A deactivated person's Supabase Auth login
-- stayed valid: they could still sign in and call PostgREST directly, where 118
-- public tables carry an `authenticated_all` (true) policy. The Auth ban is what
-- closes that door. Decisions by the owner (2026-11-23): accept the up-to-1-hour
-- access-token window; NO shorter JWT lifetime, NO RLS is_active check.
--
-- WHAT THIS MIGRATION DOES (and does not)
--   1. auth_lock_request   - one row per is_active change; the work queue the
--                            set-user-lock edge function closes. RLS on, no
--                            policy, no grant to anon / authenticated.
--   2. trigger on user_profile (AFTER UPDATE OF is_active) - refuses the owner
--      and the last active administrator, then records the request. It fires for
--      EVERY writer (client, service_role, SQL), because a BEFORE guard that
--      skips service_role would miss exactly the out-of-band deactivations.
--   3. auth_lock_revoke_sessions(uuid) - service_role-only helper the edge
--      function calls to end a locked user's sessions and refresh tokens. The
--      Auth admin API has no "sign out user by id" call (admin.signOut needs the
--      user's own JWT), so this is done in the database.
--   It does NOT touch banned_until, auth.users, is_active defaults, approval
--   behaviour, any existing account, any RLS policy or any grant on user_profile.
--   Nothing runs until the set-user-lock function is deployed.
--
-- LAST-ADMINISTRATOR RULE. An "administrator" is exactly what
-- can_administer_user_accounts() / is_role_admin() already mean: user_profile.role
-- = 'admin', OR functional_assignment.assigned_role = 'app_manager' joined on
-- lower(email). The target may not be deactivated if, excluding the target, no
-- OTHER active administrator would remain whose login is not itself banned
-- (auth.users.banned_until in the future). A banned administrator cannot sign in,
-- so counting one would let the system be left with nobody who can recover it.
-- A transaction-scoped advisory lock serialises concurrent deactivations so two
-- administrators cannot deactivate each other at the same moment.
--
-- OWNER RULE. user_profile id 41e48971-5109-4b7f-b81c-02177f6cf06a, or the email
-- troy@reputationguardians.net, may never be deactivated (CLAUDE.md §10).
-- ─────────────────────────────────────────────────────────────────────────────

create table if not exists public.auth_lock_request (
  id                 uuid primary key default gen_random_uuid(),
  user_id            uuid not null,
  action             text not null check (action in ('lock', 'unlock')),
  status             text not null default 'pending'
                       check (status in ('pending', 'done', 'failed', 'superseded')),
  requested_by       uuid,
  attempts           integer not null default 0,
  last_error         text,
  banned_until_after timestamptz,
  created_at         timestamptz not null default now(),
  updated_at         timestamptz not null default now(),
  completed_at       timestamptz
);

comment on table public.auth_lock_request is
  'Work queue for the set-user-lock edge function: one row per user_profile.is_active change. lock = ban the Auth login + end its sessions; unlock = lift the ban. pending/failed rows are retried from User Management. Service role only.';

create index if not exists auth_lock_request_open_idx
  on public.auth_lock_request (created_at)
  where status in ('pending', 'failed');
create index if not exists auth_lock_request_user_idx
  on public.auth_lock_request (user_id, created_at desc);

alter table public.auth_lock_request enable row level security;
-- No policy on purpose: only service_role (BYPASSRLS) reads or writes it.
revoke all on table public.auth_lock_request from public, anon, authenticated;
grant select, insert, update on table public.auth_lock_request to service_role;

-- ── "administrator" and "other active administrators": ONE definition ──────
-- Used by the trigger below AND by the edge function's early refusal, so the two
-- can never disagree. Same seats as can_administer_user_accounts() / is_role_admin().

create or replace function public.auth_lock_is_admin(p_user_id uuid)
returns boolean
language sql
stable
security definer
set search_path = public, pg_temp
as $$
  select exists (
    select 1 from public.user_profile up
     where up.id = p_user_id
       and (up.role = 'admin'
            or exists (select 1 from public.functional_assignment fa
                        where lower(fa.user_email) = lower(up.email)
                          and fa.assigned_role = 'app_manager')));
$$;
comment on function public.auth_lock_is_admin(uuid) is
  'True when the user is a platform admin (user_profile.role = admin) or has primary functional role app_manager. Ignores is_active.';
revoke all on function public.auth_lock_is_admin(uuid) from public, anon, authenticated;
grant execute on function public.auth_lock_is_admin(uuid) to service_role;

create or replace function public.auth_lock_active_admin_count(p_exclude_user_id uuid)
returns integer
language sql
stable
security definer
set search_path = public, pg_temp
as $$
  select count(*)::integer
    from public.user_profile up
   where up.is_active
     and up.id <> p_exclude_user_id
     and public.auth_lock_is_admin(up.id)
     and not exists (select 1 from auth.users u
                      where u.id = up.id
                        and u.banned_until is not null
                        and u.banned_until > now());
$$;
comment on function public.auth_lock_active_admin_count(uuid) is
  'Number of ACTIVE administrators other than the given user whose Auth login is not banned. The last-administrator rule needs this to be >= 1.';
revoke all on function public.auth_lock_active_admin_count(uuid) from public, anon, authenticated;
grant execute on function public.auth_lock_active_admin_count(uuid) to service_role;

-- ── the trigger ──────────────────────────────────────────────────────────────

create or replace function public.user_profile_is_active_lock()
returns trigger
language plpgsql
security definer
set search_path = public, pg_temp
as $$
declare
  c_owner_id    constant uuid := '41e48971-5109-4b7f-b81c-02177f6cf06a';
  c_owner_email constant text := 'troy@reputationguardians.net';
begin
  if new.is_active is not distinct from old.is_active then
    return new;
  end if;

  if new.is_active is not true then
    -- Deactivation.
    if new.id = c_owner_id or lower(btrim(coalesce(new.email, ''))) = c_owner_email then
      raise exception 'The owner account cannot be deactivated.'
        using errcode = '42501', hint = 'owner_account';
    end if;

    -- One at a time, so two administrators cannot deactivate each other.
    perform pg_advisory_xact_lock(hashtextextended('user_profile:last_active_administrator', 0));

    if old.is_active is true
       and public.auth_lock_is_admin(new.id)
       and public.auth_lock_active_admin_count(new.id) = 0 then
      raise exception 'Cannot deactivate the last active administrator.'
        using errcode = '23514', hint = 'last_active_administrator';
    end if;
  end if;

  -- Whatever was still open for this user is now stale: the latest change wins.
  update public.auth_lock_request
     set status = 'superseded', updated_at = now()
   where user_id = new.id and status in ('pending', 'failed');

  insert into public.auth_lock_request (user_id, action, requested_by)
  values (new.id,
          case when new.is_active then 'unlock' else 'lock' end,
          public.effective_actor_uuid(auth.uid()));

  return new;
end;
$$;

comment on function public.user_profile_is_active_lock() is
  'AFTER UPDATE OF is_active on user_profile: refuses deactivating the owner or the last active administrator (excluding banned administrators), then queues an auth_lock_request.';
revoke all on function public.user_profile_is_active_lock() from public, anon, authenticated;

create trigger trg_user_profile_is_active_lock
  after update of is_active on public.user_profile
  for each row
  when (old.is_active is distinct from new.is_active)
  execute function public.user_profile_is_active_lock();

-- ── session / refresh-token revocation (service_role only) ───────────────────

create or replace function public.auth_lock_revoke_sessions(p_user_id uuid)
returns jsonb
language plpgsql
security definer
set search_path = public, auth, pg_temp
as $$
declare
  v_tokens   integer;
  v_sessions integer;
begin
  update auth.refresh_tokens
     set revoked = true, updated_at = now()
   where user_id = p_user_id::text and revoked = false;
  get diagnostics v_tokens = row_count;

  -- Deleting a session is how Supabase Auth ends it (refresh tokens cascade).
  delete from auth.sessions where user_id = p_user_id;
  get diagnostics v_sessions = row_count;

  return jsonb_build_object('refresh_tokens_revoked', v_tokens, 'sessions_deleted', v_sessions);
end;
$$;

comment on function public.auth_lock_revoke_sessions(uuid) is
  'Ends every Auth session and refresh token of one user. Called only by the set-user-lock edge function, after the ban is applied. service_role only.';
revoke all on function public.auth_lock_revoke_sessions(uuid) from public, anon, authenticated;
grant execute on function public.auth_lock_revoke_sessions(uuid) to service_role;

notify pgrst, 'reload schema';
