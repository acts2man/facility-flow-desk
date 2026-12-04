-- Overseer portal: an Administrator Overseer READS the existing scheduling board for her own homes, through a narrow view.
-- She cannot change it, and she cannot read the base table.
--
-- OWNER DECISIONS (Troy, 2026-12-03): one source of truth, so the overseer uses the EXISTING board (/scheduling), view only.
-- She reads a NARROW VIEW, never the table, because schedule_assignment's free-text columns carry pay wording ("Full day pay
-- approved", "no payout is due"), health ("call in Sick"), attendance ("no show") and time-off detail ("requested the day off",
-- "moved his appointment"). source_name is left out as well (owner choice); the board shows "Unassigned name" for a chip with
-- no linked caregiver.
--
-- SPEED (second draft, 2026-12-04): the first draft's view called overseer_can_read_schedule(sa.facility_id) for EVERY row, which
-- re-ran the role lookup once per row (an unfiltered read took ~3.7 s even for a seat that gets 0 rows). The view now compares
-- facility_id with ONE array, public.overseer_schedule_homes(), asked once per query through a scalar sub-select (an InitPlan). The
-- ::uuid[] cast is required: without it Postgres reads ANY ((select ...)) as a sub-select and fails with "operator does not exist: uuid = uuid[]"
-- (caught by the first rolled-back run of this draft).
--
-- WHAT IT ADDS
--   0. public.overseer_schedule_homes() uuid[]. SECURITY DEFINER, same grants as (1). Returns the caller's own homes when her primary
--      role is home_overseer (overseer__is_overseer + overseer__my_homes), otherwise an EMPTY array. It answers only about the caller
--      (auth.uid()); it takes no argument. The view and nothing else calls it.
--   1. public.overseer_can_read_schedule(p_facility uuid default null) boolean. SECURITY DEFINER, built like
--      public.overseer_lock_applies(): signed-in users may EXECUTE it, PUBLIC and anon may not. True only when the caller's
--      primary functional role is home_overseer (public.overseer__is_overseer()) and, when a home is given, that home is one
--      of hers (public.overseer__home_ok()). It answers only about the caller (auth.uid()); it takes no user argument.
--      overseer__is_overseer / overseer__home_ok / overseer__my_homes / overseer__role are NOT changed and stay non-executable
--      for signed-in users (a first draft of this file called them from a policy, and a rolled-back dry run showed every read
--      of the table then failed with 42501 "permission denied for function overseer__is_overseer").
--   2. public.schedule_assignment_overseer, a view built like public.billing_profile_operational: it is deliberately NOT
--      security_invoker (it reads the table as its owner, because the overseer has no policy on the table), it is a
--      security_barrier view, and its WHERE clause returns only rows at the caller's own homes, so for every other login it
--      returns nothing. Columns: id, facility_id, service_date, slot, staff_id, shift_start, shift_end, break_1..3 start/end,
--      status. Left out: source_name, note, lead_note, absence_reason, exception_reason, exception_type, breaks_manual*,
--      unavailability_override*, every who/when column (created_by, confirmed_*, acknowledged_*, ack_*, created_at,
--      updated_at), and everything else not listed.
--      Privileges: SELECT only for authenticated. A plain view is auto-updatable and would write as its owner, so INSERT /
--      UPDATE / DELETE / TRUNCATE are revoked explicitly from PUBLIC, anon and authenticated.
--   3. SELECT-only policies on public.pay_cycle_setting and public.pay_period for the overseer. get_pay_period() is SECURITY
--      INVOKER and reads pay_cycle_setting, so without this the board gets a pay period with no dates. Neither table has a
--      money column (pay_cycle_setting: anchor date, cutoff and default break/shift times; pay_period: period dates, lock
--      time, status, pay date).
--
-- WHAT IT DOES NOT DO: no policy is added to public.schedule_assignment, so the overseer reads 0 rows from the table; writes
-- stay gated by can_write_schedule_rows(), which does not include home_overseer. No existing function, policy or grant is
-- changed. Staff names reach her through the existing public.staff_directory view (pay only as has_* booleans).
--
-- ORDER: after 20261203172000 (#1392) and 20261204010000 (#1362). Needs the overseer__ helpers (already on main).
-- STAMP: 20261204011000 is above the live ledger max (20261203172000, read 2026-12-04) and above #1362 (20261204010000). Other unmerged
-- files that sort BELOW it and so must merge BEFORE it, or be re-stamped: 20261204000000 (medication_rbac_policies, branch
-- claude/medication-rbac-policies-12zi1v, no open PR) and 20261204010000 (#1362). Re-check the ledger max right before merge.
-- ROLLBACK: supabase/rollbacks/20261204011000_rollback_overseer_schedule_read.sql
-- PROOF: supabase/tests/overseer_schedule_read/assemble_proof.sh (one rolled-back batch on live).

create or replace function public.overseer_schedule_homes()
returns uuid[]
language sql
stable
security definer
set search_path to 'public'
as $$
  select case when public.overseer__is_overseer()
              then coalesce(array(select public.overseer__my_homes()), '{}'::uuid[])
              else '{}'::uuid[] end
$$;

revoke all on function public.overseer_schedule_homes() from public, anon;
grant execute on function public.overseer_schedule_homes() to authenticated, service_role;

create or replace function public.overseer_can_read_schedule(p_facility uuid default null)
returns boolean
language sql
stable
security definer
set search_path to 'public'
as $$
  select public.overseer__is_overseer()
     and (p_facility is null or public.overseer__home_ok(p_facility))
$$;

revoke all on function public.overseer_can_read_schedule(uuid) from public, anon;
grant execute on function public.overseer_can_read_schedule(uuid) to authenticated, service_role;

create or replace view public.schedule_assignment_overseer
with (security_barrier = true)
as
select
  sa.id,
  sa.facility_id,
  sa.service_date,
  sa.slot,
  sa.staff_id,
  sa.shift_start,
  sa.shift_end,
  sa.break_1_start,
  sa.break_1_end,
  sa.break_2_start,
  sa.break_2_end,
  sa.break_3_start,
  sa.break_3_end,
  sa.status
from public.schedule_assignment sa
where sa.facility_id = any ((select public.overseer_schedule_homes())::uuid[]);

comment on view public.schedule_assignment_overseer is
  'Administrator Overseer read-only door to the scheduling board: her own homes only, no free-text, name-text or who/when columns. Migration 20261204011000.';

revoke all on public.schedule_assignment_overseer from public, anon, authenticated;
grant select on public.schedule_assignment_overseer to authenticated;
grant all on public.schedule_assignment_overseer to service_role;

drop policy if exists pay_cycle_setting_select_overseer on public.pay_cycle_setting;
create policy pay_cycle_setting_select_overseer on public.pay_cycle_setting
  for select to authenticated
  using ((select public.overseer_can_read_schedule()));

drop policy if exists pay_period_select_overseer on public.pay_period;
create policy pay_period_select_overseer on public.pay_period
  for select to authenticated
  using ((select public.overseer_can_read_schedule()));

notify pgrst, 'reload schema';
