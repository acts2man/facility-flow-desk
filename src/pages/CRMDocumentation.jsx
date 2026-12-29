import React from "react";
import { Button } from "@/components/ui/button";
import { Download } from "lucide-react";

const DOC_CONTENT = `
CAREHOME CRM — FULL SYSTEM DOCUMENTATION
==========================================
Generated: ${new Date().toLocaleDateString("en-US", { year: "numeric", month: "long", day: "numeric" })}
==========================================


WHAT THIS SYSTEM IS
====================
This is a Senior Care / Residential Care Facility (RCFE) Operations & Finance CRM built for a multi-facility,
multi-LLC senior care organization operating in California. It manages every dimension of the business:
prospect intake, clinical assessment, resident placement, daily care operations, workforce management,
multi-entity billing, AR/collections, and executive reporting — all under one platform.

The business operates multiple LLC legal entities, each owning one or more residential care facilities (care homes).
Residents may move between facilities (transfers). Every invoice, payment, and transaction is scoped to an LLC.
The CRM enforces that chain at every layer.


SYSTEM ARCHITECTURE OVERVIEW
==============================

Technology Stack
-----------------
- Frontend: React + Tailwind CSS + shadcn/ui + Framer Motion + TanStack React Query + React Router
- Backend: Base44 platform — serverless Deno backend functions, entity database, integrations (LLM, email, file upload)
- External Services: Supabase (file storage — photos, documents, audio), Telnyx (IVR phone system),
  Resend (email; Pingram was used in the Base44 era and is retired), Trello (historical import)
- Data Model: 100+ entities organized across placement, billing, workforce, compliance, finance, and communications domains

Core Architectural Rules
-------------------------
1. Assignment is the source of truth for all placement. A resident's current bed, room, and facility
   are always derived from Assignment → Bed → Room → Facility. Never trust Bed.status alone.
2. Billing never controls occupancy. BillingProfile records never affect roster row counts or placement status.
3. LLC.llc_id is the canonical key for all finance tables. Every invoice, bank account, and transaction
   must reference a valid llc_id.
4. Denormalized fields require sync discipline. Resident.assigned_facility_id and Resident.llc_id are
   convenience copies — always synced via syncResidentFromAssignment after transfers.
5. Assessments drive pipeline workflow, not Lead.status alone.
6. Invoice status is immutable once written. Payments reduce invoice.balance; they never retroactively
   modify historical periods.

Source-of-Truth Map
--------------------
| Concept                  | Authoritative Table         |
|--------------------------|-----------------------------|
| Resident identity        | Resident                    |
| Current placement        | Assignment                  |
| Bed occupancy            | Assignment (derived)        |
| Facility occupancy       | Assignment (derived)        |
| Billing/payer rules      | BillingProfile + PayerAlias |
| Assessment history       | *Assessment tables          |
| Pipeline stage           | Lead.status                 |
| Placement readiness      | WrapPacket                  |
| Legal entity             | LLC                         |
| Financial transactions   | BankTransaction             |
| Revenue / AR             | AccountingInvoice           |
| Collection activity      | CollectionCase + CollectionEffort |


================================================================================
DEPARTMENT 1: PLACEMENT / PIPELINE
================================================================================

Purpose
--------
Manages the full lifecycle of a prospective resident from first inquiry through assessment,
facility tour, and final placement into a bed.

Entities
---------
- Lead — a prospective resident. Has a status pipeline and SLA timer.
- Resident — created when a Lead is converted/placed.
- Assignment — the authoritative record of which bed a resident occupies and for how long.
- Bed / Room / Facility — physical infrastructure hierarchy.
- WrapPacket — pre-placement readiness checklist.
- BackfillPlan — manages planned incoming residents for known upcoming vacancies.

Pipeline Stages (in order with SLA timers)
-------------------------------------------
| Stage                    | SLA         |
|--------------------------|-------------|
| New                      | 24 hours    |
| Pre-Assessment Scheduled | 48 hours    |
| Pre-Assessment Complete  | 48 hours    |
| In-Person Scheduled      | 72 hours    |
| In-Person Complete       | 48 hours    |
| Facility Tour            | 48 hours    |
| Decision Pending         | 24 hours    |
| Placed                   | Terminal    |
| Closed Lost              | Terminal    |

Each stage has a stage_entered_at timestamp. The SLA system calculates hours elapsed and turns
green → yellow → red as deadlines approach. Breached SLAs are surfaced in the Pipeline Kanban
view and agent metrics.

Assessment Workflow
--------------------
Before placement, every lead goes through a structured clinical assessment sequence:
1. PreAssessment — phone/remote screening
2. InPersonAssessment — clinical staff visits the lead
3. Supplemental Assessments (any combination based on care needs):
   - DementiaAssessment
   - MentalHealthAssessment
   - HeavyCareAssessment
   - MedicalAssessment
   - RCFEAssessment
4. AssessmentSchedule — tracks scheduled assessment dates/times
5. PlacementDecision — formal record of the placement decision
6. WrapPacket — confirms all regulatory forms are complete before move-in:
   - Form 602 (LIC 602 — resident appraisal)
   - Form 603
   - Form 604
   - Rate Justification
   - MC Scorecard
   - Discharge Paperwork

Conversion: Lead → Resident + Assignment
-----------------------------------------
When a lead is placed:
1. Lead.status → "placed", converted_resident_id and converted_at populated
2. A Resident record is created with converted_from_lead_id backreference
3. An Assignment is created linking resident → bed
4. syncResidentFromAssignment runs, updating resident.assigned_facility_id and resident.llc_id
5. All assessment history is accessible via resident_id (same ID as Lead during pipeline)

Occupancy & Bed Management
----------------------------
- Vacancy/Occupancy is always derived from active Assignment records
- Bed → Room → Facility chain determines all display counts
- fixBedStatuses and fixResidentFacilityLinks are maintenance utilities to re-sync denormalized fields
- BackfillPlanning — when a resident signals they are leaving (pending_vacancy), a BackfillPlan is created.
  A new lead can be assigned to fill that bed proactively. The system tracks planned_move_out_date,
  backfill_potential_resident_id, and assignment of the incoming lead.

Transfers
----------
- A resident transfer closes the existing Assignment (sets end_date) and opens a new one at the new facility
- generateTransferFinalInvoice creates the pro-rated final invoice for the old facility before assignment closes
- BillingProfile records are NOT cloned — they persist and the billing engine derives facility/LLC
  attribution from the Assignment chain at the time invoices are generated
- syncResidentFromAssignment immediately updates the denormalized fields

Key Pages
----------
/pipeline            — Kanban board with all active leads by stage
/leads/:id           — Individual lead detail with assessment timeline
/residents           — Full resident directory
/residents/:id       — Resident detail (profile, placement, billing, care, compliance, documents)
/assignments         — Assignment management
/roster              — Active placement roster (derived from active assignments)
/occupancy           — Facility occupancy dashboard
/backfill            — Backfill planning board
/facility-matching   — Match incoming leads to available beds
/transfers           — Transfer management


================================================================================
DEPARTMENT 2: RESIDENT CARE & COMPLIANCE
================================================================================

Purpose
--------
Manages the day-to-day clinical and regulatory obligations for placed residents.

Entities
---------
- CareNote — daily/incident care notes for each resident
- Medication / MedicationLog — medication administration records (MAR)
- ResidentContact — family/responsible party contacts
- ResidentAlert — clinical alerts (allergies, behaviors, fall risk, compliance flags)
  Types: food/med allergy, special diet, behavior, AWOL risk, medical, compliance
- ResidentHoldEvent — tracks when a resident leaves the facility temporarily
- HealthFlag / ResidentHealthFlag — clinical flags/diagnoses
- LIC602Record — California regulatory form LIC 602 with expiration tracking
- InsurancePolicy — insurance coverage tracking with expiration alerts
- IncidentReport — regulatory incident documentation
- ComplianceTask / ComplianceAlert — regulatory task management
- ResidentDocument — document storage (uploaded to Supabase)
- ResidentStatusHistory — audit trail of status changes

Hold Event System (Detail)
---------------------------
When a resident leaves the care home:
1. Staff creates a ResidentHoldEvent with reason and timestamp
   Hold Reasons: emergency_room, admitted_hospital, discharged_snf, awol_elopement, signed_out_self, other

2. System evaluates payer type:
   - MasterCare Recuperative: 24h window billed normally, then $0. At 48h, automated notification email sent.
   - MasterCare Long-Term: 100% billing days 1–15, 50% days 16–31, $0 day 32+. 48h notification at 48h mark.
   - All other payers: Hold tracked only, no billing impact, no emails.

3. On return: discharge document required (MasterCare). System blocks return without document
   unless manager override is used.

4. Override creates a compliance alert and triggers reminder emails at 24h/48h/72h intervals.

5. holdNotificationCheck is a scheduled automation that monitors active holds and fires emails.

Resident Detail Page (/residents/:id) — Tabs
---------------------------------------------
- Overview — demographics, placement info, responsible party
- Billing — all billing profiles, invoices, payments, recurring billing controls
- Care — care notes, medications/MAR, assessments
- Compliance — LIC 602, insurance, wrap packet, documents
- Alerts — clinical and compliance alerts
- Activity Log — audit trail of all actions on this resident

Key Pages
----------
/residents/:id       — Master resident view
/daily-operations    — Daily care home operations dashboard
/care-home           — Care home management (tabs: overview, residents, staff, schedule, compliance, etc.)
/compliance-reports  — Regulatory compliance overview


================================================================================
DEPARTMENT 3: WORKFORCE MANAGEMENT
================================================================================

Purpose
--------
Full staff and contractor workforce lifecycle — scheduling, time tracking, timecard approval,
unavailability, payroll export, and training.

Entities
---------
- Staff — staff profiles (name, role, facility assignment, pay rate, documents)
- Shift — scheduled shifts
- TimeLog — clock-in/clock-out records
- TimeClockEntry — individual punch records with GPS/device verification
- WhitelistedDevice — approved devices for clocking in
- UserFacilityAccess — which facilities each user/staff member can access
- FunctionalAssignment — staff functional role assignments

Roles in the Workforce System
------------------------------
- Caregiver — clock in/out, view own timesheet, mark days unavailable, view assigned care home
- Home Admin — manage schedules, approve timesheet edits, view staff, verify compliance tasks
- Home Director — full facility-level management including reports, transfers, occupancy, compliance

Time Tracking Lifecycle
------------------------
1. Staff clock in/out via ContractorPortal or care home interface
2. ClockInOutButton validates device whitelist before allowing punch
3. TimeLog records reviewed in TimecardApproval
4. AttendanceExceptions flags missed punches, late arrivals
5. Home admins/directors approve/edit timecards

Key Pages
----------
/staff                        — Staff directory
/staff/:id                    — Individual staff profile
/scheduling                   — Visual shift scheduling grid
/timelogs                     — Time log management
/timecard-approval            — Timecard review queue
/attendance-exceptions        — Exception flags
/unavailability               — Days caregivers have told us they cannot work
/payroll-dashboard            — Payroll overview
/contractor-portal            — Self-service portal for contractors
/contractor-disbursement-export — Export contractor pay data
/training-dashboard           — Training tracking


================================================================================
DEPARTMENT 4: BILLING & FINANCE — CORE
================================================================================

Purpose
--------
Full AR/billing lifecycle — payer rule management, billing profile creation, automated invoice
generation, payment posting, credit memos, write-offs, and statement delivery.

Entity Hierarchy
-----------------
LLC → Facility → Assignment → Resident
                           ↓
                    BillingProfile → PayerAlias (billing rules)
                           ↓
                    BillingContact (who receives invoices)
                           ↓
               AccountingInvoice → InvoiceLineItem
                           ↓
                AccountingPayment
                           ↓
                   CollectionCase → CollectionEffort → PromiseToPay

Key Entities
-------------

LLC — Legal entity. Has llc_id (LLC-0001 format). All finance is scoped here.

BillingEntity — The "Make checks payable to" entity on invoices.

AccountingCustomer — Accounting-level payer/customer record (maps to QuickBooks customer).

PayerAlias — The canonical payer billing rules record (MOST IMPORTANT billing entity):
  - alias — display name (e.g., "MasterCare Recuperative")
  - canonical — snake_case key
  - billing_type — usage_based (bill by actual days) or calendar_based (full period flat)
  - proration_allowed — whether to prorate at all
  - hold_adjustment_type — how billing changes when resident is on hold
  - invoice_schedule — when invoices are generated
  - billing_period_direction — forward (prepaid) or reverse (arrears)
  - billing_calculation_method — full_month_flat, daily_rate_by_days, split_15_50_rule, prorate_by_days, manual
  - requires_manual_portal_upload — flag for payers like Alta requiring portal submission
  - alert_bookkeeping_on_generation — triggers bookkeeping alert
  - manual_only — no automation (Kaiser, Sutter, CalAIM)
  - automation_enabled — whether recurring billing is active
  - invoice_email — default delivery email
  - hold_notification_email — separate email for hold alerts
  - payment_terms_days — default payment terms

Active Payers and Their Rules
------------------------------
| Payer                   | Type          | Schedule          | Direction | Method              |
|-------------------------|---------------|-------------------|-----------|---------------------|
| MasterCare Recuperative | usage_based   | 15th & last       | Reverse   | daily_rate_by_days  |
| MasterCare Long-Term    | usage_based   | Last of month     | Reverse   | split_15_50_rule    |
| Private Pay             | calendar_based| 20th of month     | Forward   | full_month_flat     |
| Alta                    | calendar_based| 1st of month      | Forward   | full_month_flat     |
| ASC                     | calendar_based| 20th of month     | Forward   | full_month_flat     |
| ILS                     | calendar_based| 15th of month     | Forward   | full_month_flat     |
| Kaiser                  | manual_only   | Manual            | Forward   | Manual              |
| Sutter                  | manual_only   | Manual            | Forward   | Manual              |
| CalAIM                  | manual_only   | Manual            | Forward   | Manual              |
| CalPERS                 | configured    | Configured        | —         | Configured          |
| SSI / SSA               | configured    | Configured        | —         | Configured          |
| MediCal                 | configured    | Configured        | —         | Configured          |

BillingProfile — Per-resident-per-payer billing configuration:
  - Links resident_id → payer_alias_id → billing rules
  - Stores rate_type (daily/monthly), rate_amount
  - billing_type: recuperative, long_term, private_pay, supplemental, other
  - billing_active — whether invoice generation is enabled
  - go_live_date — immutable once set
  - is_imported — flag for historical residents with move-in date override
  - recurring_enabled — whether recurring billing engine will generate invoices
  - recurring_frequency — monthly, semi_monthly, weekly, daily
  - next_invoice_date — next scheduled generation date
  - late_fee_enabled / late_fee_amount / grace_period_days
  - pay_terms — net_30 etc., locked from PayerAlias
  - billing_contact_id → links to BillingContact
  - recoup_start_date / recoup_override — for recuperative 90-day tracking

BillingContact — Centralized directory of who handles billing/payments:
  - Types: payee_service (e.g., CEPS), fiduciary, family, resident, other
  - Stores email for invoice delivery, phone for collections
  - Deduplicated by email (hard block) and name+type (soft warning)
  - Email resolution priority:
    1. billing_contact.email (PRIMARY)
    2. billing_profile.payer_email
    3. payer_alias.invoice_email
    4. customer.contact_email (fallback)

AccountingInvoice — The invoice record:
  - Statuses: draft → open → paid / overdue / void / credit_memo / write_off
  - Types: standard, manual_charge, credit_memo, write_off, void, late_fee
  - Stores balance, amount_paid, credits_applied, write_offs_applied
  - delivery_status: not_sent → queued → sent / failed / portal_required / portal_uploaded
  - pdf_url — generated PDF stored in Supabase
  - Invoice number format: LLC_CODE-INV-YEAR-SEQ (e.g., LLC0001-INV-2026-0047)

InvoiceLineItem — Line items on each invoice:
  - Types: room_and_board, care_service, prescription_copay, transportation, manual_charge, credit, other

AccountingPayment — Payments applied against invoices. Reduces invoice.balance.

Billing Engine (Phase 3 — Locked)
-----------------------------------
Two distinct paths based on PayerAlias.billing_type:

PATH A — Usage-Based (MasterCare, MediCal, etc.):
  - Invoice per assignment segment within the billing window
  - Facility/LLC derived per segment from the Assignment chain
  - Hold adjustments applied per segment using hold_adjustment_type rules
  - Idempotency keyed on billing_profile_id + period_start + period_end per segment
  - If resident transferred mid-period: multiple invoices, one per facility segment, each with correct LLC

PATH B — Calendar-Based (Private Pay, etc.):
  - One invoice for the full calendar period
  - No proration EVER
  - No hold adjustments EVER
  - Facility resolved from assignment active on period_start
  - Idempotency keyed on billing_profile_id + period_start + period_end

Hold Adjustment Types (from PayerAlias.hold_adjustment_type):
  - none — full charge regardless of hold
  - recuperative_rules — first 24h billed, remainder $0
  - long_term_rules — 100% days 0–15, 50% days 15–31, $0 after day 31
  - hospitalization_only — ER, hospital or SNF only: day out and day back billed, full days between are $0
  - manual_override — flag for manual review, no automatic deduction

Prohibited Patterns (never allowed):
  - Using resident.llc_id as source of truth for billing/invoice LLC assignment
  - Hardcoded payer canonical name checks
  - Cloning or recreating billing profiles on facility transfer
  - Applying hold logic to calendar_based payers
  - Prorating calendar_based invoices for any reason
  - Retroactively modifying already-invoiced periods when a transfer occurs

Validated Real-World Scenario (2026-04-15):
  Resident: Nina Johnson | Payer: MasterCare Recuperative ($202.70/day)
  Period: 2026-04-01 → 2026-04-15 (15 days, semi-monthly arrears)
  Segment 1: Vita Bella Elderly Care III (LLC-0012) — 11 days — $2,229.70
  Segment 2: Sacramento Senior Living II (LLC-0010) — 1 day — $202.70
  Segment 3: Golden Legacy Elderly Care II (LLC-0004) — 3 days — $608.10
  Total: 15 days, $3,040.50 ✓

Recuperative 90-Day Tracking
------------------------------
- MasterCare Recuperative has a 90-day maximum per resident (not per facility or profile)
- Calculated from earliest recoup_start_date across ALL recuperative profiles for the resident
- Status thresholds: 75+ days = Warning, 85+ = Critical, 90+ = Exceeded
- recoup_override flag bypasses the exceeded status

Invoice Delivery Pipeline
---------------------------
1. Invoice created (manually or via recurring run)
2. scheduleInvoiceDelivery queues delivery 15 minutes later
3. processInvoiceDelivery fires:
   - Generates PDF via generateInvoiceDocument (stored in Supabase)
   - Resolves delivery email (4-tier priority chain)
   - Fetches and encodes attachments
   - Sends via Resend (send-invoices edge function; Pingram was the retired Base44-era sender)
   - Updates delivery_status → "sent" or "failed"
4. Manual portal upload path for payers like Alta (status = "portal_required")
5. InvoiceDeliveryActions UI allows: resend, cancel, mark uploaded

Invoice Types in Detail
------------------------
- Standard — regular recurring charge
- Manual Charge — one-off charge created by staff
- Credit Memo — reduces balance (applied against specific invoice via applied_to_invoice_id)
- Write-Off — bad debt write-off (zeroes balance, listed in bad debt report)
- Late Fee — automated or manual late fee invoice
- Void — voided invoice (zero balance, kept for audit trail)

Key Pages
----------
/billing-profiles    — All billing profiles across all residents
/payer-aliases       — Payer rule management
/billing-contacts    — Billing contact directory
/rates-and-fees      — Rate management
/invoice-automation  — Invoice automation controls
/finance-revenue     — Revenue ledger
/test-billing-run    — Admin tool to test billing engine


================================================================================
DEPARTMENT 5: FINANCE — COLLECTIONS & AR
================================================================================

Purpose
--------
Manages accounts receivable aging, collections outreach, promises to pay, and bad debt tracking.

Entities
---------
- CollectionCase — per-resident collection tracking: status, balance_due, next_follow_up_date, attempt_count
- CollectionEffort — individual contact attempts: date, method, outcome, amount_collected
- PromiseToPay (PTP) — a commitment to pay by a certain date with a certain amount
  status is one of: pending, kept, kept_late, partial, broken, recorded.
  'recorded' is NOT a promise — it is a remittance record. The MasterCare
  remittance import and Remittance Review both write it (money MasterCare has
  already sent, which nobody promised and nobody can break), and every promise
  list, count and report excludes it via isPromise() in src/lib/ptpStatus.js.
  Where a 'recorded' row can still reach a status cell it reads "Payment
  recorded" and is styled neutrally.
  Note: computePTPStatus() derives the displayed status from payment records and
        does NOT trust a stored 'kept' blindly. It returns 'recorded' verbatim
        (nothing was promised, so nothing can be kept or broken) and honors a
        stored 'kept_late' or 'partial', which describe money the payment test
        cannot see: arriving after the date, or short of the amount.
- BillingAuditLog — audit trail for all billing operations

Collections Workflow
---------------------
1. Overdue invoices surface in Finance Reports
2. Staff creates a CollectionCase for a resident
3. CollectionEffort records are logged (phone call, email, letter, etc.)
4. PromiseToPay records commitments. Kept/broken status is computed in report
   logic at read time; the backend job that persisted that status (part of the
   deleted collectionsAutomation) has not yet been re-ported.
5. Follow-up dates tracked. Overdue follow-ups flagged in red.
6. run_collections_automation() (Postgres RPC, routed as collectionsAutomation)
   scans overdue invoices and creates/updates one collection_case per resident.
   Restored from the deleted Base44 function; currently run on demand, NOT yet
   scheduled. collectionsFollowUpReminder has not yet been re-ported.
7. brokenPTPAlert (broken-promise alerts) has not yet been re-ported to Supabase.

PTP Status Computation Logic
------------------------------
- kept: a completed payment >= promised amount was posted on or before the promise date
- broken: promise date passed AND no qualifying payment found
- pending: promise date is in the future

AR Aging Buckets
-----------------
| Bucket  | Days Past Due |
|---------|---------------|
| Current | 0 or not due  |
| 0–30    | 1–30 days     |
| 31–60   | 31–60 days    |
| 61–90   | 61–90 days    |
| 91–120  | 91–120 days   |
| 120+    | 120+ days     |

Finance Reports Workspace (/finance-reports)
---------------------------------------------
The unified reporting workspace. Available reports:

AR / Billing Reports:
  - Open Invoices
  - Overdue Invoices
  - Outstanding by Payer (grouped summary)
  - AR Aging (with aging summary bar)
  - AR Detail
  - All Invoices
  - Bad Debt / Write-Offs
  - Payment Summary
  - P&L Summary

Collections Reports:
  - Collections Activity
  - Follow-Up Required
  - Promise to Pay Tracking
  - Broken Promises
  - Residents by Billing Contact (groups residents by billing contact with outstanding balances)

Resident Data Reports:
  - Insurance Policies (with expiration tracking)
  - LIC 602 Compliance (with expiration tracking)

Each report supports:
  - Smart filter (search by resident, facility, invoice, payer)
  - Date range / as-of date filtering
  - Bulk actions (assign follow-up dates, mark reviewed)
  - CSV export
  - Row-level drill-down via InvoiceDrawer (inline expanded view)
  - DeliveryStatusBadge on every invoice row

Finance KPI Bar (always visible):
  - Total AR
  - Overdue AR
  - % Overdue
  - Payments received in period

Key Pages
----------
/finance-reports         — Unified report workspace
/finance-dashboard       — Finance KPI dashboard
/collector-performance   — Individual collector performance metrics
/finance-alerts          — Automated finance alerts


================================================================================
DEPARTMENT 6: ACCOUNTING & TRANSACTIONS
================================================================================

Purpose
--------
Manages bank accounts, imported transactions, expense coding, reconciliation, and general ledger.

Entities
---------
- BankAccount — registered bank accounts per LLC
- BankTransaction — imported from bank statements
  Status flow: pending_coding → coded → reconciled
- ExpenseCategory — chart of accounts categories
- TransactionAllocation — splits a transaction across multiple categories/facilities
- VendorRule — auto-coding rules: if vendor matches pattern → assign category/facility
- ChartOfAccounts — accounting chart of accounts
- BankStatementBalance — per-account, per-period opening/closing statement balances (basis of reconciliation; source 'manual' | 'plaid')
- (removed) JournalEntry / JournalLine / FinancialLedger / BankReconciliation / BankTransactionPairing — never existed as Supabase tables. This business does not run a double-entry general ledger; accounting is category-coded bank transactions plus AR invoices. The pages that referenced them (including /finance-gl "Journal Entries") were non-functional and have been removed
- (removed) FacilityBudget / BudgetAlert — the old "budget vs actual" surface read a FacilityBudget table that never existed (and a budget_alert table nothing ever wrote), so it always showed $0. Retired. A real budget is now the GENERATED cash-reserve target: get_reserve_targets() computes a per-home 3-month reserve from payroll (contractor_payment), structured fixed costs (facility_lease / facility_insurance_policy / facility_utility_account) — falling back to a trailing average of coded bank spend in expense categories 510 (rent) / 500 (insurance) / 200 (utilities) when no structured record exists, marked status 'bank_history' — coded opex (transaction_allocation), and LLC-level bed-lease (bed_lease_monthly_owed) — surfaced in Reserve Planning on /finance-dashboard. Reserve/discretionary + facility/corporate classification lives on expense_category (reserve_class / cost_scope)

Transaction Lifecycle
----------------------
1. Bank transactions imported (CSV or API)
2. autoCodeTransaction attempts automatic coding via VendorRule matching
3. Staff reviews in /expense-coding
4. Transactions coded with category, facility, LLC
5. Reconciliation via /transaction-reconciliation (balance-based)
6. Budget variance calculated via calculateBudgetVariance

Key Pages
----------
/transactions              — Transaction list
/expense-coding            — Coding queue
/coded-transactions        — Completed transactions
/bank-accounts             — Bank account management
/transaction-reconciliation — Reconciliation workspace
/finance-export            — Export financial data
/profitability             — Profitability report by facility/LLC


================================================================================
DEPARTMENT 7: COMMUNICATIONS (CRM INBOX)
================================================================================

Purpose
--------
Unified inbound/outbound communication hub — SMS, email, internal notes — all threaded by contact.

Entities
---------
- CRMMessage — individual messages
  Types: sms, email, note
  Directions: inbound, outbound, internal
  conversation_id = normalized phone or email (threads all messages from same contact)
- CallRecording — recorded call files (stored in Supabase, linked to contact)

How It Works
-------------
- /communications — inbox view showing conversation threads grouped by conversation_id
- CRMInbox component renders threaded messages per contact
- ContactSidebar shows contact details alongside conversation
- NewConversationDialog — start new SMS/email
- TemplateSelector — predefined message templates
- crm-send-messages edge function sends outbound email via Resend; SMS is not connected (no provider configured)
- Inbound email arrives through Resend (resend-inbound edge function); the Base44-era Pingram inbound webhook is retired
- Outbound emails sent via Core.SendEmail integration
- SMS opt-in tracked on Resident.sms_opt_in and sms_phone


================================================================================
DEPARTMENT 8: IVR PHONE SYSTEM
================================================================================

Purpose
--------
Automated interactive voice response (IVR) system for inbound calls to each facility,
routing callers to the correct department.

Facility IVR Configuration (stored on Facility entity):
  - telnyx_number — inbound Telnyx phone number
  - placement_number — destination for placement calls
  - home_number — destination for care home/operations calls
  - admin_number — destination for admin calls
  - home_digit / placement_digit / admin_digit — configurable keypad routing
  - welcome_audio_url — welcome message audio (stored in Supabase)
  - invalid_option_audio_url — invalid keypress audio
  - pre_action_audio_url — audio that plays before transfer
  - pre_action_for — which routes play the pre-action audio (all/home/placement/admin/none)
  - is_active — whether IVR is live

IVR Call Flow
--------------
1. Caller dials facility Telnyx number
2. telnyxIvrHandler / telnyxVoiceWebhook receive webhook from Telnyx
3. Welcome audio plays
4. Caller presses digit
5. System looks up routing per facility configuration
6. Pre-action audio optionally plays before transfer
7. Call transferred to correct phone number
8. Call recording uploaded to Supabase via processCallRecording

Admin Pages
------------
/telnyx-audio-ivr    — Audio file management for IVR
/ivr-system          — IVR system admin
/ivr-setup           — Setup wizard (4 steps: basic info, routing, audio, confirm)
/ivr-test            — Make test calls
/ivr-webhook         — Webhook registration management
/call-recordings     — Call recordings dashboard


================================================================================
DEPARTMENT 9: DOCUMENTS & COMPLIANCE DOCUMENTS
================================================================================

Purpose
--------
Centralized document management and generation for regulatory and operational documents.

Generated Document Types
-------------------------
- AdmissionAgreement — resident admission agreement
- CareStatement — care level statement
- CostBreakdown — cost breakdown document
- DementiaAssessment PDF — formal dementia assessment
- HeavyCareAssessment PDF
- MedicalAssessment PDF
- MentalHealthAssessment PDF
- PreplacementAppraisal PDF — pre-placement appraisal
- RCFEPlacementEvaluation PDF
- RateJustification PDF — justification for care rate
- Invoice PDF — via generateInvoiceDocument
- Statement PDF — via generateStatementDocument

Supabase Storage Structure
---------------------------
- Resident profile photos
- Resident documents (admission agreements, assessments, etc.)
- Staff documents
- Care home files
- IVR audio files
- Invoice PDFs
- Statement PDFs

All files referenced via URL stored on entity records.
Private files accessed via signed URLs (CreateFileSignedUrl integration).


================================================================================
DEPARTMENT 10: REPORTING & ANALYTICS
================================================================================

Purpose
--------
Executive, operational, and compliance reporting across the entire organization.

Report Pages
-------------
/reports                  — Report Center (entry point)
/executive-overview       — C-level KPI dashboard
/finance-reports          — Finance reports workspace
/finance-dashboard        — Finance KPI overview
/agent-metrics            — Placement agent performance (leads, conversions, SLA compliance)
/compliance-reports       — Regulatory compliance status
/custom-reports           — Custom report builder
/transfers-report         — Resident transfer history
/collector-performance    — Collections team performance
/profitability            — Profitability by facility/LLC
/data-audit               — Data consistency audit runner (18 checks)
/system-health            — System health and integrity checks

Key Metrics Tracked
--------------------
- Occupancy rate per facility and overall
- Pipeline conversion rates per agent and stage
- SLA compliance per pipeline stage
- AR aging totals by bucket
- Collections effectiveness (PTP kept/broken ratios)
- Revenue billed vs. collected
- Outstanding AR by payer
- Recuperative day tracking (90-day MasterCare limit)
- Expense coding completion rate
- Invoice delivery success rate
- LIC 602 and insurance expiration status

Data Audit (18 Checks)
-----------------------
Placement / Assignment (Checks 1–10):
  1. Duplicate residents (same name + DOB)
  2. Multiple active assignments per resident
  3. Multiple active assignments per bed (overbooking)
  4. Assignments referencing missing residents or beds
  5. Bed.status conflicts with Assignment truth
  6. Orphan beds (missing room) or orphan rooms (missing facility)
  7. Placed residents with no active billing profile
  8. Assessment workflow gaps (in-person without pre-assessment)
  9. Resident.status="placed" but no active assignment
  10. Active assignment for terminal (discharged/deceased) resident

Denormalized Field Sync (Checks 11–12, 18):
  11. Resident.assigned_facility_id out-of-sync with Assignment chain
  12. Resident.llc_id not matching assigned Facility.llc_id
  18. Terminal resident still has assigned_facility_id set

Finance / LLC Integrity (Checks 13–17):
  13. Billing profile referencing non-existent resident
  14. BankAccount referencing invalid LLC
  15. BankTransactions referencing invalid LLC
  16. Invoices referencing invalid LLC
  17. CollectionCase referencing non-existent resident


================================================================================
ROLE-BASED ACCESS CONTROL (RBAC)
================================================================================

Platform Roles (Base44):
  - admin — platform administrator (fallback full access if no functional role set)
  - user — standard authenticated user

Functional / Business Roles:
| Role                | Scope             | Key Access                                          |
|---------------------|-------------------|-----------------------------------------------------|
| app_manager         | Unrestricted      | Everything + system configuration                   |
| executive_director  | Unrestricted      | Everything                                          |
| compliance_manager  | Unrestricted      | Everything (identical to executive_director)        |
| accounting_manager  | All facilities    | Billing, AR, collections, GL, reports, payer aliases|
| placement_agent     | All facilities    | Pipeline, assessments, occupancy, facility matching |
| home_director       | Facility-scoped   | Operations, residents, compliance, staff, reports   |
| home_admin          | Facility-scoped   | Daily operations, schedules, timecards, staff       |
| caregiver           | Facility-scoped   | Clock in/out, own timesheet, basic resident view    |

Navigation Enforcement:
  canAccess(functionalRole, platformRole, path) in lib/permissions.js is called by the Layout
  component to gate every navigation link and route. Facility-scoped roles additionally filter
  all data queries to their assigned facilities via UserFacilityAccess entity.


================================================================================
ORGANIZATIONAL INFRASTRUCTURE
================================================================================

LLC / Facility Hierarchy:
  LLC (Legal Entity, e.g., "Familia Homes LLC")
    ├── Facility (Care Home, e.g., "#23 Vita Bella Elderly Care III")
    │     ├── Room (e.g., "Room 101 — Private")
    │     │     └── Bed (e.g., "Bed A")
    │     │           └── Assignment → Resident
    │     └── Staff assignments
    └── BankAccount → BankTransactions

Infrastructure Pages:
  /llc-directory       — Register and manage all LLC entities with llc_id
  /facility-directory  — Normalized facility registry
  /facilities          — Facility management
  /facilities/:id      — Per-facility: rooms, beds, occupancy, billing entity, IVR settings
  /LLCList             — LLC list management


================================================================================
SYSTEM ADMINISTRATION
================================================================================

Admin Pages:
  /AdminSettings            — Global app settings
  /AdminToggle              — Feature flags and toggles
  /AdminUsers               — User management
  /user-management          — Invite, edit, deactivate users
  /RolesPermissions         — Role configuration
  /system-health            — System integrity dashboard
  /data-audit               — 18-point consistency audit
  /billing-hierarchy-audit  — Billing chain integrity
  /billing-profile-audit    — Profile completeness audit
  /billing-entity-audit     — Billing entity audit
  /audit-log                — Universal audit trail (who, when, old → new)
  /SLAManagement            — SLA threshold configuration
  /DunningTemplates         — Collections email templates
  /WorkflowBuilder          — Workflow automation rules
  /DisclaimerSettings       — Legal disclaimer text
  /PendingApprovals         — Pending action approvals

Data Import Tools:
  /resident-import          — Bulk resident import
  /billing-profile-import   — Bulk billing profile import
  /infrastructure-import    — LLC/facility/bed structure import
  /bed-cleanup / /bed-reset — Bed data maintenance
  /duplicate-manager        — Resident duplicate detection and merge
  /trello-import            — Trello board historical data import
  /trello-import-wizard     — Guided Trello import
  /trello-file-migration    — Migrate Trello attachments to Supabase
  /resident-photos-import   — Bulk photo import
  /photo-matcher            — Match imported photos to residents

Maintenance Backend Functions:
  - fixResidentFacilityLinks    — Re-syncs assigned_facility_id from Assignment chain
  - fixBedStatuses              — Re-syncs Bed.status from active Assignments
  - syncAllResidentLLCIds       — Re-syncs all Resident.llc_id from Facility chain
  - fixBillingHierarchy         — Repairs billing profile LLC/facility linkage
  - consistencyAudit            — Runs 18-point data integrity check
  - detectResidentDuplicates    — Finds potential duplicate residents
  - mergeDuplicateResidents     — Merges duplicate records
  - regenerateResidentMatchKeys — Rebuilds resident_match_key normalized keys
  - backfillBillingProfileAliases — Backfills payer_alias_id on legacy profiles
  - reconcileInvoiceStatuses    — Fixes invoice status inconsistencies
  - seedTestData                — Populates test data for development


================================================================================
INTEGRATION LAYER
================================================================================

External Services:
| Service    | Purpose                                                        |
|------------|----------------------------------------------------------------|
| Supabase   | File storage (photos, documents, PDFs, audio)                  |
| Telnyx     | IVR phone system, call routing, call recordings                |
| Resend     | Outbound email + inbound email (Pingram retired)               |
| Base44 LLM | AI-powered document analysis, data extraction, smart lookups   |
| Trello     | Historical data import (one-time migration)                    |

Backend Functions (by Category):

Billing Engine:
  recurringBillingRun, manualRecurringBillingRun, generateTransferFinalInvoice,
  claimInvoiceNumber, scheduleInvoiceDelivery, processInvoiceDelivery, applyLateFees,
  resendInvoice, cancelInvoiceSend, markInvoiceUploaded

Billing Validation:
  validateBillingProfileMapping, validatePhase3BillingPaths, validateUsageBasedSplit,
  validateTransferWorkflow, validateDefaultExpenseProfile

Billing Contacts:
  normalizeBillingContactName, getCollectionsByBillingContact, resolveInvoiceDeliveryEmail,
  enforceLegacyPayerAliases, auditPayerAliasMapping

Document Generation:
  generateInvoiceDocument, generateStatementDocument, emailStatement, logStatementEmail

Collections / Finance:
  collectionsAutomation (restored as Postgres RPC run_collections_automation),
  collectionsFollowUpReminder, brokenPTPAlert,
  getAccountsReceivableReport, getRevenueByFacilityReport, getRevenueByPayerReport,
  getRevenueByPeriodReport, reconcileInvoiceStatuses, matchInvoiceToTransaction,
  calculateBudgetVariance, checkBudgetAlerts, migrateBillingCredits

Workforce / Compliance:
  holdNotificationCheck, dischargeOverrideReminder, runHoldEvaluation,
  checkInsuranceExpiration, checkLIC602Expiration

IVR:
  telnyxIvrHandler, telnyxVoiceWebhook, makeIvrTestCall, registerTelnyxWebhook,
  processCallRecording, uploadIvrAudio, getFacilitiesFunction, createFacilityWithDefaultsFunction,
  updateFacilityFunction, deleteFacilityFunction, createIvrMenuOptions, verifyIvrSetup,
  getCallLogsFunction, debugCallRecording

Communications:
  crm-send-messages, resend-inbound (Base44-era crmInboundWebhook / sendSmsViaPingram retired)

File Storage:
  uploadResidentDocument, uploadResidentPhoto, getResidentPhotoUrl, getProfilePhotoUrl,
  updateResidentPhotos, uploadStaffDocument, uploadStaffPhoto, uploadProfilePhoto,
  organizeSupabaseFiles, initializeSupabaseBuckets

Data Maintenance:
  fixResidentFacilityLinks, fixBedStatuses, syncAllResidentLLCIds, fixBillingHierarchy,
  backfillBillingProfileAliases, backfillHoldEventCanonicals, migrateBillingProfileEnums,
  reconcileInvoiceStatuses, detectResidentDuplicates, mergeDuplicateResidents,
  regenerateResidentMatchKeys, consistencyAudit, auditResidentData, seedTestData

Import / Migration:
  importResidents, importLLCDirectory, migrateTrelloFiles, linkPhotosToResidents,
  syncPayerAliasNamesToBillingProfiles, syncPayerAliasToCustomer, updatePayerAliasCanonical

Auth / User:
  updateUserEmail, updateUserName, assignAppManager, encryptSSN, decryptSSN


================================================================================
HOW THE DEPARTMENTS CONNECT (Integration Flow)
================================================================================

1. PLACEMENT creates the Resident record and the Assignment (bed occupancy). This is the root of everything.

2. CARE uses the Resident record for all clinical notes, medications, hold events, and compliance.

3. HOLD EVENTS from Care feed directly into Billing — when a MasterCare resident is placed on hold,
   the billing engine receives that hold event and adjusts the next invoice calculation.

4. BILLING uses the Assignment chain (not Resident.llc_id) to determine which LLC and facility
   to bill for each invoice segment.

5. FINANCE COLLECTIONS watches Invoices — as invoices age past due dates, they surface in AR aging reports.
   Collections staff creates CollectionCases and logs CollectionEfforts.

6. ACCOUNTING reconciles Payments — when a payer sends a check, an AccountingPayment is posted,
   reducing invoice.balance and potentially resolving the CollectionCase.

7. BANK TRANSACTIONS from Accounting can be matched to invoice payments via matchInvoiceToTransaction.

8. WORKFORCE tracks who provided the care that justifies the billing. Workforce schedules and time logs
   provide operational accountability.

9. COMMUNICATIONS allows billing staff to contact payers and log interactions directly in the CRM inbox,
   threading by payer email/phone.

10. REPORTING aggregates all layers — a Finance Report can show, for one resident: which facility they're in
    (Placement), what they owe (Billing), what collection activity has occurred (Collections), and what
    payments have been received (Accounting).

11. IVR is the intake layer — inbound calls from families, case workers, or placement coordinators are
    routed by the IVR and call recordings stored. Those callers may become Leads entered into the Pipeline.

12. DOCUMENT GENERATION bridges Care and Compliance — LIC 602 forms, admission agreements, and assessment
    documents are generated from clinical data and stored per resident, with expiration tracking surfaced
    in the compliance reports.


================================================================================
END OF DOCUMENT
================================================================================
CareHome CRM — Full System Documentation
Total Entities: 100+  |  Total Pages: 80+  |  Total Backend Functions: 90+
`;

export default function CRMDocumentation() {
  const handleDownload = () => {
    const blob = new Blob([DOC_CONTENT], { type: "text/plain;charset=utf-8" });
    const url = URL.createObjectURL(blob);
    const a = document.createElement("a");
    a.href = url;
    a.download = "CareHome_CRM_Full_Documentation.txt";
    document.body.appendChild(a);
    a.click();
    document.body.removeChild(a);
    URL.revokeObjectURL(url);
  };

  return (
    <div className="min-h-screen bg-background p-6">
      <div className="max-w-4xl mx-auto space-y-6">
        <div className="flex items-center justify-between">
          <div>
            <h1 className="text-3xl font-bold">CareHome CRM — Full System Documentation</h1>
            <p className="text-sm text-muted-foreground mt-1">
              Complete breakdown of every department, entity, workflow, and integration
            </p>
          </div>
          <Button onClick={handleDownload} size="lg" className="gap-2">
            <Download className="w-5 h-5" />
            Download .txt
          </Button>
        </div>

        <div className="border rounded-xl bg-card shadow-sm overflow-hidden">
          <pre
            className="p-6 text-xs leading-relaxed text-foreground overflow-x-auto whitespace-pre-wrap font-mono"
            style={{ maxHeight: "75vh", overflowY: "auto" }}
          >
            {DOC_CONTENT}
          </pre>
        </div>

        <div className="flex justify-end">
          <Button onClick={handleDownload} size="lg" className="gap-2">
            <Download className="w-5 h-5" />
            Download .txt
          </Button>
        </div>
      </div>
    </div>
  );
}