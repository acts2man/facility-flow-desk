# Logged-out access inventory (Step 1 + Step 2)

Branch `audit/anon-access-inventory`. Project `ntkmjjfjlipdqxkykrtw`. Date 2026-10-13. **Read-only: no data, schema, grant, policy or setting was changed.**

Tags: **[VERIFIED]** = I ran it this session and the number is shown. **[REPORTED]** = someone/something else said it. **[INFERRED]** = concluded from what is named.
"Logged out" below means: the public app key from `src/lib/supabaseConfig.js` with no user login. The key is public by design and ships in the browser bundle.

## 0. Plain-language summary

1. **[VERIFIED] Real files are readable with no login.** All 13 "public" file buckets serve any file to anyone who has the web address. I requested headers for one real sample in three buckets (`resident-documents`, `resident-photos`, `communication-attachments`) and all three returned HTTP 200 with no login; a made-up name in the same bucket returned 400. File contents were not downloaded. The bucket holds 4,022 files in total, the largest being resident documents (1,903), billing documents (1,515), communication attachments (298) and resident photos (193).
2. **[VERIFIED] Four database views return rows to a logged-out caller:** `v_active_resident_holds` (7 rows: resident name, home, payer, hold reason), `v_delivery_queue` (1 row: invoice number, amounts, resident, PDF link), `legacy_import_drift_check` (47 rows: invoice balances), `accounting_corrections_weekly` (46 rows: who changed what). Row contents were not read.
3. **[VERIFIED from source] Two edge functions run with no login check and use the all-powerful service key:** `crm-send-messages` (sends email through Resend as any address, writes to message threads) and `get-communication-attachment-url` (returns the file link for any attachment id). I did not call either.
4. **[VERIFIED] The main tables are protected.** 142 tables the logged-out role may query all returned **0 rows**, and 81 tables refused outright. The only policy that mentions anon/public is on `finance_access_grant`, and it is gated by `is_exec()`.
5. **[VERIFIED] A cron password is written into three committed edge functions** (`issue-timesheet-links`, `send-period-recaps`, `send-timesheet-reminders`). It is the only thing guarding them. The value is deliberately not reproduced here.
6. **[VERIFIED] 361 functions can be run logged-out**, 335 of them only because of the default "PUBLIC" grant, so revoking from `anon` alone will not close them. 44 are SECURITY DEFINER writers with no visible role check (list in section 5). Whether each one really lets a stranger change data is **not tested** (I may not call write functions).

## 1. Starting facts, checked

| Claim | Result |
|---|---|
| 223 public tables | [VERIFIED] 223 (plus 14 views) |
| 34 have RLS off | [VERIFIED] 34. All 34 have **no** anon grant. |
| anon SELECT on 149 "tables" | [VERIFIED] 149 relations = 142 tables + 7 views |
| anon write grants on 148 | [VERIFIED] 148 (insert/update/delete). 149 if TRUNCATE is counted. |
| anon EXECUTE on 361 functions | [VERIFIED] 361 |
| 13 public buckets | [VERIFIED] 13 |
| only `kb_images_public_read` is an anon storage policy | [VERIFIED]. Note: policies do not matter for a public bucket; the bucket flag alone serves the files. |

## 2. Findings by class

### A. Readable or runnable logged out right now (ranked by sensitivity)

| # | Finding | Evidence | Sensitivity |
|---|---|---|---|
| A1 | `resident-documents` public bucket: 1,903 files, one per resident folder (222 folders) | HEAD 200, application/pdf, 747,046 bytes, no login | Resident/health documents |
| A2 | `resident-photos` public bucket: 193 files | HEAD 200, image/jpeg | Resident photos |
| A3 | `discharge-paperwork` (6), `care-home-files` (66), `resident-consent` (0), `call-recordings` (0) public buckets | Same bucket setting. Not individually sampled. | Discharge, care and consent documents. Empty buckets are exposed the moment a file lands. |
| A4 | `billing-documents` public bucket: 1,515 files | Not sampled (no safely-named sample). Same bucket setting. [INFERRED] open like the others. | Billing, receipts, bank-related |
| A5 | `communication-attachments` public bucket: 298 files | HEAD 200, application/pdf. Also `get-communication-attachment-url` hands out these links without login. | Email attachments |
| A6 | `crm-send-messages` edge function: no login check, service key | Source read via MCP. It sends via Resend and inserts into `communication_message` / updates `communication_thread`. If `SANDBOX_MODE` is off, [INFERRED] anyone with the public key could send mail from your domain. Sandbox state is **[UNKNOWN]**: I cannot read the setting. | Email spoofing / spam |
| A7 | `v_active_resident_holds` (7 rows), `v_delivery_queue` (1), `legacy_import_drift_check` (47), `accounting_corrections_weekly` (46) | HTTP 206 with row counts. They are owned by `postgres` with no `security_invoker`, so they ignore RLS. Anon also holds insert/update/delete grants on them (not tested). | Resident names + payer; invoice amounts + PDF link; balances; audit summaries |
| A8 | `list_internal_chat_users()` | [VERIFIED] returns a list of **14** users to a logged-out caller (inside a rolled-back test). Which fields are in it was not inspected. | Staff directory |
| A9 | Hardcoded cron token in `issue-timesheet-links`, `send-period-recaps`, `send-timesheet-reminders` (all `verify_jwt=false`) | Seen in source on `main`. | Anyone who has read the repo can trigger these jobs. Needs rotating. |
| A10 | `user-profile-photos` (34), `facility-images` (2), `ivr-audio` (0), `care-home-activity` (0), `kb-images` (5) public buckets | Bucket flag. | Staff photos; the rest low. `kb-images` is C. |

Tests that were **not** done on purpose: any call to a write function, any POST/PUT/DELETE, downloading file contents, and calling the two unauthenticated edge functions.

### B. Permission open but RLS blocks (low risk, revoke later)

- [VERIFIED] 142 tables with anon grants returned 200 with 0 rows; the 2 `security_invoker` views (`v_insurance_verification_targets`, `v_task_metrics`) did too. [INFERRED] the reason is RLS: every one of the 112 `using(true)` "ALL" policies and the other `using(true)` policies are scoped to role `authenticated`, none to anon.
- [VERIFIED] 6 tables have RLS on, anon grants, and **no policy at all** (default deny): `email_delivery_event`, `invoice_delivery_log`, `stripe_webhook_event`, `timesheet_link_dispatch`, `timesheet_link_run`, `vendor_tax_id_legacy_backup_20260904`. The last holds tax IDs; turning RLS off by accident would expose it.
- [VERIFIED] 81 tables and 8 views refused outright (no anon grant, or no permission on the underlying table).
- [VERIFIED] 34 tables have RLS off but no anon grant (list in the matrix). That means **any logged-in user** can read and write them: includes `pni_transaction`, `pni_statement`, `staff_payroll_adjustment`, `staff_llc_ach_enrollment`, `bed_lease_payout_*`, `resident_contact`, `resident_transportation*`, `card_holder`, `cardholder_contact`, `time_off`, `promise_to_pay`. This is a different problem from "logged out" and is in D.
- [VERIFIED] 198 anon-executable functions are SECURITY INVOKER; [INFERRED] they run as anon and are blocked by RLS.
- [VERIFIED] 335 of the 361 anon-executable functions get that right from the default PUBLIC grant. Several are the `pg_trgm`/`fuzzystrmatch` helper functions living in `public`.
- [VERIFIED] 14 views: 8 refused (including `v_payout_summary`, which has an anon grant but is `security_invoker=on`), 2 return 0 rows, 4 are A7.

### C. Open on purpose (do not touch)

- `kb-images` bucket + `kb_images_public_read`: [REPORTED] policy name suggests public help-article images. 5 files. [VERIFIED from file names] at least 3 of its 5 files are PDFs, so confirm they are meant to be public before calling it fully C.
- Webhooks, no JWT by design: `resend-inbound` (verifies a Svix signature), `stripe-webhook` (verifies Stripe signature, per-LLC secret), `pay-portal`, `analyze-receipt` and `timesheet-portal` ([INFERRED] from the many `token` references in their source: one-time links for families and caregivers; not reviewed line by line). Auth changes are out of scope.
- [REPORTED by CLAUDE.md] `telnyxVoiceWebhook` lives at `/api/functions/telnyxVoiceWebhook`. It is **not** in the Supabase function list, so where it runs is [UNKNOWN]. Not touched.
- `finance_access_grant` policy `fag_admin_only` is `TO public` but gated by `is_exec()`. [VERIFIED] anon gets 0 rows. Fine, tidy later.

### D. Unknown, needs Troy

1. Is `SANDBOX_MODE` on in the edge function settings? (decides how bad A6 is)
2. Which stored links will break when a bucket goes private? [VERIFIED] the app builds public URLs with `getPublicUrl` in 25+ places and stores the full URL in record fields (e.g. `file_url`). I have **not** counted how many stored rows hold such a URL.
3. Are the 34 RLS-off tables meant to be open to every logged-in user? [REPORTED by CLAUDE.md] Bed Lease has "no write gate at any layer" on purpose, but the others (payroll adjustments, ACH enrollment, PNI transactions) are not mentioned.
4. Which of the 44 SECURITY DEFINER writers must stay callable logged-out (if any)? I expect none.
5. `render-timesheet-pdf` (no JWT): I saw no caller check in the code I read. [INFERRED] it needs a timecard id. Confirm it is meant to be open.
6. 14 live edge functions have no folder in the repo (`crm-send-messages`, `get-communication-attachment-url`, `stripe-ping`, `deactivate-paid-payment-links`, `send-collections-reminders`, `send-contact`, `send-support-notification`, `send-mc-notification`, `ai-help-assistant`, `hold-notification-check`, `alert-portal-invoices`, `migrate-files`, `migrate-resident-photos`, `stripe-key-audit`); two repo folders (`analyze-med-list`, `send-payout-check-list`) are not live. Fixes to those must be written into the repo first.

## 3. Storage buckets

| Bucket | Public | Files | Policies on storage.objects | App builds URL with |
|---|---|---|---|---|
| resident-documents | **yes** | 1,903 | `app_buckets_all` (authenticated) | `getPublicUrl` (DementiaAssessment/HeavyCare/MentalHealth/RCFE generators) |
| billing-documents | **yes** | 1,515 | `app_buckets_all` | `getPublicUrl` (invoice forms, receipts, expense coding, collections, W-9, mobile finance) |
| communication-attachments | **yes** | 298 | `comm_attachments_auth_all` | edge function `get-communication-attachment-url` (public URL) |
| resident-photos | **yes** | 193 | `app_buckets_all` | `supabaseStorageClient.js` |
| care-home-files | **yes** | 66 | `app_buckets_all` | `getPublicUrl` (ChecklistTab, ToDoTab) |
| user-profile-photos | **yes** | 34 | `profile_photos_*` (authenticated) | `getPublicUrl` (UserProfileModal, UserManagement) |
| discharge-paperwork | **yes** | 6 | `app_buckets_all` | not found by grep |
| kb-images | **yes** | 5 | `kb_images_public_read` (public) + leadership write | public by design |
| facility-images | **yes** | 2 | `app_buckets_all` | not found by grep |
| call-recordings, care-home-activity, ivr-audio, resident-consent | **yes** | 0 | `app_buckets_all` | recordings use `createSignedUrl` (`supabaseRecordingService.js`) |
| bank-statements, document-templates, facility-documents, invoices, legal-documents, licensing-documents, permit-documents, resident-sensitive-documents, support-attachments, timesheets | no | 0/10/0/1,117/0/0/0/1/16/15 | various, authenticated | `createSignedUrl` |

[VERIFIED] 13 public, 10 private. Private buckets already use signed links (`createSignedUrl`), so a pattern to copy exists.

## 4. Edge functions (39 live)

[VERIFIED] 17 have `verify_jwt=false`: `crm-send-messages`, `resend-inbound`, `get-communication-attachment-url`, `stripe-ping`, `analyze-receipt`, `ai-triage-ticket`, `stripe-webhook`, `timesheet-portal`, `issue-timesheet-links`, `send-timesheet-reminders`, `send-period-recaps`, `render-timesheet-pdf`, `task-reminder-sweep`, `deactivate-paid-payment-links`, `pay-portal`, `send-alert-task-emails`, `send-accounting-exceptions-digest`.

| Function | How it checks the caller (from source) | Class |
|---|---|---|
| resend-inbound | Svix signature, refuses if secret not configured | C |
| stripe-webhook | Stripe signature, timing-safe compare | C |
| pay-portal, timesheet-portal, analyze-receipt | one-time token links | C |
| ai-triage-ticket | does its own `auth.getUser` + permission check (401/403) | C |
| send-accounting-exceptions-digest | cron token from env, else user JWT | C |
| send-alert-task-emails, task-reminder-sweep | cron token from env | C |
| issue-timesheet-links, send-period-recaps, send-timesheet-reminders | cron token **hardcoded in source** | A9 |
| crm-send-messages | **none** | A6 |
| get-communication-attachment-url | **none** | A5 |
| render-timesheet-pdf | none seen | D |
| stripe-ping, deactivate-paid-payment-links | not reviewed (live-only) | D |

## 5. Functions executable logged-out (361)

[VERIFIED] 163 SECURITY DEFINER, 198 invoker, 76 trigger functions. Of the 163 definer functions, a regex for `auth.uid/jwt/role` or an `is_/can_` helper found **55 with a check** and **108 without** (44 write, 29 read, 35 trigger). The regex is a guess, not proof, so every name below needs a human read before it is classed.

**44 definer writers, no check seen:** accounting_exceptions_scan_and_persist, apply_vendor_rules, build_collections_worklist, bulk_delete_threads_permanent, bulk_set_thread_deleted, bulk_set_thread_junk, carry_forward_collections_worklist, check_wrapped_unbilled_mc_lt, claim_invoice_number (2 versions), close_lapsed_pay_periods, complete_income_step, edit_payment_amount, ensure_mc_lt_billing_on_wrap, fire_pcp_alert, generate_insurance_verification_tasks, generate_transportation_payment_tasks, get_billing_rate_history, match_mastercare_remittance, notify_collections_worklist, notify_delivery_queues, promote_alerts_to_tasks, prune_timesheet_link_runs, raise_link_dispatch_alert, recompute_has_matched_payments, reconcile_deposit_to_payment, reconcile_deposit_to_payments, record_email_delivery_event, resolve_alert_tasks, resolve_promises_to_pay, roll_forward_bed_lease_obligations, run_collections_automation, run_late_fees, run_payee_auto_match, save_insurance_mailing_address, split_transaction_by_census, stage_mastercare_weekly_report, start_income_pathway, sweep_abandoned_invoice_drafts, sweep_bed_lease_payout_alerts, sync_ach_setup_rollup_task, sync_resident_billing_flags, unreconcile_deposit, verify_insurance_address.

**29 definer readers, no check seen:** accounting_exceptions_scan, **admin_reset_ssn_pin**, bank_transaction_is_linked, census_by_facility, classify_home_payout, collections_case_stood_down, collections_invoice_recipient, collections_payer_is_reliable, collections_payer_kind, current_open_pay_period, get_collections_performance, get_collections_worklist_groups, get_loan_events, get_mastercare_monthly, get_mastercare_outstanding, get_mastercare_ytd, get_payee_match_suggestion, get_remittance_match_candidates, get_ssn_pin_status, get_staff_1099_totals, insurance_verification_month_summary, list_internal_chat_users, payment_plan_period_status, service_commitment_status, **set_ssn_pin**, suggest_billing_rate, timecard_board_block_message, timecard_board_match, validate_billing_profile_mapping. (The two in bold sound like writers from their names. The regex found no insert/update/delete in their bodies, so either they are read-only or they call another function that writes. [UNKNOWN] which. First to read.)

**Tested, rolled back, as role anon:** `list_all_users` and `note_assignable_users` returned an empty `users` list; `list_internal_chat_users` returned 14; `get_ssn_pin_status` returned the keys locked/has_pin/can_access/locked_until; `is_exec()` returned false.
**Correction to my own test:** I assumed the web API would refuse a plain GET to a "volatile" function. It does not; it runs it inside a read-only transaction. One such call (`list_all_users`) ran that way and returned nothing. Nothing could have been written.

## 6. Views

| View | Owner | security_invoker | Anon select | Logged-out result |
|---|---|---|---|---|
| accounting_corrections_weekly | postgres | no | yes | **46 rows** |
| legacy_import_drift_check | postgres | no | yes | **47 rows** |
| v_active_resident_holds | postgres | no | yes | **7 rows** |
| v_delivery_queue | postgres | no | yes | **1 row** |
| v_insurance_verification_targets | postgres | yes | yes | 0 rows |
| v_task_metrics | postgres | yes | yes | 0 rows |
| v_payout_summary | postgres | yes | yes | refused |
| bed_lease_monthly_owed, v_invoice_remittance_state, v_unbacked_paid_timecard | postgres | no | no | refused |
| legal_case_summary, licensing_item_summary, permit_item_summary, v_invoice_pending_payment | postgres | yes | no | refused |

## 7. Every relation (237)

Anon grants: S = select, W = insert/update/delete. "Policies" = total (anon-or-public, using-true). Class: A = readable now; B = blocked by RLS or by missing grant.

| Relation | Kind | RLS | Anon grants | Policies (anon/public, using-true) | Logged-out result | Class |
|---|---|---|---|---|---|---|
| `accounting_corrections_weekly` | view | - | SW | 0 (0, 0) | **206, 46 rows RETURNED** | A |
| `accounting_customer` | table | on | SW | 1 (0, 1) | 200, 0 rows | B |
| `accounting_exception` | table | on | SW | 2 (0, 0) | 200, 0 rows | B |
| `accounting_invoice` | table | on | SW | 1 (0, 1) | 200, 0 rows | B |
| `accounting_payment` | table | on | SW | 1 (0, 1) | 200, 0 rows | B |
| `activity_log` | table | on | SW | 1 (0, 1) | 200, 0 rows | B |
| `admin_personnel` | table | on | SW | 4 (0, 0) | 200, 0 rows | B |
| `ai_knowledge` | table | on | SW | 1 (0, 1) | 200, 0 rows | B |
| `ai_query_log` | table | on | SW | 1 (0, 1) | 200, 0 rows | B |
| `ai_triage_request` | table | on | -- | 0 (0, 0) | refused (401/42501) | ok |
| `app_config` | table | on | SW | 1 (0, 1) | 200, 0 rows | B |
| `assessment` | table | OFF | -- | 0 (0, 0) | refused (401/42501) | B (no anon grant; any logged-in user can read, see D) |
| `assessment_schedule` | table | on | SW | 1 (0, 1) | 200, 0 rows | B |
| `assignment` | table | on | SW | 1 (0, 1) | 200, 0 rows | B |
| `audit_log` | table | on | -- | 1 (0, 0) | refused (401/42501) | ok |
| `autopay_enroll_link` | table | on | -- | 0 (0, 0) | refused (401/42501) | ok |
| `backfill_plan` | table | OFF | -- | 0 (0, 0) | refused (401/42501) | B (no anon grant; any logged-in user can read, see D) |
| `bank_account` | table | on | SW | 1 (0, 1) | 200, 0 rows | B |
| `bank_payment_match` | table | on | SW | 1 (0, 1) | 200, 0 rows | B |
| `bank_statement_balance` | table | on | SW | 1 (0, 1) | 200, 0 rows | B |
| `bank_statement_document` | table | on | SW | 4 (0, 0) | 200, 0 rows | B |
| `bank_transaction` | table | on | SW | 1 (0, 1) | 200, 0 rows | B |
| `bed` | table | on | SW | 1 (0, 1) | 200, 0 rows | B |
| `bed_lease_facility` | table | on | SW | 1 (0, 1) | 200, 0 rows | B |
| `bed_lease_monthly_owed` | view | - | -- | 0 (0, 0) | refused (401/42501) | ok |
| `bed_lease_payout_obligation` | table | OFF | -- | 0 (0, 0) | refused (401/42501) | B (no anon grant; any logged-in user can read, see D) |
| `bed_lease_payout_payment` | table | OFF | -- | 0 (0, 0) | refused (401/42501) | B (no anon grant; any logged-in user can read, see D) |
| `bed_lease_payout_rate` | table | OFF | -- | 0 (0, 0) | refused (401/42501) | B (no anon grant; any logged-in user can read, see D) |
| `bed_lease_resident` | table | on | -- | 0 (0, 0) | refused (401/42501) | ok |
| `billing_audit_log` | table | on | SW | 1 (0, 1) | 200, 0 rows | B |
| `billing_contact` | table | on | SW | 1 (0, 1) | 200, 0 rows | B |
| `billing_entity` | table | on | SW | 1 (0, 1) | 200, 0 rows | B |
| `billing_exception` | table | OFF | -- | 0 (0, 0) | refused (401/42501) | B (no anon grant; any logged-in user can read, see D) |
| `billing_flag` | table | on | SW | 1 (0, 1) | 200, 0 rows | B |
| `billing_flag_group` | table | on | SW | 1 (0, 1) | 200, 0 rows | B |
| `billing_org` | table | on | SW | 2 (0, 0) | 200, 0 rows | B |
| `billing_profile` | table | on | SW | 1 (0, 1) | 200, 0 rows | B |
| `budget_alert` | table | on | SW | 1 (0, 1) | 200, 0 rows | B |
| `card_holder` | table | OFF | -- | 0 (0, 0) | refused (401/42501) | B (no anon grant; any logged-in user can read, see D) |
| `cardholder_contact` | table | OFF | -- | 0 (0, 0) | refused (401/42501) | B (no anon grant; any logged-in user can read, see D) |
| `care_home` | table | on | SW | 1 (0, 1) | 200, 0 rows | B |
| `care_home_file` | table | on | SW | 1 (0, 1) | 200, 0 rows | B |
| `care_note` | table | on | SW | 1 (0, 1) | 200, 0 rows | B |
| `cash_allocation_rule` | table | on | SW | 1 (0, 1) | 200, 0 rows | B |
| `check_register` | table | on | SW | 1 (0, 0) | 200, 0 rows | B |
| `collection_case` | table | on | SW | 1 (0, 1) | 200, 0 rows | B |
| `collection_case_backup_20260730` | table | on | -- | 0 (0, 0) | refused (401/42501) | ok |
| `collection_effort` | table | on | SW | 1 (0, 1) | 200, 0 rows | B |
| `collection_payment_plan` | table | on | SW | 2 (0, 0) | 200, 0 rows | B |
| `collections_cadence` | table | on | SW | 2 (0, 0) | 200, 0 rows | B |
| `collections_cadence_history` | table | on | SW | 1 (0, 0) | 200, 0 rows | B |
| `collections_followup_rule` | table | on | SW | 2 (0, 0) | 200, 0 rows | B |
| `collections_reminder_log` | table | on | SW | 1 (0, 0) | 200, 0 rows | B |
| `collections_worklist_item` | table | on | SW | 2 (0, 1) | 200, 0 rows | B |
| `communication_attachment` | table | on | SW | 1 (0, 1) | 200, 0 rows | B |
| `communication_contact` | table | on | SW | 1 (0, 1) | 200, 0 rows | B |
| `communication_draft` | table | on | SW | 1 (0, 1) | 200, 0 rows | B |
| `communication_folder` | table | on | SW | 1 (0, 1) | 200, 0 rows | B |
| `communication_message` | table | on | SW | 1 (0, 1) | 200, 0 rows | B |
| `communication_thread` | table | on | SW | 1 (0, 1) | 200, 0 rows | B |
| `communication_thread_folder` | table | on | SW | 1 (0, 1) | 200, 0 rows | B |
| `communication_thread_read_state` | table | on | SW | 1 (0, 1) | 200, 0 rows | B |
| `contractor_payment` | table | on | SW | 1 (0, 0) | 200, 0 rows | B |
| `coverage_lapse_event` | table | OFF | -- | 0 (0, 0) | refused (401/42501) | B (no anon grant; any logged-in user can read, see D) |
| `credential_access_log` | table | on | SW | 1 (0, 0) | 200, 0 rows | B |
| `dementia_assessment` | table | on | SW | 1 (0, 1) | 200, 0 rows | B |
| `disbursement_batch` | table | on | SW | 1 (0, 1) | 200, 0 rows | B |
| `disbursement_entry` | table | on | SW | 1 (0, 1) | 200, 0 rows | B |
| `document_template` | table | on | SW | 1 (0, 1) | 200, 0 rows | B |
| `email_delivery_event` | table | on | SW | 0 (0, 0) | 200, 0 rows | B |
| `expense_category` | table | on | SW | 1 (0, 1) | 200, 0 rows | B |
| `external_link` | table | on | -- | 4 (0, 0) | refused (401/42501) | ok |
| `facility` | table | on | SW | 1 (0, 1) | 200, 0 rows | B |
| `facility_association` | table | on | SW | 1 (0, 1) | 200, 0 rows | B |
| `facility_document` | table | on | -- | 2 (0, 1) | refused (401/42501) | ok |
| `facility_insurance_policy` | table | on | SW | 1 (0, 1) | 200, 0 rows | B |
| `facility_lease` | table | on | SW | 1 (0, 1) | 200, 0 rows | B |
| `facility_lease_payment` | table | on | SW | 1 (0, 1) | 200, 0 rows | B |
| `facility_license` | table | on | -- | 1 (0, 0) | refused (401/42501) | ok |
| `facility_licensing_allegation` | table | on | -- | 1 (0, 0) | refused (401/42501) | ok |
| `facility_licensing_deficiency` | table | on | -- | 1 (0, 0) | refused (401/42501) | ok |
| `facility_licensing_penalty` | table | on | -- | 1 (0, 0) | refused (401/42501) | ok |
| `facility_licensing_visit` | table | on | -- | 1 (0, 0) | refused (401/42501) | ok |
| `facility_maintenance` | table | on | SW | 1 (0, 1) | 200, 0 rows | B |
| `facility_service_contract` | table | on | SW | 1 (0, 1) | 200, 0 rows | B |
| `facility_utility_account` | table | on | SW | 1 (0, 1) | 200, 0 rows | B |
| `finance_access_grant` | table | on | SW | 1 (1, 0) | 200, 0 rows | B |
| `functional_assignment` | table | on | SW | 1 (0, 1) | 200, 0 rows | B |
| `health_flag` | table | on | SW | 1 (0, 1) | 200, 0 rows | B |
| `heavy_care_assessment` | table | on | SW | 1 (0, 1) | 200, 0 rows | B |
| `impersonation_log` | table | on | SW | 1 (0, 1) | 200, 0 rows | B |
| `in_person_assessment` | table | on | SW | 1 (0, 1) | 200, 0 rows | B |
| `incident_report` | table | on | SW | 1 (0, 1) | 200, 0 rows | B |
| `income_pathway` | table | on | SW | 1 (0, 1) | 200, 0 rows | B |
| `income_pathway_step` | table | on | SW | 1 (0, 1) | 200, 0 rows | B |
| `insurance_alert` | table | on | SW | 1 (0, 1) | 200, 0 rows | B |
| `insurance_policy` | table | on | SW | 1 (0, 1) | 200, 0 rows | B |
| `insurance_workflow` | table | OFF | -- | 0 (0, 0) | refused (401/42501) | B (no anon grant; any logged-in user can read, see D) |
| `insurance_workflow_activity` | table | OFF | -- | 0 (0, 0) | refused (401/42501) | B (no anon grant; any logged-in user can read, see D) |
| `intercompany_reason` | table | on | SW | 1 (0, 1) | 200, 0 rows | B |
| `intercompany_transfer` | table | OFF | -- | 0 (0, 0) | refused (401/42501) | B (no anon grant; any logged-in user can read, see D) |
| `invoice_delivery_log` | table | on | SW | 0 (0, 0) | 200, 0 rows | B |
| `invoice_line_item` | table | on | SW | 1 (0, 1) | 200, 0 rows | B |
| `invoice_pay_link` | table | on | -- | 0 (0, 0) | refused (401/42501) | ok |
| `invoice_pending_payment` | table | on | -- | 1 (0, 1) | refused (401/42501) | ok |
| `invoice_sequence` | table | on | SW | 1 (0, 1) | 200, 0 rows | B |
| `kb_acknowledgment` | table | on | SW | 1 (0, 1) | 200, 0 rows | B |
| `kb_article` | table | on | SW | 4 (0, 0) | 200, 0 rows | B |
| `kb_category` | table | on | SW | 4 (0, 0) | 200, 0 rows | B |
| `lead` | table | on | SW | 1 (0, 1) | 200, 0 rows | B |
| `lead_condition` | table | OFF | -- | 0 (0, 0) | refused (401/42501) | B (no anon grant; any logged-in user can read, see D) |
| `lead_document` | table | on | -- | 4 (0, 0) | refused (401/42501) | ok |
| `lead_event` | table | on | -- | 2 (0, 0) | refused (401/42501) | ok |
| `legacy_import_drift_check` | view | - | SW | 0 (0, 0) | **206, 47 rows RETURNED** | A |
| `legal_audit` | table | on | -- | 1 (0, 0) | refused (401/42501) | ok |
| `legal_case` | table | on | -- | 1 (0, 0) | refused (401/42501) | ok |
| `legal_case_stage_event` | table | on | -- | 1 (0, 0) | refused (401/42501) | ok |
| `legal_case_summary` | view | - | -- | 0 (0, 0) | refused (401/42501) | ok |
| `legal_case_update` | table | on | -- | 1 (0, 0) | refused (401/42501) | ok |
| `legal_court_date` | table | on | -- | 1 (0, 0) | refused (401/42501) | ok |
| `legal_document` | table | on | -- | 1 (0, 0) | refused (401/42501) | ok |
| `legal_party` | table | on | -- | 1 (0, 0) | refused (401/42501) | ok |
| `legal_payment` | table | on | -- | 1 (0, 0) | refused (401/42501) | ok |
| `lic602_alert` | table | on | SW | 1 (0, 1) | 200, 0 rows | B |
| `lic602_record` | table | on | SW | 1 (0, 1) | 200, 0 rows | B |
| `lic603_alert` | table | on | SW | 1 (0, 1) | 200, 0 rows | B |
| `lic603_record` | table | on | SW | 1 (0, 1) | 200, 0 rows | B |
| `lic625_alert` | table | on | SW | 1 (0, 1) | 200, 0 rows | B |
| `lic625_record` | table | on | SW | 1 (0, 1) | 200, 0 rows | B |
| `licensing_audit` | table | on | -- | 1 (0, 0) | refused (401/42501) | ok |
| `licensing_document` | table | on | -- | 1 (0, 0) | refused (401/42501) | ok |
| `licensing_item` | table | on | -- | 1 (0, 0) | refused (401/42501) | ok |
| `licensing_item_summary` | view | - | -- | 0 (0, 0) | refused (401/42501) | ok |
| `licensing_stage_event` | table | on | -- | 1 (0, 0) | refused (401/42501) | ok |
| `licensing_update` | table | on | -- | 1 (0, 0) | refused (401/42501) | ok |
| `llc` | table | on | SW | 1 (0, 1) | 200, 0 rows | B |
| `llc_audit_log` | table | on | SW | 1 (0, 1) | 200, 0 rows | B |
| `llc_sender` | table | OFF | -- | 0 (0, 0) | refused (401/42501) | B (no anon grant; any logged-in user can read, see D) |
| `mastercare_remittance` | table | OFF | -- | 0 (0, 0) | refused (401/42501) | B (no anon grant; any logged-in user can read, see D) |
| `mastercare_report_dispatch` | table | OFF | -- | 0 (0, 0) | refused (401/42501) | B (no anon grant; any logged-in user can read, see D) |
| `medical_assessment` | table | on | SW | 1 (0, 1) | 200, 0 rows | B |
| `medication` | table | on | SW | 1 (0, 1) | 200, 0 rows | B |
| `medication_log` | table | on | SW | 1 (0, 1) | 200, 0 rows | B |
| `mental_health_assessment` | table | on | SW | 1 (0, 1) | 200, 0 rows | B |
| `move_history` | table | OFF | -- | 0 (0, 0) | refused (401/42501) | B (no anon grant; any logged-in user can read, see D) |
| `note_follow_up` | table | on | SW | 1 (0, 1) | 200, 0 rows | B |
| `overage_request` | table | on | SW | 1 (0, 1) | 200, 0 rows | B |
| `partner_facility` | table | on | SW | 1 (0, 1) | 200, 0 rows | B |
| `pay_cycle_setting` | table | OFF | -- | 0 (0, 0) | refused (401/42501) | B (no anon grant; any logged-in user can read, see D) |
| `pay_period` | table | OFF | -- | 0 (0, 0) | refused (401/42501) | B (no anon grant; any logged-in user can read, see D) |
| `pay_portal_client_error` | table | on | -- | 1 (0, 1) | refused (401/42501) | ok |
| `payer_alias` | table | on | SW | 1 (0, 1) | 200, 0 rows | B |
| `payment_allocation` | table | on | SW | 1 (0, 1) | 200, 0 rows | B |
| `payout_check_list_dispatch` | table | on | SW | 1 (0, 0) | 200, 0 rows | B |
| `payroll_import_detail_2024_2026` | table | on | -- | 0 (0, 0) | refused (401/42501) | ok |
| `permit_audit` | table | on | -- | 1 (0, 0) | refused (401/42501) | ok |
| `permit_document` | table | on | -- | 1 (0, 0) | refused (401/42501) | ok |
| `permit_item` | table | on | -- | 1 (0, 0) | refused (401/42501) | ok |
| `permit_item_summary` | view | - | -- | 0 (0, 0) | refused (401/42501) | ok |
| `permit_stage_event` | table | on | -- | 1 (0, 0) | refused (401/42501) | ok |
| `permit_update` | table | on | -- | 1 (0, 0) | refused (401/42501) | ok |
| `placement_decision` | table | on | SW | 1 (0, 1) | 200, 0 rows | B |
| `pni_pay_link` | table | on | -- | 0 (0, 0) | refused (401/42501) | ok |
| `pni_payment` | table | on | -- | 1 (0, 1) | refused (401/42501) | ok |
| `pni_statement` | table | OFF | -- | 0 (0, 0) | refused (401/42501) | B (no anon grant; any logged-in user can read, see D) |
| `pni_transaction` | table | OFF | -- | 0 (0, 0) | refused (401/42501) | B (no anon grant; any logged-in user can read, see D) |
| `pre_assessment` | table | on | SW | 1 (0, 1) | 200, 0 rows | B |
| `promise_to_pay` | table | OFF | -- | 0 (0, 0) | refused (401/42501) | B (no anon grant; any logged-in user can read, see D) |
| `rcfe_assessment` | table | on | SW | 1 (0, 1) | 200, 0 rows | B |
| `receipt_pending` | table | OFF | -- | 0 (0, 0) | refused (401/42501) | B (no anon grant; any logged-in user can read, see D) |
| `resend_inbound_webhook_log` | table | on | SW | 1 (0, 1) | 200, 0 rows | B |
| `resident` | table | on | SW | 1 (0, 1) | 200, 0 rows | B |
| `resident_alert` | table | on | SW | 1 (0, 1) | 200, 0 rows | B |
| `resident_autopay` | table | on | -- | 0 (0, 0) | refused (401/42501) | ok |
| `resident_billing_flag` | table | on | SW | 1 (0, 1) | 200, 0 rows | B |
| `resident_contact` | table | OFF | -- | 0 (0, 0) | refused (401/42501) | B (no anon grant; any logged-in user can read, see D) |
| `resident_document` | table | on | SW | 1 (0, 1) | 200, 0 rows | B |
| `resident_document_secure_file` | table | on | -- | 0 (0, 0) | refused (401/42501) | ok |
| `resident_health_flag` | table | on | SW | 1 (0, 1) | 200, 0 rows | B |
| `resident_hold_event` | table | on | SW | 1 (0, 1) | 200, 0 rows | B |
| `resident_income_pathway` | table | on | SW | 1 (0, 1) | 200, 0 rows | B |
| `resident_income_step` | table | on | SW | 1 (0, 1) | 200, 0 rows | B |
| `resident_note` | table | on | SW | 1 (0, 1) | 200, 0 rows | B |
| `resident_status_history` | table | OFF | -- | 0 (0, 0) | refused (401/42501) | B (no anon grant; any logged-in user can read, see D) |
| `resident_stay` | table | on | SW | 1 (0, 1) | 200, 0 rows | B |
| `resident_transportation` | table | OFF | -- | 0 (0, 0) | refused (401/42501) | B (no anon grant; any logged-in user can read, see D) |
| `resident_transportation_profile` | table | OFF | -- | 0 (0, 0) | refused (401/42501) | B (no anon grant; any logged-in user can read, see D) |
| `room` | table | on | SW | 1 (0, 1) | 200, 0 rows | B |
| `schedule_assignment` | table | OFF | -- | 0 (0, 0) | refused (401/42501) | B (no anon grant; any logged-in user can read, see D) |
| `schedule_name_map` | table | OFF | -- | 0 (0, 0) | refused (401/42501) | B (no anon grant; any logged-in user can read, see D) |
| `security_alert` | table | on | SW | 1 (0, 1) | 200, 0 rows | B |
| `sensitive_doc_access_log` | table | on | -- | 1 (0, 0) | refused (401/42501) | ok |
| `sensitive_doc_pin` | table | on | -- | 0 (0, 0) | refused (401/42501) | ok |
| `service_day_shortfall` | table | on | SW | 1 (0, 0) | 200, 0 rows | B |
| `ssn_access_log` | table | on | SW | 1 (0, 1) | 200, 0 rows | B |
| `staff` | table | on | SW | 1 (0, 1) | 200, 0 rows | B |
| `staff_llc_ach_enrollment` | table | OFF | -- | 0 (0, 0) | refused (401/42501) | B (no anon grant; any logged-in user can read, see D) |
| `staff_loan` | table | on | -- | 1 (0, 0) | refused (401/42501) | ok |
| `staff_loan_event` | table | on | S- | 1 (0, 1) | 200, 0 rows | B |
| `staff_loan_installment` | table | on | -- | 1 (0, 0) | refused (401/42501) | ok |
| `staff_loan_payment` | table | on | -- | 0 (0, 0) | refused (401/42501) | ok |
| `staff_payroll_adjustment` | table | OFF | -- | 0 (0, 0) | refused (401/42501) | B (no anon grant; any logged-in user can read, see D) |
| `staff_role_assignment` | table | on | SW | 1 (0, 1) | 200, 0 rows | B |
| `stripe_customer` | table | on | -- | 0 (0, 0) | refused (401/42501) | ok |
| `stripe_webhook_event` | table | on | SW | 0 (0, 0) | 200, 0 rows | B |
| `support_ticket` | table | on | SW | 1 (0, 1) | 200, 0 rows | B |
| `system_alert` | table | on | SW | 7 (0, 4) | 200, 0 rows | B |
| `task` | table | on | SW | 4 (0, 0) | 200, 0 rows | B |
| `task_comment` | table | on | SW | 7 (0, 2) | 200, 0 rows | B |
| `task_event` | table | on | SW | 7 (0, 2) | 200, 0 rows | B |
| `task_reassignment_request` | table | on | SW | 4 (0, 1) | 200, 0 rows | B |
| `ticket_attachment` | table | on | SW | 1 (0, 1) | 200, 0 rows | B |
| `ticket_message` | table | on | SW | 1 (0, 1) | 200, 0 rows | B |
| `ticket_seen` | table | on | SW | 1 (0, 1) | 200, 0 rows | B |
| `time_off` | table | OFF | -- | 0 (0, 0) | refused (401/42501) | B (no anon grant; any logged-in user can read, see D) |
| `timecard` | table | on | SW | 1 (0, 1) | 200, 0 rows | B |
| `timesheet_link` | table | on | -- | 1 (0, 0) | refused (401/42501) | ok |
| `timesheet_link_dispatch` | table | on | SW | 0 (0, 0) | 200, 0 rows | B |
| `timesheet_link_run` | table | on | SW | 0 (0, 0) | 200, 0 rows | B |
| `timesheet_recap` | table | OFF | -- | 0 (0, 0) | refused (401/42501) | B (no anon grant; any logged-in user can read, see D) |
| `title22_condition` | table | OFF | -- | 0 (0, 0) | refused (401/42501) | B (no anon grant; any logged-in user can read, see D) |
| `transaction_allocation` | table | on | SW | 1 (0, 1) | 200, 0 rows | B |
| `user_coverage` | table | on | SW | 4 (0, 1) | 200, 0 rows | B |
| `user_facility_access` | table | on | SW | 1 (0, 1) | 200, 0 rows | B |
| `user_profile` | table | on | SW | 1 (0, 1) | 200, 0 rows | B |
| `v_active_resident_holds` | view | - | SW | 0 (0, 0) | **206, 7 rows RETURNED** | A |
| `v_delivery_queue` | view | - | SW | 0 (0, 0) | **206, 1 rows RETURNED** | A |
| `v_insurance_verification_targets` | view | - | SW | 0 (0, 0) | 200, 0 rows | B |
| `v_invoice_pending_payment` | view | - | -- | 0 (0, 0) | refused (401/42501) | ok |
| `v_invoice_remittance_state` | view | - | -- | 0 (0, 0) | refused (401/42501) | ok |
| `v_payout_summary` | view | - | SW | 0 (0, 0) | refused (401/42501) | B |
| `v_task_metrics` | view | - | SW | 0 (0, 0) | 200, 0 rows | B |
| `v_unbacked_paid_timecard` | view | - | -- | 0 (0, 0) | refused (401/42501) | ok |
| `vendor` | table | on | SW | 1 (0, 0) | 200, 0 rows | B |
| `vendor_rule` | table | on | SW | 1 (0, 1) | 200, 0 rows | B |
| `vendor_tax_id_legacy_backup_20260904` | table | on | SW | 0 (0, 0) | 200, 0 rows | B |
| `wrap_packet` | table | on | SW | 1 (0, 1) | 200, 0 rows | B |

## 8. Proven-when and open items

This step is proven when the counts above equal the live query results and every logged-out figure comes from an actual request. Counts were taken from `docs/sql/anon_access_inventory.sql` and the probe on 2026-10-13. The `v_*` and file results are dated; re-run before acting on them.

Not covered: write access for anon was **not** tested (grants exist; policy design suggests blocked); sampling of `billing-documents`, `care-home-files`, `discharge-paperwork` files; the bodies of the 108 definer functions; `stripe-ping` and `deactivate-paid-payment-links` source.

**Next decision for Troy:** pick which batch goes first. Recommended order, safest first: (1) the 4 views to `security_invoker` plus revoke anon on them; (2) remove auth gap in `crm-send-messages` and `get-communication-attachment-url`; (3) private buckets with signed links, starting with `resident-photos` and `resident-documents`; (4) revoke anon/PUBLIC EXECUTE on the 44 writers after reading each.
