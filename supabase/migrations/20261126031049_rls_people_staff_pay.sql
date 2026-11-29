-- PEOPLE LANE, PR 2 of 3 (Tier 2a): staff and staff_role_assignment. Approved by the owner 2026-11-26.
-- !! INDEPENDENT REVIEW REQUIRED BEFORE MERGE: this changes who can read pay rates, payout details and tax-ID last 4. !!
-- Proof (rolled back, one batch): supabase/tests/rls_people_staff_pay/01_rollback_test.sql
-- One-step undo (outside this folder so a merge never applies it): supabase/rollbacks/<this stamp>_rollback_rls_people_staff_pay.sql
--
-- BEFORE: both tables carry one policy, `authenticated_all` (true), so any signed-in login read AND wrote every column, including
-- pay_rate, payment method, payout / deposit details and tax_id_last4 (30 rows). The app hid those columns in the browser
-- (`stripPayFields`), which the network tab does not respect.
--
-- PRIVILEGES ON THE NEW OBJECTS (review 2026-11-26). Supabase's default privileges hand `authenticated` (and `anon`) every table
-- privilege on every NEW table or view: select, insert, update, delete, truncate, references, trigger and, on PostgreSQL 17, maintain.
-- Because the directory views are plain projections they are AUTOMATICALLY UPDATABLE, so without the explicit revoke below any signed-in
-- login could have written to `staff` through `staff_directory`. Each new object therefore gets `revoke all ... from public, anon,
-- authenticated` and then exactly the rights it needs: directory views SELECT only; editor views SELECT / INSERT / UPDATE / DELETE only
-- (no TRUNCATE, REFERENCES, TRIGGER, MAINTAIN). The proof asserts the exact privilege set of all four views and both functions.
--
-- AFTER
--   * REAL TABLES `staff`, `staff_role_assignment`: read / insert / update / delete ONLY by the pay-rate seats, `can_view_staff_pay()` =
--     primary role app_manager, executive_director or office_manager = exactly canViewPayRates() in permissions.js. For those seats
--     nothing changes at all: same tables, same columns.
--   * EVERYONE ELSE READS `staff_directory` / `staff_role_assignment_directory`: the same rows, WITHOUT pay_rate, pay_rate_type,
--     pay_frequency, pay_cycle_start_date, pay_one_time_date, payment_method, payout_llc_override, default_payout_type,
--     payout_deposit_*, tax_id_last4 (and, on role rows, the pay columns). Three yes/no flags replace what the "Set / MISSING"
--     screens need: has_pay_rate, has_payment_method, has_tax_id. The view is readable by any signed-in login, exactly as the table
--     was, so no screen loses a row.
--   * NON-PAY EDITORS WRITE through `staff_editor` / `staff_role_assignment_editor` (automatically updatable views, no pay columns,
--     visible and writable only to `can_edit_staff_nonpay()` = full-access seats + the "Workforce" tab). A Team Lead can still edit
--     a name, a role, do-not-rehire, contact details and role rows; they can no longer touch, or even name, a pay column.
--     Views run with the owner's rights (that is the point: the base-table policy would otherwise stop the write), so each carries
--     its own gate in its WHERE clause and WITH CHECK OPTION. They are NOT security_invoker on purpose.
--   * block_schedule_for_do_not_rehire() (a trigger on schedule_assignment that reads staff.do_not_rehire as the scheduler) is made
--     SECURITY DEFINER so it keeps reading the flag for a seat that can no longer read the table. Without that it would see no row
--     and ALLOW scheduling a flagged person (fail open).
--
-- WHAT STOPS WORKING FOR WHOM (traced 2026-11-26): nothing on a page. Team Leads / Home Directors / Home Admins / Accounting / RSC /
-- placement lose only the pay columns they were never sent. Seats that showed a tax-ID last 4 to a non-pay seat (StaffDetail) lose
-- that number: owner decision (2026-11-26) that last 4 is a pay-seat field.
-- NOT closed here: contact email / phone / notes / do-not-rehire reason stay readable by every signed-in login through the directory
-- (as today). That is a separate decision (see the Tier 3 plan).
-- Not proven: dynamic SQL in functions; invoker functions that read pay columns are all payout-gated (can_run_payout / definer callers).

-- ---------------------------------------------------------------------------------------------------------------------------
-- Seat tests (both read auth.uid(); neither takes a role from the client). batch_c_seat() is from 20261125211500.
-- ---------------------------------------------------------------------------------------------------------------------------
create or replace function public.can_view_staff_pay()
returns boolean language sql stable security definer set search_path to 'public' as $fn$
  select exists (
    select 1
      from user_profile up
      join functional_assignment fa on lower(fa.user_email) = lower(up.email)
     where up.id = auth.uid()
       and up.is_active
       and normalize_role(fa.assigned_role) in ('app_manager','executive_director','office_manager')
  );
$fn$;

create or replace function public.can_edit_staff_nonpay()
returns boolean language sql stable security definer set search_path to 'public' as $fn$
  select public.batch_c_seat(array['app_manager','executive_director','office_manager','compliance_manager'], array['Workforce']);
$fn$;

revoke all on function public.can_view_staff_pay()     from public, anon;
revoke all on function public.can_edit_staff_nonpay()  from public, anon;
grant execute on function public.can_view_staff_pay()    to authenticated, service_role;
grant execute on function public.can_edit_staff_nonpay() to authenticated, service_role;

-- ---------------------------------------------------------------------------------------------------------------------------
-- Views. Owner-rights ON PURPOSE (see header). The column lists are written out so a new pay column never leaks by default.
-- ---------------------------------------------------------------------------------------------------------------------------
create or replace view public.staff_directory as
select id, first_name, last_name, role, assigned_facility_id, status, pto_eligible, tax_id_type,
       contact_email, contact_phone, profile_image_url, notes, legacy_base44_id, created_at, updated_at, aka_names,
       needs_facility_assignment, esign_consent_at,
       do_not_rehire, do_not_rehire_reason, do_not_rehire_by, do_not_rehire_at,
       email_bounced_at, email_bounce_reason, email_bounce_detail, email_bounce_count, email_last_bounce_at, email_delivery_delayed_at,
       (pay_rate is not null)                                   as has_pay_rate,
       (coalesce(btrim(payment_method::text), '') <> '')        as has_payment_method,
       (coalesce(btrim(tax_id_last4::text), '') <> '')          as has_tax_id
  from public.staff;

create or replace view public.staff_role_assignment_directory as
select id, staff_id, facility_id, staff_role, is_primary, status, legacy_base44_id, created_at, updated_at,
       (pay_rate is not null) as has_pay_rate
  from public.staff_role_assignment;

create or replace view public.staff_editor with (security_barrier = true) as
select id, first_name, last_name, role, assigned_facility_id, status, pto_eligible, tax_id_type,
       contact_email, contact_phone, profile_image_url, notes, legacy_base44_id, created_at, updated_at, aka_names,
       needs_facility_assignment, esign_consent_at,
       do_not_rehire, do_not_rehire_reason, do_not_rehire_by, do_not_rehire_at,
       email_bounced_at, email_bounce_reason, email_bounce_detail, email_bounce_count, email_last_bounce_at, email_delivery_delayed_at
  from public.staff
 where public.can_edit_staff_nonpay()
  with cascaded check option;

create or replace view public.staff_role_assignment_editor with (security_barrier = true) as
select id, staff_id, facility_id, staff_role, is_primary, status, legacy_base44_id, created_at, updated_at
  from public.staff_role_assignment
 where public.can_edit_staff_nonpay()
  with cascaded check option;

revoke all on public.staff_directory, public.staff_role_assignment_directory, public.staff_editor, public.staff_role_assignment_editor
  from public, anon, authenticated;
grant select on public.staff_directory, public.staff_role_assignment_directory to authenticated, service_role;
grant select, insert, update, delete on public.staff_editor, public.staff_role_assignment_editor to authenticated, service_role;

-- ---------------------------------------------------------------------------------------------------------------------------
-- The real tables: pay-rate seats only. anon / PUBLIC lose everything; TRUNCATE / REFERENCES / TRIGGER (and MAINTAIN on PostgreSQL 17+)
-- go from authenticated (people PR 1 does the same for 121 tables; repeated here so this PR stands alone). `anon` held all eight
-- privileges on both tables before this PR (read from live 2026-11-26) and holds none after.
-- ---------------------------------------------------------------------------------------------------------------------------
drop policy if exists authenticated_all on public.staff;
create policy staff_select on public.staff for select to authenticated using ((select public.can_view_staff_pay()));
create policy staff_insert on public.staff for insert to authenticated with check ((select public.can_view_staff_pay()));
create policy staff_update on public.staff for update to authenticated
  using ((select public.can_view_staff_pay())) with check ((select public.can_view_staff_pay()));
create policy staff_delete on public.staff for delete to authenticated using ((select public.can_view_staff_pay()));
revoke all on public.staff from public, anon;
revoke truncate, references, trigger on public.staff from authenticated;

drop policy if exists authenticated_all on public.staff_role_assignment;
create policy staff_role_assignment_select on public.staff_role_assignment for select to authenticated using ((select public.can_view_staff_pay()));
create policy staff_role_assignment_insert on public.staff_role_assignment for insert to authenticated with check ((select public.can_view_staff_pay()));
create policy staff_role_assignment_update on public.staff_role_assignment for update to authenticated
  using ((select public.can_view_staff_pay())) with check ((select public.can_view_staff_pay()));
create policy staff_role_assignment_delete on public.staff_role_assignment for delete to authenticated using ((select public.can_view_staff_pay()));
revoke all on public.staff_role_assignment from public, anon;
revoke truncate, references, trigger on public.staff_role_assignment from authenticated;
do $m$
begin
  if current_setting('server_version_num')::int >= 170000 then
    execute 'revoke maintain on public.staff from authenticated';
    execute 'revoke maintain on public.staff_role_assignment from authenticated';
  end if;
end
$m$;

-- The do-not-rehire scheduling guard must keep working for a scheduler who cannot read the staff table.
alter function public.block_schedule_for_do_not_rehire() security definer;
alter function public.block_schedule_for_do_not_rehire() set search_path = public;
-- A trigger function is not callable on its own, but a SECURITY DEFINER function should still not be executable by PUBLIC or anon.
-- (Trigger firing does not re-check EXECUTE for the person writing the row; the proof fires it as a Team Lead after this revoke.)
revoke all on function public.block_schedule_for_do_not_rehire() from public, anon;
