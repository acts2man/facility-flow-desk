-- Revoke every privilege from anon (and PUBLIC) on the 41 public tables that
-- have row-level security OFF, plus two views that run as their owner
-- (postgres, no security_invoker) and so read past RLS on their base tables.
--
-- With RLS off, a table grant is the only gate: anon held SELECT, INSERT,
-- UPDATE, DELETE, TRUNCATE, REFERENCES, TRIGGER and MAINTAIN on all 43, so the
-- public anon key could read and write them through PostgREST.
--
-- Scope, deliberately narrow:
--   * authenticated and service_role grants are NOT touched.
--   * RLS is NOT enabled and no policies are added (a later migration).
--   * No other table, view or function is touched.
-- PUBLIC held no grants on these objects at authoring time; revoking from it
-- is a no-op today and keeps it that way.
--
-- Rollback (re-grant exactly what anon held):
--   grant select, insert, update, delete, truncate, references, trigger, maintain
--     on table <same 43 objects> to anon;

revoke all privileges on table
  public.assessment,
  public.backfill_plan,
  public.bed_lease_payout_obligation,
  public.bed_lease_payout_payment,
  public.bed_lease_payout_rate,
  public.bed_lease_resident,
  public.billing_exception,
  public.card_holder,
  public.cardholder_contact,
  public.collection_case_backup_20260730,
  public.coverage_lapse_event,
  public.insurance_workflow,
  public.insurance_workflow_activity,
  public.intercompany_transfer,
  public.lead_condition,
  public.llc_sender,
  public.mastercare_remittance,
  public.mastercare_report_dispatch,
  public.move_history,
  public.pay_cycle_setting,
  public.pay_period,
  public.payroll_import_detail_2024_2026,
  public.pni_statement,
  public.pni_transaction,
  public.promise_to_pay,
  public.receipt_pending,
  public.resident_contact,
  public.resident_status_history,
  public.resident_transportation,
  public.resident_transportation_profile,
  public.schedule_assignment,
  public.schedule_name_map,
  public.staff_llc_ach_enrollment,
  public.staff_loan,
  public.staff_loan_installment,
  public.staff_loan_payment,
  public.staff_payroll_adjustment,
  public.time_off,
  public.timesheet_link,
  public.timesheet_recap,
  public.title22_condition,
  public.bed_lease_monthly_owed,
  public.v_invoice_remittance_state
from anon, public;
