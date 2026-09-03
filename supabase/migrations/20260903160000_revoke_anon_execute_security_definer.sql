-- ============================================================================
-- Lock SECURITY DEFINER functions away from the anon key.
--
-- WHY
-- The anon key ships inside the browser bundle. Anyone who views source can
-- POST to /rest/v1/rpc/<fn> with it. 90 non-trigger SECURITY DEFINER functions
-- in `public` are currently EXECUTE-able by anon, and a SECURITY DEFINER
-- function runs as its owner (postgres) — so RLS does not apply inside it.
--
-- Almost all of these inherited the grant from Postgres's DEFAULT of
-- EXECUTE TO PUBLIC on every new function. It was never a decision.
--
-- THE TRAP
--   revoke execute on function f(...) from anon;      -- NO-OP while PUBLIC holds it
-- PUBLIC is a separate grantee. anon is a member of PUBLIC, so anon keeps
-- EXECUTE via PUBLIC even after a direct revoke. Every statement below
-- therefore revokes from BOTH:
--   revoke execute on function f(...) from public, anon;
--   grant  execute on function f(...) to authenticated, service_role;
--
-- 15 of these have a *direct* anon grant and no PUBLIC grant (someone wrote
-- `grant ... to anon, authenticated, service_role`). Revoking from both
-- covers that case too.
--
-- WHAT IS NOT TOUCHED
--   * `authenticated` and `service_role` keep EXECUTE on everything.
--   * pg_cron jobs run as their job owner (postgres) — unaffected.
--   * Edge functions all use the service role key — unaffected. (Verified:
--     every function under supabase/functions/ reads SUPABASE_SERVICE_ROLE_KEY.)
--   * No RLS policy is created, altered, or dropped.
--   * No function body is changed.
--
-- WHY BUCKET A (must stay anon) IS EMPTY
--   The only unauthenticated entry points in the app are /pay/<token>,
--   /pay-pni/<token> and /enroll/<token> (src/App.jsx decides this at module
--   scope). All three reach the backend exclusively through the `pay-portal`
--   edge function via src/lib/payPortalClient.js — they make zero
--   supabase.rpc() calls. The pre-auth screens (Login, ResetPassword,
--   MfaVerify, ForceMfaEnroll) also make zero RPC calls. The timesheet portal
--   is the `timesheet-portal` edge function, not a browser page.
--   get_invoice_pay_link / get_pni_pay_link / mint_autopay_enroll_link /
--   list_autopay_billing_profiles already have no anon grant and the pay
--   pages work — which is the proof that this posture is correct.
--
-- REVIEW ORDER: run STAGE 1 first and alone. Stages 2-5 together. Stage 6
-- last and separately (see its note).
-- ============================================================================

begin;

-- ---------------------------------------------------------------------------
-- STAGE 1 — EMERGENCY. Do this one first, on its own, today.
--
-- ai_readonly_query(text) is SECURITY DEFINER, has an explicit anon grant, and
-- executes ARBITRARY caller-supplied SELECT/WITH SQL as postgres with no auth
-- check of any kind. It is a full read of the database from the browser key.
-- Verified live: called as `anon` it returned current_user = postgres,
-- 266 resident rows and 159 staff rows.
--
-- It has NO caller anywhere in src/ or supabase/functions/. If some external
-- AI/BI tool uses it, that tool must move to the service role key.
-- ---------------------------------------------------------------------------
revoke execute on function public.ai_readonly_query(query text) from public, anon;
grant  execute on function public.ai_readonly_query(query text) to authenticated, service_role;

-- ---------------------------------------------------------------------------
-- STAGE 2 — Called only from authenticated CRM pages / service-role edge fns.
-- Every one of these is reached from a page mounted inside
-- AuthenticatedRoutes.jsx, or through src/api/base44Client.js's RPC router
-- (which runs on the signed-in session), or from an edge function.
-- ---------------------------------------------------------------------------
revoke execute on function public.apply_vendor_rules(p_transaction_ids uuid[], p_dry_run boolean) from public, anon;
grant  execute on function public.apply_vendor_rules(p_transaction_ids uuid[], p_dry_run boolean) to authenticated, service_role;
revoke execute on function public.bulk_delete_threads_permanent(p_ids uuid[]) from public, anon;
grant  execute on function public.bulk_delete_threads_permanent(p_ids uuid[]) to authenticated, service_role;
revoke execute on function public.bulk_set_thread_deleted(p_ids uuid[], p_deleted boolean) from public, anon;
grant  execute on function public.bulk_set_thread_deleted(p_ids uuid[], p_deleted boolean) to authenticated, service_role;
revoke execute on function public.bulk_set_thread_folder(p_ids uuid[], p_folder_id uuid) from public, anon;
grant  execute on function public.bulk_set_thread_folder(p_ids uuid[], p_folder_id uuid) to authenticated, service_role;
revoke execute on function public.bulk_set_thread_junk(p_ids uuid[], p_junk boolean) from public, anon;
grant  execute on function public.bulk_set_thread_junk(p_ids uuid[], p_junk boolean) to authenticated, service_role;
revoke execute on function public.check_ach_enrollment_gaps(p_dry_run boolean) from public, anon;
grant  execute on function public.check_ach_enrollment_gaps(p_dry_run boolean) to authenticated, service_role;
revoke execute on function public.claim_invoice_number(p_facility_id uuid, p_customer_id uuid, p_date date, p_resident_id uuid, p_billing_profile_id uuid, p_payer_alias_id uuid, p_period_start date, p_period_end date, p_notes text) from public, anon;
grant  execute on function public.claim_invoice_number(p_facility_id uuid, p_customer_id uuid, p_date date, p_resident_id uuid, p_billing_profile_id uuid, p_payer_alias_id uuid, p_period_start date, p_period_end date, p_notes text) to authenticated, service_role;
revoke execute on function public.claim_invoice_number(p_llc_id text, p_year integer) from public, anon;
grant  execute on function public.claim_invoice_number(p_llc_id text, p_year integer) to authenticated, service_role;
revoke execute on function public.complete_income_step(p_step_id uuid, p_completed_by text, p_notes text) from public, anon;
grant  execute on function public.complete_income_step(p_step_id uuid, p_completed_by text, p_notes text) to authenticated, service_role;
revoke execute on function public.create_bed_lease_placement(p_resident_id uuid, p_facility_id uuid, p_arrangement text, p_monthly_rate numeric, p_start_date date) from public, anon;
grant  execute on function public.create_bed_lease_placement(p_resident_id uuid, p_facility_id uuid, p_arrangement text, p_monthly_rate numeric, p_start_date date) to authenticated, service_role;
revoke execute on function public.create_extra_days_payout(p_staff_id uuid, p_llc_id text, p_days numeric, p_note text, p_period_start date, p_period_end date, p_created_by text) from public, anon;
grant  execute on function public.create_extra_days_payout(p_staff_id uuid, p_llc_id text, p_days numeric, p_note text, p_period_start date, p_period_end date, p_created_by text) to authenticated, service_role;
revoke execute on function public.create_folder(p_name text) from public, anon;
grant  execute on function public.create_folder(p_name text) to authenticated, service_role;
revoke execute on function public.delete_folder(p_folder_id uuid) from public, anon;
grant  execute on function public.delete_folder(p_folder_id uuid) to authenticated, service_role;
revoke execute on function public.delete_support_ticket(p_ticket_id uuid) from public, anon;
grant  execute on function public.delete_support_ticket(p_ticket_id uuid) to authenticated, service_role;
revoke execute on function public.edit_payment_amount(p_payment_id uuid, p_new_amount numeric, p_reason text) from public, anon;
grant  execute on function public.edit_payment_amount(p_payment_id uuid, p_new_amount numeric, p_reason text) to authenticated, service_role;
revoke execute on function public.edit_ssn(p_pin text, p_new_ssn text, p_resident_id uuid, p_policy_id uuid, p_staff_id uuid) from public, anon;
grant  execute on function public.edit_ssn(p_pin text, p_new_ssn text, p_resident_id uuid, p_policy_id uuid, p_staff_id uuid) to authenticated, service_role;
revoke execute on function public.fire_pcp_alert(p_pcp_choice text, p_resident_id uuid, p_res_name text, p_pcp_override_reason text, p_cheema_appt_date date, p_cheema_appt_time text, p_pcp_appointment_date date, p_pcp_appointment_time text, p_current_pcp_name text) from public, anon;
grant  execute on function public.fire_pcp_alert(p_pcp_choice text, p_resident_id uuid, p_res_name text, p_pcp_override_reason text, p_cheema_appt_date date, p_cheema_appt_time text, p_pcp_appointment_date date, p_pcp_appointment_time text, p_current_pcp_name text) to authenticated, service_role;
revoke execute on function public.get_admin_personnel(p_reason text) from public, anon;
grant  execute on function public.get_admin_personnel(p_reason text) to authenticated, service_role;
revoke execute on function public.get_admin_unread_support_count() from public, anon;
grant  execute on function public.get_admin_unread_support_count() to authenticated, service_role;
revoke execute on function public.get_billing_rate_history(p_profile_id uuid) from public, anon;
grant  execute on function public.get_billing_rate_history(p_profile_id uuid) to authenticated, service_role;
revoke execute on function public.get_collections_performance(p_start date, p_end date, p_llc text) from public, anon;
grant  execute on function public.get_collections_performance(p_start date, p_end date, p_llc text) to authenticated, service_role;
revoke execute on function public.get_collections_worklist_groups(p_work_date date) from public, anon;
grant  execute on function public.get_collections_worklist_groups(p_work_date date) to authenticated, service_role;
revoke execute on function public.get_mastercare_monthly(p_year integer, p_source text, p_payer text) from public, anon;
grant  execute on function public.get_mastercare_monthly(p_year integer, p_source text, p_payer text) to authenticated, service_role;
revoke execute on function public.get_mastercare_outstanding(p_source text, p_payer text, p_due_soon_days integer) from public, anon;
grant  execute on function public.get_mastercare_outstanding(p_source text, p_payer text, p_due_soon_days integer) to authenticated, service_role;
revoke execute on function public.get_mastercare_ytd(p_source text, p_payer text) from public, anon;
grant  execute on function public.get_mastercare_ytd(p_source text, p_payer text) to authenticated, service_role;
revoke execute on function public.get_payout_run_entries(p_batch_id uuid) from public, anon;
grant  execute on function public.get_payout_run_entries(p_batch_id uuid) to authenticated, service_role;
revoke execute on function public.get_remittance_match_candidates(p_remit_id uuid) from public, anon;
grant  execute on function public.get_remittance_match_candidates(p_remit_id uuid) to authenticated, service_role;
revoke execute on function public.get_staff_1099_totals(p_staff_id uuid) from public, anon;
grant  execute on function public.get_staff_1099_totals(p_staff_id uuid) to authenticated, service_role;
revoke execute on function public.get_staff_payment_history(p_staff_id uuid) from public, anon;
grant  execute on function public.get_staff_payment_history(p_staff_id uuid) to authenticated, service_role;
revoke execute on function public.get_staff_payout_entries(p_staff_id uuid) from public, anon;
grant  execute on function public.get_staff_payout_entries(p_staff_id uuid) to authenticated, service_role;
revoke execute on function public.list_internal_chat_users() from public, anon;
grant  execute on function public.list_internal_chat_users() to authenticated, service_role;
revoke execute on function public.mark_disbursement_entry_paid(p_entry_id uuid, p_payment_method text, p_payment_reference text, p_paid_date date, p_bank_account_id uuid, p_category_id uuid, p_memo_note text, p_payment_status text) from public, anon;
grant  execute on function public.mark_disbursement_entry_paid(p_entry_id uuid, p_payment_method text, p_payment_reference text, p_paid_date date, p_bank_account_id uuid, p_category_id uuid, p_memo_note text, p_payment_status text) to authenticated, service_role;
revoke execute on function public.mark_thread_read(p_thread_id uuid) from public, anon;
grant  execute on function public.mark_thread_read(p_thread_id uuid) to authenticated, service_role;
revoke execute on function public.mark_ticket_seen(p_ticket_id uuid) from public, anon;
grant  execute on function public.mark_ticket_seen(p_ticket_id uuid) to authenticated, service_role;
revoke execute on function public.match_mastercare_remittance() from public, anon;
grant  execute on function public.match_mastercare_remittance() to authenticated, service_role;
revoke execute on function public.payment_plan_period_status(p_plan_id uuid, p_as_of date) from public, anon;
grant  execute on function public.payment_plan_period_status(p_plan_id uuid, p_as_of date) to authenticated, service_role;
revoke execute on function public.reactivate_resident(p_resident_id uuid, p_move_in_date date, p_facility_id uuid, p_profiles jsonb, p_move_in_time time without time zone, p_bed_id uuid, p_notes text, p_dry_run boolean, p_override_do_not_readmit boolean, p_override_reason text) from public, anon;
grant  execute on function public.reactivate_resident(p_resident_id uuid, p_move_in_date date, p_facility_id uuid, p_profiles jsonb, p_move_in_time time without time zone, p_bed_id uuid, p_notes text, p_dry_run boolean, p_override_do_not_readmit boolean, p_override_reason text) to authenticated, service_role;
revoke execute on function public.reconcile_deposit_to_payment(p_deposit_id uuid, p_payment_id uuid) from public, anon;
grant  execute on function public.reconcile_deposit_to_payment(p_deposit_id uuid, p_payment_id uuid) to authenticated, service_role;
revoke execute on function public.reconcile_deposit_to_payments(p_deposit_id uuid, p_payment_ids uuid[], p_pni_transaction_ids uuid[]) from public, anon;
grant  execute on function public.reconcile_deposit_to_payments(p_deposit_id uuid, p_payment_ids uuid[], p_pni_transaction_ids uuid[]) to authenticated, service_role;
revoke execute on function public.record_bed_lease_payout(p_facility_id uuid, p_resident_id uuid, p_amount numeric, p_send_date date, p_reference text, p_memo text, p_obligation_ids uuid[]) from public, anon;
grant  execute on function public.record_bed_lease_payout(p_facility_id uuid, p_resident_id uuid, p_amount numeric, p_send_date date, p_reference text, p_memo text, p_obligation_ids uuid[]) to authenticated, service_role;
revoke execute on function public.record_email_delivery_event(p_event_type text, p_recipient text, p_resend_email_id text, p_svix_id text, p_bounce_type text, p_bounce_subtype text, p_diagnostic text, p_occurred_at timestamp with time zone, p_payload jsonb) from public, anon;
grant  execute on function public.record_email_delivery_event(p_event_type text, p_recipient text, p_resend_email_id text, p_svix_id text, p_bounce_type text, p_bounce_subtype text, p_diagnostic text, p_occurred_at timestamp with time zone, p_payload jsonb) to authenticated, service_role;
revoke execute on function public.reissue_disbursement_payment(p_entry_id uuid, p_reason text, p_payment_method text, p_payment_reference text, p_paid_date date, p_bank_account_id uuid, p_category_id uuid, p_memo_note text) from public, anon;
grant  execute on function public.reissue_disbursement_payment(p_entry_id uuid, p_reason text, p_payment_method text, p_payment_reference text, p_paid_date date, p_bank_account_id uuid, p_category_id uuid, p_memo_note text) to authenticated, service_role;
revoke execute on function public.reveal_admin_secret(p_pin text, p_id uuid, p_field text) from public, anon;
grant  execute on function public.reveal_admin_secret(p_pin text, p_id uuid, p_field text) to authenticated, service_role;
revoke execute on function public.reveal_ssn(p_pin text, p_encrypted text, p_resident_id uuid, p_policy_id uuid, p_staff_id uuid) from public, anon;
grant  execute on function public.reveal_ssn(p_pin text, p_encrypted text, p_resident_id uuid, p_policy_id uuid, p_staff_id uuid) to authenticated, service_role;
revoke execute on function public.run_collections_automation() from public, anon;
grant  execute on function public.run_collections_automation() to authenticated, service_role;
revoke execute on function public.save_admin_secret(p_pin text, p_id uuid, p_field text, p_value text) from public, anon;
grant  execute on function public.save_admin_secret(p_pin text, p_id uuid, p_field text, p_value text) to authenticated, service_role;
revoke execute on function public.save_insurance_mailing_address(p_policy_id uuid, p_mailing_address text, p_source text, p_saved_by text) from public, anon;
grant  execute on function public.save_insurance_mailing_address(p_policy_id uuid, p_mailing_address text, p_source text, p_saved_by text) to authenticated, service_role;
revoke execute on function public.start_income_pathway(p_resident_id uuid, p_pathway_key text, p_started_by text) from public, anon;
grant  execute on function public.start_income_pathway(p_resident_id uuid, p_pathway_key text, p_started_by text) to authenticated, service_role;
revoke execute on function public.stop_bed_lease_payouts(p_resident_id uuid, p_move_out_date date) from public, anon;
grant  execute on function public.stop_bed_lease_payouts(p_resident_id uuid, p_move_out_date date) to authenticated, service_role;
revoke execute on function public.suggest_billing_rate(p_resident_id uuid, p_payer_alias_id uuid) from public, anon;
grant  execute on function public.suggest_billing_rate(p_resident_id uuid, p_payer_alias_id uuid) to authenticated, service_role;
revoke execute on function public.sync_resident_billing_flags(p_resident_id uuid) from public, anon;
grant  execute on function public.sync_resident_billing_flags(p_resident_id uuid) to authenticated, service_role;
revoke execute on function public.unreconcile_deposit(p_deposit_id uuid) from public, anon;
grant  execute on function public.unreconcile_deposit(p_deposit_id uuid) to authenticated, service_role;
revoke execute on function public.update_user_signature(p_html text) from public, anon;
grant  execute on function public.update_user_signature(p_html text) to authenticated, service_role;
revoke execute on function public.validate_billing_profile_mapping(p_payer_alias_id uuid, p_payer_name text) from public, anon;
grant  execute on function public.validate_billing_profile_mapping(p_payer_alias_id uuid, p_payer_name text) to authenticated, service_role;
revoke execute on function public.void_disbursement_payment(p_entry_id uuid, p_reason text) from public, anon;
grant  execute on function public.void_disbursement_payment(p_entry_id uuid, p_reason text) to authenticated, service_role;
revoke execute on function public.wrap_bed_lease_resident(p_resident_id uuid, p_facility_id uuid, p_mc_portion numeric, p_pp_portion numeric, p_is_charity boolean, p_wrap_date date) from public, anon;
grant  execute on function public.wrap_bed_lease_resident(p_resident_id uuid, p_facility_id uuid, p_mc_portion numeric, p_pp_portion numeric, p_is_charity boolean, p_wrap_date date) to authenticated, service_role;

-- ---------------------------------------------------------------------------
-- STAGE 3 — pg_cron jobs only. Each of these appears verbatim in cron.job.
-- pg_cron runs each job as the job's owner (postgres), which never consults
-- the anon or PUBLIC grant. Zero scheduler impact.
-- ---------------------------------------------------------------------------
revoke execute on function public.build_collections_worklist(p_work_date date, p_dry_run boolean) from public, anon;
grant  execute on function public.build_collections_worklist(p_work_date date, p_dry_run boolean) to authenticated, service_role;
revoke execute on function public.carry_forward_collections_worklist(p_work_date date, p_dry_run boolean) from public, anon;
grant  execute on function public.carry_forward_collections_worklist(p_work_date date, p_dry_run boolean) to authenticated, service_role;
revoke execute on function public.check_missing_timesheet_links() from public, anon;
grant  execute on function public.check_missing_timesheet_links() to authenticated, service_role;
revoke execute on function public.check_orphaned_timesheet_links() from public, anon;
grant  execute on function public.check_orphaned_timesheet_links() to authenticated, service_role;
revoke execute on function public.check_pay_period_coverage() from public, anon;
grant  execute on function public.check_pay_period_coverage() to authenticated, service_role;
revoke execute on function public.drain_timesheet_link_dispatch() from public, anon;
grant  execute on function public.drain_timesheet_link_dispatch() to authenticated, service_role;
revoke execute on function public.ensure_pay_periods(p_months_ahead integer) from public, anon;
grant  execute on function public.ensure_pay_periods(p_months_ahead integer) to authenticated, service_role;
revoke execute on function public.escalate_stale_unavailability() from public, anon;
grant  execute on function public.escalate_stale_unavailability() to authenticated, service_role;
revoke execute on function public.notify_collections_worklist(p_work_date date, p_dry_run boolean) from public, anon;
grant  execute on function public.notify_collections_worklist(p_work_date date, p_dry_run boolean) to authenticated, service_role;
revoke execute on function public.notify_delivery_queues(p_work_date date, p_dry_run boolean) from public, anon;
grant  execute on function public.notify_delivery_queues(p_work_date date, p_dry_run boolean) to authenticated, service_role;
revoke execute on function public.prune_timesheet_link_runs() from public, anon;
grant  execute on function public.prune_timesheet_link_runs() to authenticated, service_role;
revoke execute on function public.resolve_promises_to_pay(p_run_date date, p_grace integer, p_dry_run boolean) from public, anon;
grant  execute on function public.resolve_promises_to_pay(p_run_date date, p_grace integer, p_dry_run boolean) to authenticated, service_role;
revoke execute on function public.roll_forward_bed_lease_obligations() from public, anon;
grant  execute on function public.roll_forward_bed_lease_obligations() to authenticated, service_role;
revoke execute on function public.run_late_fees(p_run_date date, p_dry_run boolean) from public, anon;
grant  execute on function public.run_late_fees(p_run_date date, p_dry_run boolean) to authenticated, service_role;
revoke execute on function public.stage_mastercare_weekly_report(p_force boolean) from public, anon;
grant  execute on function public.stage_mastercare_weekly_report(p_force boolean) to authenticated, service_role;
revoke execute on function public.sweep_bed_lease_payout_alerts() from public, anon;
grant  execute on function public.sweep_bed_lease_payout_alerts() to authenticated, service_role;

-- ---------------------------------------------------------------------------
-- STAGE 4 — SQL-internal helpers. Each is called only from inside another
-- SECURITY DEFINER function or trigger, where the effective user is the owner
-- (postgres), not the web role. The anon grant is dead weight.
--   cascade_payment_to_oldest   <- payment_clears_collections_queue
--   collections_case_stood_down <- build_collections_worklist,
--                                  payment_clears_collections_queue
--   collections_payer_kind      <- apply_collection_effort_followup
--   current_open_pay_period     <- check_missing_timesheet_links,
--                                  tg_timesheet_link_on_schedule_change
--   raise_link_dispatch_alert   <- drain_timesheet_link_dispatch
-- ---------------------------------------------------------------------------
revoke execute on function public.cascade_payment_to_oldest(p_payment_id uuid, p_dry_run boolean) from public, anon;
grant  execute on function public.cascade_payment_to_oldest(p_payment_id uuid, p_dry_run boolean) to authenticated, service_role;
revoke execute on function public.collections_case_stood_down(p_case_id uuid, p_as_of date) from public, anon;
grant  execute on function public.collections_case_stood_down(p_case_id uuid, p_as_of date) to authenticated, service_role;
revoke execute on function public.collections_payer_kind(p_case_id uuid) from public, anon;
grant  execute on function public.collections_payer_kind(p_case_id uuid) to authenticated, service_role;
revoke execute on function public.current_open_pay_period() from public, anon;
grant  execute on function public.current_open_pay_period() to authenticated, service_role;
revoke execute on function public.raise_link_dispatch_alert(p_assignment_id uuid, p_reason text, p_attempts integer) from public, anon;
grant  execute on function public.raise_link_dispatch_alert(p_assignment_id uuid, p_reason text, p_attempts integer) to authenticated, service_role;

-- ---------------------------------------------------------------------------
-- STAGE 5 — NO CALLER ESTABLISHED (bucket C). Not a guess either way: these
-- have no reference in src/, no reference in supabase/functions/, no cron
-- entry, and no other function calls them. They are included because
-- `authenticated` and `service_role` both retain EXECUTE, so the only caller
-- that could break is one holding the raw anon key — and no such caller
-- exists in this codebase. If one exists outside it, it must move to the
-- service role.
-- ---------------------------------------------------------------------------
revoke execute on function public.classify_home_payout(p_person_name text, p_home_number text) from public, anon;
grant  execute on function public.classify_home_payout(p_person_name text, p_home_number text) to authenticated, service_role;
revoke execute on function public.collections_invoice_recipient(p_invoice_id uuid) from public, anon;
grant  execute on function public.collections_invoice_recipient(p_invoice_id uuid) to authenticated, service_role;
revoke execute on function public.collections_payer_is_reliable(p_billing_profile_id uuid) from public, anon;
grant  execute on function public.collections_payer_is_reliable(p_billing_profile_id uuid) to authenticated, service_role;
revoke execute on function public.get_unread_support_count() from public, anon;
grant  execute on function public.get_unread_support_count() to authenticated, service_role;
revoke execute on function public.service_commitment_status(p_year integer) from public, anon;
grant  execute on function public.service_commitment_status(p_year integer) to authenticated, service_role;
revoke execute on function public.sweep_abandoned_invoice_drafts(p_older_than_minutes integer) from public, anon;
grant  execute on function public.sweep_abandoned_invoice_drafts(p_older_than_minutes integer) to authenticated, service_role;
revoke execute on function public.verify_insurance_address(p_policy_id uuid, p_verified_by text) from public, anon;
grant  execute on function public.verify_insurance_address(p_policy_id uuid, p_verified_by text) to authenticated, service_role;

-- ---------------------------------------------------------------------------
-- STAGE 6 — RLS PREDICATES. Different blast radius. Read this before running.
--
-- These five are not data functions; they are called from inside RLS policy
-- expressions. A policy expression is evaluated with the privileges of the
-- QUERYING role, so revoking from anon changes what anon sees when it selects
-- from a table whose policy calls one of them:
--   before: policy returns false -> 0 rows (silent)
--   after:  ERROR: permission denied for function is_exec
--
-- All but one of those policies is scoped `TO authenticated`, which anon
-- never matches, so nothing changes there. The single exception is
--   finance_access_grant / fag_admin_only  -> TO PUBLIC, calls is_exec()
-- so an anon SELECT on finance_access_grant turns from "0 rows" into an
-- error. Nothing in this codebase performs that select.
--
-- Leaving these five anon-callable is low harm on its own: each one reads
-- auth.uid(), which is null for anon, so they just return false. Run this
-- stage only after stages 1-5 are confirmed good in production.
-- ---------------------------------------------------------------------------
revoke execute on function public._has_functional_role(p_roles text[]) from public, anon;
grant  execute on function public._has_functional_role(p_roles text[]) to authenticated, service_role;
revoke execute on function public.can_override_unavailability() from public, anon;
grant  execute on function public.can_override_unavailability() to authenticated, service_role;
revoke execute on function public.can_run_payout() from public, anon;
grant  execute on function public.can_run_payout() to authenticated, service_role;
revoke execute on function public.has_finance_access() from public, anon;
grant  execute on function public.has_finance_access() to authenticated, service_role;
revoke execute on function public.is_exec() from public, anon;
grant  execute on function public.is_exec() to authenticated, service_role;

-- ============================================================================
-- VERIFICATION — must pass before COMMIT.
--
-- Asserts, for every non-trigger SECURITY DEFINER function in `public`:
--   (a) anon has NO EXECUTE on any of the 90 in this batch, and
--   (b) authenticated STILL HAS EXECUTE on every one of them, and
--   (c) service_role STILL HAS EXECUTE on every one of them.
--
-- has_function_privilege() is the authority here, not the fact that the
-- statements above returned without error. A `revoke ... from anon` that
-- leaves the PUBLIC grant in place succeeds loudly and does nothing.
-- ============================================================================
do $verify$
declare
  v_anon_left   text;
  v_auth_lost   text;
  v_svc_lost    text;
  v_checked     integer;
begin
  select
    string_agg(distinct sig, ', ') filter (where anon_x),
    string_agg(distinct sig, ', ') filter (where not auth_x),
    string_agg(distinct sig, ', ') filter (where not svc_x),
    count(*)
  into v_anon_left, v_auth_lost, v_svc_lost, v_checked
  from (
    select p.oid::regprocedure::text                            as sig,
           has_function_privilege('anon',          p.oid, 'EXECUTE') as anon_x,
           has_function_privilege('authenticated', p.oid, 'EXECUTE') as auth_x,
           has_function_privilege('service_role',  p.oid, 'EXECUTE') as svc_x
    from pg_proc p
    join pg_namespace n on n.oid = p.pronamespace
    where n.nspname = 'public'
      and p.prosecdef
      and pg_get_function_result(p.oid) <> 'trigger'
      and p.proname in (
        'ai_readonly_query','apply_vendor_rules','bulk_delete_threads_permanent',
        'bulk_set_thread_deleted','bulk_set_thread_folder','bulk_set_thread_junk',
        'check_ach_enrollment_gaps','claim_invoice_number','complete_income_step',
        'create_bed_lease_placement','create_extra_days_payout','create_folder',
        'delete_folder','delete_support_ticket','edit_payment_amount','edit_ssn',
        'fire_pcp_alert','get_admin_personnel','get_admin_unread_support_count',
        'get_billing_rate_history','get_collections_performance',
        'get_collections_worklist_groups','get_mastercare_monthly',
        'get_mastercare_outstanding','get_mastercare_ytd','get_payout_run_entries',
        'get_remittance_match_candidates','get_staff_1099_totals',
        'get_staff_payment_history','get_staff_payout_entries',
        'list_internal_chat_users','mark_disbursement_entry_paid','mark_thread_read',
        'mark_ticket_seen','match_mastercare_remittance','payment_plan_period_status',
        'reactivate_resident','reconcile_deposit_to_payment',
        'reconcile_deposit_to_payments','record_bed_lease_payout',
        'record_email_delivery_event','reissue_disbursement_payment',
        'reveal_admin_secret','reveal_ssn','run_collections_automation',
        'save_admin_secret','save_insurance_mailing_address','start_income_pathway',
        'stop_bed_lease_payouts','suggest_billing_rate','sync_resident_billing_flags',
        'unreconcile_deposit','update_user_signature','validate_billing_profile_mapping',
        'void_disbursement_payment','wrap_bed_lease_resident',
        'build_collections_worklist','carry_forward_collections_worklist',
        'check_missing_timesheet_links','check_orphaned_timesheet_links',
        'check_pay_period_coverage','drain_timesheet_link_dispatch',
        'ensure_pay_periods','escalate_stale_unavailability',
        'notify_collections_worklist','notify_delivery_queues',
        'prune_timesheet_link_runs','resolve_promises_to_pay',
        'roll_forward_bed_lease_obligations','run_late_fees',
        'stage_mastercare_weekly_report','sweep_bed_lease_payout_alerts',
        'cascade_payment_to_oldest','collections_case_stood_down',
        'collections_payer_kind','current_open_pay_period','raise_link_dispatch_alert',
        'classify_home_payout','collections_invoice_recipient',
        'collections_payer_is_reliable','get_unread_support_count',
        'service_commitment_status','sweep_abandoned_invoice_drafts',
        'verify_insurance_address',
        '_has_functional_role','can_override_unavailability','can_run_payout',
        'has_finance_access','is_exec'
      )
  ) t;

  if v_checked <> 90 then
    raise exception 'VERIFY FAILED: expected 90 functions, checked %. Signature drift — do not commit.', v_checked;
  end if;
  if v_anon_left is not null then
    raise exception 'VERIFY FAILED: anon STILL has EXECUTE on: %', v_anon_left;
  end if;
  if v_auth_lost is not null then
    raise exception 'VERIFY FAILED: authenticated LOST EXECUTE on: %', v_auth_lost;
  end if;
  if v_svc_lost is not null then
    raise exception 'VERIFY FAILED: service_role LOST EXECUTE on: %', v_svc_lost;
  end if;

  raise notice 'VERIFY OK: % functions — anon has no EXECUTE, authenticated and service_role retain it.', v_checked;
end
$verify$;

commit;

-- ----------------------------------------------------------------------------
-- POST-COMMIT SPOT CHECK (run separately, read-only; should return 0 rows).
--
--   select p.oid::regprocedure::text as still_exposed
--   from pg_proc p join pg_namespace n on n.oid = p.pronamespace
--   where n.nspname = 'public'
--     and p.prosecdef
--     and pg_get_function_result(p.oid) <> 'trigger'
--     and has_function_privilege('anon', p.oid, 'EXECUTE')
--   order by 1;
-- ----------------------------------------------------------------------------
