-- Add user_profile.display_role_label, which the app has read since PR #703 but no migration ever created.
--
-- Found 2026-12-18 (CRM continuity check, read-only on live): src/hooks/useRoleLabelOverrides.js and the login profile
-- read select "id, display_role_label" on every page load; the column does not exist, so Postgres logged about 119
-- errors a day ("column user_profile.display_role_label does not exist") and the display-only role label override
-- (displayRoleFor in src/lib/permissions.js) could never take effect.
--
-- What changes:
--   1. Nullable text column, no default, no row rewritten. NULL = show the role's standard label (today's behaviour).
--   2. Only an account administrator (public.can_administer_user_accounts(), the same seats that manage logins) may set
--      or change it from a signed-in session, so a login cannot relabel itself. Trigger-only check, the same shape as
--      guard_user_profile_account_fields: service_role, postgres and SECURITY DEFINER writers pass.
-- Reading is unchanged (user_profile's existing policies). Nothing in the app writes this column today.
-- Rollback: supabase/rollbacks/20261218130600_rollback_user_profile_display_role_label.sql

alter table public.user_profile add column if not exists display_role_label text;

comment on column public.user_profile.display_role_label is
  'Display-only role label shown instead of the functional role name (displayRoleFor). NULL = standard label. Grants nothing.';

create or replace function public.guard_user_profile_display_role_label()
returns trigger
language plpgsql
security invoker
set search_path to 'public', 'pg_temp'
as $fn$
begin
  if current_user = 'authenticated'
     and NEW.display_role_label is distinct from
         (case when TG_OP = 'UPDATE' then OLD.display_role_label else null end)
     and not public.can_administer_user_accounts() then
    raise exception 'Only an account administrator can change the role label.' using errcode = '42501';
  end if;
  return NEW;
end $fn$;

revoke all on function public.guard_user_profile_display_role_label() from public, anon;

drop trigger if exists trg_user_profile_guard_display_role_label on public.user_profile;
create trigger trg_user_profile_guard_display_role_label
  before insert or update of display_role_label on public.user_profile
  for each row execute function public.guard_user_profile_display_role_label();
