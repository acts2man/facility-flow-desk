# RLS ops lane: what is done, and plans for what is not (nothing in section B or C is built)

Refreshed 2026-11-26 for the owner. Tags: **[VERIFIED]** read from live or from the code today, **[REPORTED]** told to me,
**[INFERRED]** my reading.

## 0. Done and proven on live

### PR 1 (#1199), merged and applied as `20261126015100_rls_ops_safe_now` (automated deploy) [VERIFIED 2026-11-26]
- **13 money tables** (`bank_account`, `bank_transaction`, `bank_payment_match`, `bank_statement_balance`, `transaction_allocation`,
  `payment_allocation`, `cash_allocation_rule`, `disbursement_batch`, `disbursement_entry`, `vendor_rule`, `intercompany_reason`,
  `invoice_sequence`, `budget_alert`): read and write for the finance seats only (`can_use_billing_money_tables()`).
- `llc` and `expense_category`: reads open, writes gated. `llc_audit_log`: editors read and append. `ai_knowledge`, `overage_request`:
  service role only. `pni_payment`, `staff_loan_event`: reads on the finance gate.
- **Gap 1 closed:** the Team Lead (`compliance_manager`) is out of the shared money function, so it is out of every table that shares it.
- `guard_payment_not_income_coded()` runs as owner and has PUBLIC / signed-out execute removed.
- **Proven when (post-merge check, run live):** both Team Leads and both placement agents read 0 rows of all six sampled money tables; the
  accounting manager, app manager, executive director and office manager read every row (15,672 / 16 / 101 / 272 / 44 / 3,743).
- The leftover TRUNCATE / REFERENCES / TRIGGER rights on all of these tables were revoked by the people-lane PRs (#1191 and #1201).

### PR 2 (this follow-up), `..._rls_ops_followup_invoice_sequence_billing_contact` (draft, not merged)
- **`invoice_sequence` is closed to nobody** through the API: the four finance-seat policies are dropped and the table privileges are taken from
  the signed-in role. The only code that uses it is `claim_invoice_number(text, integer)`, called by `claim_invoice_number(uuid, uuid, date, ...)`
  (the one the app calls). Both are SECURITY DEFINER, owned by `postgres`, which owns the table and bypasses row security, so invoicing keeps
  working. The local proof shows it on a throwaway database [VERIFIED]; the rolled-back live run as a real accounting manager has **not been run yet**.
- **`billing_contact`:** reads = the finance gate OR a seat that can compose email (can open `/communications`); writes = the finance gate.
  All 8 active logins can compose, so none loses the READ today. Both Team Leads and both placement agents lose the WRITE.
  A caregiver, Home Director or Home Admin without a Communications grant can no longer read the contacts. [INFERRED from the code and the local proof; the live proof will confirm the 8 real seats]
- **Side effect to know:** a placement agent can no longer ADD a billing contact from a resident's Billing tab (they can still pick one).

## A. Findings and proposals that need a decision (not built)

### New: the invoice-number functions are callable by any signed-in login [VERIFIED 2026-11-26]
Both `claim_invoice_number` functions are SECURITY DEFINER and `authenticated` holds EXECUTE. The two-argument one only burns a number (a gap
in the sequence); the nine-argument one also creates a DRAFT invoice for a facility and customer the caller names. The people-lane PR #1198
revoked signed-OUT access to 30 owner-rights functions; I did not see these two in its list, so signed-IN logins who are not finance seats can still call them [INFERRED from the PR title; the grants above are VERIFIED].
- **Smallest fix:** add a check at the top of each function (`if not public.can_use_billing_money_tables() then raise exception ... '42501'`),
  keeping the signature and the body. **Needs your decision** (it changes who may start an invoice: today a Home Director could).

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

### Login counts not reconciled
This session reads 16 profiles, 8 active, 2 Team Leads (live `user_profile` joined to `functional_assignment`). The people-lane session
reported 21 active and 10 Team Leads; its query was not shown. Until it is, "no active login holds X" is only true of these 8.

## B. Table families that need a screen change first (plans only)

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
  the gate. The `trg_guard_payment_not_income_coded` trigger already runs as owner (PR 1).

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

## C. Left for your decision, with the screen that decides it

| Table | Why it is not built |
|---|---|
| `invoice_pending_payment` (15) | Read by `InvoiceDrawer` (through `v_invoice_pending_payment`, a security-invoker view), which opens from the resident Billing tab (`PaymentHistory`, `EmailReceiptDialog`) and from `FinanceReports`. Locking it would blank that panel for seats outside the gate. Decide together with `accounting_payment`. Owner decision 2026-11-26: leave as is. |
| `partner_facility` (0) | Not unused: the Partner Facilities page (`/partner-facilities`, grant `Facilities:partner-facilities`) reads and writes it. Owner decision 2026-11-26: leave as is. Needs a decision on who may edit partner homes. |
| `bed_lease_facility` (19) | CLAUDE.md records the owner decision that the bed-lease screens are ungated. Not extended (owner decision 2026-11-26). |
| `invoice_line_item`, `accounting_customer`, `accounting_invoice` reads | Same figures as invoices; invoice reads are open on purpose (IT System Health shows totals). Decide together. |
| `billing_audit_log`, `billing_flag`, `billing_flag_group`, `billing_entity`, `activity_log` | Who reads the audit trail, who edits flag definitions. |
| `facility_lease`, `facility_lease_payment`, `facility_utility_account`, `facility_maintenance`, `facility_service_contract`, `facility_insurance_policy`, `facility_association`, `facility_document` | Care-home Operations tab. Lease amounts: which roles? The budget page also reads them. **`facility_lease` decided 2026-12-02 and built in `20261203140000_facility_lease_role_gate.sql`** (write: the three payout seats; read: those plus accounting_manager and resident_services_coordinator; Reserve Planning shows anyone else only "Reserve planning is not available for your role.", because get_reserve_targets would otherwise return 1 home instead of 29 to them); `facility_lease_payment` is #1288; the rest of the row is still open. |
| `task_comment`, `task_event` | Reads already follow task visibility; updates with a `true` check are open. |
| `app_config`, `holidays`, `document_template`, `title22_condition`, `llc_sender`, `backfill_plan`, `user_coverage`, `transport_driver`, `pay_portal_client_error` | Read-open on purpose; writes already gated. |

Not in this lane (the people-lane session): `ai_query_log`, `resend_inbound_webhook_log`, `impersonation_log`, `security_alert`, the help desk,
`task_reassignment_request`, `lic602/603/625_*`, and the leftover TRUNCATE / REFERENCES / TRIGGER cleanup (merged as #1191 and #1201).
