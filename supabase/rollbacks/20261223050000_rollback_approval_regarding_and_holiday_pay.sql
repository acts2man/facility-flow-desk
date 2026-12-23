-- Rollback for 20261223050000_approval_regarding_and_holiday_pay.sql. Lives outside supabase/migrations on purpose:
-- run by hand only, on the owner's go, as a migration of its own if ever needed.
--
-- BEFORE running: list approval_pay_application rows with status 'applied' / 'paid_needs_review'. Their
-- staff_payroll_adjustment rows are ordinary payroll adjustments; this rollback leaves them in place (paid or not), so
-- decide by hand whether an unpaid one should stay. Holiday-pay requests keep their task rows; only the new columns go.
begin;

drop trigger if exists trg_task_approval_day_pay_guard on public.task;
drop trigger if exists trg_approval_pay_rate_on_task on public.task;
drop trigger if exists trg_approval_pay_rate_on_timecard on public.timecard;
drop trigger if exists trg_approval_pay_rate_on_timecard_delete on public.timecard;
drop trigger if exists trg_approval_pay_rate_on_adjustment_unapplied on public.staff_payroll_adjustment;

drop function if exists public.approval_pay_rate_apply(uuid, boolean);
drop function if exists public.approval_pay_rate_preview(uuid);
drop function if exists public.task_approval_day_pay_guard();
drop function if exists public.approval_pay_rate_on_adjustment_unapplied();
drop function if exists public.approval_pay_rate_on_timecard_delete();
drop function if exists public.approval_pay_rate_on_timecard();
drop function if exists public.approval_pay_rate_on_task();
drop function if exists public.approval_pay_rate_sync(uuid, uuid, boolean);
drop function if exists public.approval_pay_decided_ok(uuid, uuid);
drop table if exists public.approval_pay_decision;
drop table if exists public.approval_pay_application;
drop function if exists public.approval_pay_approver_ok(uuid);

-- task_select back to the live CASE (read 2026-12-22).
alter policy task_select on public.task using (
  CASE
    WHEN (task_type = 'legal_case'::text) THEN is_legal_exec()
    WHEN (task_type = 'permit_item'::text) THEN is_exec_projects_access()
    WHEN (task_type = 'licensing_item'::text) THEN is_licensing_access()
    ELSE can_see_task(assigned_to, assigned_by, reviewer_id, requested_approver_id, escalated_to)
  END);
drop function if exists public.can_view_money_approvals();
drop function if exists public.approval_is_money(text, numeric);

-- Category list without 'holiday_pay'. Fails (and rolls back) while any task still carries it: re-categorise first.
alter table public.task drop constraint if exists task_approval_category_check;
alter table public.task add constraint task_approval_category_check check (
  approval_category is null or approval_category = any (array[
    'payment_plan','write_off','fee_waiver','refund','ap_disbursement','rate_exception',
    'subscription','software','equipment','supplies','vendor_contract','repair','marketing','travel',
    'hiring','contractor_rate','bonus','policy_exception','other','task_extension']));

alter table public.task drop constraint if exists task_approval_day_pay_check;
alter table public.task drop constraint if exists task_regarding_link_check;
alter table public.task drop constraint if exists task_regarding_kind_check;
drop index if exists public.task_regarding_staff_idx;
drop index if exists public.task_regarding_user_idx;
alter table public.task drop column if exists approval_pay_dates;
alter table public.task drop column if exists approval_day_rate;
alter table public.task drop column if exists regarding_user_id;
alter table public.task drop column if exists regarding_staff_id;
alter table public.task drop column if exists regarding_kind;

-- task_approval_notify_executives: re-run its definition from 20261212190000_approval_request_notify_executives.sql
-- (the only change was one label line, 'holiday_pay'; leaving it is harmless).
commit;
