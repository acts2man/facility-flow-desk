# MVP Week 1 Plan — Bank Reconciliation Go-Live

**Date:** 2026-05-06
**Branch:** `claude/connect-sac-crm-repo-vdE32`
**Roadmap reference:** [`docs/reconciliation-roadmap.md`](./reconciliation-roadmap.md)
**Audit reference:** [`docs/reconciliation-audit.md`](./reconciliation-audit.md)

## Context

The Sacramento Senior Care CRM is **greenfield**: nothing in the system is live, no real residents/invoices/transactions exist, and no real users are doing daily work in it. The goal is to begin **using the CRM for real bookkeeping starting next week**. This plan describes the smallest end-to-end slice required to import bank activity, code it, and reconcile a month — nothing more. Every "nice to have" is deferred. Section 6 of the roadmap has been fully resolved (locked 2026-05-06), so all decisions referenced below are settled.

## Scope

**In scope (this week):**
- A. Phase 0 P0 fixes (LLC isolation + schema cleanup + cross-LLC guard)
- B. Phase 1 ingestion — unified pipeline + CSV import + manual entry + backfill via same path
- C. Phase 3 cleanup — retire double-entry GL stack and dormant flows BEFORE building new UX on top
- D. Phase 2 minimal reconciliation workspace (per-row reconcile + variance + Reconcile button)
- E. Cardholder receipts wiring (mostly built, just needs to be plumbed in)

**Plaid status update (2026-05-06):** Plaid is closer to availability than originally assumed. Adjusted execution: CSV (B.2) still ships first because Plaid is not yet live, but Plaid (Phase 1.3) is **bumped up the queue** — start as soon as credentials are available and run it **in parallel with later MVP work** (e.g. C/D/E). Manual entry (B.3) is retained but reframed as a **safety net only** for Plaid outages and one-off corrections, not the primary entry path. Build Plaid to match CSV's exact data shape — do not let it diverge.

**Out of scope (this week):**
- Plaid integration (CSV only at launch — resolution #3; see Plaid status note above for the timing change)
- OFX/QFX support (resolution #4)
- Period lock entity + enforcement (deferred to before first month-end)
- Reconciliation report PDF (deferred to before first month-end)
- Comprehensive audit trail (deferred — wire alongside if cheap)
- Internal-transfer auto-classifier (deferred to Phase 2 polish)
- Multi-invoice payment splits (Phase 4)
- `paired_transaction_id` disambiguation (Phase 2 polish)

---

## A. Phase 0 P0 fixes

### A.1 — Multi-LLC leak on `/transaction-reconciliation`

- **Scope:** `TransactionReconciliation.jsx` currently lists `BankTransaction` rows globally with no `llc_id` filter. A user with the wrong LLC selected can mark another LLC's transactions reconciled. Add `llc_id` scoping consistent with the rest of the finance pages (gate on `LLCContext.selectedLLCId`, `enabled: !!selectedLLCId && selectedLLCId !== "all"`).
- **Files to change:**
  - `src/pages/TransactionReconciliation.jsx` — list query (the `BankTransaction.list/filter` call near top of page; audit cited line 59 — verify before edit).
  - Spot-check `src/pages/ExpenseCoding.jsx` (audit cited line 452) and `src/pages/CodedTransactions.jsx` for the same pattern; fix in one pass if any are unscoped.
- **Order of operations:**
  1. Read `LLCContext` import pattern from a known-good page (e.g. `FinanceReconciliation.jsx`).
  2. Add `selectedLLCId` consumption to `TransactionReconciliation.jsx`.
  3. Add `llc_id` filter to the BankTransaction Promise.all list call.
  4. Add `enabled` guard / loading state when no LLC selected.
  5. Repeat for any other unscoped finance page found.
- **Smallest possible diff:** Add three lines per page — `useLLCContext()` hook usage, a filter clause in the query, and an `enabled` guard. No structural rewrite.
- **Test scenarios:**
  - Log in as a user with access to two LLCs; select LLC A; navigate to `/transaction-reconciliation`; confirm zero LLC B rows visible.
  - Switch to LLC B; confirm only LLC B rows.
  - Select "all LLCs" (admin) and confirm both visible.
  - Repeat at `/expense-coding` and `/coded-transactions`.
- **Estimated time:** 1.5h

### A.2 — Schema drift cleanup (REMOVE GL-related fields)

- **Scope:** Per resolution #1, GL is being retired. Remove all GL-related fields from schema (rather than adding columns to make code paths whole). Also collapse `BankTransaction.status` enum to `pending_coding | coded | reconciled` only — drop `'approved'`. Align `VendorRule.jsonc` to runtime usage (`vendor_name`, `expense_category_id`, `default_allocation_percentage`, `is_active`, `allocation_rules`) per audit §1 entity prose.
- **Files to change:**
  - `base44/entities/TransactionAllocation.jsonc` — remove `gl_code`.
  - `base44/entities/BankTransaction.jsonc` — remove `posted_to_gl`, `gl_transaction_id`, `posted_at`. Remove `'approved'` from the status enum.
  - `base44/entities/VendorRule.jsonc` — replace declared schema (`vendor_name_pattern`, `suggested_gl_code`, `suggested_facility_id`, `confidence`) with runtime fields (`vendor_name`, `expense_category_id`, `default_allocation_percentage`, `is_active`, `allocation_rules`).
  - Any reader/writer that references the removed fields. Per audit, `postBankTransactionToGL/entry.ts` is the main one but is being deleted entirely in C.3, so coordinate the order.
- **Order of operations:**
  1. Confirm `postBankTransactionToGL` is deleted (or scheduled for deletion in this same PR cycle) so removed fields don't break a remaining caller.
  2. Edit `TransactionAllocation.jsonc` — drop `gl_code`.
  3. Edit `BankTransaction.jsonc` — drop the three GL fields and `approved` enum value.
  4. Edit `VendorRule.jsonc` — overwrite to match runtime.
  5. Grep for any remaining references to the removed fields and clean them up (e.g. UI that displayed `posted_at`).
  6. Smoke-test VendorRule create/read round-trip and BankTransaction status transitions.
- **Smallest possible diff:** Pure schema deletions where possible; one schema rewrite for VendorRule.
- **Test scenarios:**
  - Create a VendorRule via `VendorRules.jsx`; round-trip read/write succeeds.
  - Run `autoCodeTransaction` against a seeded BankTransaction; allocations match the rule.
  - Confirm `BankTransaction.status` only accepts `pending_coding`, `coded`, `reconciled`.
- **Estimated time:** 2h (schema edits cheap; grep + cleanup is the bulk of the work)

### A.3 — Cross-LLC miscoding guard

- **Resolved cardholder LLC scope (2026-05-06):** ONE card → ONE LLC. Cardholders may serve multiple homes/facilities **within** their single LLC, never across LLCs. Inspection of `/cardholders` confirms the pattern (e.g. Vita Bella → 3 facilities in Vita Bella Elderly Care LLC; Villa Natomas → 1 facility in Villa Natomas Elderly Care LLC). Implementation rules:
  - `BankAccount.llc_id` is the source of truth for a transaction's LLC.
  - At the time facilities are added to a `CardHolder` (in cardholder admin UI), validate every `CardHolder.facility_ids` entry resolves to the same `LLC` as the cardholder's `BankAccount`. Reject the add if not.
  - At receipt-submission time, reject any split whose `facility_id` is outside `CardHolder.facility_ids`.
  - Leave a single inline code comment at the validator (e.g. `// SCOPE: one cardholder = one LLC. Relax here if a future cross-LLC cardholder is ever needed.`) so the future relaxation point is obvious. Do not pre-build for a multi-LLC cardholder — not expected.
- **Scope:** Wire the existing-but-uncalled `validateAndCodeTransaction` function into both write paths (`ExpenseCoding.jsx` save and `EditCodingModal.jsx` save). Server-side guard rejects allocations whose `Facility.llc_id` differs from the parent `BankAccount.llc_id`. Same guard reused by E.3 receipt submission.
- **Files to change:**
  - `base44/functions/validateAndCodeTransaction/entry.ts` — confirm guard is correct; minor adjustments if needed.
  - `src/pages/ExpenseCoding.jsx` — replace direct `BankTransaction.update` + `TransactionAllocation.bulkCreate` with a call to `validateAndCodeTransaction`. Audit cited save path around lines 278–285.
  - `src/components/transactions/EditCodingModal.jsx` — same swap on the re-coding save path. Audit cited lines 191–201.
- **Order of operations:**
  1. Read `validateAndCodeTransaction/entry.ts` end to end; confirm input contract.
  2. Replace the direct write block in `ExpenseCoding.jsx` with `base44.functions.validateAndCodeTransaction(...)`.
  3. Mirror the change in `EditCodingModal.jsx`.
  4. Surface server errors as a toast in both UIs.
- **Smallest possible diff:** Two call-site swaps; no new UI.
- **Test scenarios:**
  - Create a `BankTransaction` on LLC A's BankAccount; in ExpenseCoding, attempt to assign a Facility belonging to LLC B → save rejected with clear error.
  - Re-coding via `EditCodingModal` triggers same rejection.
  - Same-LLC coding still saves cleanly.
- **Estimated time:** 2h

**Phase A subtotal: 5.5h**

---

## B. Phase 1 ingestion (minimal)

### B.1 — `importBankTransaction` unified pipeline

- **Scope:** One backend function used by every ingestion path (CSV, manual, future Plaid). Computes a stable fingerprint, dedupes, sets `status = 'pending_coding'`, normalizes sign (positive=inflow, negative=outflow per resolution #13), and creates the `BankTransaction` row. Derives `llc_id` from `BankAccount.llc_id`. Calls `autoCodeTransaction` after creation (resolution #7 = KEEP).
- **Files to create:**
  - `base44/functions/importBankTransaction/index.js` (or `entry.ts` — match repo convention; audit shows `.ts` for backend functions).
- **Files to change:**
  - `base44/functions/promoteFeedTransaction/entry.ts` — refactor to delegate to the new pipeline (sets the precedent for Plaid later). For MVP this is optional polish but ideally collapse now to avoid drift.
- **Fingerprint:** `(bank_account_id, transaction_date, amount, sha256(description), external_id_or_null)`. Existing-row hit returns existing id with a `duplicate=true` flag.
- **Order of operations:**
  1. Define fingerprint helper (small inline function or shared util).
  2. Implement create path: validate input → dedup check → fingerprint → derive `llc_id` from BankAccount → set `status='pending_coding'` → write.
  3. After successful write, invoke `autoCodeTransaction` (best-effort; do not fail the import on auto-code failure).
  4. Refactor `promoteFeedTransaction` to call this function.
- **Smallest possible diff:** New file; `promoteFeedTransaction` shrinks to a thin adapter.
- **Test scenarios:**
  - Same logical row imported twice → second call returns `duplicate=true`, no second row created.
  - Sign normalization: positive amount with no override is inflow; negative is outflow.
  - llc_id correctly derived from BankAccount.
  - Auto-code fires when a matching VendorRule exists.
- **Estimated time:** 4h

### B.2 — CSV import wizard

- **Scope:** BankAccount-first flow. User selects target `BankAccount`, uploads CSV, maps columns (with per-account memory of last-used mapping), picks date format from a list with live preview, sees a pre-commit preview of N rows including detected duplicates, then commits — every row routes through `importBankTransaction`.
- **14-account bulk-upload note:** Inspection of the live CRM shows **14 bank accounts** already configured across the LLCs. Monthly reconciliation will involve up to 14 CSVs at once. The single-file wizard is sufficient for week 1 launch, but a **multi-file affordance** (drop N CSVs, auto-route each to its `BankAccount` by saved mapping or filename heuristic) should be the next iteration on this page once the system is live. Flag in the page footer / TODO; not blocking for MVP.
- **Files to create:**
  - `src/pages/BankImport.jsx` — wizard page.
  - `src/components/finance/import/` — supporting step components (uploader, column mapper, date format picker, preview table).
  - Backend helper for CSV parse (or inline in `importBankTransaction` — prefer separate parser function for testability).
- **Files to change:**
  - `base44/entities/BankAccount.jsonc` — add `import_mapping_template` JSON field for per-account mapping memory.
  - Router config to register `/bank-import` route.
- **Order of operations:**
  1. Add schema field for mapping memory.
  2. Build CSV parse helper (PapaParse or similar; if dep not present, simple split-and-quote-aware parser).
  3. Build wizard page with linear steps: Account → Upload → Map → Preview → Commit.
  4. On commit, iterate rows, call `importBankTransaction` for each, accumulate counts (created vs duplicates).
  5. Persist mapping back to BankAccount on success.
- **Smallest possible diff:** Mostly new code; one schema add.
- **Test scenarios:**
  - Upload a Wells Fargo Checking CSV; map columns; preview shows correct sign on a sample debit and a sample credit.
  - Re-upload same CSV → preview flags all rows as duplicates; commit creates zero new rows.
  - Save mapping; on next upload for same `BankAccount`, mapping auto-populates.
  - Date format selector — picking the wrong format makes preview dates obviously wrong; user can correct before commit.
- **Estimated time:** 8h

### B.3 — Manual single-transaction entry

- **Scope:** Small modal that captures `bank_account_id`, `transaction_date`, `amount`, `description` and calls `importBankTransaction` with a single row. Surfaced from `BankAccounts.jsx` and from the reconciliation workspace toolbar.
- **Files to create:**
  - `src/components/finance/ManualBankTransactionDialog.jsx`.
- **Files to change:**
  - `src/pages/BankAccounts.jsx` — add "Add transaction" action.
  - `src/pages/TransactionReconciliation.jsx` — add toolbar button.
- **Order of operations:**
  1. Build dialog with form + validation.
  2. Wire submit to `importBankTransaction`.
  3. Surface from both entry points.
- **Smallest possible diff:** One new component, two small additions.
- **Test scenarios:**
  - Manual entry creates a `BankTransaction` in `pending_coding` with correct sign.
  - Same row entered twice → second is flagged as duplicate.
- **Estimated time:** 2h

### B.4 — Backfill via B.2

- **Scope:** No separate "historical" mode. Importing 6 months of historical CSV uses the same wizard, same fingerprint, same dedup. Documented behavior — no code work beyond what B.2 already provides.
- **Files to change:** None.
- **Order of operations:**
  1. Document in user-facing release notes that backfill = same wizard.
  2. Run end-to-end smoke: import 6 monthly CSVs in sequence; verify no duplicates, no skips.
- **Smallest possible diff:** Zero.
- **Test scenarios:**
  - Six sequential monthly imports → no cross-month duplicates, total row count matches sum of file row counts.
  - 1000-row CSV completes in acceptable time (<60s target).
- **Estimated time:** 0.5h (smoke test only)

**Phase B subtotal: 14.5h**

---

## C. Phase 3 cleanup (BEFORE reconciliation workspace — clean code first)

### C.1 — Retire GL entities

- **Scope:** Delete the four entity definitions per resolution #1.
- **Files to delete:**
  - `base44/entities/JournalEntry.jsonc`
  - `base44/entities/JournalLine.jsonc`
  - `base44/entities/FinancialLedger.jsonc`
  - `base44/entities/GeneralLedgerTransaction.jsonc`
- **Order of operations:** Delete only after C.2 readers are migrated. Otherwise the migrated readers may reference removed entities at deploy time.
- **Smallest possible diff:** Four file deletions.
- **Test scenarios:** Repo `grep` for each entity name returns zero hits in `src/` and `base44/functions/` after C.2 + C.3 land.
- **Estimated time:** 0.5h (mechanical, blocks on C.2/C.3)

### C.2 — Migrate readers off ledger sources

- **Scope:** Rewire every reader to compute from `BankTransaction` + `TransactionAllocation` (or `AccountingInvoice` for AR-side reports).
- **Files to change:**
  - `src/pages/ExecutiveOverview.jsx` — ledger card → BankTransaction-derived totals (audit cited line 61).
  - `src/pages/FinancePLReport.jsx` — was reading `GeneralLedgerTransaction` + `ChartOfAccounts` (audit cited lines 30, 41); rewrite to aggregate `TransactionAllocation` × `ExpenseCategory`.
  - `src/pages/FinanceExport.jsx` — redesign columns for the simplified model (resolution #14 — no legacy consumer to preserve). Audit cited line 73 (BankReconciliation read).
- **Order of operations:**
  1. ExecutiveOverview ledger card first (lowest blast radius).
  2. FinancePLReport (largest rewrite — define column shape).
  3. FinanceExport last (depends on shape decisions in FinancePLReport).
  4. After all three render correctly, proceed to C.3.
- **Smallest possible diff:** Per page, replace the ledger query with a BankTransaction+TransactionAllocation aggregation; keep visual layout intact.
- **Test scenarios:**
  - Seed a small dataset: 3 BankTransactions across 2 facilities with allocations; verify ExecutiveOverview totals match.
  - FinancePLReport renders with correct revenue (from invoices) and expenses (from allocations) per facility.
  - FinanceExport CSV contains expected columns with no GL references.
- **Estimated time:** 6h

### C.3 — Deletes and dormant code paths

- **Scope:** Hard-delete code that is now dead. Includes cash-undeposited flow (resolution #12), the duplicate notification function (consolidated in E), and overlapping reconciliation pages (resolution #2).
- **Files to delete:**
  - `base44/functions/postBankTransactionToGL/` (entire dir)
  - `base44/functions/triggerUnpositedFundsAlert/` (entire dir)
  - `base44/functions/checkUnpositedFundsMatch/` (entire dir)
  - `src/pages/FinanceGL.jsx`
  - `src/components/finance/BankMatchingTab.jsx` (path confirmed via grep)
  - `src/pages/FinanceReconciliation.jsx` (the `/finance-reconciliation` page)
  - The four GL entity JSONCs (per C.1)
  - `base44/functions/notifyCardHolderContacts/` (path confirmed via grep — handled in E.2)
- **Order of operations:**
  1. Run grep for each path; confirm no remaining references in routing, imports, or function-to-function calls.
  2. Remove route registrations from `src/App.jsx` (or wherever the router lives).
  3. Delete files.
  4. Re-run grep; confirm zero remaining references.
  5. Build to confirm no broken imports.
- **Smallest possible diff:** Mechanical deletions and route removals.
- **Test scenarios:**
  - `grep -r "BankMatchingTab\|FinanceGL\|FinanceReconciliation\|postBankTransactionToGL\|triggerUnpositedFundsAlert\|checkUnpositedFundsMatch\|notifyCardHolderContacts" src/ base44/` returns zero hits.
  - Build succeeds.
  - Smoke test: code, reconcile, P&L, exec overview all render.
- **Estimated time:** 2h

### C.4 — N/A

- `FinancialLedger` rows: **N/A** per resolution #11 (verified empty in production). No migration script required.

**Phase C subtotal: 8.5h**

---

## D. Phase 2 minimal reconciliation

### D.1 — Confirmed canonical: `/transaction-reconciliation`

Per resolution #2. `/finance-reconciliation` and `BankMatchingTab` deleted in C.3.

### D.2 — Workspace minimum

- **Scope:** Add to the canonical reconciliation page:
  - Per-row reconcile checkbox (already present per audit; verify and keep).
  - Statement opening balance input.
  - Statement closing balance input.
  - Computed variance display: `variance = opening + coded_inflows − coded_outflows − closing_balance` (where `coded_inflows`/`outflows` are sums over the period's coded BankTransactions).
  - "Reconcile Period" button — enabled only when `variance == 0`. On click, marks all in-period coded transactions as `reconciled=true`, sets `reconciled_at` and `reconciled_by_user_id`, and creates a `BankReconciliation` header row.
- **Files to change:**
  - `src/pages/TransactionReconciliation.jsx` — add header section with statement balance inputs + variance card + Reconcile button.
- **Files to create:**
  - `src/components/finance/ReconciliationVarianceCard.jsx` — small presentational component.
- **Order of operations:**
  1. Add controlled state for opening/closing balance inputs (persist to local component state for now; later migrate to BankReconciliation draft row).
  2. Compute variance reactively from in-period transactions.
  3. Build the variance card.
  4. Add Reconcile Period button with `disabled={variance !== 0}`.
  5. On click, batch-update transactions and create BankReconciliation header.
- **Smallest possible diff:** One page edit + one new component.
- **Test scenarios:**
  - With a known seed: enter opening $0, closing matches sum of coded transactions → variance shows $0 → button enabled.
  - Introduce $0.01 discrepancy → button disabled, variance shown clearly.
  - Click Reconcile → all in-period transactions flip to `reconciled`, BankReconciliation header written, page refreshes to read-only state for the period.
- **Estimated time:** 5h

**Deferred — call out explicitly, do NOT build this week:**
- **Period lock entity + enforcement** — defer until before first month-end close. For week 1, the `reconciled` boolean alone is sufficient guard.
- **Reconciliation report PDF (4.4)** — defer until before first month-end close.
- **Comprehensive audit trail (2.1)** — defer; field stamps (`coded_by_user_id`/`coded_at`/`reconciled_by_user_id`/`reconciled_at`) are sufficient for week 1.

**Phase D subtotal: 5h**

---

## E. Cardholder receipts wiring

### E.0 — Multi-facility / multi-category receipt splits (HARD REQUIREMENT)

- **Resolved (2026-05-06):** The current `ReceiptSubmission.jsx` allows only ONE facility per receipt. The business owner has confirmed this is **insufficient**. Receipts MUST support splits across multiple facilities AND/OR multiple expense categories. Hard requirement, not a future enhancement.
- **Scope:**
  - Each `ReceiptPending` submission produces **one or more allocation rows**, each carrying its own `facility_id` + `expense_category_id` + `amount`.
  - All rows share the parent `BankTransaction` and `ReceiptPending`.
  - `facility_id` is constrained to `CardHolder.facility_ids` (per A.3 LLC scope rule).
- **Split UI behavior:**
  - **Default:** 1 split (one facility, one category) — most common case, no extra UI burden for the simple receipt.
  - **"Add another split" button:** unlimited additional splits, no hard cap.
  - **Per-split input mode:** EITHER dollar amount OR percentage. Dollar is the **default** (most natural for receipt-level splitting). A toggle lets the user switch to percentage input mode per submission (useful for recurring/known-ratio expenses).
  - **Internal storage:** always normalize to dollar amounts on save. Percentage is a UI affordance only.
  - **Hard validation:** sum of all splits must equal the transaction total **exactly to the cent**. Show a running total + delta as the user edits — block submit when delta ≠ $0.00.
  - **Facility picker per row:** restricted to `CardHolder.facility_ids`.
  - **Category picker per row:** all active `ExpenseCategory` rows.
- **Files to change/create:**
  - `src/pages/ReceiptSubmission.jsx` — replace single-facility input with the splits array UI; add per-row facility/category/amount controls; add running-total + delta indicator; add the dollar/percentage toggle.
  - `base44/entities/ReceiptPending.jsonc` — confirm or add a `splits` array field (or use a shape compatible with existing `TransactionAllocation` rows; prefer the latter so submission-time storage matches what E.3 will write).
- **Order of operations:** This change is foundational to E.3 — implement the data shape (E.0) before E.3 wiring.
- **Test scenarios:**
  - Single split (default): one facility, one category, full amount → save succeeds, one TransactionAllocation row written on approve (E.4).
  - Two facilities, one category: two splits summing to total → save succeeds, two allocation rows written.
  - One facility, two categories: same.
  - Combined: 3 splits across 2 facilities × 2 categories, summing to cent → save succeeds.
  - Sum off by $0.01 → submit blocked, delta indicator shows -$0.01.
  - Percentage mode: 60% / 40% on a $100 transaction → stored as $60.00 / $40.00; verify rounding-to-cent behavior on awkward amounts (e.g. $100.01 split 50/50 → 50.00 / 50.01 with last-row remainder rule).
  - Facility outside `CardHolder.facility_ids` → cannot be selected (picker filters them out).
- **Estimated time:** 5h (was 0h — this is the new work)

### E.1 — Wire `parseCardLastFour` into import

- **Scope:** In `importBankTransaction` (B.1), call `parseCardLastFour` on the description and populate `BankTransaction.card_last_four`. Replaces the hard-coded `card_last_four: null` currently in `promoteFeedTransaction/entry.ts:45` (per audit roadmap probe). Once delegated to `importBankTransaction`, this single call covers every ingestion path.
- **Files to change:**
  - `base44/functions/importBankTransaction/...` — invoke `parseCardLastFour` during normalization step.
- **Order of operations:**
  1. After fingerprint computation, call parseCardLastFour on description.
  2. Set `card_last_four` on the row before write.
- **Smallest possible diff:** Two added lines in the importer.
- **Test scenarios:**
  - Import a row with description "AMAZON.COM ...XXXX1234" → BankTransaction has `card_last_four = '1234'`.
  - Import a row with no card pattern → `card_last_four` remains null.
- **Estimated time:** 1h

### E.2 — Consolidate notification

- **Scope:** Per resolution #10, consolidate to a single notification function. Delete `notifyCardHolderContacts` (handled in C.3); keep `sendReceiptNotification`. After E.1 sets `card_last_four`, call `sendReceiptNotification` from `importBankTransaction` if a matching active `CardHolder` exists.
- **Files to change:**
  - `base44/functions/importBankTransaction/...` — invoke `sendReceiptNotification` after BankTransaction create when card_last_four is set and matches a CardHolder.
- **Files to delete:** `base44/functions/notifyCardHolderContacts/` (already in C.3 list).
- **Order of operations:**
  1. After write, look up CardHolder by card_last_four + llc_id.
  2. If found and active, call sendReceiptNotification.
  3. Idempotency guard — do not re-notify if a `ReceiptPending` already exists for the BankTransaction.
- **Smallest possible diff:** One conditional block in importer.
- **Test scenarios:**
  - Import card transaction → ReceiptPending row created, exactly one email + one SMS fire.
  - Re-import same row (dedup hit) → no new ReceiptPending, no second notification.
- **Estimated time:** 2h

### E.3 — On `ReceiptPending → submitted`, propagate to BankTransaction

- **Scope:** When a cardholder submits a receipt (`ReceiptPending.status='submitted'` with one or more splits per E.0), create **N TransactionAllocation rows** (one per split), each carrying its own `facility_id` + `expense_category_id` + `amount`. Move the parent `BankTransaction` to `coded` only after all allocations write successfully (atomic — partial commit not allowed). Recommended path: create allocations on **approve** (E.4), not on submit, so a rejected receipt leaves no allocation residue. State remains `submitted` until approval.
- **Files to create:**
  - `base44/functions/onReceiptSubmitted/entry.ts` — invoked from `ReceiptSubmission.jsx` save path (or via entity hook if Base44 supports it).
- **Files to change:**
  - `src/pages/ReceiptSubmission.jsx` — call new function after `ReceiptPending.update` to `submitted`.
- **Order of operations:**
  1. Build the backend function: load ReceiptPending, validate fields, create TransactionAllocation, update BankTransaction status.
  2. Wire it into `ReceiptSubmission.jsx` save.
  3. Use `validateAndCodeTransaction` under the hood so cross-LLC guard from A.3 still applies.
- **Smallest possible diff:** One new function + one call site change.
- **Test scenarios:**
  - Cardholder submits with category + facility → TransactionAllocation row created, parent BankTransaction.status='coded'.
  - Cross-LLC mismatch (cardholder picks a facility outside the BankAccount's LLC) → rejected.
- **Estimated time:** 3h

### E.4 — Approval / rejection admin UI

- **Scope:** Build an admin page where accounting reviews submitted receipts. Uses existing `approved_by`, `approved_at`, `rejection_reason` fields on `ReceiptPending`. On reject, parent BankTransaction stays `pending_coding`; on approve, the receipt is final. (For MVP, approval is manual confirmation; if business prefers auto-approve on submit, this whole step collapses to "all submits are approved".)
- **Files to create:**
  - `src/pages/ReceiptApproval.jsx` — list submitted ReceiptPending rows, with approve/reject actions.
- **Files to change:**
  - `src/components/finance/ReceiptsPendingWidget.jsx` — link to the new page.
  - Router registration.
- **Order of operations:**
  1. Build list page filtered to `status='submitted'`.
  2. Approve action: set `approved_by`, `approved_at`.
  3. Reject action: set `status='rejected'`, capture `rejection_reason`, revert parent BankTransaction TransactionAllocation if E.3 already created one (or alternatively, only create allocation on approve — this is the cleaner design and is recommended).
  4. Wire widget link.
- **Smallest possible diff:** One new page; small widget edit.
- **Test scenarios:**
  - Submit a receipt → appears in ReceiptApproval list → approve → ReceiptPending.status='approved', BankTransaction stays coded.
  - Submit → reject with reason → parent BankTransaction returns to pending_coding (or never left, depending on design choice in step 3) and cardholder is notified.
- **Estimated time:** 3h

**Phase E subtotal: 14h** (was 9h — added 5h for E.0 multi-split UX). Lower bound 12h if percentage-mode toggle is deferred to a follow-up; upper bound 14h with full UX polish.

---

## Footer

### Total estimated hours

| Phase | Subtotal |
|---|---|
| A. Phase 0 P0 fixes | 5.5h |
| B. Phase 1 ingestion | 14.5h |
| C. Phase 3 cleanup | 8.5h |
| D. Phase 2 minimal reconciliation | 5h |
| E. Cardholder receipts wiring | 14h |
| **Total** | **47.5h** |

This is roughly 1–1.25 developer-weeks of focused work, with no slack for surprises. Real-world experience says budget 55–65h to land all of it cleanly with smoke testing. The E section grew because the multi-facility/multi-category split UX (E.0) is now a hard requirement rather than a future enhancement.

### Critical path

The minimum chain that must complete in order:

1. **A.1** (LLC leak) — security blocker.
2. **A.2** (schema cleanup) — must precede B.1 because importer relies on clean schema and the unified status enum.
3. **B.1** (unified pipeline) — every other ingestion path delegates to it.
4. **B.2** (CSV wizard) — primary business need.
5. **C.1 + C.2 + C.3** (retire GL) — must land before D.2 because D.2 builds new UX and we don't want to maintain the old reconciliation pages in parallel.
6. **D.2** (workspace minimum) — required to actually reconcile a month.

A.3 can run parallel to B.* once A.2 is done. E.* depends on B.1 and can run parallel to C.* and D.2.

**Blockers:**
- C.1 cannot land until C.2 is complete (readers must be migrated before entities are deleted).
- D.2 should not start until C.3 deletes the overlapping reconciliation pages — otherwise users see two competing UIs.
- E.3 depends on A.3 (uses `validateAndCodeTransaction` under the hood).

### "Good enough" cut points if time is tight

In priority order — first cut first:

1. **Defer E.0 percentage-mode toggle.** Ship E.0 with dollar-amount input only. The percentage path is genuinely useful for recurring/known-ratio expenses but not month-1 critical. Saves ~2h. Splits still work — users just type the dollars.
2. **Defer E.4 (approval UI).** Auto-approve on submit. ReceiptPending submission goes straight to coded BankTransaction. Saves ~3h. Accounting can review via the existing ReceiptsPendingWidget without dedicated approve/reject buttons.
3. **Defer B.4 explicit smoke test.** The CSV wizard already supports backfill mechanically; treat the historical import as a real-world test rather than a separate budget line. Saves 0.5h.
4. **Simplify D.2 to per-row only.** Drop the statement opening/closing balance inputs and the variance card. Users tick rows manually and click "Reconcile selected." This is the absolute minimum for a usable workspace and saves ~2h. Variance comes back before first month-end close.
5. **Defer C.2 FinanceExport rewrite.** Hide the export entry point in nav and ship without it. Users can build their first month's books without an export. Saves ~2h.

Total potential savings under aggressive cuts: ~9.5h (lands the MVP at ~38h). E.0 splits cannot be cut entirely — they are a hard business requirement — but the percentage-mode toggle can.

---

**Status:** Ready to begin implementation pending user approval. No code has been written yet — this is a planning document only.
