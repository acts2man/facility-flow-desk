# RLS ops lane: plans and proposals (nothing here is built)

Written 2026-11-26 for the owner. PR 1 (`claude/rls-ops-safe-now`) builds only the "safe now" group. Everything below is a
plan in plain words, with the screen change each one needs. Tags: **[VERIFIED]** read from live or from the code today,
**[REPORTED]** told to me, **[INFERRED]** my reading.

Live facts used: 8 active logins in `user_profile` (16 total, 16 auth users, 8 not banned), 2 of them Team Leads
(`compliance_manager`). [VERIFIED, queries in the PR description.]

## A. Proposals that need a decision (not built)

### Gap 2: the Billing, Reports and Setup tab grants are not in the money gate
- **Today** [VERIFIED]: `can_use_billing_money_tables()` accepts the `Finance` grant and any `Bank Activity…` grant. A `Billing`,
  `Reports` or `Setup` grant opens money pages (`/billing-profiles`, `/finance-collections`, `/finance-reports`,
  `/mastercare-outstanding`, `/reports/pni-outstanding`, `/finance-dashboard`, `/bank-accounts`, `/cardholders`, …) but gets
  EMPTY tables from the database. No active login holds those grants today [VERIFIED for the 8 active logins].
- **Why not just add them to the shared gate** [INFERRED]: a `Reports` grant would then also WRITE intercompany transfers and
  bed-lease payouts.
- **Proposal**: one small read-only gate per grant. `Reports` reads the report tables only; `Billing` reads and writes the billing
  tables; `Setup` reaches the bank-setup tables. Also decide whether a single `Bank Activity:<one page>` grant should keep opening
  EVERY money table (it does today).
- **Screen change**: none. **Needs your decision** before anything is built.

### Gap 3: one bed-lease grant opens both the home list and the payout money
- **Today** [VERIFIED]: `Facilities:bed-lease` opens `/bed-lease`, `/bed-lease/payouts` and `/bed-lease-detail`.
  `/bed-lease` reads only `bed_lease_facility`; `/bed-lease-detail` and `/bed-lease/payouts` read the three payout tables.
  Desiree and Esther hold the grant and are finance seats already, so nobody is over-granted today.
- **Proposal**: split into a home-list grant and a payouts grant; the database gate for the payout tables accepts only the payouts
  grant. Touches `tabAccessConfig.js`, `permissions.js` and one migration.
- **Conflict note**: CLAUDE.md records the bed-lease screens as deliberately ungated. The 2026-11-24 owner decision already
  overturned that for the three payout tables. `bed_lease_facility` is NOT touched anywhere in this lane.

## B. Table families that need a screen change first

### 1. The email inbox (8 tables) — its own PR later
Tables: `communication_thread` (4,079 rows), `communication_message` (23,839), `communication_attachment` (1,097),
`communication_draft` (17), `communication_folder` (6), `communication_thread_folder` (154),
`communication_thread_read_state` (855), `communication_contact` (11).
- **Today** [VERIFIED]: one open policy each. Department rules exist only in the browser (`threadAccess.js`), so any signed-in login
  can read every thread through the API. A database copy of the rules already exists: `email_recipient_access()`.
- **Plan**: a `can_see_thread(thread)` function that is the SQL twin of `filterThreadsByAccess` (supervisors all; everyone else their
  own personal threads plus the team inboxes their role is allowed; Admin inbox only for supervisors and `office_manager`; the
  LLC/timesheet inboxes for their own list). Message, attachment and folder-link rows follow their thread. Drafts and read state
  belong to their own user. `communication_contact`: saved contacts readable by anyone who can compose; write by the creator or a supervisor.
- **Screens that need a change or a test first**: the Communications page fetch, the dashboard communications widget, the unread
  badge, the recipient suggestions, the GHL thread panels, the composer. The edge functions use the service key and are unaffected.
- **Risk**: highest in the lane. Needs a test over every real thread against every real seat. Separate PR, separate review.

### 2. `accounting_payment` (4,376 rows)
- **Readers outside finance** [VERIFIED]: Daily Operations page, the global search, the resident Billing tab's payment history,
  the mobile accounting home.
- **Plan**: reads and writes on the finance gate. Screen changes first: Daily Operations must stop loading payments for a seat outside
  the gate (or read totals from one SECURITY DEFINER function that returns counts only); the global search already has a
  `wantPayments` switch per role and must be pinned to the gate; the resident Billing tab's payment history is hidden for a seat outside
  the gate. The `trg_guard_payment_not_income_coded` trigger is already kept working by PR 1.

### 3. `collection_case` (484), `collection_effort` (1,875), `collections_worklist_item` (2,871)
- **Readers outside finance** [VERIFIED]: Daily Operations page; the sidebar finance badge; the resident Collections tab.
- **Plan**: finance gate for read and write. Screen changes first: the Daily Operations collections section, the badge (counts via a
  definer function), and the resident Collections tab (already empty for non-finance seats since Batch A for `promise_to_pay`).
  `collections_worklist_item` already has a role-based read policy; keep it and only replace its `WITH CHECK (true)` update.

### 4. `system_alert` (4,372)
- **Today** [VERIFIED]: any signed-in login reads and edits every alert; "who sees which alert" is decided in the browser
  (`alertVisibility.js`); 20 files read it and 21 write it; legal / permit / licensing alerts already have restrictive policies.
- **Plan**: a read policy that is the SQL twin of `alertVisibility.js` (alert assigned to me, or to one of my roles, or I am a
  supervisor), insert open to any signed-in login with the existing legal/permit/licensing guards kept, update only for the assignee,
  the role holder or a supervisor. "View as" is client state, so the database sees the real login.
- **Screen change**: none if the SQL matches the browser rule exactly; the work is proving it against all 4,372 rows for every seat.

### 5. The placement tables: `facility` (48), `room` (175), `bed` (221), `care_home` (38)
- **Today** [VERIFIED]: read by 138 / 40 / 41 / 4 files; written by 9 / 3 / 9 / 1. Everyone needs to read them.
- **Plan**: reads stay open; writes go to the seats that edit homes and move residents. Several writes come from SECURITY INVOKER
  functions (transfer, discharge, activation) that run as the caller, so the write gate must be the union of every seat that can
  start one of those flows, or those functions become SECURITY DEFINER first. Needs the full writer list before a gate is written.

### 6. `billing_contact` (12) and `communication_contact` (11) — handed to this lane
- `billing_contact` holds payer contacts (names, emails, phones). Read by 10 files, including the email composer's recipient
  suggestions that every seat uses; written by the billing profile section and the Billing Contact Directory.
- **Decision**: either (a) reads stay open to every seat that can compose email and writes go to the finance gate, or (b) reads move
  to the finance gate and the composer stops suggesting billing contacts to other seats. I recommend (a). `communication_contact`
  follows the inbox PR (section 1).

## C. Left for your decision, with the screen that decides it

| Table | Why it is not in PR 1 |
|---|---|
| `invoice_pending_payment` (15) | Read by `InvoiceDrawer` (through `v_invoice_pending_payment`, a security-invoker view), which opens from the resident Billing tab (`PaymentHistory`, `EmailReceiptDialog`) and from `FinanceReports`. Locking it would blank that panel for seats outside the gate. Decide together with `accounting_payment`. |
| `partner_facility` (0) | Not unused: the Partner Facilities page (`/partner-facilities`, grant `Facilities:partner-facilities`) reads and writes it. Needs a decision on who may edit partner homes. |
| `bed_lease_facility` (19) | CLAUDE.md records the owner decision that the bed-lease screens are ungated. Not extended. |
| `invoice_line_item`, `accounting_customer`, `accounting_invoice` reads | Same figures as invoices; invoice reads are open on purpose (IT System Health shows totals). Decide together. |
| `billing_audit_log`, `billing_flag`, `billing_flag_group`, `billing_entity`, `activity_log` | Who reads the audit trail, who edits flag definitions. |
| `facility_lease`, `facility_lease_payment`, `facility_utility_account`, `facility_maintenance`, `facility_service_contract`, `facility_insurance_policy`, `facility_association`, `facility_document` | Care-home Operations tab. Lease amounts: which roles? The budget page also reads them. |
| `task_comment`, `task_event` | Reads already follow task visibility; updates with a `true` check are open. |
| `app_config`, `holidays`, `document_template`, `title22_condition`, `llc_sender`, `backfill_plan`, `user_coverage`, `transport_driver`, `pay_portal_client_error` | Read-open on purpose; writes already gated. |

Not in this lane (other chat): `ai_query_log`, `resend_inbound_webhook_log`, `impersonation_log`, `security_alert`, the help desk,
`task_reassignment_request`, `lic602/603/625_*`, and the leftover TRUNCATE / REFERENCES / TRIGGER cleanup.
