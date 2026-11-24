-- DRAFT - NOT APPLIED, NOT RUN. Reviewed by the owner before it merges (see the "needs Troy's decision" list in
-- docs/agent/RLS_EIGHT_OPEN_TABLES.md). Proof script (rolled back, to be run only on the owner's "go"):
-- supabase/tests/rls_eight_open_tables/01_rollback_test.sql   (the one-step undo: supabase/rollbacks/20261124033500_rollback_rls_close_eight_open_tables.sql,
-- NOT in this folder, so a merge can never apply it)
--
-- Eight tables have row security OFF and no policy, and give every signed-in login SELECT / INSERT / UPDATE / DELETE
-- plus TRUNCATE, REFERENCES and TRIGGER (TRUNCATE is not subject to RLS at all). `anon` holds nothing on any of them.
-- Read from live 2026-11-24: cardholder_contact (26 rows), lead_condition (0), resident_contact (5),
-- resident_status_history (0), resident_transportation (33), resident_transportation_profile (81),
-- staff_llc_ach_enrollment (259), staff_payroll_adjustment (73).
--
-- WHAT THIS DOES
--   1. Enables row level security on all eight (not FORCE: the table owner `postgres` and `service_role` both carry
--      BYPASSRLS on live, so every SECURITY DEFINER function, trigger, cron job and edge function keeps working).
--   2. Adds per-table, per-command policies. Each gate is a SECURITY DEFINER predicate that reads auth.uid() and never a
--      client-supplied role, in the shape of public.can_access_pipeline() (migration 20261007004324).
--   3. Revokes TRUNCATE / REFERENCES / TRIGGER from `authenticated`, and everything from `anon` / PUBLIC.
--
-- WHO MAY DO WHAT (the gates mirror the app's own route ACL, src/lib/permissions.js, so no seat loses a screen it has):
--   resident_contact, resident_transportation, resident_transportation_profile
--       read + write   can_open_resident_records()  = the seats that can open /residents/:id today
--   resident_status_history
--       read + insert  can_open_resident_records();  no UPDATE;  DELETE only the four full-access seats (the
--                       Purge Test Resident page, which is the only client path that deletes it)
--   lead_condition
--       read + write   can_access_pipeline()  (existing, live; the seats that can open /leads/:id, tab-aware)
--   cardholder_contact
--       read           can_use_cardholder_contacts(false)  (Card Holders, Expense Coding, Bank Import)
--       write          can_use_cardholder_contacts(true)   (Card Holders page only)
--   staff_llc_ach_enrollment
--       read + write   can_manage_ach_enrollment()  = payroll tier (can_run_payout) OR platform admin (the ACH Setups
--                       page is platform-admin only, byte-for-byte is_exec())
--   staff_payroll_adjustment
--       all            can_manage_payroll_adjustments()  = payroll tier
--       floor roles    home_director / compliance_manager ("Team Lead"): SELECT + INSERT only, only for a caregiver who
--                       works at one of their own homes in that LLC (the same rule create_extra_days_payout already
--                       enforces), only dollar rows (days_count is null: a days row's amount divides back to a daily
--                       rate), and an INSERT may not arrive pre-applied or pre-linked.
--                       DELETE: no policy at all. Nothing in the client deletes an adjustment (grep, 2026-11-24).
--
-- WHAT IS DELIBERATELY NOT CHANGED
--   * Column visibility. RLS is row-level: a floor role who may read a dollar adjustment still receives its `amount`
--     column, exactly as the client's payRateVisibility.js already allows for that seat.
--   * No table grant other than TRUNCATE / REFERENCES / TRIGGER is revoked, so a refused write stays a silent
--     0-row result or an RLS violation exactly as on every other RLS table in this schema.
--   * Nothing else in the schema, no function body, no cron job.
--
-- KNOWN SIDE EFFECTS (each is in the owner-decision list):
--   * resident_contact: a seat that reaches /communications but cannot open a resident (today: it_department) stops
--     seeing family-contact names in the inbox.
--   * staff_payroll_adjustment: Expense Coding's ride-advance link writes ride_bank_transaction_id from the browser.
--     That is now payroll tier only. (Today the client already strips `amount` for accounting_manager / RSC, so the
--     suggestion could not have matched for them - see the doc.)
--   * staff_payroll_adjustment: a floor role reads the TABLE for dollar rows only. Extra Days rows reach them through the
--     view public.staff_payroll_adjustment_floor (owner decision 2026-11-24): the row is visible, `amount` and the
--     free-text `description` (which carries the typed note) are NULL on a days row. The dialog's outstanding list
--     reads that view for every seat that cannot see pay rates (src/lib/payrollAdjustments.js).
--   * Access that exists today ONLY through a tab_access token is honoured where the app's gate honours it:
--     'Residents' (resident tables), 'Placement' (via can_access_pipeline), 'Finance' / 'Bank Activity' / 'Setup'
--     (cardholder_contact). A 'Communications' token alone does NOT open resident_contact.
--
-- ORDERING. This file must carry a version later than max(version) in the live ledger at merge time
-- (20261123193813 when it was drafted, 2026-11-24). The other open migrations on branches on 2026-11-24 topped out at
-- 20261124032000; this file is stamped after them. Re-check the ledger and the open branches immediately before merging
-- (CLAUDE.md section 0A rule 3).

-- 1. Gates ---------------------------------------------------------------------------------------------------------

create or replace function public.can_open_resident_records()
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
             -- full-access roles (canAccess short-circuit; primary role only) and the explicit-list roles whose nav
             -- reaches /residents/:id
             normalize_role(fa.assigned_role) in ('app_manager','executive_director','office_manager','compliance_manager',
                                                  'accounting_manager','resident_services_coordinator','placement_agent')
             -- ROLE_NAV_ACCESS is unioned over additional_roles for the explicit-list roles
          or coalesce(fa.additional_roles, '[]'::jsonb) ?| array['accounting_manager','resident_services_coordinator','placement_agent']
             -- "Residents" tab grant (expands to /residents, /residents/:id, ...)
          or coalesce(up.tab_access, '[]'::jsonb) ? 'Residents'
             -- platform admin with no functional role (canAccess fallback)
          or (fa.assigned_role is null and up.role = 'admin')
       )
  );
$fn$;

create or replace function public.can_use_cardholder_contacts(p_write boolean default false)
returns boolean
language sql
stable
security definer
set search_path to 'public'
as $fn$
  select public.has_finance_access()
      or exists (
    select 1
      from user_profile up
      left join functional_assignment fa on lower(fa.user_email) = lower(up.email)
     where up.id = auth.uid()
       and up.is_active
       and (
             -- /cardholders, /expense-coding and /bank-import: the four full-access roles and accounting_manager
             normalize_role(fa.assigned_role) in ('app_manager','executive_director','office_manager','compliance_manager',
                                                  'accounting_manager')
          or coalesce(fa.additional_roles, '[]'::jsonb) ? 'accounting_manager'
             -- tab grants that open /cardholders (the only WRITE surface)
          or coalesce(up.tab_access, '[]'::jsonb) ?| array['Finance','Setup','Setup:cardholders']
          or (fa.assigned_role is null and up.role = 'admin')
          -- READ ONLY: resident_services_coordinator reaches /expense-coding and /bank-import but not /cardholders;
          -- the Bank Activity grants open those two pages.
          or (not coalesce(p_write, false) and (
                 normalize_role(fa.assigned_role) = 'resident_services_coordinator'
              or coalesce(fa.additional_roles, '[]'::jsonb) ? 'resident_services_coordinator'
              or coalesce(up.tab_access, '[]'::jsonb) ?| array['Bank Activity','Bank Activity:expense-coding','Bank Activity:bank-import']))
       )
  );
$fn$;

create or replace function public.can_manage_ach_enrollment()
returns boolean
language sql
stable
security definer
set search_path to 'public'
as $fn$
  -- Payroll tier (app_manager / executive_director / office_manager) OR an active platform admin (ACH Setups).
  select public.is_exec()
      or (public.can_run_payout()
          and exists (select 1 from user_profile up where up.id = auth.uid() and up.is_active));
$fn$;

create or replace function public.can_manage_payroll_adjustments()
returns boolean
language sql
stable
security definer
set search_path to 'public'
as $fn$
  select public.can_run_payout()
     and exists (select 1 from user_profile up where up.id = auth.uid() and up.is_active);
$fn$;

-- Floor management: may THIS caller see / record an adjustment for THIS caregiver in THIS company? Same rule as
-- create_extra_days_payout: the caller is a home_director or compliance_manager, holds a user_facility_access row for a
-- home of that LLC, and the caregiver has a shift, an active role row or a timecard at that home.
create or replace function public.can_adjust_staff_pay(p_staff uuid, p_llc text)
returns boolean
language sql
stable
security definer
set search_path to 'public'
as $fn$
  select p_staff is not null
     and p_llc is not null
     and public._has_functional_role(array['home_director','compliance_manager'])
     and exists (
       select 1
         from user_profile me
         join user_facility_access ufa on (ufa.user_id = me.id or lower(ufa.user_email) = lower(me.email))
         join facility f on f.id = ufa.facility_id and f.llc_id = p_llc
        where me.id = auth.uid()
          and me.is_active
          and (exists (select 1 from schedule_assignment sa where sa.staff_id = p_staff and sa.facility_id = f.id)
            or exists (select 1 from staff_role_assignment sra
                        where sra.staff_id = p_staff and sra.facility_id = f.id and sra.status = 'active')
            or exists (select 1 from timecard tc where tc.staff_id = p_staff and tc.facility_id = f.id))
     );
$fn$;

-- A SECURITY DEFINER function runs as its owner and bypasses RLS; PostgreSQL grants EXECUTE to PUBLIC (and so to anon)
-- by default. Close that for every gate (scripts/lint-definer-grants.mjs enforces it).
revoke all on function public.can_open_resident_records()                 from public, anon;
revoke all on function public.can_use_cardholder_contacts(boolean)        from public, anon;
revoke all on function public.can_manage_ach_enrollment()                 from public, anon;
revoke all on function public.can_manage_payroll_adjustments()            from public, anon;
revoke all on function public.can_adjust_staff_pay(uuid, text)            from public, anon;
grant execute on function public.can_open_resident_records()              to authenticated, service_role;
grant execute on function public.can_use_cardholder_contacts(boolean)     to authenticated, service_role;
grant execute on function public.can_manage_ach_enrollment()              to authenticated, service_role;
grant execute on function public.can_manage_payroll_adjustments()         to authenticated, service_role;
grant execute on function public.can_adjust_staff_pay(uuid, text)         to authenticated, service_role;

comment on function public.can_open_resident_records() is
  'Who may read / write resident_contact, resident_status_history, resident_transportation and resident_transportation_profile: the seats that can open /residents/:id (full-access roles, accounting_manager / resident_services_coordinator / placement_agent as primary or additional role, the Residents tab grant, a platform admin with no functional role). Reads auth.uid(); takes no role argument.';
comment on function public.can_use_cardholder_contacts(boolean) is
  'Who may read (false) / write (true) cardholder_contact. has_finance_access(), plus the roles and tab grants that reach /cardholders (write) or also /expense-coding and /bank-import (read).';
comment on function public.can_manage_ach_enrollment() is
  'Who may read / write staff_llc_ach_enrollment: the payroll tier (can_run_payout) or an active platform admin (ACH Setups is platform-admin only).';
comment on function public.can_manage_payroll_adjustments() is
  'Who has unrestricted access to staff_payroll_adjustment: the payroll tier (can_run_payout) with an active login.';
comment on function public.can_adjust_staff_pay(uuid, text) is
  'Floor management (home_director / compliance_manager): true when the caller holds a home of p_llc where p_staff has a shift, an active role row or a timecard. The same rule as create_extra_days_payout.';

-- 2. Row level security + policies ----------------------------------------------------------------------------------

alter table public.resident_contact                enable row level security;
alter table public.resident_status_history        enable row level security;
alter table public.resident_transportation        enable row level security;
alter table public.resident_transportation_profile enable row level security;
alter table public.lead_condition                  enable row level security;
alter table public.cardholder_contact              enable row level security;
alter table public.staff_llc_ach_enrollment        enable row level security;
alter table public.staff_payroll_adjustment        enable row level security;

-- Resident-family tables with the same gate for every command ---------------------------------------------------------
do $resident$
declare t text;
begin
  foreach t in array array['resident_contact','resident_transportation','resident_transportation_profile'] loop
    execute format('drop policy if exists %I on public.%I', t || '_select_resident_seat', t);
    execute format('drop policy if exists %I on public.%I', t || '_insert_resident_seat', t);
    execute format('drop policy if exists %I on public.%I', t || '_update_resident_seat', t);
    execute format('drop policy if exists %I on public.%I', t || '_delete_resident_seat', t);
    execute format('create policy %I on public.%I for select to authenticated using (public.can_open_resident_records())',
                   t || '_select_resident_seat', t);
    execute format('create policy %I on public.%I for insert to authenticated with check (public.can_open_resident_records())',
                   t || '_insert_resident_seat', t);
    execute format('create policy %I on public.%I for update to authenticated using (public.can_open_resident_records()) with check (public.can_open_resident_records())',
                   t || '_update_resident_seat', t);
    execute format('create policy %I on public.%I for delete to authenticated using (public.can_open_resident_records())',
                   t || '_delete_resident_seat', t);
  end loop;
end $resident$;

-- resident_status_history: an audit trail. Read + append for the resident seats, no UPDATE, DELETE only for the four
-- full-access seats (Purge Test Resident is the only client path that deletes).
drop policy if exists resident_status_history_select_resident_seat on public.resident_status_history;
drop policy if exists resident_status_history_insert_resident_seat on public.resident_status_history;
drop policy if exists resident_status_history_delete_full_access  on public.resident_status_history;
create policy resident_status_history_select_resident_seat on public.resident_status_history
  for select to authenticated using (public.can_open_resident_records());
create policy resident_status_history_insert_resident_seat on public.resident_status_history
  for insert to authenticated with check (public.can_open_resident_records());
create policy resident_status_history_delete_full_access on public.resident_status_history
  for delete to authenticated
  using (public.can_open_resident_records()
         and public._has_functional_role(array['app_manager','executive_director','office_manager','compliance_manager']));

-- lead_condition: the Pre-Screen's checked conditions. Same gate as the lead tables (migration 20261007004324).
drop policy if exists lead_condition_select_pipeline on public.lead_condition;
drop policy if exists lead_condition_insert_pipeline on public.lead_condition;
drop policy if exists lead_condition_update_pipeline on public.lead_condition;
drop policy if exists lead_condition_delete_pipeline on public.lead_condition;
create policy lead_condition_select_pipeline on public.lead_condition
  for select to authenticated using (public.can_access_pipeline());
create policy lead_condition_insert_pipeline on public.lead_condition
  for insert to authenticated with check (public.can_access_pipeline());
create policy lead_condition_update_pipeline on public.lead_condition
  for update to authenticated using (public.can_access_pipeline()) with check (public.can_access_pipeline());
create policy lead_condition_delete_pipeline on public.lead_condition
  for delete to authenticated using (public.can_access_pipeline());

-- cardholder_contact -------------------------------------------------------------------------------------------------
drop policy if exists cardholder_contact_select_card_seat on public.cardholder_contact;
drop policy if exists cardholder_contact_insert_card_seat on public.cardholder_contact;
drop policy if exists cardholder_contact_update_card_seat on public.cardholder_contact;
drop policy if exists cardholder_contact_delete_card_seat on public.cardholder_contact;
create policy cardholder_contact_select_card_seat on public.cardholder_contact
  for select to authenticated using (public.can_use_cardholder_contacts(false));
create policy cardholder_contact_insert_card_seat on public.cardholder_contact
  for insert to authenticated with check (public.can_use_cardholder_contacts(true));
create policy cardholder_contact_update_card_seat on public.cardholder_contact
  for update to authenticated using (public.can_use_cardholder_contacts(true)) with check (public.can_use_cardholder_contacts(true));
create policy cardholder_contact_delete_card_seat on public.cardholder_contact
  for delete to authenticated using (public.can_use_cardholder_contacts(true));

-- staff_llc_ach_enrollment: bank payee names / last-4 / notes. Payroll tier + platform admin. No accounting arm: every
-- screen that reads it is on a payroll path (Payments, Payout Runs, Transportation Payouts, Staff detail's payroll
-- section) or ACH Setups.
drop policy if exists staff_llc_ach_enrollment_select_payroll on public.staff_llc_ach_enrollment;
drop policy if exists staff_llc_ach_enrollment_insert_payroll on public.staff_llc_ach_enrollment;
drop policy if exists staff_llc_ach_enrollment_update_payroll on public.staff_llc_ach_enrollment;
drop policy if exists staff_llc_ach_enrollment_delete_payroll on public.staff_llc_ach_enrollment;
create policy staff_llc_ach_enrollment_select_payroll on public.staff_llc_ach_enrollment
  for select to authenticated using (public.can_manage_ach_enrollment());
create policy staff_llc_ach_enrollment_insert_payroll on public.staff_llc_ach_enrollment
  for insert to authenticated with check (public.can_manage_ach_enrollment());
create policy staff_llc_ach_enrollment_update_payroll on public.staff_llc_ach_enrollment
  for update to authenticated using (public.can_manage_ach_enrollment()) with check (public.can_manage_ach_enrollment());
create policy staff_llc_ach_enrollment_delete_payroll on public.staff_llc_ach_enrollment
  for delete to authenticated using (public.can_manage_ach_enrollment());

-- staff_payroll_adjustment: money against a named worker ---------------------------------------------------------------
drop policy if exists staff_payroll_adjustment_select_payroll on public.staff_payroll_adjustment;
drop policy if exists staff_payroll_adjustment_select_floor   on public.staff_payroll_adjustment;
drop policy if exists staff_payroll_adjustment_insert_payroll on public.staff_payroll_adjustment;
drop policy if exists staff_payroll_adjustment_insert_floor   on public.staff_payroll_adjustment;
drop policy if exists staff_payroll_adjustment_update_payroll on public.staff_payroll_adjustment;
create policy staff_payroll_adjustment_select_payroll on public.staff_payroll_adjustment
  for select to authenticated using (public.can_manage_payroll_adjustments());
create policy staff_payroll_adjustment_select_floor on public.staff_payroll_adjustment
  for select to authenticated
  using (days_count is null and public.can_adjust_staff_pay(staff_id, llc_id));
create policy staff_payroll_adjustment_insert_payroll on public.staff_payroll_adjustment
  for insert to authenticated with check (public.can_manage_payroll_adjustments());
create policy staff_payroll_adjustment_insert_floor on public.staff_payroll_adjustment
  for insert to authenticated
  with check (days_count is null
              and coalesce(applied, false) = false
              and applied_batch_id is null
              and ride_bank_transaction_id is null
              and public.can_adjust_staff_pay(staff_id, llc_id));
create policy staff_payroll_adjustment_update_payroll on public.staff_payroll_adjustment
  for update to authenticated
  using (public.can_manage_payroll_adjustments()) with check (public.can_manage_payroll_adjustments());
-- No DELETE policy: nothing in the client deletes an adjustment; SECURITY DEFINER functions and service_role still can.

-- The floor-role window onto adjustments, INCLUDING Extra Days rows, without the figures that would reveal a pay rate.
-- RLS cannot hide one column, so this is a second, narrower door (the same pattern as public.billing_profile_operational,
-- migration 20261123034500). It is deliberately NOT security_invoker: it is the interface a floor role is allowed, it runs
-- as its owner, and the ONLY row filter is can_adjust_staff_pay() - the same home-scoped rule as the table policies.
--   * a DOLLAR row (days_count is null) shows everything the table policy already shows;
--   * an EXTRA DAYS row shows that it exists, how many days, which day it is for, which company and period, but
--     amount IS NULL (amount / days_count = the daily rate) and description IS NULL (it carries the typed note,
--     `Extra Days Payout - N day(s). <note>`, which can contain a figure).
-- The payroll tier reads the table, not this view, and gets no rows from it (it is not a floor role). SELECT only:
-- no INSERT / UPDATE / DELETE grant, so the auto-updatable view cannot be used to write around the table's policies.
create or replace view public.staff_payroll_adjustment_floor as
select a.id,
       a.staff_id,
       a.llc_id,
       a.period_start,
       a.period_end,
       a.adjustment_type,
       case when a.days_count is null then a.amount      end as amount,
       case when a.days_count is null then a.description end as description,
       a.days_count,
       a.applied,
       a.service_date,
       a.approved_by,
       a.created_at
  from public.staff_payroll_adjustment a
 where public.can_adjust_staff_pay(a.staff_id, a.llc_id);

revoke all on public.staff_payroll_adjustment_floor from public, anon, authenticated;
grant select on public.staff_payroll_adjustment_floor to authenticated;
grant all on public.staff_payroll_adjustment_floor to service_role;

comment on view public.staff_payroll_adjustment_floor is
  'Home Director / Team Lead window onto staff_payroll_adjustment for caregivers at their own homes. amount and description are NULL on Extra Days (days_count not null) rows. Read only. The payroll tier reads the table.';

-- 3. Table privileges -----------------------------------------------------------------------------------------------
revoke all on public.resident_contact, public.resident_status_history, public.resident_transportation,
              public.resident_transportation_profile, public.lead_condition, public.cardholder_contact,
              public.staff_llc_ach_enrollment, public.staff_payroll_adjustment
  from public, anon;
revoke truncate, references, trigger on public.resident_contact, public.resident_status_history,
              public.resident_transportation, public.resident_transportation_profile, public.lead_condition,
              public.cardholder_contact, public.staff_llc_ach_enrollment, public.staff_payroll_adjustment
  from authenticated;

-- 4. Self-check: the migration refuses to commit unless the end state is what this file says -------------------------
do $check$
declare t text; v_n int;
begin
  foreach t in array array['resident_contact','resident_status_history','resident_transportation',
                           'resident_transportation_profile','lead_condition','cardholder_contact',
                           'staff_llc_ach_enrollment','staff_payroll_adjustment'] loop
    if not (select relrowsecurity from pg_class where oid = ('public.' || t)::regclass) then
      raise exception 'row level security is not enabled on %', t;
    end if;
    select count(*) into v_n from pg_policy where polrelid = ('public.' || t)::regclass;
    if v_n = 0 then raise exception 'no policy on %', t; end if;
    if has_table_privilege('anon', 'public.' || t, 'select,insert,update,delete,truncate,references,trigger') then
      raise exception 'anon still holds a privilege on %', t;
    end if;
    if has_table_privilege('authenticated', 'public.' || t, 'truncate') or has_table_privilege('authenticated', 'public.' || t, 'references')
       or has_table_privilege('authenticated', 'public.' || t, 'trigger') then
      raise exception 'authenticated still holds truncate/references/trigger on %', t;
    end if;
  end loop;
  -- the floor view is read-only and closed to anon
  if has_table_privilege('anon', 'public.staff_payroll_adjustment_floor', 'select,insert,update,delete') then
    raise exception 'anon holds a privilege on staff_payroll_adjustment_floor';
  end if;
  if has_table_privilege('authenticated', 'public.staff_payroll_adjustment_floor', 'insert,update,delete,truncate,references,trigger') then
    raise exception 'authenticated can write through staff_payroll_adjustment_floor';
  end if;
  if not has_table_privilege('authenticated', 'public.staff_payroll_adjustment_floor', 'select') then
    raise exception 'authenticated cannot read staff_payroll_adjustment_floor';
  end if;
end $check$;
