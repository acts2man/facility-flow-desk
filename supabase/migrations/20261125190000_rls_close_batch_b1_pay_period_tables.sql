-- Batch B1 of the 26 "row security off" tables (pay-period and scheduling-setup tables). Applied to live via merge (see the migration ledger).
-- Reviewed by the owner before it merges. Proof script (rolled back, to be run only on the owner's "ready"):
-- supabase/tests/rls_batch_b1/01_rollback_test.sql. One-step undo (NOT in this folder, so a merge can never apply it):
-- supabase/rollbacks/20261125190000_rollback_rls_close_batch_b1_pay_period_tables.sql
-- The stamp is a placeholder: it is re-stamped to a real current UTC time, later than the live ledger and every open PR, only
-- when the owner says "merge".
--
-- Four tables have row security OFF and no policy, so every signed-in login can read, change, delete or wipe them (they also
-- hold TRUNCATE / REFERENCES / TRIGGER, and TRUNCATE is not subject to RLS at all). `anon` holds nothing on any of them.
-- Read from live 2026-11-25: pay_cycle_setting 1 row, pay_period 62, schedule_name_map 357, timesheet_recap 2.
--
-- WHAT THIS DOES
--   1. Enables row level security on the four tables (not FORCE: postgres, service_role, supabase_admin and
--      ai_readonly_reader all carry BYPASSRLS on live, so every SECURITY DEFINER function, trigger, cron job
--      (ensure-pay-periods-weekly, close-lapsed-pay-periods, check-pay-period-coverage-daily) and edge function
--      (timesheet-portal, issue-timesheet-links, send-timesheet-reminders, send-period-recaps, render-timesheet-pdf,
--      send-payout-check-list) keeps working exactly as it does today).
--   2. Adds one policy per command, each limited to the seats that use that command in the app today.
--   3. Revokes TRUNCATE / REFERENCES / TRIGGER from `authenticated`, and everything from `anon` / PUBLIC.
--
-- WHO MAY DO WHAT (read from the code and from live on 2026-11-25; "same access as today" was the owner's instruction)
--   pay_period            read    can_read_pay_period_dates()      = workforce seats + Home Directors (their
--                                                                    /timecard-approval page reads the period dates)
--                         change  can_use_workforce_pay_tables()   (reopen a locked period from Timesheets). No client
--                                                                    insert or delete: no screen does either; the weekly
--                                                                    ensure_pay_periods() cron (SECURITY DEFINER) creates rows.
--   pay_cycle_setting     read    can_use_workforce_pay_tables()   (scheduling header, via get_pay_period())
--                         change  can_manage_payroll_adjustments() (active payroll tier). No screen writes it today.
--   schedule_name_map     read, insert, update   can_use_workforce_pay_tables()  (the scheduling board's relink). No delete: the
--                                                                    board only upserts.
--   timesheet_recap       read    can_use_workforce_pay_tables()   (the Timesheets page shows recap delivery progress). No client
--                                                                    write: the send-period-recaps edge function (service role)
--                                                                    writes it.
--
--   can_use_workforce_pay_tables() is true for an ACTIVE login that
--       * has the primary functional role app_manager / executive_director / office_manager / compliance_manager (the four seats
--         with no route allow-list in permissions.js, so they open Scheduling, Timesheets and Timecard Approval), OR
--       * holds a Workforce, Workforce:scheduling, Workforce:timesheets or Workforce:attendance-exceptions tab grant (the tokens that open those pages), OR
--       * is a platform admin with no functional role (canAccess fallback).
--   can_read_pay_period_dates() is that, OR a primary role of home_director (legacy care_home_director is normalized), OR a
--   Workforce:timecard-approval tab grant. It is false for caregiver, home_admin, it_department, placement_agent,
--   accounting_manager, resident_services_coordinator (unless they hold one of the tab grants above), a deactivated login
--   and a signed-in login with no profile.
--
-- WHAT STOPS WORKING FOR WHOM (nothing a person can do through a screen today)
--   Walked from every route each seat can open (import closure, 2026-11-25): caregiver, home_admin, placement_agent,
--   accounting_manager and resident_services_coordinator reach none of the four tables. A Home Director reaches pay_period
--   only (timesheetsData.getPayPeriods, get_adjustment_period_window). The raw table access that is removed was never used by a
--   screen for those seats.
--
-- FUNCTIONS THAT RUN AS THE CALLER (SECURITY INVOKER) AND READ THESE TABLES, checked one by one:
--   get_pay_period() (pay_period + pay_cycle_setting)  - called only by the Scheduling header: workforce seats.
--   get_adjustment_period_window(), current_open_pay_period() - Payroll Adjustment dialog, opened from /timesheets and
--                                                       /timecard-approval: workforce seats and Home Directors (pay_period only).
--   payout_prep_window(), payout_run_close()           - payroll tier (assert_payout_run_access / can_run_payout).
--   pay_period_outstanding_shifts(), recompute_staggered_breaks(), enforce_timesheet_link_grace() - run for scheduling and
--                                                       Timesheets seats (all in the workforce gate), or as service role.
--   None is changed by this migration.
--
-- Not changed here: v_payout_summary (already security_invoker, read by the payroll tier only); v_unbacked_paid_timecard
-- (no client grant). Both keep working; the first now reads pay_period as the caller.

-- ---------------------------------------------------------------------------------------------------------------------------
-- Gates. SECURITY DEFINER predicates that read auth.uid() and never a client-supplied role; PUBLIC and anon revoked.
-- ---------------------------------------------------------------------------------------------------------------------------
create or replace function public.can_use_workforce_pay_tables()
returns boolean
language sql
stable
security definer
set search_path to 'public'
as $fn$
  select exists (
    select 1
      from user_profile up
      left join functional_assignment fa on lower(fa.user_email) = lower(up.email)
     where up.id = auth.uid()
       and up.is_active
       and (
             -- the four full-access seats (canAccess short-circuit; primary role only)
             normalize_role(fa.assigned_role) in ('app_manager','executive_director','office_manager','compliance_manager')
             -- the tab grants that open Scheduling and Timesheets
          or exists (select 1
                       from jsonb_array_elements_text(coalesce(up.tab_access, '[]'::jsonb)) tok
                      where tok in ('Workforce','Workforce:scheduling','Workforce:timesheets','Workforce:attendance-exceptions'))
             -- platform admin with no functional role (canAccess fallback)
          or (fa.assigned_role is null and up.role = 'admin')
       )
  );
$fn$;

create or replace function public.can_read_pay_period_dates()
returns boolean
language sql
stable
security definer
set search_path to 'public'
as $fn$
  select public.can_use_workforce_pay_tables()
      or exists (
    select 1
      from user_profile up
      left join functional_assignment fa on lower(fa.user_email) = lower(up.email)
     where up.id = auth.uid()
       and up.is_active
       and (
             -- /timecard-approval is the Home Director's page; it reads the period dates, never a rate
             normalize_role(fa.assigned_role) = 'home_director'
          or exists (select 1
                       from jsonb_array_elements_text(coalesce(up.tab_access, '[]'::jsonb)) tok
                      where tok = 'Workforce:timecard-approval')
       )
  );
$fn$;

revoke all on function public.can_use_workforce_pay_tables() from public, anon;
revoke all on function public.can_read_pay_period_dates()    from public, anon;
grant execute on function public.can_use_workforce_pay_tables() to authenticated, service_role;
grant execute on function public.can_read_pay_period_dates()    to authenticated, service_role;

comment on function public.can_use_workforce_pay_tables() is
  'Seats that open Scheduling / Timesheets (owner decision 2026-11-25: same access as today). Gate for pay_period changes, pay_cycle_setting reads, schedule_name_map and timesheet_recap. Reads auth.uid(); anon has no EXECUTE.';
comment on function public.can_read_pay_period_dates() is
  'can_use_workforce_pay_tables() plus Home Directors (their /timecard-approval page reads the period dates). Separate function so reads can widen without moving who may change a period.';

-- ---------------------------------------------------------------------------------------------------------------------------
-- Row security on, then policies.
-- ---------------------------------------------------------------------------------------------------------------------------
alter table public.pay_cycle_setting enable row level security;
alter table public.pay_period        enable row level security;
alter table public.schedule_name_map  enable row level security;
alter table public.timesheet_recap    enable row level security;

-- pay_period
create policy pay_period_select_period_reader on public.pay_period
  for select to authenticated using (public.can_read_pay_period_dates());
create policy pay_period_update_workforce_seat on public.pay_period
  for update to authenticated
  using (public.can_use_workforce_pay_tables()) with check (public.can_use_workforce_pay_tables());

-- pay_cycle_setting
create policy pay_cycle_setting_select_workforce_seat on public.pay_cycle_setting
  for select to authenticated using (public.can_use_workforce_pay_tables());
create policy pay_cycle_setting_update_payroll_tier on public.pay_cycle_setting
  for update to authenticated
  using (public.can_manage_payroll_adjustments()) with check (public.can_manage_payroll_adjustments());

-- schedule_name_map
create policy schedule_name_map_select_workforce_seat on public.schedule_name_map
  for select to authenticated using (public.can_use_workforce_pay_tables());
create policy schedule_name_map_insert_workforce_seat on public.schedule_name_map
  for insert to authenticated with check (public.can_use_workforce_pay_tables());
create policy schedule_name_map_update_workforce_seat on public.schedule_name_map
  for update to authenticated
  using (public.can_use_workforce_pay_tables()) with check (public.can_use_workforce_pay_tables());

-- timesheet_recap (read only for the app; the edge function writes as service role)
create policy timesheet_recap_select_workforce_seat on public.timesheet_recap
  for select to authenticated using (public.can_use_workforce_pay_tables());

-- ---------------------------------------------------------------------------------------------------------------------------
-- Grants: nothing for anon / PUBLIC; no TRUNCATE / REFERENCES / TRIGGER for signed-in logins (TRUNCATE ignores RLS).
-- INSERT / DELETE grants that no policy can use are left in place on purpose: with row security on and no matching
-- policy they are refused, and keeping the table grants unchanged keeps the undo a pure policy drop.
-- ---------------------------------------------------------------------------------------------------------------------------
revoke all on public.pay_cycle_setting, public.pay_period, public.schedule_name_map, public.timesheet_recap from public, anon;
revoke truncate, references, trigger on public.pay_cycle_setting, public.pay_period, public.schedule_name_map, public.timesheet_recap from authenticated;

-- ---------------------------------------------------------------------------------------------------------------------------
-- Self-check: the migration refuses to finish if the four tables are not closed as described.
-- ---------------------------------------------------------------------------------------------------------------------------
do $check$
declare
  t text; v_on int; v_pol int;
begin
  select count(*) into v_on from pg_class c
   where c.relnamespace = 'public'::regnamespace and c.relname in ('pay_cycle_setting','pay_period','schedule_name_map','timesheet_recap')
     and c.relrowsecurity;
  if v_on <> 4 then raise exception 'B1 self-check: expected 4 tables with row security on, found %', v_on; end if;

  select count(*) into v_pol from pg_policies
   where schemaname = 'public' and tablename in ('pay_cycle_setting','pay_period','schedule_name_map','timesheet_recap');
  if v_pol <> 8 then raise exception 'B1 self-check: expected 8 policies, found %', v_pol; end if;

  if exists (select 1 from pg_policies where schemaname = 'public'
                and tablename in ('pay_cycle_setting','pay_period','schedule_name_map','timesheet_recap')
                and (qual = 'true' or with_check = 'true')) then
    raise exception 'B1 self-check: an open (true) policy exists';
  end if;

  foreach t in array array['pay_cycle_setting','pay_period','schedule_name_map','timesheet_recap'] loop
    if has_table_privilege('anon', 'public.'||t, 'select') or has_table_privilege('anon', 'public.'||t, 'insert') then
      raise exception 'B1 self-check: anon still has access to %', t;
    end if;
    if has_table_privilege('authenticated', 'public.'||t, 'truncate') then
      raise exception 'B1 self-check: authenticated can still truncate %', t;
    end if;
  end loop;

  if has_function_privilege('anon', 'public.can_use_workforce_pay_tables()', 'execute')
     or has_function_privilege('anon', 'public.can_read_pay_period_dates()', 'execute') then
    raise exception 'B1 self-check: anon can execute a gate function';
  end if;
end
$check$;
