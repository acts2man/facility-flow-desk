-- Every NEW user_profile row requires two-step sign-in by default.
--
-- Before: user_profile.mfa_required defaulted to false, so a newly added CRM
-- user was not forced into MFA enrolment (ForceMfaEnroll / PreAuthBoot gate on
-- mfa_required === true).
--
-- Two changes, both needed:
--  1. Column default false -> true. Existing rows are NOT touched (SET DEFAULT
--     only affects future inserts).
--  2. guard_user_profile_account_fields(): its first-login self-provisioning
--     branch required mfa_required IS NOT DISTINCT FROM false. With the new
--     default, the client's first-login insert (src/api/base44Client.js me():
--     {id, email, role:'staff'}, which omits mfa_required) would arrive with
--     true and be refused with 42501, locking every new user out. The branch now
--     requires true instead: a non-admin may still only self-provision, and
--     still cannot switch MFA off. Everything else in the function is byte for
--     byte what is live (md5 of the live definition checked 2026-11-24).
--
-- Creation paths (none sets mfa_required, so all take the default):
--   * auth.users trigger on_auth_user_created -> handle_new_auth_user()
--     (SECURITY DEFINER; guard is skipped for non-authenticated/anon callers)
--   * client first-login insert (authenticated, non-admin; guard applies)
--   * administrator / service-role inserts (guard skipped or admin branch)
-- handle_new_auth_user() is unchanged.

alter table public.user_profile
  alter column mfa_required set default true;

create or replace function public.guard_user_profile_account_fields()
returns trigger
language plpgsql
set search_path = public, pg_temp
as $$
begin
  if current_user not in ('authenticated', 'anon') then
    return new;
  end if;
  if public.can_administer_user_accounts() then
    return new;
  end if;

  if tg_op = 'INSERT' then
    -- First-login self-provisioning: every guarded column at its default.
    -- (mfa_required's default is now true; a non-admin cannot insert false.)
    if new.is_active is distinct from true
       or new.approval_status is distinct from 'approved'
       or new.approved_by is not null
       or new.approved_at is not null
       or new.denial_reason is not null
       or coalesce(new.departments, '[]'::jsonb) <> '[]'::jsonb
       or new.department is not null
       or coalesce(new.tab_access, '[]'::jsonb) <> '[]'::jsonb
       or new.inbox_email is not null
       or new.mfa_required is distinct from true
       or new.exclude_from_task_assignment is distinct from false then
      raise exception 'Only an administrator can set account access settings.'
        using errcode = '42501';
    end if;
    return new;
  end if;

  if new.is_active is distinct from old.is_active
     or new.approval_status is distinct from old.approval_status
     or new.approved_by is distinct from old.approved_by
     or new.approved_at is distinct from old.approved_at
     or new.denial_reason is distinct from old.denial_reason
     or new.departments is distinct from old.departments
     or new.department is distinct from old.department
     or new.tab_access is distinct from old.tab_access
     or new.inbox_email is distinct from old.inbox_email
     or new.mfa_required is distinct from old.mfa_required
     or new.exclude_from_task_assignment is distinct from old.exclude_from_task_assignment then
    raise exception 'Only an administrator can change account access settings.'
      using errcode = '42501';
  end if;
  return new;
end;
$$;

notify pgrst, 'reload schema';
