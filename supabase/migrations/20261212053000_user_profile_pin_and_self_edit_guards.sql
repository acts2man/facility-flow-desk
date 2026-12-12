-- ─────────────────────────────────────────────────────────────────────────────
-- Two holes on public.user_profile, closed without touching a policy, a grant or a column.
--
-- public.user_profile still has one policy, `authenticated_all` (FOR ALL, true / true), so the
-- database lets any signed-in login write any column of any row unless a trigger says no.
-- 20261009021721 (role / email / is_admin) and 20261009030049 (account access fields) added two such
-- triggers. Two things were left outside them:
--
--  1. THE LEGACY PIN COLUMNS: ssn_pin_hash, ssn_pin_attempts, ssn_pin_locked_until.
--     20261007021931 (one six-digit PIN) cleared them for everyone and no live function reads or
--     writes them any more (checked on live 2026-11-30: no function body mentions any of the three).
--     They are still writable by any signed-in login, on their own row or anyone else's, which would
--     let a login plant a hash or clear a lock if anything ever reads them again.
--     The columns are NOT dropped here (owner decision pending).
--
--     NEW sibling trigger trg_user_profile_guard_ssn_pin (function guard_user_profile_ssn_pin_fields):
--     the same shape and the same bypass rules as guard_user_profile_account_fields. Only a request
--     arriving as `authenticated` / `anon` is checked; service_role, postgres and SECURITY DEFINER
--     functions pass; an account administrator (can_administer_user_accounts()) passes; everyone else
--     may leave the three columns as they are (NEW compared with OLD, so an unchanged re-save works)
--     and may insert a row only with them at their defaults (null / 0 / null).
--     The three existing triggers and their functions are NOT modified.
--
--  2. update_user_name / update_user_profile_picture accepted ANY p_user_id from ANY caller (both are
--     SECURITY INVOKER with no check, executable by authenticated and anon), so a login could rename
--     or re-photo someone else. Each call is now refused unless it is the person themself or an account
--     administrator (can_administer_user_accounts); the refusal raises 42501. Callers that are not an API role
--     (service_role, postgres) are not checked, like the triggers. Signature, return shape
--     ({success:true} / {error:'user_not_found'}), SECURITY INVOKER, grants and the update itself
--     are unchanged; the only edits are the check and schema-qualifying user_profile.
--     Only /user-management calls them (src/pages/UserManagement.jsx). That route is reachable by more than
--     app_manager / platform admin: executive_director, office_manager and compliance_manager reach it too (all four
--     are FULL_ACCESS_ROLES in src/lib/permissions.js). Reaching the route is not what passes the check; only an
--     account administrator does. Today (live, read 2026-12-02) can_administer_user_accounts() is: an ACTIVE login
--     whose platform role is 'admin', or an active login whose functional role is app_manager. That is four logins:
--     the app_manager seat and three executive_director seats that hold platform role 'admin'. An office_manager or
--     compliance_manager login that holds neither is refused when it renames or re-photos ANOTHER person (its own
--     name and photo still work). The rule itself is not changed here.
--
-- No policy, grant, column, read rule or existing trigger is changed.
-- Rollback (not in supabase/migrations on purpose): supabase/rollbacks/20261212053000_rollback_user_profile_pin_and_self_edit_guards.sql
-- ─────────────────────────────────────────────────────────────────────────────

create or replace function public.guard_user_profile_ssn_pin_fields()
returns trigger
language plpgsql
set search_path = public, pg_temp
as $$
begin
  -- Only requests arriving through the API are checked (service_role, postgres and SECURITY DEFINER
  -- functions pass), exactly like guard_user_profile_account_fields().
  if current_user not in ('authenticated', 'anon') then
    return new;
  end if;
  if public.can_administer_user_accounts() then
    return new;
  end if;

  if tg_op = 'INSERT' then
    -- First-login self-provisioning: the three columns at their defaults.
    if new.ssn_pin_hash is not null
       or coalesce(new.ssn_pin_attempts, 0) <> 0
       or new.ssn_pin_locked_until is not null then
      raise exception 'Only an administrator can set PIN security fields.'
        using errcode = '42501';
    end if;
    return new;
  end if;

  if new.ssn_pin_hash is distinct from old.ssn_pin_hash
     or new.ssn_pin_attempts is distinct from old.ssn_pin_attempts
     or new.ssn_pin_locked_until is distinct from old.ssn_pin_locked_until then
    raise exception 'Only an administrator can change PIN security fields.'
      using errcode = '42501';
  end if;
  return new;
end;
$$;

comment on function public.guard_user_profile_ssn_pin_fields() is
  'BEFORE INSERT/UPDATE on user_profile: only an account administrator (or a non-API writer) may change ssn_pin_hash, ssn_pin_attempts, ssn_pin_locked_until. Sibling of guard_user_profile_account_fields.';

drop trigger if exists trg_user_profile_guard_ssn_pin on public.user_profile;
create trigger trg_user_profile_guard_ssn_pin
  before insert or update on public.user_profile
  for each row execute function public.guard_user_profile_ssn_pin_fields();

-- ── the two self/admin-only writers ─────────────────────────────────────────────────────────────

create or replace function public.update_user_name(p_user_id uuid, p_first_name text, p_last_name text, p_full_name text default null::text)
 returns jsonb
 language plpgsql
as $function$
begin
  if current_user in ('authenticated', 'anon')
     and p_user_id is distinct from auth.uid()
     and not public.can_administer_user_accounts() then
    raise exception 'You can only change your own name.'
      using errcode = '42501';
  end if;
  update public.user_profile
    set first_name = p_first_name, last_name = p_last_name, updated_at = now()
    where id = p_user_id;
  if not found then return jsonb_build_object('error','user_not_found'); end if;
  return jsonb_build_object('success', true);
end; $function$;

create or replace function public.update_user_profile_picture(p_user_id uuid, p_profile_picture_url text)
 returns jsonb
 language plpgsql
as $function$
begin
  if current_user in ('authenticated', 'anon')
     and p_user_id is distinct from auth.uid()
     and not public.can_administer_user_accounts() then
    raise exception 'You can only change your own photo.'
      using errcode = '42501';
  end if;
  update public.user_profile
    set profile_photo_url = p_profile_picture_url, updated_at = now()
    where id = p_user_id;
  if not found then return jsonb_build_object('error','user_not_found'); end if;
  return jsonb_build_object('success', true);
end; $function$;

notify pgrst, 'reload schema';
