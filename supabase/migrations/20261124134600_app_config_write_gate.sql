-- app_config: reads stay open to signed-in users, WRITES only for executives and the app manager.
--
-- WHY. public.app_config holds 26 settings (read from live 2026-11-24, key names only). Its single policy was
-- `authenticated_all` (FOR ALL TO authenticated, using true / with check true), so ANY signed-in login could change
-- any of them, including:
--   email_sandbox                      - whether real payers and families receive mail (live value: 'off')
--   payout_require_approved_timecard   - a payroll control
--   billing_roll_forward_guard, billing_gap_*, billing_date_reconcile_mode, late_fee_effective_from - billing engine
--   support_*, task_department_default_*, *_assignees - where mail and tasks are routed
--   ai_assistant_base_prompt           - the assistant's instructions
-- No key looks like a credential (names and value shapes checked); this is about CONTROL, not secrecy.
--
-- WHO WRITES TODAY (searched src/, supabase/functions/ and the live functions and cron jobs, 2026-11-24):
--   * the ONLY application writer is src/components/tasks/TaskRoutingConfigCard.jsx (Admin Users -> Task routing:
--     insert/update by key of four task_department_default_* / insurance keys);
--   * every edge function and every database function READS app_config; none writes it, and no cron job mentions it;
--   * migrations seed it as the migration owner, and the owner's hand-run SQL (e.g. the Weekly Insurance Check launch
--     switch) runs as postgres. postgres and service_role carry BYPASSRLS, so none of that is affected.
--
-- WHAT CHANGES.
--   1. public.can_write_app_config(): the signed-in, ACTIVE login whose PRIMARY functional role is executive_director or
--      app_manager. Same shape as can_manage_recurring_tasks(). additional_roles, tab_access and the platform admin role do
--      not widen it. To widen, edit the array below AND APP_CONFIG_WRITE_ROLES in src/lib/appConfigAccess.js (a test
--      fails if they differ).
--   2. The single FOR ALL policy is replaced by one SELECT policy (true, unchanged for reading) and three write policies
--      (INSERT / UPDATE / DELETE) gated on that function.
--   3. TRUNCATE, REFERENCES and TRIGGER are revoked from anon and authenticated: row-level security does not apply to
--      TRUNCATE, so a policy alone would not have stopped a signed-in login from emptying the table. anon also loses
--      INSERT / UPDATE / DELETE (it never passed RLS; the grant was just never used).
--
-- SEATS THAT LOSE THE ABILITY TO SAVE Task routing: office_manager, compliance_manager, it_department and a platform
-- admin with no functional role can open /AdminUsers today (read with canAccess). They keep read access, and the card now
-- shows read-only for them. Whether office_manager (owner/executive tier per CLAUDE.md section 10) belongs in the list is
-- the owner's decision; it is one array element.
--
-- DOES NOT touch any row: there is no INSERT / UPDATE / DELETE against app_config in this file (a test pins it).

create or replace function public.can_write_app_config()
returns boolean
language sql
stable
security definer
set search_path to 'public', 'pg_temp'
as $$
  select exists (
    select 1
      from public.user_profile up
      join public.functional_assignment fa on lower(fa.user_email) = lower(up.email)
     where up.id = auth.uid()
       and coalesce(up.is_active, false)
       and fa.assigned_role in ('executive_director', 'app_manager')
  );
$$;

-- A SECURITY DEFINER function must not be callable by anon (lint-definer-grants).
revoke all on function public.can_write_app_config() from public, anon;
grant execute on function public.can_write_app_config() to authenticated, service_role;

alter table public.app_config enable row level security;

drop policy if exists authenticated_all on public.app_config;
drop policy if exists app_config_read on public.app_config;
drop policy if exists app_config_insert on public.app_config;
drop policy if exists app_config_update on public.app_config;
drop policy if exists app_config_delete on public.app_config;

create policy app_config_read   on public.app_config for select to authenticated using (true);
create policy app_config_insert on public.app_config for insert to authenticated with check (public.can_write_app_config());
create policy app_config_update on public.app_config for update to authenticated
  using (public.can_write_app_config()) with check (public.can_write_app_config());
create policy app_config_delete on public.app_config for delete to authenticated using (public.can_write_app_config());

revoke truncate, references, trigger on public.app_config from anon, authenticated;
revoke insert, update, delete on public.app_config from anon;
