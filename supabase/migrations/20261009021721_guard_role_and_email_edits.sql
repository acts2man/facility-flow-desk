-- ─────────────────────────────────────────────────────────────────────────────
-- Only an administrator may change a user's ROLE or EMAIL.
--
-- Before this, public.user_profile and public.functional_assignment each had a
-- single policy `authenticated_all` (FOR ALL USING true WITH CHECK true) and no
-- trigger, so any signed-in user could, from the browser console, set their own
-- user_profile.role = 'admin' or functional_assignment.assigned_role =
-- 'executive_director' and pass every role check in the database (is_exec(),
-- is_exec_or_home_director(), can_see_task(), is_legal_exec(), …). Editing
-- user_profile.email / functional_assignment.user_email to another person's
-- address hijacks that person's functional role the same way, because every
-- role predicate joins the two tables on email.
--
-- SCOPE (owner's instruction): protect ONLY the role and email fields.
--   user_profile:          role, email, is_admin (the boolean role flag read by
--                          is_exec_or_home_director / can_override_unavailability)
--                          — and removing a profile row: deleting a user's
--                          profile makes their next login self-provision a
--                          fresh row with role 'staff', which is a demotion
--                          (and it cascades away their finance_access_grant).
--   functional_assignment: assigned_role, additional_roles, user_email — and,
--                          because an assignment row IS a role grant, creating or
--                          deleting a row.
-- Every other column — name, photo, theme, signature, departments, tab_access,
-- is_active, approval status … — keeps exactly today's behaviour. RLS policies
-- and grants are NOT changed.
--
-- WHO IS AN ADMINISTRATOR: public.is_role_admin() — an active user whose
-- platform role is 'admin' (the is_exec() seat) OR whose primary functional
-- role is 'app_manager'. That is the in-page gate /AdminUsers already uses.
--
-- HOW: a BEFORE trigger on each table compares NEW with OLD, so a screen that
-- re-saves an UNCHANGED role (User Management's save sends `role` every time)
-- keeps working for anyone; only an actual change needs an administrator.
-- The trigger does nothing for non-API roles (service_role, postgres, SECURITY
-- DEFINER functions such as handle_new_auth_user), so sign-up, edge functions
-- and migrations are unaffected.
--
-- Self-provisioning (src/api/base44Client.js me(): the first login inserts the
-- caller's own row with role 'staff') stays allowed: a non-admin INSERT into
-- user_profile must be the caller's own id, the caller's own login email, role
-- 'staff' and is_admin false.
-- ─────────────────────────────────────────────────────────────────────────────

create or replace function public.is_role_admin()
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
            where up.id = auth.uid() and up.is_active and fa.assigned_role = 'app_manager');
$$;
comment on function public.is_role_admin() is
  'May change user roles and emails: active platform admin, or primary functional role app_manager. Same seats as the /AdminUsers in-page gate.';
revoke all on function public.is_role_admin() from public, anon;
grant execute on function public.is_role_admin() to authenticated;

-- ── user_profile ────────────────────────────────────────────────────────────

create or replace function public.guard_user_profile_role_email()
returns trigger
language plpgsql
set search_path = public, pg_temp
as $$
begin
  -- Only requests arriving through the API as a signed-in (or anonymous) user
  -- are checked. service_role, postgres and SECURITY DEFINER functions pass.
  if current_user not in ('authenticated', 'anon') then
    return coalesce(new, old);
  end if;
  if public.is_role_admin() then
    return coalesce(new, old);
  end if;

  if tg_op = 'DELETE' then
    raise exception 'Only an administrator can remove a user.'
      using errcode = '42501';
  end if;

  if tg_op = 'INSERT' then
    -- First-login self-provisioning only.
    if new.id is distinct from auth.uid()
       or lower(coalesce(new.email, '')) <> lower(coalesce(auth.jwt() ->> 'email', ''))
       or coalesce(new.role, 'staff') <> 'staff'
       or coalesce(new.is_admin, false) then
      raise exception 'Only an administrator can set a user''s role or email.'
        using errcode = '42501';
    end if;
    return new;
  end if;

  if new.role is distinct from old.role
     or new.email is distinct from old.email
     or new.is_admin is distinct from old.is_admin then
    raise exception 'Only an administrator can change a user''s role or email.'
      using errcode = '42501';
  end if;
  return new;
end;
$$;

create trigger trg_user_profile_guard_role_email
  before insert or update or delete on public.user_profile
  for each row execute function public.guard_user_profile_role_email();

-- ── functional_assignment ───────────────────────────────────────────────────

create or replace function public.guard_functional_assignment_role_email()
returns trigger
language plpgsql
set search_path = public, pg_temp
as $$
begin
  if current_user not in ('authenticated', 'anon') then
    return coalesce(new, old);
  end if;
  if public.is_role_admin() then
    return coalesce(new, old);
  end if;

  if tg_op in ('INSERT', 'DELETE') then
    raise exception 'Only an administrator can grant or remove a functional role.'
      using errcode = '42501';
  end if;

  if new.assigned_role is distinct from old.assigned_role
     or new.additional_roles is distinct from old.additional_roles
     or new.user_email is distinct from old.user_email then
    raise exception 'Only an administrator can change a user''s role or email.'
      using errcode = '42501';
  end if;
  return new;
end;
$$;

create trigger trg_functional_assignment_guard_role_email
  before insert or update or delete on public.functional_assignment
  for each row execute function public.guard_functional_assignment_role_email();

notify pgrst, 'reload schema';
