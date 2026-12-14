-- Overseer portal: an Administrator Overseer reads and writes NO time cards.
--
-- WHY (read on live 2026-12-04, as the overseer Kristine Griffis, rolled back): public.timecard has ONE policy, `authenticated_all`
-- (FOR ALL, true / true), so any signed-in login, an overseer included, reads AND writes all 6,314 time cards. That is the table that
-- holds every caregiver's clock-in / clock-out times, pay code, pay days, payment link, notes, dispute text, device and IP address.
-- Owner decision (2026-12-04): anyone holding a home_overseer role row gets NO read and NO write on it. Everyone else is unchanged;
-- closing the table to the other roles is a later, separate project (docs/agent/SECURITY_REVIEW_BACKLOG.md lists it).
--
-- WHAT IT DOES: ONE restrictive policy, in exactly the style of accounting_invoice_overseer_lock / invoice_line_item_overseer_lock /
-- accounting_payment_overseer_lock (migrations 20261203120000 and 20261203172000). A restrictive policy is ANDed with the policies already
-- there, so it can only take rows away, never add them. It is written TRUE for every login that is not an overseer
-- (public.overseer_lock_applies(), fail-closed since 20261203155500: ANY home_overseer functional_assignment row, active or not), so every
-- other role keeps exactly what it has today, row for row and column for column:
--   * timecard_overseer_lock FOR ALL: an overseer reads 0 rows; an INSERT is refused (42501, WITH CHECK); an UPDATE or DELETE matches
--     0 rows and changes nothing.
-- No new function, view, table, trigger or grant. The five triggers on timecard are not touched. SECURITY DEFINER functions, triggers
-- and the edge functions that use the service key (timesheet-portal, send-period-recaps, send-timesheet-reminders, issue-timesheet-links)
-- are unaffected: they run as the table owner / service_role, which bypass row security.
--
-- SCREEN EFFECT: none (checked 2026-12-04, code read, not run as an overseer). No page on her route list reads time cards: her routes are
-- /, /care-home, /residents(+/:id, face sheet) plus /tasks /team-hub /support /links, and the care-home tabs she may open (Overview,
-- Residents, Staff, Schedule, Daily Ops, Photos, To-Do, Training, Checklist, Appointments, Meals, Blank Forms, Reports) read other tables
-- (the Reports tab is a placeholder; the Time Cards tab is hidden from her and reads TimeClockEntry). PR #1395's view-only scheduling board
-- skips every timecard read for her (`timecardsQ` is `enabled: !readOnly`); the two other readers in schedulingData.js
-- (assignmentHasTimecard / getShiftSubmissionEvidence) run only when a shift is removed or swapped, which the board does not offer her,
-- and they already treat an unreadable answer as "not submitted". PR #1408's Staff tab reads staff and role rows only.
-- The ten functions that run as the CALLER (get_timecard_overlaps, get_missing_pay_rates, get_payout_runs, get_period_payout_preview,
-- pay_period_outstanding_shifts, payout_run_mark_paid, payout_unsettled_days, record_paper_timecards, recompute_staggered_breaks,
-- generate_disbursement_batch) are payroll / scheduling tools; an overseer has no screen that calls them.
--
-- NOT TOUCHED: every other table, policy, function, view and grant; every screen.
--
-- ORDER: no dependency on an unmerged PR. Needs public.overseer_lock_applies() (20261203120000 / 20261203155500), already on main.
-- STAMP: 20261204016000 is above the live ledger max read 2026-12-04 (20261203172000) and above the open overseer files
-- 20261204011000 (#1395) and 20261204014000 (#1408); re-check the ledger right before merge (section 0A rule 3).
-- ROLLBACK: supabase/rollbacks/20261204016000_rollback_overseer_timecard_lock.sql
-- PROOF: supabase/tests/overseer_timecard_lock/assemble_proof.sh (one rolled-back batch on live) and
--        scripts/verify-overseer-timecard-lock-sql.sh (throwaway PostgreSQL cluster).

drop policy if exists timecard_overseer_lock on public.timecard;
create policy timecard_overseer_lock on public.timecard as restrictive for all to authenticated
  using (not (select public.overseer_lock_applies()))
  with check (not (select public.overseer_lock_applies()));

notify pgrst, 'reload schema';
