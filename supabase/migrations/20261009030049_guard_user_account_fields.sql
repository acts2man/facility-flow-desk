-- ─────────────────────────────────────────────────────────────────────────────
-- Only an account administrator may change a user's ACCOUNT ACCESS settings.
--
-- Follow-up to 20261009021721_guard_role_and_email_edits.sql (which locked
-- role / email / is_admin). public.user_profile still has the single policy
-- `authenticated_all` (FOR ALL USING true), so until now any signed-in user
-- could, from the browser console, change these on their own row or anyone
-- else's:
--   is_active                      — a deactivated user could switch themselves
--                                    back on (is_active is part of is_exec(),
--                                    is_legal_exec(), is_role_admin(), …)
--   approval_status, approved_by,
--   approved_at, denial_reason     — self-approval
--   departments, department        — department drives finance access
--                                    (has_finance_access) and team inboxes
--   tab_access                     — sidebar / route grants
--   inbox_email                    — inbound personal-mail routing
--                                    (resend-inbound) and the From address
--   mfa_required                   — switching off one's own MFA requirement
--   exclude_from_task_assignment   — Tasks assignee/reviewer lists
--
-- No screen lets a user edit any of these on their OWN profile: the only app
-- writers are /user-management (is_active, departments, tab_access,
-- inbox_email) and /PendingApprovals (approval fields). mfa_required and
-- exclude_from_task_assignment have no app writer at all (set by hand).
--
-- WHO: public.can_administer_user_accounts(). Today the same seats as
-- is_role_admin(): active platform 'admin', or primary functional role
-- 'app_manager'. To widen (e.g. Operations onboarding), add the functional
-- role to the ARRAY below — one line — and to ACCOUNT_ADMIN_FUNCTIONAL_ROLES in
-- src/lib/permissions.js. Role/email changes stay on is_role_admin().
--
-- HOW: like the role guard, a BEFORE trigger compares NEW with OLD, so a form
-- that re-saves UNCHANGED values works for anyone; non-API writers
-- (service_role, postgres, SECURITY DEFINER functions such as
-- handle_new_auth_user) are not checked. A non-admin INSERT (first-login
-- self-provisioning in base44Client.me()) must leave every guarded column at
-- its column default. Sign-up defaults are NOT changed here.
-- No RLS policy or grant changes.
-- ─────────────────────────────────────────────────────────────────────────────

create or replace function public.can_administer_user_accounts()
returns boolean
language sql
stable
security definer
set search_path = public, pg_temp
as $$
  select exists (
           select 1 from public.user_profile up
            where up.id = auth.uid() and up.is_active and up.role = 'admin')
      or exists (
           select 1 from public.user_profile up
             join public.functional_assignment fa on lower(fa.user_email) = lower(up.email)
            where up.id = auth.uid() and up.is_active
              and fa.assigned_role = any (array['app_manager']));  -- widen here, e.g. array['app_manager', 'office_manager']
$$;
comment on function public.can_administer_user_accounts() is
  'May change user account access settings (active, approval, departments, tab_access, inbox_email, mfa_required, exclude_from_task_assignment). Platform admin, or a functional role in the array.';
revoke all on function public.can_administer_user_accounts() from public, anon;
grant execute on function public.can_administer_user_accounts() to authenticated;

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
    if new.is_active is distinct from true
       or new.approval_status is distinct from 'approved'
       or new.approved_by is not null
       or new.approved_at is not null
       or new.denial_reason is not null
       or coalesce(new.departments, '[]'::jsonb) <> '[]'::jsonb
       or new.department is not null
       or coalesce(new.tab_access, '[]'::jsonb) <> '[]'::jsonb
       or new.inbox_email is not null
       or new.mfa_required is distinct from false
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

create trigger trg_user_profile_guard_account_fields
  before insert or update on public.user_profile
  for each row execute function public.guard_user_profile_account_fields();

notify pgrst, 'reload schema';
