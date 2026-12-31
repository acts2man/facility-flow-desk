// Supabase entity-data adapter (strangler migration).
//
// This module reproduces the Base44 `base44.entities.*` interface on top of
// the Supabase JS client, so the React app's existing read/write call sites
// keep working unchanged while their data source moves from Base44 to
// Supabase. Return shapes match Base44 EXACTLY:
//   - list / filter / bulkCreate -> Array
//   - get                        -> single record object (or null)
//   - create / update            -> the affected record object
//   - delete                     -> { success: true } (see delete() for the one
//                                   addition: { success: true, alreadyGone: true }
//                                   when there was no row left to delete)
//   - schema                     -> throws (not supported here)
//
// Only tables in KNOWN_TABLES are backed by Supabase. Any entity whose table
// is not yet migrated reads as empty ([] / null) and throws on write, so the
// boundary of the migration is explicit and loud rather than silent.

import { isOwnerAccount, OWNER_DISPLAY_LABEL, OWNER_NAME_SCRUB_TABLES, scrubOwnerNameDeep } from "@/lib/userVisibility";
import { stripPayFields, stripPayList } from "@/lib/payRateVisibility";
import { readTableFor, writeTableFor, sanitizeWritePayload } from "@/lib/staffTables";

// Entity name -> table name: insert "_" on lower->upper boundaries and
// lowercase. Pure-acronym names (e.g. "LLC") have no lower->upper boundary
// and therefore collapse to a single lowercase token ("llc").
function snakeCase(name) {
  return name.replace(/([a-z])([A-Z])/g, "$1_$2").toLowerCase();
}

// Base44 entity name -> Supabase table name, for cases where the table name
// is NOT a simple snake_case of the entity name. Consulted BEFORE snakeCase().
// Example: the Base44 `User` entity is backed by the `user_profile` table.
//
// Several distinct Base44 entity names intentionally resolve to ONE real table
// (e.g. ResidentBillingProfile + BillingProfile both -> billing_profile): the
// UI uses different entity names for the same underlying data.
const ENTITY_ALIASES = {
  User: "user_profile",
  // Billing profiles: BillingProfile already snake_cases to billing_profile;
  // ResidentBillingProfile call sites (InvoiceAutomation, RatesAndFees,
  // BillingHierarchyAudit) read the same records via .list().
  ResidentBillingProfile: "billing_profile",
  // Contractors are workers paid via disbursement and live in the staff table.
  // NOTE: contractor call sites filter on active/pto_eligible/user_id, a
  // different field vocabulary than Staff (status) — see PR caveats.
  Contractor: "staff",
  // Payroll == disbursement in the live schema.
  PayrollBatch: "disbursement_batch",
  PayrollEntry: "disbursement_entry",
  // Chart-of-accounts / expense coding categories share one table.
  ChartOfAccounts: "expense_category",
  // Resident notes feature. snakeCase already yields these table names; the
  // explicit aliases document the mapping and guard against future drift.
  ResidentNote: "resident_note",
  NoteFollowUp: "note_follow_up",
  CareNote: "care_note",
  // User-management role tables. snakeCase already yields these names; the
  // explicit aliases document the mapping and guard against future drift.
  FunctionalAssignment: "functional_assignment",
  UserFacilityAccess: "user_facility_access",
  // Impersonation ("View As") audit log.
  ImpersonationLog: "impersonation_log",
  // Documents feature. snakeCase already yields these; explicit for clarity.
  ResidentDocument: "resident_document",
  CareHomeFile: "care_home_file",
  CommunicationAttachment: "communication_attachment",
  // SSN access audit log (PHI).
  SSNAccessLog: "ssn_access_log",
  // Compliance / licensing. snakeCase() would mishandle these: the digit->upper
  // boundary in "LIC602Record" is NOT a lower->upper boundary, so it collapses
  // to "lic602record" (no underscore). Pin every name explicitly so resolution
  // never depends on the snake-case guess.
  LIC602Record: "lic602_record",
  LIC603Record: "lic603_record",
  LIC625Record: "lic625_record",
  TbTestRecord: "tb_test_record",
  LIC602Alert: "lic602_alert",
  LIC603Alert: "lic603_alert",
  LIC625Alert: "lic625_alert",
  Task: "task",
  // Task lifecycle audit (created/submitted/approved/sent_back/reminded/
  // escalated/cancelled) and the basis for cycle-time metrics.
  TaskEvent: "task_event",
  // Assignee<->reviewer comment thread (progress updates + review discussion).
  TaskComment: "task_comment",
  // Read-only per-task cycle-time view (days to submit/close, days late, etc.).
  VTaskMetrics: "v_task_metrics",
  // An assignee's "please move this" on a task; Operations reassigns or
  // declines. snakeCase() would yield task_reassignment_request correctly;
  // pinned for parity with the other task_* tables above.
  TaskReassignmentRequest: "task_reassignment_request",
  // Read-only view: the MasterCare billing profiles the monthly Anthem
  // verification covers (has_anthem = true) and the ones missing an Anthem
  // policy (System Health data-quality list). snakeCase('VInsurance…') would
  // collapse the leading "VI" run to "vinsurance_…", so pin it — same reason
  // as VTaskMetrics above.
  VInsuranceVerificationTargets: "v_insurance_verification_targets",
  // Temporary task-queue coverage (a designated backup works someone's queue
  // while they are out). snakeCase('UserCoverage') yields user_coverage
  // correctly; pinned for parity with the other user_* tables above.
  UserCoverage: "user_coverage",
  // Read-only year-end payout rollup (cash allocations UNION the disbursement
  // ledger). snakeCase('VPayoutSummary') collapses the leading VP acronym run to
  // "vpayout_summary", so pin it — same reason as VTaskMetrics above.
  VPayoutSummary: "v_payout_summary",
  // Read-only view: bank (ACH) payments still clearing at Stripe, per invoice.
  // DISPLAY ONLY — it never reduces a balance and never becomes a payment; see
  // the migration's notes and src/lib/pendingPayments.js. snakeCase() collapses
  // the leading V run to "vinvoice_pending_payment", so pin it.
  VInvoicePendingPayment: "v_invoice_pending_payment",
  IncidentReport: "incident_report",
  // LLC change/audit history. snakeCase('LLCAuditLog') collapses the LLCA
  // acronym run to "llcaudit_log" (only the t->L boundary splits), so pin it.
  LLCAuditLog: "llc_audit_log",
  // Supplemental assessment. snakeCase('RCFEAssessment') has NO lower->upper
  // boundary (the RCFEA run is all-uppercase before lowercase "ssessment"), so
  // it collapses to "rcfeassessment" (no underscore) — pin it. The other four
  // supplemental assessments snake_case correctly and need no alias.
  RCFEAssessment: "rcfe_assessment",
  // Placement pre-assessment condition tables. snakeCase('Title22Condition')
  // splits at the digit boundary incorrectly, so pin it (same reason as
  // LIC602Record above). LeadCondition snake_cases correctly; pin it too for
  // parity and to guard against future drift.
  Title22Condition: "title22_condition",
  LeadCondition: "lead_condition",
  // Placement lead documents. snakeCase('LeadDocument') yields lead_document
  // correctly; pin it for parity with LeadCondition and to guard against drift.
  LeadDocument: "lead_document",
  // Placement pipeline activity log (working updates, stage changes, holds,
  // closed-lost). snakeCase('LeadEvent') yields lead_event correctly; pin it
  // for parity with the other lead-* tables and to guard against drift.
  LeadEvent: "lead_event",
  // Bed-lease facility (partner facilities we lease beds from). snakeCase
  // already yields bed_lease_facility correctly; pin it explicitly to be safe
  // and self-documenting. The bed_lease_facility table is registered in
  // KNOWN_TABLES.
  BedLeaseFacility: "bed_lease_facility",
  // Bed-lease payout tables (rates we owe a leased home + the payments made).
  // snakeCase already yields these names; pin them explicitly for clarity, like
  // BedLeaseFacility above. Both tables are registered in KNOWN_TABLES.
  BedLeasePayoutRate: "bed_lease_payout_rate",
  BedLeasePayoutPayment: "bed_lease_payout_payment",
  BedLeasePayoutObligation: "bed_lease_payout_obligation",
  // Read-only view: per-month amount owed to a leased home (derived from rates).
  BedLeaseMonthlyOwed: "bed_lease_monthly_owed",
  // Corporate-card holders + their notification contacts. snakeCase('CardHolder')
  // yields card_holder correctly (pinned here for parity/self-documentation),
  // but snakeCase('CardHolderContact') would yield card_holder_contact — the real
  // table is cardholder_contact (no underscore between card+holder), so pin it.
  CardHolder: "card_holder",
  CardHolderContact: "cardholder_contact",
};

// Resolve a Base44 entity name to its Supabase table: alias first, else snake.
function tableFor(name) {
  return ENTITY_ALIASES[name] || snakeCase(name);
}

// Tables that actually exist in Supabase today. Keep table names (snake_case).
const KNOWN_TABLES = new Set([
  // Recurring task templates (Setup > Recurring Tasks screen). Row security: can_manage_recurring_tasks() only.
  "recurring_task_template",
  "accounting_customer",
  "accounting_invoice",
  "accounting_payment",
  "app_config",
  "user_profile",
  "assignment",
  "bed",
  "backfill_plan",
  "billing_contact",
  "billing_entity",
  "billing_profile",
  // Read-only limited-data view over billing_profile: the eight
  // non-sensitive fields Dashboard / SystemHealth need for their alerts.
  // See src/lib/billingProfileOperational.js and migration 20261123034500.
  "billing_profile_operational",
  "facility",
  "invoice_line_item",
  "invoice_sequence",
  "llc",
  "payer_alias",
  "resident",
  "resident_hold_event",
  // Coverage-lapse events (MasterCare coverage drop → re-establish). Entity name
  // CoverageLapseEvent snake_cases cleanly to this, so no ENTITY_ALIAS is needed
  // (same as resident_hold_event above).
  "coverage_lapse_event",
  "room",
  "lead",
  "bank_account",
  "bank_transaction",
  "bank_payment_match",
  "transaction_allocation",
  // Bank statement balances the reconciliation view ties out against (per bank
  // account per period; source 'manual' | 'plaid'). BankStatementBalance
  // snake_cases cleanly to bank_statement_balance, so no ENTITY_ALIASES pin is
  // needed. Registering it flips isMigrated true so /transaction-reconciliation
  // can read balances and the balance-entry form's create()/update() work.
  "bank_statement_balance",
  // Bank statement PDFs, one row per upload, permanently retained (never
  // hard-deleted — deleted_at/deleted_by/delete_reason mark a soft delete).
  // BankStatementDocument snake_cases cleanly to bank_statement_document, so
  // no ENTITY_ALIASES pin is needed. Registered so simple list reads can go
  // through base44.entities like everywhere else; the upload/signed-url/
  // soft-delete flow itself lives in src/lib/bankStatementDocumentsData.js,
  // mirroring facilityDocumentsData.js's private-bucket pattern.
  "bank_statement_document",
  "expense_category",
  "vendor",
  "vendor_rule",
  "collection_case",
  "collection_effort",
  // Per-track collections cadence (one row per collections_track: private_pay,
  // program_fast, program_slow, mastercare, excluded). CollectionsCadence
  // snake_cases cleanly to collections_cadence, so no ENTITY_ALIASES pin is
  // needed. READ-ONLY from the app — the worklist reads the ladders; edits go
  // through the settings screen, and RLS restricts SELECT to finance roles, so
  // a non-finance reader gets [] rather than an error (the worklist detects the
  // empty set and says the cadence is unconfigured instead of inventing one).
  // int[] columns (pre_due_days / post_due_days) round-trip as JS arrays.
  "collections_cadence",
  // Append-only audit trail for the table above, written by the
  // log_collections_cadence_change() trigger on UPDATE. WHOLE-ROW snapshots:
  // before_value / after_value are `to_jsonb(row) - 'updated_at'`, NOT a
  // per-field delta — the Collections Cadence settings screen diffs them with
  // diffCadenceSnapshot() to render "what changed / old / new". Read-only from
  // the app (there is no INSERT policy); same finance-role RLS as the parent, so
  // a non-finance reader gets [] rather than an error.
  // CollectionsCadenceHistory snake_cases cleanly, so no ENTITY_ALIASES pin.
  "collections_cadence_history",
  // The follow-up cadence policy: (outcome, contact_method, payer_kind) ->
  // days_until_next, plus the flags that close a case or escalate it. Applied
  // SERVER-SIDE by the apply_collection_effort_followup() trigger the moment a
  // collection_effort lands, so nothing here decides a follow-up date — the app
  // reads these rows only to say WHICH rule produced the date it fetched back
  // ("3 days — left a message"). READ-ONLY from the app: RLS grants SELECT to
  // finance roles and INSERT/UPDATE only to executive_director / app_manager, so
  // a non-finance reader gets [] and the date is shown without a rule name
  // rather than erroring. CollectionsFollowupRule snake_cases cleanly, so no
  // ENTITY_ALIASES pin is needed.
  "collections_followup_rule",
  "staff",
  "staff_role_assignment",
  "timecard",
  // Timesheets review screen (/timesheets). schedule_assignment = expected
  // shifts (READ-ONLY here — never write shift_start/shift_end), timesheet_link
  // = the per-shift emailed sign links, pay_period = the review windows. All
  // snake_case cleanly from ScheduleAssignment / TimesheetLink / PayPeriod, so
  // no ENTITY_ALIASES pin is needed.
  "schedule_assignment",
  "timesheet_link",
  "pay_period",
  // End-of-period recap ledger (/timesheets "Send recaps"). One row per
  // staff_id + llc_id + pay period, written by the send-period-recaps edge
  // function (queue) and its delivery cron. Read-only in the app — the screen
  // reads status / sent_at to show per-caregiver recap progress. TimesheetRecap
  // snake_cases cleanly to timesheet_recap, so no ENTITY_ALIASES pin is needed.
  "timesheet_recap",
  "disbursement_batch",
  "disbursement_entry",
  // Per-caregiver payroll adjustments (bonuses / deductions) that
  // generate_disbursement_batch folds into disbursement_entry.net_disbursement.
  // StaffPayrollAdjustment snake_cases cleanly to staff_payroll_adjustment, so no
  // ENTITY_ALIASES pin is needed. NOTE: taxable_1099 is DERIVED in the database
  // (BEFORE trigger + CHECK) — never send it from the app.
  "staff_payroll_adjustment",
  "resident_note",
  "note_follow_up",
  "care_note",
  "functional_assignment",
  "user_facility_access",
  "impersonation_log",
  "resident_document",
  "care_home_file",
  "communication_attachment",
  "communication_thread",
  "communication_message",
  "communication_contact",
  "communication_draft",
  "communication_thread_read_state",
  "communication_folder",
  "communication_thread_folder",
  // Per-LLC outbound "timesheet" sender identities used by the Communications
  // LLCs section. LlcSender snake_cases cleanly to llc_sender, so no
  // ENTITY_ALIASES pin is needed. Registering it flips isMigrated true so
  // base44.entities.LlcSender.filter() returns rows instead of []. Read-only
  // in the app today (the rows are seeded/managed elsewhere).
  "llc_sender",
  "ssn_access_log",
  "health_flag",
  "resident_health_flag",
  // Billing-flag feature (BillingFlagsSection + Settings > Billing Flags).
  // BillingFlagGroup / BillingFlag / ResidentBillingFlag all snake_case
  // cleanly to these names, so no ENTITY_ALIASES pin is needed.
  // NOTE billing_flag_group's primary key is `key`, not `id` — it is read-only
  // in the app (.list() only); never call .get()/.update()/.delete() on it.
  "billing_flag_group",
  "billing_flag",
  "resident_billing_flag",
  // Income-establishment feature (resident Income tab + Settings > Income
  // Pathways). IncomePathway / IncomePathwayStep / ResidentIncomePathway /
  // ResidentIncomeStep snake_case cleanly to these names. The lifecycle writes
  // go through the Postgres functions start_income_pathway() and
  // complete_income_step() (supabase.rpc), NOT through this adapter.
  "income_pathway",
  "income_pathway_step",
  "resident_income_pathway",
  "resident_income_step",
  "resident_alert",
  "insurance_alert",
  "insurance_policy",
  "security_alert",
  // Security records behind /security-incidents, /access-reviews and /hipaa (migration
  // 20261216004000_security_records_and_logging.sql). Row security limits all four to the security seats
  // (can_read_security_logs()); there is no delete. snakeCase() yields these names.
  "security_incident",
  "access_review",
  "business_associate_agreement",
  "risk_assessment",
  "lic602_record",
  "lic603_record",
  "lic625_record",
  "tb_test_record",
  "lic602_alert",
  "lic603_alert",
  "lic625_alert",
  "task",
  "task_event",
  "task_comment",
  "v_task_metrics",
  "task_reassignment_request",
  "v_insurance_verification_targets",
  "user_coverage",
  "incident_report",
  "care_home",
  "system_alert",
  "medication",
  "medication_log",
  // Shared pharmacy list for the MAR tab (migration 20261209044500).
  "pharmacy",
  "assessment_schedule",
  "placement_decision",
  "pre_assessment",
  "llc_audit_log",
  "in_person_assessment",
  "dementia_assessment",
  "mental_health_assessment",
  "heavy_care_assessment",
  "medical_assessment",
  "rcfe_assessment",
  "partner_facility",
  "bed_lease_facility",
  "bed_lease_payout_rate",
  "bed_lease_payout_payment",
  "bed_lease_payout_obligation",
  "bed_lease_monthly_owed",
  "wrap_packet",
  "billing_audit_log",
  "lead_condition",
  "title22_condition",
  "lead_document",
  "lead_event",
  // Resident-detail feature tables. All 8 entity names snake_case cleanly to
  // these, so no ENTITY_ALIASES pin is needed. Only insurance_workflow_activity
  // needs created_date exposure (see ENTITY_FIELD_MAP below).
  "assessment",
  "resident_contact",
  "resident_transportation",
  "resident_transportation_profile",
  // Transportation drivers + their editable rates (migration
  // 20261013171758). TransportDriver snake_cases cleanly to transport_driver.
  // Read by every signed-in user; writes are finance/admin only (RLS).
  "transport_driver",
  "move_history",
  "resident_status_history",
  "insurance_workflow",
  "insurance_workflow_activity",
  // Collections: promises to pay + billing-run exceptions. Both entity names
  // snake_case cleanly (PromiseToPay -> promise_to_pay, BillingException ->
  // billing_exception), so no ENTITY_ALIASES pin is needed. Both are only
  // sorted by -created_date (covered by the global FIELD_ALIASES) and never read
  // created_date as a rendered property, so no exposeCreatedDate entry is needed.
  "promise_to_pay",
  // Payment arrangements (pay-down / split / agreed date). CollectionPaymentPlan
  // snake_cases to this name. Missing from this list until 2026-12-16, so the
  // Collections Review report's listAll() got [] and never showed an
  // arrangement.
  "collection_payment_plan",
  "billing_exception",
  // PNI / resident trust ledger — per-resident personal-needs transactions
  // (deposits in, purchases out). PniTransaction snake_cases to this name.
  "pni_transaction",
  // Generated PNI reimbursement statements. PniStatement snake_cases to this.
  "pni_statement",
  // ActivityLog audit trail. snakeCase('ActivityLog') -> 'activity_log' (splits
  // at the y->L lower->upper boundary), so no ENTITY_ALIASES pin is needed.
  // Backs base44.entities.ActivityLog.create()/list() — the logActivity()
  // helper, the LeadDetail "Skip to Placed" flow, and the SecurityDashboard feed.
  "activity_log",
  // Check register (Phase 1a). snakeCase('CheckRegister') -> 'check_register'
  // (splits at the k->R lower->upper boundary), so no ENTITY_ALIASES pin is
  // needed. Registering it flips isMigrated true so the CheckRegister page's
  // list() returns rows instead of short-circuiting to [], and the Add Check /
  // Void buttons' create()/update() stop throwing "not yet migrated".
  "check_register",
  // Corporate-card holders + their notification contacts (Card Holders page).
  // Registering these flips isMigrated true so CardholdersManagement's list()
  // returns rows instead of short-circuiting to [], and the Add Card / Add
  // Contact create()/update()/delete() calls stop throwing "not yet migrated".
  // card_holder.facility_ids is a jsonb array and round-trips as a JS array
  // through the adapter (no mapWrite needed).
  "card_holder",
  "cardholder_contact",
  // Receipt requests generated when a card charge is imported (card-charge ->
  // receipt-request loop). ReceiptPending snake_cases cleanly to receipt_pending,
  // so no ENTITY_ALIASES entry is needed. Registering it flips isMigrated true so
  // ReceiptSubmission (by token), the ReceiptsPendingWidget, and the new import
  // matcher can read/create rows instead of short-circuiting to [] / throwing.
  "receipt_pending",
  // Intercompany Transfer (ICT) — records a cross-LLC payment applied to an
  // existing invoice. IntercompanyTransfer snake_cases cleanly to this name, so
  // no ENTITY_ALIASES pin is needed. Registering it flips isMigrated true so the
  // /intercompany-transfers worklist's list()/filter() return rows and the
  // create()/update() calls (create, confirm, cancel) stop throwing "not yet
  // migrated".
  "intercompany_transfer",
  // Structured reason categories for intercompany transfers. IntercompanyReason
  // snake_cases cleanly to this name, so no ENTITY_ALIASES pin is needed
  // (mirrors intercompany_transfer above). Registering it flips isMigrated true
  // so the transfer dialog's list()/create() (the category picker + "Add reason"
  // flow) and the report's label lookup read/write rows instead of
  // short-circuiting to [] / throwing "not yet migrated".
  "intercompany_reason",
  // Team Hub — internal knowledge base (Phase 1). All three entity names
  // snake_case cleanly (KbCategory -> kb_category, KbArticle -> kb_article,
  // KbAcknowledgment -> kb_acknowledgment), so no ENTITY_ALIASES pin is needed.
  // Registering them flips isMigrated true so the /team-hub pages' list()/filter()
  // return rows and the article create()/update() + acknowledgment create() calls
  // stop throwing "not yet migrated". kb_article.target_roles is a text[] and
  // round-trips as a JS array through the adapter (no mapWrite needed).
  "kb_category",
  "kb_article",
  "kb_acknowledgment",
  // Links (/links) — the role-gated directory of outside documents (Google
  // Sheets and the like) that used to be passed around by URL. ExternalLink
  // snake_cases cleanly to external_link, so no ENTITY_ALIASES pin is needed.
  // allowed_roles is a text[] and round-trips as a JS array through the adapter
  // (no mapWrite needed), exactly like kb_article.target_roles above. The real
  // gate is RLS on the table — a seat whose functional role is not in a row's
  // allowed_roles simply does not get that row back, so the page never has to
  // filter for visibility itself.
  "external_link",
  // Office Files (/office-files): office-wide documents (migration 20261222144500). OfficeFile -> office_file.
  "office_file",
  // Dropbox import landing page (/dropbox-import): migration 20261224171500. DropboxImportFile -> dropbox_import_file.
  "dropbox_import_file",
  // Time-boxed finance access grants (Finance access section on
  // /user-management). FinanceAccessGrant snake_cases cleanly to
  // finance_access_grant, so no ENTITY_ALIASES pin is needed. The table is
  // admin-only at the database level, so a non-admin's read returns [] and a
  // non-admin's write is rejected there — the UI gate is a second layer, not
  // the only one. Registering it flips isMigrated true so the section's
  // list()/create()/update() work instead of short-circuiting to [] / throwing
  // "not yet migrated".
  "finance_access_grant",
  // Cash allocation: the standing recipient split (cash_allocation_rule) and the
  // per-payment rows it materialises (payment_allocation). Both entity names
  // snake_case cleanly (CashAllocationRule / PaymentAllocation), so no
  // ENTITY_ALIASES pin is needed. payment_allocation rows are normally WRITTEN BY
  // THE DATABASE (the accounting_payment trigger calls apply_cash_allocation);
  // the app only writes them when a user hand-edits a split, in which case every
  // row it writes carries source='manual', which is what stops the automatic
  // recompute for that payment.
  "cash_allocation_rule",
  "payment_allocation",
  // Read-only year-end payout rollup by recipient / type / class / year.
  "v_payout_summary",
  // Read-only view: in-flight ACH payments per invoice (display only).
  "v_invoice_pending_payment",
  // Telemetry: errors the hosted pay page showed payers (read-only in the CRM;
  // written only by pay-portal's client_error action). See SystemHealth.
  "pay_portal_client_error",
]);

// Base44 field names that differ from the Supabase column names. Applied to
// both sort fields and equality-query keys before hitting Supabase.
const FIELD_ALIASES = {
  created_date: "created_at",
  updated_date: "updated_at",
};

function aliasField(field) {
  return FIELD_ALIASES[field] || field;
}

// Translate a Base44-style filter object onto the PostgREST query builder.
// Each key is field-aliased (created_date -> created_at, ...). Each value is
// either a plain value (-> .eq), null (-> .is null), or an operator object:
//   {$in:[...]}      -> .in            {$nin:[...]} -> NOT in (...)
//   {$gt|$gte|$lt|$lte:v} -> .gt/.gte/.lt/.lte
//   {$ne:v}          -> .neq          {$exists:bool} -> NOT is null / is null
// A value of `undefined` means "no constraint" and is skipped (call sites use
// it to express an absent filter, e.g. llc_id when "all" is selected).
// Any unrecognized operator throws, so a typo fails loud instead of silently
// returning the wrong rows.
function applyFilters(builder, query) {
  let q = builder;
  for (const [rawKey, value] of Object.entries(query || {})) {
    if (value === undefined) continue;
    const col = aliasField(rawKey);

    if (value === null) {
      q = q.is(col, null);
      continue;
    }

    if (typeof value === "object" && !Array.isArray(value)) {
      for (const [op, operand] of Object.entries(value)) {
        switch (op) {
          case "$in":
            q = q.in(col, operand);
            break;
          case "$nin":
            q = q.not(col, "in", `(${operand.join(",")})`);
            break;
          case "$gt":
            q = q.gt(col, operand);
            break;
          case "$gte":
            q = q.gte(col, operand);
            break;
          case "$lt":
            q = q.lt(col, operand);
            break;
          case "$lte":
            q = q.lte(col, operand);
            break;
          case "$ne":
            q = q.neq(col, operand);
            break;
          case "$exists":
            q = operand ? q.not(col, "is", null) : q.is(col, null);
            break;
          default:
            throw new Error(
              `[Supabase adapter] Unsupported filter operator '${op}' on field '${rawKey}'`,
            );
        }
      }
      continue;
    }

    // Plain scalar -> equality.
    q = q.eq(col, value);
  }
  return q;
}

// ---------------------------------------------------------------------------
// Per-entity field mapping (distinct from the global FIELD_ALIASES above).
// Some Supabase tables use column names that differ from the Base44 entity
// shape the React app expects. Each entry may define:
//   - mapWrite(payload) : transform an OUTBOUND record before insert/update —
//                         rename columns and DROP keys that aren't real columns
//                         so the write doesn't error.
//   - mapRead(row)      : transform an INBOUND row into the Base44 shape.
// Entities with no entry pass through untouched. Keyed by TABLE name
// (post-ENTITY_ALIASES) so both this entity adapter and the auth shim in
// base44Client.js share one mapping.
// ---------------------------------------------------------------------------
// Read-only mapping shared by the notes tables: their timestamp column is
// `created_at`, but the notes UI reads a `created_date` property on each note
// and follow-up object. Expose it on read; writes are untouched (write payloads
// never include created_date — created_at is set by the DB default).
const exposeCreatedDate = {
  mapRead(row) {
    if (!row) return row;
    return { ...row, created_date: row.created_at ?? null };
  },
};

const ENTITY_FIELD_MAP = {
  resident_note: exposeCreatedDate,
  note_follow_up: exposeCreatedDate,
  care_note: exposeCreatedDate,
  // Admin user-management pages sort/read by created_date; columns are created_at.
  functional_assignment: exposeCreatedDate,
  user_facility_access: exposeCreatedDate,
  // Impersonation audit. The audit pages sort by started_at (a real column,
  // passed through via the row spread); also expose created_date for parity.
  impersonation_log: exposeCreatedDate,
  // Documents feature: the UI sorts/reads by created_date; columns are created_at.
  resident_document: exposeCreatedDate,
  care_home_file: exposeCreatedDate,
  communication_attachment: exposeCreatedDate,
  // Communications feature: the inbox/thread/contact/draft UIs sort and read
  // by created_date; columns are created_at. Mirrors communication_attachment.
  communication_thread: exposeCreatedDate,
  communication_message: exposeCreatedDate,
  communication_contact: exposeCreatedDate,
  communication_draft: exposeCreatedDate,
  communication_thread_read_state: exposeCreatedDate,
  communication_folder: exposeCreatedDate,
  communication_thread_folder: exposeCreatedDate,
  // SSN access audit: SecurityDashboard sorts by created_date.
  ssn_access_log: exposeCreatedDate,
  // Health-flag feature: HealthFlagsSection / ResidentAlertsTab / Occupancy
  // sort/read by created_date; columns are created_at.
  health_flag: exposeCreatedDate,
  resident_health_flag: exposeCreatedDate,
  resident_alert: exposeCreatedDate,
  // Alert-engine tables: InsuranceAlertsBanner / SecurityAlerts sort/read by
  // created_date; columns are created_at. Mirrors resident_alert. (budget_alert
  // was retired with the dead FacilityBudget surface — see the reserve engine.)
  insurance_alert: exposeCreatedDate,
  // Insurance policies: InsuranceTab sorts/reads by created_date; column is
  // created_at. Table columns otherwise match entity field names, so no
  // FIELD_ALIASES / mapWrite needed.
  insurance_policy: exposeCreatedDate,
  security_alert: exposeCreatedDate,
  security_incident: exposeCreatedDate,
  access_review: exposeCreatedDate,
  business_associate_agreement: exposeCreatedDate,
  risk_assessment: exposeCreatedDate,
  // Compliance LIC records: LIC602/603/625Section pick the latest record by
  // sorting on a `created_date` PROPERTY of each row; the column is created_at,
  // so expose it on read. (The global FIELD_ALIASES only rewrites inbound
  // query/sort keys, not outbound row properties.)
  lic602_record: exposeCreatedDate,
  lic603_record: exposeCreatedDate,
  lic625_record: exposeCreatedDate,
  tb_test_record: exposeCreatedDate,
  // Care-home detail screen: CareHomeDetail sorts/reads by created_date; the
  // column is created_at. Mirrors care_home_file / functional_assignment.
  care_home: exposeCreatedDate,
  // System alerts: AlertCenter / dashboards / banners sort and read by
  // created_date (and triggered_at); the column is created_at. Expose it on read.
  system_alert: exposeCreatedDate,
  // MAR (medication administration): the med list and admin log sort
  // newest-first by created_date; the column is created_at. Expose it on read.
  medication: exposeCreatedDate,
  medication_log: exposeCreatedDate,
  // Insurance workflow activity timeline: fetched filter({workflow_id},
  // "-created_date", 200) and the UI reads activity.created_date / created_by;
  // the column is created_at. Expose created_date on read.
  insurance_workflow_activity: exposeCreatedDate,
  // PNI ledger: the PNI tab sorts/reads by created_date; the column is
  // created_at. Expose created_date on read.
  pni_transaction: exposeCreatedDate,
  // PNI reimbursement statements: read/sorted by created_date; expose it.
  pni_statement: exposeCreatedDate,
  // ActivityLog audit rows. The shared logActivity() helper writes only real
  // columns, but the LeadDetail "Skip to Placed" call site writes performed_by /
  // performed_at, which are NOT columns on public.activity_log — PostgREST would
  // reject the whole insert ("Could not find the 'performed_by' column ... in the
  // schema cache"). Fold the actor into user_email (when not already set) and drop
  // performed_at so the created_at table default supplies the timestamp.
  activity_log: {
    mapRead: exposeCreatedDate.mapRead,
    mapWrite(data) {
      const out = { ...(data || {}) };
      if ("performed_by" in out) {
        if (out.user_email == null || out.user_email === "") out.user_email = out.performed_by;
        delete out.performed_by;
      }
      delete out.performed_at;
      return out;
    },
  },
  user_profile: {
    mapWrite(data) {
      const out = { ...(data || {}) };
      // Base44 calls it profile_picture_url; the column is profile_photo_url.
      if ("profile_picture_url" in out) {
        out.profile_photo_url = out.profile_picture_url;
        delete out.profile_picture_url;
      }
      // These arrive from the profile UI / Base44-User shape but are NOT
      // user_profile columns — drop them so the write doesn't error.
      delete out.full_name;
      delete out.profile_completed;
      delete out.is_admin;
      return out;
    },
    mapRead(row) {
      if (!row) return row;
      // The owner's login never shows a person's name: every screen that resolves a name from this table
      // (histories, "created by", pickers that still list it) reads the neutral label instead.
      if (isOwnerAccount(row)) {
        return {
          ...row,
          first_name: OWNER_DISPLAY_LABEL,
          last_name: "",
          display_name: OWNER_DISPLAY_LABEL,
          profile_picture_url: row.profile_photo_url ?? null,
          full_name: OWNER_DISPLAY_LABEL,
        };
      }
      const first = (row.first_name || "").trim();
      const last = (row.last_name || "").trim();
      const fullName = `${first} ${last}`.trim() || row.email || "";
      return {
        ...row,
        // Expose the Base44-shaped fields the app reads.
        profile_picture_url: row.profile_photo_url ?? null,
        full_name: fullName,
      };
    },
  },
};

// Apply a table's outbound write mapping (identity if none defined).
//
// First strip the read-only timestamp aliases the adapter injects on READ
// (created_date <- created_at, updated_date <- updated_at). By convention these
// are NEVER real Supabase columns, so any write payload that echoes a
// previously-read row back — e.g. the SecurityAlerts edit modal sending the
// whole record on update — must not carry them, or Supabase rejects the write
// with "Could not find the 'created_date' column ... in the schema cache".
// created_at / updated_at stay server-managed; we never derive them from these.
// Applies to every table (create / update / bulkCreate all route through here),
// then the per-entity mapWrite (if any) runs on the sanitized payload.
export function mapEntityWrite(table, data) {
  let out = data;
  if (out && typeof out === "object" && !Array.isArray(out)
      && ("created_date" in out || "updated_date" in out)) {
    out = { ...out };
    delete out.created_date;
    delete out.updated_date;
  }
  const m = ENTITY_FIELD_MAP[table];
  return m && m.mapWrite ? m.mapWrite(out) : out;
}

// Apply a table's inbound read mapping to a single row (identity if none).
// After the per-entity mapRead, strip pay-rate / payout columns for viewers who
// lack the pay-rate permission (payRateVisibility.js) — this is the FETCH-level
// enforcement so pay_rate never reaches an unauthorized client's network tab.
export function mapEntityRead(table, row) {
  const m = ENTITY_FIELD_MAP[table];
  const mapped = m && m.mapRead ? m.mapRead(row) : row;
  return stripPayFields(table, OWNER_NAME_SCRUB_TABLES.has(table) ? scrubOwnerNameDeep(mapped) : mapped);
}

// Apply a table's inbound read mapping across an array of rows, then strip
// pay-rate / payout columns for unauthorized viewers (see mapEntityRead).
function mapReadList(table, rows) {
  const m = ENTITY_FIELD_MAP[table];
  let mapped = m && m.mapRead ? (rows || []).map((r) => m.mapRead(r)) : (rows || []);
  if (OWNER_NAME_SCRUB_TABLES.has(table)) mapped = mapped.map(scrubOwnerNameDeep);
  return stripPayList(table, mapped);
}

// sort is a string; a leading "-" means descending (Base44 convention).
function applySort(builder, sort) {
  if (!sort || typeof sort !== "string") return builder;
  const descending = sort.startsWith("-");
  const field = aliasField(descending ? sort.slice(1) : sort);
  return builder.order(field, { ascending: !descending });
}

// Apply row-count / pagination bounds.
//   - limit + offset both numbers -> .range(offset, offset+limit-1). PostgREST's
//     range IS the row window, so we must NOT also chain .limit() (combining the
//     two double-bounds the query); range alone caps the page size.
//   - limit only (offset undefined) -> legacy .limit(limit), unchanged.
//   - neither -> unchanged.
function applyLimit(builder, limit, offset) {
  if (typeof limit === "number" && typeof offset === "number") {
    return builder.range(offset, offset + limit - 1);
  }
  if (typeof limit === "number") return builder.limit(limit);
  return builder;
}

// "BillingProfile" -> "billing profile"; "ResidentHoldEvent" -> "resident hold
// event". A name that is all capitals is an acronym and is left alone, so "LLC"
// does not become "l l c". Used only to word an error a care-home user reads.
export function humanEntityLabel(name) {
  if (!name || typeof name !== "string") return "record";
  if (/^[A-Z0-9]+$/.test(name)) return name;
  return name.replace(/([a-z0-9])([A-Z])/g, "$1 $2").toLowerCase();
}

// A delete that Postgres ACCEPTED as a statement but that removed NO row, with
// the row still readable afterwards.
//
// Row-level security cancels a delete SILENTLY: the row simply stops matching,
// and "zero rows matched" is not an error in SQL, so PostgREST reports no error
// at all. A BEFORE DELETE trigger that returns NULL does the same. Before this
// class existed, delete() returned { success: true } in both cases, the UI
// toasted "Deleted", and the row reappeared on the next refetch.
//
// `confirmed` says how sure we are:
//   true  - the row was re-read afterwards and is still there, so it was
//           definitely not deleted.
//   false - the confirming read itself failed, so neither outcome is proven.
export class DeleteBlockedError extends Error {
  constructor({ entity, table, id, confirmed = true } = {}) {
    const label = humanEntityLabel(entity);
    super(
      confirmed
        ? `This ${label} was not deleted. The database refused it \u2014 you may not have ` +
          `permission to remove this record, or a rule is protecting it. Nothing was changed.`
        : `This ${label} may not have been deleted, and the check that would confirm it ` +
          `also failed. Refresh the page and look before trying again.`,
    );
    this.name = "DeleteBlockedError";
    this.code = "DELETE_BLOCKED";
    this.entity = entity;
    this.table = table;
    this.recordId = id;
    this.confirmed = confirmed;
  }
}

function makeEntity(supabase, name) {
  const table = tableFor(name);
  const isMigrated = KNOWN_TABLES.has(table);

  const refuseWrite = () => {
    throw new Error(`[Supabase adapter] Entity '${name}' not yet migrated`);
  };

  return {
    // -> Array
    // `offset` (optional, 3rd arg) drives range-based pagination: callers loop
    // list(sort, pageSize, skip) with skip += pageSize. Backward-compatible —
    // a 2-arg list(sort, limit) call leaves offset undefined and behaves as
    // before. When paginating without an explicit sort, impose a stable
    // id-ascending order so successive .range() pages don't shift, duplicate, or
    // skip rows (every table in KNOWN_TABLES has an id column). An explicit sort
    // is respected as-is.
    async list(sort, limit, offset) {
      if (!isMigrated) return [];
      let query = supabase.from(readTableFor(table)).select("*");
      query = applySort(query, sort);
      if (!sort && typeof offset === "number") {
        query = query.order("id", { ascending: true });
      }
      query = applyLimit(query, limit, offset);
      const { data, error } = await query;
      if (error) throw error;
      return mapReadList(table, data);
    },

    // query is a Base44 filter object (plain values + operators). -> Array
    //
    // `offset` (optional, 4th arg) drives range-based pagination, mirroring
    // list(): callers loop filter(q, sort, pageSize, skip), advancing skip until
    // a page comes back empty. This is the ONLY way to read more than the
    // PostgREST row cap — Supabase caps every request at 1000 rows, so an
    // unpaginated filter() over a table with more matches is silently truncated
    // with no error and no signal. Backward-compatible: a 1-to-3-arg call leaves
    // offset undefined and behaves exactly as before.
    //
    // When paginating, always append an id-ascending tiebreaker. `sort` alone is
    // rarely unique (e.g. "-transaction_date" — hundreds of rows share one
    // date), and Postgres orders ties arbitrarily per request, so successive
    // .range() pages could otherwise duplicate or skip rows.
    async filter(query, sort, limit, offset) {
      if (!isMigrated) return [];
      let q = supabase.from(readTableFor(table)).select("*");
      q = applyFilters(q, query);
      q = applySort(q, sort);
      if (typeof offset === "number") {
        q = q.order("id", { ascending: true });
      }
      q = applyLimit(q, limit, offset);
      const { data, error } = await q;
      if (error) throw error;
      return mapReadList(table, data);
    },

    // Same as filter(), but reads ONLY the named columns (a PostgREST select
    // list such as "id,amount,status"). For summary tiles that need a sum or a
    // count across thousands of rows: reading 2-3 columns instead of `*` cuts
    // the payload ~20x. Read-only; the rows are returned as-is (no read
    // mapping), so callers must ask only for plain stored columns.
    // Paginate it with paginate(entity, "filterColumns", [columns, query, sort]).
    async filterColumns(columns, query, sort, limit, offset) {
      if (!isMigrated) return [];
      let q = supabase.from(readTableFor(table)).select(columns || "id");
      q = applyFilters(q, query);
      q = applySort(q, sort);
      if (typeof offset === "number") {
        q = q.order("id", { ascending: true });
      }
      q = applyLimit(q, limit, offset);
      const { data, error } = await q;
      if (error) throw error;
      return data || [];
    },

    // Exact number of rows matching a filter, WITHOUT transferring them
    // (head: true sends no body). Lets a caller that paginates a large set state
    // "N of N loaded" honestly, and detect it if the fetch is ever truncated
    // again. -> Number
    async count(query) {
      if (!isMigrated) return 0;
      let q = supabase.from(readTableFor(table)).select("id", { count: "exact", head: true });
      q = applyFilters(q, query);
      const { count: total, error } = await q;
      if (error) throw error;
      return total || 0;
    },

    // -> single record object or null
    async get(id) {
      if (!isMigrated) return null;
      const { data, error } = await supabase
        .from(readTableFor(table))
        .select("*")
        .eq("id", id)
        .maybeSingle();
      if (error) throw error;
      return data ? mapEntityRead(table, data) : null;
    },

    // -> created record object
    async create(data) {
      if (!isMigrated) refuseWrite();
      const { data: created, error } = await supabase
        .from(writeTableFor(table))
        .insert(sanitizeWritePayload(table, mapEntityWrite(table, data)))
        .select()
        .single();
      if (error) throw error;
      return mapEntityRead(table, created);
    },

    // -> updated record object
    async update(id, data) {
      if (!isMigrated) refuseWrite();
      const { data: updated, error } = await supabase
        .from(writeTableFor(table))
        .update(sanitizeWritePayload(table, mapEntityWrite(table, data)))
        .eq("id", id)
        .select()
        .single();
      if (error) throw error;
      return mapEntityRead(table, updated);
    },

    // -> { success: true }                     this call removed the row
    //    { success: true, alreadyGone: true }   there was no row left to remove
    // Throws DeleteBlockedError when the statement removed nothing AND the row
    // is still readable, i.e. the database refused the delete.
    //
    // WHY THERE IS A SECOND QUERY HERE. A delete blocked by row-level security
    // and a delete of an already-deleted row look IDENTICAL at the wire: zero
    // rows, no error. They need opposite handling - one is a failure the user
    // must see, the other is normal for a retry, a cascade or a second tab - so
    // when nothing comes back we ask the one question that separates them: is
    // the row still there? Still there -> refused, throw. Gone -> the row is no
    // longer in the way, which is all any caller of delete() ever wanted.
    //
    // That split is what keeps the error-tolerant callers working unchanged:
    // src/lib/residentCleanup.js documents its steps as safe to re-run, and the
    // rollback paths in PostPaymentSplitDialog, DepositMatching and BedReset
    // delete rows that may already be gone. None of them sees a new error.
    //
    // LIMIT, stated plainly: if the signed-in user cannot SELECT the row either,
    // a refused delete looks "already gone" and is still reported as success.
    // That needs a table whose read policy hides a row the UI listed a moment
    // earlier. On the tables this bug was found on (billing_profile,
    // accounting_invoice, payer_alias - migration 20261123033000) reads are open
    // and only writes are gated, which is exactly the case this catches.
    async delete(id) {
      if (!isMigrated) refuseWrite();
      const { data: removed, error } = await supabase
        .from(writeTableFor(table))
        .delete()
        .eq("id", id)
        .select("id");
      if (error) throw error;
      if (Array.isArray(removed) && removed.length > 0) return { success: true };

      const { data: survivor, error: readError } = await supabase
        .from(readTableFor(table))
        .select("id")
        .eq("id", id)
        .maybeSingle();
      if (readError) throw new DeleteBlockedError({ entity: name, table, id, confirmed: false });
      if (survivor) throw new DeleteBlockedError({ entity: name, table, id, confirmed: true });
      return { success: true, alreadyGone: true };
    },

    // -> Array of created records
    async bulkCreate(rows) {
      if (!isMigrated) refuseWrite();
      const mapped = (rows || []).map((r) => sanitizeWritePayload(table, mapEntityWrite(table, r)));
      const { data: created, error } = await supabase
        .from(writeTableFor(table))
        .insert(mapped)
        .select();
      if (error) throw error;
      return mapReadList(table, created);
    },

    // Insert-or-update rows on a unique conflict target. `onConflict` is a
    // comma-separated column list matching a unique constraint (e.g.
    // "staff_id,facility_id,staff_role"). -> Array of upserted records.
    async upsert(rows, { onConflict } = {}) {
      if (!isMigrated) refuseWrite();
      const mapped = (rows || []).map((r) => sanitizeWritePayload(table, mapEntityWrite(table, r)));
      let q = supabase.from(writeTableFor(table)).upsert(mapped, onConflict ? { onConflict } : undefined);
      const { data: saved, error } = await q.select();
      if (error) throw error;
      return mapReadList(table, saved);
    },

    schema() {
      throw new Error("schema() not supported by Supabase adapter");
    },

    subscribe() {
      // Real-time isn't implemented in the Supabase adapter yet; return a no-op unsubscribe.
      const unsubscribe = () => {};
      unsubscribe.unsubscribe = () => {};
      return unsubscribe;
    },

    unsubscribe() {},
  };
}

// Returns a Proxy keyed by entity name: `entities.Resident`, `entities.LLC`,
// etc. Each distinct entity object is created once and cached.
export function makeSupabaseEntities(supabase) {
  const cache = new Map();
  return new Proxy(
    {},
    {
      get(_target, prop) {
        // Ignore symbol access (e.g. thenable probes) — adapter is not a promise.
        if (typeof prop !== "string") return undefined;
        if (!cache.has(prop)) {
          cache.set(prop, makeEntity(supabase, prop));
        }
        return cache.get(prop);
      },
    },
  );
}

export default makeSupabaseEntities;
