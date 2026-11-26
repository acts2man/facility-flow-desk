-- Batch 2: take signed-out (anon) and PUBLIC access off 109 more owner-rights (SECURITY DEFINER) functions, and
-- off the one-argument run_late_fees(date), which any signed-in login can run today.
--
-- WHY: after batch 1 (20261126015400) production still had 129 owner-rights functions that a signed-out caller can run
-- (83 regular + 46 trigger functions). None of the 109 below is used by a signed-out caller: a read of the last 7 days of
-- API logs shows no signed-out call to any of them except list_internal_chat_users (1 call, which returned staff names and
-- emails to a visitor with no login), and every public page (/pay, /pay-pni, /enroll, timesheet links) talks to an edge
-- function that uses the service-role key. Details and the evidence for each group are in the pull request.
--
-- GROUP 1 - 63 regular functions: PUBLIC and anon removed; authenticated and service_role keep EXECUTE exactly
--   as today (re-granted explicitly, no change for them). 32 of them check the caller inside (finance, payroll, SSN, loans),
--   8 act only on "me", 23 have no caller check at all and return or change money/people data.
-- GROUP 2 - 46 trigger functions: PUBLIC and anon removed. A trigger function cannot be called directly, and
--   PostgreSQL checks EXECUTE only when a trigger is CREATED, not when it fires; the proof fires a trigger as anon after
--   the revoke to show it still runs.
-- GROUP 3 - run_late_fees(date) (the one-argument SECURITY INVOKER version): PUBLIC, anon AND authenticated removed.
--   Nothing calls it (cron uses the two-argument version), and today any signed-in login can run it to add late fees.
--   Only service_role and postgres can run it afterwards.
--
-- NOT TOUCHED: the 11 ai_dev_* token functions (called with the anon key plus a secret token by scripts/agent) and the 9
-- yes/no helper functions (has_finance_access, is_exec, ...) used inside row-security rules. They remain signed-out
-- callable (20 owner-rights functions in all) and are separate decisions.
--
-- VERIFY AFTER MERGE (merging is not applying): signed-out-callable owner-rights functions in public: 129 -> 20
-- (non-trigger 83 -> 20, trigger 46 -> 0). Proof: supabase/tests/definer_revoke_batch2/01_rollback_test.template.sql.
--
-- INDEPENDENT REVIEWER REQUIRED before merge.
--
-- ROLLBACK: supabase/rollbacks/20261126045000_rollback_definer_revoke_batch2_signed_out.sql

do $$
declare
  v_regular text[] := array[
    'public.accounting_exceptions_scan()',
    'public.accounting_exceptions_scan_and_persist()',
    'public.admin_reset_ssn_pin(uuid)',
    'public.bank_transaction_is_linked(uuid)',
    'public.bulk_set_thread_folder(uuid[],uuid)',
    'public.census_by_facility(text,date)',
    'public.classify_home_payout(text,text)',
    'public.collections_case_stood_down(uuid,date)',
    'public.collections_invoice_recipient(uuid)',
    'public.collections_payer_is_reliable(uuid)',
    'public.collections_payer_kind(uuid)',
    'public.create_folder(text)',
    'public.current_open_pay_period()',
    'public.delete_folder(uuid)',
    'public.delete_support_ticket(uuid)',
    'public.edit_ssn(text,text,uuid,uuid,uuid)',
    'public.get_admin_personnel(text)',
    'public.get_admin_unread_support_count()',
    'public.get_billing_rate_history(uuid)',
    'public.get_collections_worklist_groups(date)',
    'public.get_loan_events(uuid)',
    'public.get_loan_schedule(uuid)',
    'public.get_loans_overview(text,text)',
    'public.get_mastercare_monthly(integer,text,text)',
    'public.get_mastercare_outstanding(text,text,integer)',
    'public.get_mastercare_ytd(text,text)',
    'public.get_payee_match_suggestion(uuid)',
    'public.get_payout_run_entries(uuid)',
    'public.get_ssn_pin_status()',
    'public.get_staff_loans_detail(uuid)',
    'public.get_unread_support_count()',
    'public.insurance_verification_month_summary(text)',
    'public.list_internal_chat_users()',
    'public.mark_disbursement_entry_paid(uuid,text,text,date,uuid,uuid,text,text)',
    'public.mark_thread_read(uuid)',
    'public.mark_ticket_seen(uuid)',
    'public.payment_plan_period_status(uuid,date)',
    'public.record_email_delivery_event(text,text,text,text,text,text,text,timestamp with time zone,jsonb)',
    'public.reissue_disbursement_payment(uuid,text,text,text,date,uuid,uuid,text)',
    'public.resolve_accounting_exception(uuid,text,text)',
    'public.reveal_admin_secret(text,uuid,text)',
    'public.reveal_ssn(text,text,uuid,uuid,uuid)',
    'public.run_collections_automation()',
    'public.run_payee_auto_match(uuid[],boolean,uuid,uuid,boolean,uuid)',
    'public.save_admin_secret(text,uuid,text,text)',
    'public.save_staff_tax_id(text,uuid,text,text)',
    'public.save_vendor_tax_id(text,uuid,text,text)',
    'public.set_ssn_pin(text,text)',
    'public.split_transaction_by_census(uuid,uuid,date)',
    'public.staff_loan_create(uuid,text,numeric,numeric,integer,date,text,text,date,date,text,text)',
    'public.staff_loan_pause(uuid,text)',
    'public.staff_loan_record_cash_payment(uuid,numeric,date,text,text,text)',
    'public.staff_loan_resume(uuid,text)',
    'public.staff_loan_set_installment(uuid,numeric,text)',
    'public.staff_loan_write_off(uuid,text)',
    'public.timecard_board_block_message(uuid,uuid,date)',
    'public.timecard_board_match(uuid,uuid,date)',
    'public.transport_ride_facility(uuid,date,text)',
    'public.transport_ride_llc(uuid,date)',
    'public.update_user_signature(text)',
    'public.validate_billing_profile_mapping(uuid,text)',
    'public.verify_ssn_pin(text,uuid,uuid,uuid)',
    'public.void_disbursement_payment(uuid,text)'];
  v_trigger text[] := array[
    'public.ack_unavailability_request()',
    'public.alert_on_link_send_failure()',
    'public.alert_on_unavailability_notice()',
    'public.anchor_usage_based_on_profile_insert()',
    'public.apply_collection_effort_followup()',
    'public.block_schedule_for_unavailability()',
    'public.create_discharge_billing_review_task()',
    'public.denormalize_ticket_message()',
    'public.enforce_no_unbilled_skip()',
    'public.enforce_timesheet_link_identity()',
    'public.fill_invoice_customer_id()',
    'public.handle_new_auth_user()',
    'public.log_collections_cadence_change()',
    'public.log_mastercare_report_as_efforts()',
    'public.log_schedule_timecard_change()',
    'public.log_unavailability_override()',
    'public.notify_leads_unavailability()',
    'public.payment_clears_collections_queue()',
    'public.raise_attendance_alert()',
    'public.record_audit_event()',
    'public.resolve_link_send_failure()',
    'public.set_bed_lease_updated_by()',
    'public.set_timesheet_link_expiry()',
    'public.stamp_collection_effort_actor()',
    'public.stamp_first_response()',
    'public.support_ticket_log_status_change()',
    'public.support_ticket_stamp_lifecycle()',
    'public.sync_ach_enrollment_to_task()',
    'public.sync_payment_plan_billing_flag()',
    'public.task_close_cash_envelope_siblings()',
    'public.task_close_recurring_task_siblings()',
    'public.tg_check_register_void_cascade()',
    'public.tg_contractor_payment_infer_ach_enrollment()',
    'public.tg_contractor_payment_release_timecards()',
    'public.tg_contractor_payment_stamp_timecards()',
    'public.tg_contractor_payment_void_reverts_inferred_ach()',
    'public.tg_disbursement_entry_void_cascade()',
    'public.tg_pni_transaction_cash_allocation()',
    'public.tg_sync_ach_rollup()',
    'public.tg_timecard_approval_requires_board()',
    'public.tg_timecard_paid_requires_payment()',
    'public.tg_timesheet_link_on_schedule_change()',
    'public.transport_ride_before_write()',
    'public.trg_guard_has_matched_payments()',
    'public.trg_move_history_stop_bed_lease_payouts()',
    'public.trg_sync_has_matched_payments()'];
  v_late text := 'public.run_late_fees(date)';
  s text;
  v_sig regprocedure;
begin
  foreach s in array (v_regular || v_trigger) loop
    v_sig := s::regprocedure;               -- raises if the function does not exist
    execute format('revoke all on function %s from public, anon', v_sig);
    execute format('grant execute on function %s to authenticated, service_role', v_sig);
  end loop;

  v_sig := v_late::regprocedure;
  execute format('revoke all on function %s from public, anon, authenticated', v_sig);
  execute format('grant execute on function %s to service_role', v_sig);

  -- self-check
  if exists (
    select 1 from unnest(v_regular || v_trigger || array[v_late]) u(sig)
    join pg_proc p on p.oid = u.sig::regprocedure
    where has_function_privilege('anon', p.oid, 'EXECUTE')
       or has_function_privilege('public', p.oid, 'EXECUTE')
       or not has_function_privilege('service_role', p.oid, 'EXECUTE')
  ) then
    raise exception 'self-check failed: signed-out access remains, or service_role lost access, on a batch 2 function';
  end if;
  if exists (
    select 1 from unnest(v_regular || v_trigger) u(sig)
    where not has_function_privilege('authenticated', u.sig::regprocedure, 'EXECUTE')
  ) then
    raise exception 'self-check failed: a batch 2 function lost signed-in access';
  end if;
  if has_function_privilege('authenticated', v_late::regprocedure, 'EXECUTE') then
    raise exception 'self-check failed: run_late_fees(date) is still signed-in callable';
  end if;
end $$;
