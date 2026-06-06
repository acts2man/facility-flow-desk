# Bank Reconciliation System — Implementation Roadmap

**Last updated:** 2026-05-06
**Branch:** `claude/connect-sac-crm-repo-vdE32`
**Inputs:**
- `/home/user/sac-senior-care-crm-v2/CLAUDE.md` (architecture rules and project briefing)
- `/home/user/sac-senior-care-crm-v2/docs/reconciliation-audit.md` (read-only audit, 2026-05-06)

## Context summary

The target model collapses today's bifurcated finance stack (a working `BankTransaction` + `TransactionAllocation` cash pipeline plus a partly-wired double-entry skeleton of `JournalEntry` / `JournalLine` / `FinancialLedger` / `GeneralLedgerTransaction`) into a single source of truth: **`BankTransaction`**. Every row moves through three states — `pending_coding` → `coded` → `reconciled` — with `TransactionAllocation` rows carrying the facility/category/resident/staff splits. **Internal transfers are excluded from P&L** via `BankTransactionPairing` (and `pairing_type`), and a new **period-lock concept** prevents edits to closed periods. Reports, alerts, and exports that currently read from `FinancialLedger` / `GeneralLedgerTransaction` / `JournalEntry` get migrated onto `BankTransaction` + `TransactionAllocation`. This roadmap sequences the work from highest-priority data-integrity fixes through the cleanup of the legacy double-entry stack and into enhancements.

---

## Phase 0 — Critical Bug Fixes (P0)

### 0.1 Multi-LLC data leak in `/transaction-reconciliation`

- **Scope:** `TransactionReconciliation.jsx` lists all `BankTransaction` rows globally with no `llc_id` filter, even though every other finance page gates on `LLCContext`. A user with the wrong LLC selected can mark another LLC's transactions reconciled.
- **Files affected:** `src/pages/TransactionReconciliation.jsx` (list query around the `BankTransaction.list/filter` call near the top of the page); confirm same gating elsewhere — `src/pages/ExpenseCoding.jsx` also pulls `pending_coding` globally.
- **Dependencies:** Requires that every `BankTransaction` row already has `llc_id` populated. Backfill any historical rows from `BankAccount.llc_id` first.
- **Complexity:** S
- **Risk:** High (data isolation / financial integrity).
- **Test plan:**
  1. Log in as a user with access to LLC A and LLC B. Select LLC A.
  2. Navigate to `/transaction-reconciliation`. Confirm no LLC B rows appear.
  3. Switch context to LLC B. Confirm switch is reflected and no LLC A rows are visible.
  4. Repeat at `/expense-coding` and `/coded-transactions` for parity.
  5. Confirm the "all LLCs" selector (admin-only) still shows everything if/when intended.
- **CLAUDE.md interactions:** §3 rule 3 (LLC chain), §17 item 6 (LLC chain must be respected on all bank/finance writes).
- **Decision required:** N (already a security bug; no business decision needed beyond confirming the "all LLCs" admin view should still exist).

### 0.2 `FinancialLedger` reader-without-writer

- **Scope:** Three live screens read `FinancialLedger`, but no code path in `src/` or `base44/functions/` writes to it. UI silently shows stale or empty data depending on whether historical rows were migrated.
- **Files affected:** `src/pages/ExecutiveOverview.jsx`, `src/pages/FinanceReconciliation.jsx` (ledger tab), `src/pages/FinanceExport.jsx`, plus `src/pages/CRMDocumentation.jsx` reference. Audit also flags zero `.create` calls anywhere.
- **Dependencies:** Decision in 3.1 (retire double-entry GL?). Until that decision is taken, the readers either need a temporary banner ("Ledger is read-only / legacy data only") or to be migrated to `BankTransaction` aggregations.
- **Complexity:** M (banner is S; full reader migration is M-L and overlaps Phase 3).
- **Risk:** Medium (executives may be making decisions on dashboards backed by stale numbers).
- **Test plan:**
  1. With production data, render `ExecutiveOverview`. Compare ledger figures to `BankTransaction`-derived totals for the same LLC + period. Document drift.
  2. Confirm whether existing `FinancialLedger` rows came from a one-time migration. If yes, capture the migration date as a hard cutoff.
  3. Add a UI banner on each reader page until 3.2 lands.
- **CLAUDE.md interactions:** §17 item 1 (don't break invoice/balance integrity — ledger readers feed exec dashboards used for decisions).
- **Decision required:** Y — gated on §6 question 1 (retire GL?).

### 0.3 Schema drift — VendorRule, TransactionAllocation, BankTransaction

- **Scope:** Resolve schema/runtime drift by **REMOVING** GL-related fields (since GL is being retired per resolution #1) and aligning `VendorRule` schema to runtime usage.
  - `VendorRule`: align declared schema to runtime — replace legacy fields with `vendor_name`, `expense_category_id`, `default_allocation_percentage`, `is_active`, `allocation_rules`.
  - `TransactionAllocation`: **REMOVE** `gl_code` (only used by retiring `postBankTransactionToGL`).
  - `BankTransaction`: **REMOVE** `posted_to_gl`, `gl_transaction_id`, `posted_at`. **REMOVE** `'approved'` from the status enum — workflow is now `pending_coding` → `coded` → `reconciled` only.
- **Files affected:** `base44/entities/VendorRule.jsonc`, `base44/entities/TransactionAllocation.jsonc`, `base44/entities/BankTransaction.jsonc`, plus any reader/writer that references the removed fields (e.g. `postBankTransactionToGL` is being deleted entirely; check other call sites).
- **Dependencies:** None — resolved by retirement of GL stack (decision #1 = YES).
- **Complexity:** S–M.
- **Risk:** Medium. Today, VendorRule writes from the UI succeed because Base44 is lenient; but any schema-driven validation (or future migration tooling) will break.
- **Test plan:**
  1. Create a VendorRule via `VendorRules.jsx`; confirm round-trip read/write works against the new schema.
  2. Run `autoCodeTransaction` against a seeded BankTransaction and verify allocations match the rule.
  3. After Phase 3 retires `postBankTransactionToGL`, confirm the orphaned fields are removed from `BankTransaction` and `TransactionAllocation`.
- **CLAUDE.md interactions:** None directly, but §17 item 7 (invoice number uniqueness via canonical helpers) is the spirit — schemas should match runtime.
- **Decision required:** Y — pair with 3.1.

### 0.4 Cross-LLC miscoding guard

- **Scope:** Today, nothing prevents a user from coding a `BankTransaction` to a `Facility` whose LLC differs from the `BankAccount.llc_id`. The audit confirms no server-side guard exists.
- **Files affected:** `base44/functions/validateAndCodeTransaction/entry.ts` (currently has no callers), `src/pages/ExpenseCoding.jsx`, `src/components/transactions/EditCodingModal.jsx`. New shared helper that derives expected LLC from `BankAccount → llc_id` and rejects allocations where `Facility.llc_id` differs.
- **Dependencies:** 0.1 (LLC scoping must already be correct on the read side).
- **Complexity:** M.
- **Risk:** High (financial misstatement — expenses landing under the wrong LLC's P&L).
- **Test plan:**
  1. Create a `BankTransaction` on LLC A's BankAccount.
  2. In ExpenseCoding, attempt to assign a Facility belonging to LLC B. Confirm the save is rejected with a clear error.
  3. Confirm guard fires from both `EditCodingModal` (re-coding) and the bulk submit path in `ExpenseCoding.jsx`.
  4. Confirm the same guard is enforced server-side via `validateAndCodeTransaction` for any caller that bypasses the client.
- **CLAUDE.md interactions:** §3 rule 3 (LLC canonical key), §17 item 6 (LLC chain on all invoice/payment creation).
- **Decision required:** N.

### 0.5 Period lock — server-side enforcement

- **Scope:** Audit confirms there is no `period_lock`, `closed_period`, or `accounting_period` concept anywhere. `validateTransactionEdit/entry.ts` exists but has zero callers, and only checks the per-row `reconciled` flag. A period-lock concept is needed to prevent edits/deletes/insertions into closed accounting months.
- **Files affected:** New entity `AccountingPeriod` (or `LLCAccountingPeriod`) with fields `llc_id`, `bank_account_id` (nullable for LLC-wide), `period_start`, `period_end`, `locked_at`, `locked_by_user_id`, `lock_reason`. Update `base44/functions/validateTransactionEdit/entry.ts` to consult both `BankTransaction.reconciled` and any covering `AccountingPeriod` lock. Wire this validator into all `BankTransaction.update`/`delete` and `TransactionAllocation.create`/`update`/`delete` paths.
- **Dependencies:** Decision 6.6 (who can lock/unlock; how long after period close).
- **Complexity:** L.
- **Risk:** High (accounting integrity).
- **Test plan:**
  1. Lock 2026-04. Attempt to edit a `BankTransaction` dated 2026-04-15 — server returns 403 with `period_locked`.
  2. Attempt to insert a new `BankTransaction` (manual entry, CSV import, Plaid import) dated 2026-04-15 — rejected with same error.
  3. Attempt to delete a `TransactionAllocation` against a 2026-04 transaction — rejected.
  4. Attempt to mark a 2026-04 transaction reconciled — rejected (period already locked).
  5. As an unlock-authorized role, unlock and retry — succeeds, audit log row written.
- **CLAUDE.md interactions:** §3 rule 5 (invoice status immutable once written — same spirit), §10 (role gates).
- **Decision required:** Y — see §6 questions 6 and 9.

---

## Phase 1 — Bank Data Ingestion

> **Sequencing note:** CSV (1.2) ships **before** Plaid (1.3). Plaid is not currently available to the business. The unified pipeline (1.1) is built first so CSV, manual, and Plaid all land through the same code path.

### 1.1 Unified `importBankTransaction` pipeline

- **Scope:** A single backend function used by every ingestion path. Computes a stable fingerprint, dedupes, sets `status = 'pending_coding'`, sets sign convention (positive = inflow, negative = outflow), normalizes date/amount/description, and creates the `BankTransaction` row.
- **Fingerprint:** `(bank_account_id, transaction_date, amount, sha256(description), external_id_or_null)`. Existing-row hit → return existing id with a `duplicate=true` flag.
- **Sign convention:** Inputs may be vendor-formatted with a "Withdrawals" / "Deposits" split or a signed amount. Normalize on import to a single signed `amount`. Document the rule once and have all importers conform.
- **Files affected:** New `base44/functions/importBankTransaction/entry.ts`. Refactor `base44/functions/promoteFeedTransaction/entry.ts` to delegate to it. New unit-style fingerprint helper.
- **Dependencies:** 0.5 (period-lock check inside the importer).
- **Complexity:** M.
- **Risk:** Medium.
- **Test plan:**
  1. Import the same CSV row twice — second call returns `duplicate=true` and does not create a second `BankTransaction`.
  2. Import a Plaid feed event with the same fingerprint as a manually-entered row — deduped.
  3. Vendor formats: a Wells Fargo CSV with "Amount" + "Description" + "Date" round-trips to the same fingerprint as a Chase CSV for a logically identical transaction. (Define what "logically identical" means here in the code comment.)
  4. Importing into a locked period returns 403.
- **CLAUDE.md interactions:** §3 rule 3 (LLC chain — importer must populate `llc_id` from `BankAccount`).
- **Decision required:** N for the pipeline itself; Y on canonical sign convention (most banks differ).

### 1.2 CSV import workflow

- **Scope:** Bank-account-first wizard. User selects target `BankAccount`, uploads CSV (preferred) / OFX / QFX, maps columns (with per-account memory of last-used mapping), picks the date format from a list with live preview, sees a pre-commit preview of N rows including detected duplicates, and on commit all rows route through `importBankTransaction` in `pending_coding`.
- **Files affected:** New `src/pages/BankImport.jsx`, supporting components under `src/components/finance/import/`. New backend helper for column-mapping persistence — likely `BankAccount.import_mapping_template` JSON field, ⚠️ schema field not currently captured in `BankAccount.jsonc` — verify before implementation. Add OFX/QFX parser dependency.
- **Dependencies:** 1.1 (pipeline must exist first), decision 6.4 (CSV-only or OFX/QFX too).
- **Complexity:** L.
- **Risk:** Medium (parsing edge cases on real bank CSVs).
- **Test plan:**
  1. Upload a Wells Fargo Checking CSV. Map columns. Confirm preview shows correct sign on a sample debit and credit.
  2. Re-upload the same CSV. Preview shows all rows flagged as duplicates; commit creates zero new rows.
  3. Upload a CSV with a date format that differs from previous month's — the date-format selector with preview catches it before commit.
  4. Save mapping; on next upload for the same `BankAccount`, mapping is auto-populated.
  5. Pre-commit preview correctly highlights rows that would land in a locked period (rejected at commit).
- **CLAUDE.md interactions:** §17 item 6 (LLC chain on bank writes).
- **Decision required:** Y on file-format breadth (6.4).

### 1.3 Plaid integration (when Plaid becomes available)

> **Build to match CSV's data shape — do not let it diverge.** Plaid output must be normalized through the same `importBankTransaction` and use the same fingerprint, same sign convention, and same `pending_coding` initial state. The existing `syncPlaidTransactions` → `BankFeedTransaction` → `promoteFeedTransaction` chain becomes a thin Plaid-specific adapter that delegates to 1.1.

- **Scope:** Refactor existing Plaid path so it lands in `BankTransaction` directly through `importBankTransaction`. Map Plaid `account_id` → internal `BankAccount` via `PlaidConnection`. Add Plaid webhook handler (currently missing — see audit Step 1) for incremental updates.
- **Files affected:** `base44/functions/syncPlaidTransactions/entry.ts`, `base44/functions/promoteFeedTransaction/entry.ts` (collapse into the new pipeline), new `base44/functions/plaidWebhook/entry.ts`, `src/pages/BankConnections.jsx` (no functional change expected; verify).
- **Dependencies:** 1.1 must exist; 1.2 should be in production first so the data shape is locked in.
- **Complexity:** M.
- **Risk:** Medium.
- **Test plan:**
  1. Connect a Plaid sandbox account; trigger sync. Rows arrive in `BankTransaction` (not just `BankFeedTransaction`) with `pending_coding`.
  2. Run a CSV import for the same account covering the same date range. Confirm fingerprints dedupe across paths.
  3. Plaid webhook fires `TRANSACTIONS:DEFAULT_UPDATE`; `BankTransaction` rows reflect updates without duplicates.
- **CLAUDE.md interactions:** §11 (Base44 deployment / webhook auth — webhooks must use direct API key, not `asServiceRole`).
- **Decision required:** Y on Plaid timing (6.3).

### 1.4 Manual entry of `BankTransaction`

- **Scope:** Single-row form in the UI for accounts not connected to Plaid (e.g. a check that hit but a CSV isn't out yet). Same path through `importBankTransaction`.
- **Files affected:** New `src/components/finance/ManualBankTransactionDialog.jsx`, surfaced from `BankAccounts.jsx` and from `TransactionReconciliation.jsx` toolbar.
- **Dependencies:** 1.1.
- **Complexity:** S.
- **Risk:** Low.
- **Test plan:**
  1. Create a manual `BankTransaction`. Confirm it lands in `pending_coding` with correct sign.
  2. Create the same row twice — second is deduped (or warned with the existing-id link).
  3. Locked period rejects manual entry.
- **CLAUDE.md interactions:** §17 item 6 (LLC chain).
- **Decision required:** N.

### 1.5 Backfill use case (historical CSV)

- **Scope:** Importing 6+ months of historical CSV statements uses the same pipeline as live ingestion — no separate "historical" mode, no separate dedup table, no separate fingerprint. Period-lock is consulted; backfilling a locked period is explicitly rejected with the standard error (operator must unlock first).
- **Files affected:** None new — uses 1.2's wizard. Add a "bulk months" UI affordance only if needed.
- **Dependencies:** 1.1, 1.2, 0.5 (lock).
- **Complexity:** S (uses 1.2 unchanged).
- **Risk:** Medium (large imports stress the pipeline).
- **Test plan:**
  1. Import 6 monthly CSVs in sequence for the same `BankAccount`. Verify no cross-month duplicates and no skips.
  2. Import a CSV that spans Jan–Mar; if Feb is locked, the run is rejected with a clear "unlock period first" message and no partial import occurs (atomicity).
  3. Confirm performance is acceptable on a 1000-row CSV.
- **CLAUDE.md interactions:** None directly.
- **Decision required:** N (but 0.5 lock policy applies).

---

## Phase 2 — Reliability & UX

### 2.1 Audit trail for coding/reconciliation actions

- **Scope:** Audit confirms zero rows are written to `BillingAuditLog`, `LLCAuditLog`, `ActivityLog`, or `AccountingAuditLog` from any reconciliation flow. Every `BankTransaction` status change, `TransactionAllocation` create/update/delete, reconcile/unreconcile, period lock/unlock, and pairing create/delete must write an audit row.
- **Files affected:** `base44/functions/validateAndCodeTransaction`, `base44/functions/validateTransactionEdit`, new `base44/functions/auditTransactionAction` helper, every UI write site (`ExpenseCoding.jsx`, `EditCodingModal.jsx`, `TransactionReconciliation.jsx`, `BankMatchingTab.jsx`).
- **Dependencies:** Decision 6.9 (retention & scope).
- **Complexity:** M.
- **Risk:** Low; primary risk is performance on bulk operations.
- **Test plan:**
  1. Code a transaction with 3 allocations. Confirm one audit row per logical action with before/after diffs and the actor's user id.
  2. Reconcile, then unreconcile. Confirm both events are captured.
  3. Lock a period. Confirm a separate audit row is written.
  4. Bulk-code 50 transactions. Confirm audit performance acceptable.
- **CLAUDE.md interactions:** §10 (roles), §17 item 9 (department access control — auditing affirms access boundary was respected).
- **Decision required:** Y on retention and scope (6.9).

### 2.2 Internal transfer auto-classification

- **Scope:** Detect intercompany / intra-LLC transfers automatically by pairing an outflow on one `BankAccount` with an inflow of the same magnitude within ±N days on another `BankAccount` (typically across LLCs but sometimes within one). Auto-create a `BankTransactionPairing` with `pairing_type = 'intercompany_transfer'` (and optionally `pairing_type = 'intra_llc_transfer'` if added) and excludes both legs from P&L.
- **Files affected:** New `base44/functions/detectInternalTransfers/entry.ts` (scheduled), `BankTransactionPairing.jsonc` (consider adding a confidence/`auto_paired` flag, ⚠️ schema field not currently captured — verify before implementation), `src/pages/TransactionReconciliation.jsx` (UI to confirm/unpair). Update `base44/functions/generateExpenseReport/entry.ts` and `base44/functions/calculateBudgetVariance/entry.ts` to filter by `pairing_type`.
- **Dependencies:** Decision 6.5 (auto vs manual confirm).
- **Complexity:** M.
- **Risk:** Medium (false-positive pairs hide real expenses; false-negative pairs inflate them).
- **Test plan:**
  1. Seed two `BankTransaction` rows: -$5,000 from LLC A's account on 2026-04-10, +$5,000 to LLC B's account on 2026-04-11. Run detector — expect a `BankTransactionPairing` with `auto_paired=true` and both rows flagged.
  2. P&L for LLC A and LLC B both exclude the paired legs.
  3. Same magnitude/date but different parties (true vendor payment that happens to look like a transfer) — verify the detector's tie-breaker (counterparty name, prior pattern) avoids a false positive, or surfaces it for human confirm if config dictates manual.
  4. Operator unpairs an auto-pair — both legs return to P&L and an audit row is written.
- **CLAUDE.md interactions:** None directly.
- **Decision required:** Y (6.5).

### 2.3 Disambiguate `paired_transaction_id` overload

- **Scope:** `matchInvoiceToTransaction/entry.ts` writes the matched **invoice id** into `BankTransaction.paired_transaction_id`, but per `BankTransaction.jsonc` that field's intent is to point at another `BankTransaction` (transfer pairing). This conflates two distinct concepts. Introduce `matched_invoice_id` as the dedicated field.
- **Files affected:** `base44/entities/BankTransaction.jsonc`, `base44/functions/matchInvoiceToTransaction/entry.ts`, any reader that might be misinterpreting `paired_transaction_id` (search needed). Migration: split existing values — if `paired_transaction_id` resolves to an `AccountingInvoice`, move it to `matched_invoice_id`; if to another `BankTransaction`, leave it.
- **Dependencies:** None.
- **Complexity:** M.
- **Risk:** Medium (migration on existing rows must be correct).
- **Test plan:**
  1. Inspect production data: count rows where `paired_transaction_id` resolves to a `BankTransaction` vs. an `AccountingInvoice`. Confirm sums match.
  2. Run migration; spot-check 10 rows of each type.
  3. After migration, run `matchInvoiceToTransaction` on a fresh deposit. Confirm `matched_invoice_id` is set and `paired_transaction_id` is left null.
  4. Run 2.2 transfer detector. Confirm it does not mistakenly pair a deposit that has `matched_invoice_id` set.
- **CLAUDE.md interactions:** None directly.
- **Decision required:** N.

### 2.4 Choose canonical reconciliation page

- **Scope:** Today there are three overlapping screens: `/transaction-reconciliation` (per-`BankTransaction`), `/finance-reconciliation` (statement-vs-`FinancialLedger`), and `BankMatchingTab` (feed-vs-`GeneralLedgerTransaction`). Pick one canonical screen for the simplified model and retire the others.
- **Files affected:** `src/pages/TransactionReconciliation.jsx`, `src/pages/FinanceReconciliation.jsx`, `src/components/finance/BankMatchingTab.jsx`, `src/components/finance/ReconciliationStatusWidget.jsx`. Routing in `src/App.jsx`/router (verify).
- **Dependencies:** 3.1 (retiring GL determines whether `FinanceReconciliation`'s ledger tab survives at all).
- **Complexity:** M.
- **Risk:** Medium (user retraining; preserve any in-flight bookmarks/links).
- **Test plan:**
  1. Confirm the canonical page covers every action the retired pages supported (per-row reconcile, statement-period reconcile, mark cleared, pairing).
  2. Add redirects from retired routes.
  3. End-to-end: reconcile a full month from start to finish without leaving the canonical page.
- **CLAUDE.md interactions:** None directly.
- **Decision required:** Y (6.2).

### 2.5 Reconciliation workspace UX (statement vs system, variance, mark reconciled, lock period)

- **Scope:** Build the canonical reconciliation workspace per 2.4. Inputs: `BankAccount` + statement date range + statement ending balance. Output: variance = system-cleared-balance − statement-ending-balance, line-by-line tick boxes, "Mark all reconciled" button, "Lock period" button (writes `AccountingPeriod` from 0.5), generates a `BankReconciliation` header, exports a PDF reconciliation report (4.4).
- **Files affected:** Whatever 2.4 names the canonical page, plus new `src/components/finance/ReconciliationVarianceCard.jsx`.
- **Dependencies:** 0.5 (lock), 2.4 (canonical choice), 2.1 (audit), 4.4 (report).
- **Complexity:** L.
- **Risk:** Medium.
- **Test plan:**
  1. With a known seed dataset, reconcile against a statement of $X. Variance shows zero. Lock the period — re-edit attempts fail per 0.5.
  2. With an artificial $0.01 discrepancy, the workspace surfaces variance and refuses Lock until the user explicitly acknowledges it (or zero).
  3. Reconciled rows show their `reconciled_at` and `reconciled_by_user_id`. Audit log captures the lock event.
  4. Open a previously-locked month — workspace renders read-only.
- **CLAUDE.md interactions:** §10 (roles for unlock).
- **Decision required:** Y (6.6).

---

## Phase 3 — Cleanup (Retire Double-Entry)

### 3.1 Decide go/no-go on retiring `JournalEntry` / `JournalLine` / `FinancialLedger` / `GeneralLedgerTransaction`

- **Scope:** Business decision. If retired: collapse the model and migrate readers off them. If kept: build the missing automated writers (substantial work — none exist today).
- **Files affected:** N/A (decision item).
- **Dependencies:** Inputs from accounting/CFO.
- **Complexity:** N/A.
- **Risk:** N/A.
- **Test plan:** Decision recorded in writing, with the retention policy for existing rows.
- **CLAUDE.md interactions:** None directly.
- **Decision required:** Y — gates 3.2/3.3/3.4. (See §6 question 1.)

### 3.2 Migrate report readers off ledger sources

- **Scope:** Rewire every reader to compute from `BankTransaction` + `TransactionAllocation` aggregations (or `AccountingInvoice` for AR-side reports per the audit's §3D).
- **Files affected:**
  - `src/pages/ExecutiveOverview.jsx` (ledger card → BankTransaction-derived totals)
  - `src/pages/FinancePLReport.jsx` (currently reads `GeneralLedgerTransaction` + `ChartOfAccounts`)
  - `src/pages/FinanceExport.jsx` (reads `BankReconciliation` + likely GL data)
  - `src/pages/FinanceGL.jsx` (manual JE editor — retire entirely if 3.1 says go)
  - `src/pages/FinanceDashboard.jsx` (verify whether any tile reads ledger sources)
  - `src/components/finance/BankMatchingTab.jsx` (matches against `GeneralLedgerTransaction`)
  - `base44/functions/checkUnpositedFundsMatch/entry.ts` (operates on `cash_undeposited` GLT)
  - `base44/functions/triggerUnpositedFundsAlert/entry.ts` (writes GLT)
- **Dependencies:** 3.1 = retire.
- **Complexity:** L.
- **Risk:** High (executive-facing reports; numbers must match prior outputs within tolerance).
- **Test plan:**
  1. For one full prior month, render the legacy ledger-sourced P&L and the new BankTransaction-sourced P&L side by side. Differences must be reconciled (and any drift documented as an existing data-quality issue, not a regression).
  2. Confirm the cash-undeposited alert flow has either a `BankTransaction`-based replacement or an explicit business decision to retire it (see 6 question 3).
  3. CSV export from `FinanceExport.jsx` produces the same column shape (or a documented new shape).
- **CLAUDE.md interactions:** §17 item 1 (don't break invoice/balance integrity).
- **Decision required:** Y (3.1, 6 questions 1 and 3).

### 3.3 Remove dormant code paths

- **Scope:** Delete `base44/functions/postBankTransactionToGL/` (zero callers per audit), and `base44/functions/autoCodeTransaction/` *unless rewired by 4.1*. Remove `FinanceGL.jsx` if 3.1 says retire. Remove `JournalEntry`/`JournalLine`/`FinancialLedger`/`GeneralLedgerTransaction` JSONC entities if 3.1 + 3.4 agree.
- **Files affected:** As listed above.
- **Dependencies:** 3.1, 3.2, 4.1 (decision on auto-coding).
- **Complexity:** M.
- **Risk:** Low if 3.2 is complete; high if not.
- **Test plan:**
  1. Confirm with `grep` that no live code path references the removed function names or entities.
  2. Run a full smoke test: code, reconcile, lock, P&L, exec overview.
- **CLAUDE.md interactions:** §11 (deployment via Base44 Publish — schema/entity removal needs careful publish ordering).
- **Decision required:** Y (3.1, 4.1).

### 3.4 Historical data handling

- **Scope:** Migration plan for any extant `JournalEntry` / `JournalLine` / `FinancialLedger` / `GeneralLedgerTransaction` rows: preserve read-only (frozen page, "legacy" banner), archive (move to a `LegacyLedger` table), or delete.
- **Files affected:** New migration script `base44/functions/migrateLegacyLedger/entry.ts` (admin-only, dry-run defaults true, mirroring `runHoldEvaluation`'s pattern).
- **Dependencies:** 3.1, 3.2.
- **Complexity:** M.
- **Risk:** Medium (irreversible if delete is chosen).
- **Test plan:**
  1. Dry-run reports row counts per entity per LLC.
  2. Apply migration on a staging copy. Confirm legacy reads still resolve (if preserve mode) or fail cleanly (if delete mode).
  3. Audit log captures the migration event.
- **CLAUDE.md interactions:** §18 (don't run seed/destructive functions without explicit permission).
- **Decision required:** Y (6 question 9).

---

## Phase 4 — Enhancements

### 4.1 Wire `autoCodeTransaction` into the import pipeline

- **Scope:** If business keeps auto-coding (decision 6.7), call `autoCodeTransaction` from `importBankTransaction` (1.1) for every new `BankTransaction` whose status is `pending_coding`. Currently dormant — zero callers. Schema drift on `VendorRule` must be fixed (0.3) before this can be reliable.
- **Files affected:** `base44/functions/importBankTransaction/entry.ts` (new — see 1.1) calls `autoCodeTransaction`. `base44/functions/autoCodeTransaction/entry.ts` may need adjustment to read the corrected `VendorRule` schema.
- **Dependencies:** 0.3, 1.1, 6.7.
- **Complexity:** M.
- **Risk:** Medium (auto-mis-coding silently funnels to wrong category).
- **Test plan:**
  1. Seed VendorRule for "AMAZON" → category 6510 with 100% to facility F1. Import a BankTransaction with description "AMAZON.COM*ABC123" — `TransactionAllocation` is auto-created.
  2. With no rule and a `DefaultExpenseProfile` for the transaction's facility, confirm fallback applies and allocations sum to 100%.
  3. With neither rule nor profile, transaction stays in `pending_coding` with no allocation.
  4. Cross-LLC guard from 0.4 still fires if the rule's facility belongs to a different LLC than the BankAccount.
- **CLAUDE.md interactions:** §3 rule 3 (LLC chain).
- **Decision required:** Y (6.7).

### 4.2 Multi-invoice payment splits

- **Scope:** UI to apply a single bank deposit to N invoices in one operation. Behind the scenes creates N `AccountingPayment` rows sharing a single `reference_number`, per CLAUDE.md §3 rule 9 ("1 AccountingPayment row = 1 invoice; multi-invoice payments share `reference_number`").
- **Files affected:** Today `src/components/billing/PostPaymentSplitDialog.jsx` already supports a split flow; verify it (a) writes one row per invoice, (b) sets the same `reference_number` across all rows, (c) sets `bank_transaction_id` on each row, (d) overpayment behavior is explicit (audit flagged this as unclear at `PostPaymentSplitDialog.jsx:330` where it creates a new invoice). Promote the dialog to a first-class action from the canonical reconciliation workspace (2.5).
- **Dependencies:** 2.5 (canonical workspace), 6.8 (overpayment policy).
- **Complexity:** M.
- **Risk:** Medium (financial integrity).
- **Test plan:**
  1. Deposit $1,000. Apply $400 to invoice A and $600 to invoice B. Confirm two `AccountingPayment` rows share the same `reference_number` and both are linked to the `BankTransaction`.
  2. Reverse the deposit: both invoice balances return to original; both `AccountingPayment` rows are deleted (or marked reversed per audit policy).
  3. Apply $1,200 to a $1,000 invoice — verify 6.8 policy is honored (credit memo? new prepaid invoice? reject?).
  4. Confirm `BankTransaction.matched_invoice_id` (post-2.3) handles the multi-invoice case — likely null with a `has_split_payment=true` flag, ⚠️ field not currently captured in schema — verify before implementation.
- **CLAUDE.md interactions:** §3 rule 9 (1-payment-1-invoice architecture), §17 item 1 (invoice balance integrity), §17 item 6 (LLC chain).
- **Decision required:** Y (6.8).

### 4.3 Cardholder receipt workflow

> **Probe findings (time-boxed; verify before implementation):**
>
> - **Entities exist and are wired together correctly.**
>   - `CardHolder` (`base44/entities/CardHolder.jsonc`): `card_last_four`, `card_nickname`, `llc_id`, `facility_ids`, `active`, `notes`. Required: `card_last_four`, `llc_id`.
>   - `CardHolderContact` (`base44/entities/CardHolderContact.jsonc`): contact list per cardholder for notification recipients (email/SMS).
>   - `ReceiptPending` (`base44/entities/ReceiptPending.jsonc`): one row per uncoded card transaction needing a receipt. Carries `bank_feed_transaction_id`, `cardholder_id`, `llc_id`, `facility_id`, `amount`, `vendor_name`, `transaction_date`, `submission_token`, `due_date` (24h after txn date), `status` enum (`pending`/`submitted`/`approved`/`overdue`/`rejected`), `receipt_url`, `gl_code_selected`, `notes_from_cardholder`.
> - **`sendReceiptNotification`: NO callers anywhere.** A grep across `src/` and `base44/functions/` outside its own `entry.ts` returns zero hits. The function is fully implemented (looks up cardholder by `card_last_four`, creates `ReceiptPending`, sends email + SMS) but never invoked.
> - **`notifyCardHolderContacts`: NO callers anywhere.** Same situation — full implementation, zero callers. Both functions duplicate notification logic; only one should survive.
> - **`parseCardLastFour`: NO callers anywhere.** Critically, `promoteFeedTransaction/entry.ts:45` explicitly sets `card_last_four: null` rather than parsing it from the description. Without parsing, the rest of the chain cannot fire.
> - **UI exists for both halves of the workflow:**
>   - Admin: `src/pages/CardholdersManagement.jsx` (CRUD on CardHolder + CardHolderContact).
>   - End-user: `src/pages/ReceiptSubmission.jsx` — public, token-keyed page where cardholders upload receipts, pick GL code, pick facility (if multiple), add notes. Updates `ReceiptPending` to `submitted`.
>   - Dashboard: `src/components/finance/ReceiptsPendingWidget.jsx` lists pending/submitted receipts.
>   - `src/pages/ExpenseCoding.jsx:527-546` already shows the matched cardholder for transactions with `card_last_four`.
> - **Splits and facility scoping:** `ReceiptSubmission.jsx` allows facility selection but only **one** facility per receipt. No multi-facility split UI. Server-side, the `ReceiptPending → coded BankTransaction → TransactionAllocation` step is **not implemented anywhere** — submitting a receipt updates `ReceiptPending` but does not create or update the corresponding `TransactionAllocation` rows. There's an `approved_by`/`approved_at` field on `ReceiptPending` suggesting an approval step, but no admin UI was found that drives it.
> - **Wiring to BankTransaction events:** None. The flow today is "BankFeedTransaction arrives → `promoteFeedTransaction` creates a BankTransaction with `card_last_four=null` → no notification fires → `ReceiptsPendingWidget` shows nothing because nothing was created → manual coding only".
> - **Verdict:** **Mostly built, needs wiring.** What's missing is small in line count but conceptually load-bearing: (a) extract `card_last_four` from descriptions inside the import pipeline (1.1), (b) call exactly one of `sendReceiptNotification` or `notifyCardHolderContacts` from there (decide which to keep), (c) on `ReceiptPending.status='submitted'`, propagate the chosen GL code + facility back to the parent `BankTransaction` as a `TransactionAllocation` and move it to `coded`, (d) build the approval/reject UI for accounting.

- **Scope:** Wire the existing pieces. Concretely:
  1. In `importBankTransaction` (1.1), call `parseCardLastFour` on the description; populate `BankTransaction.card_last_four`.
  2. After the BankTransaction is created with `card_last_four` and a matching active `CardHolder`, invoke the chosen notification function (consolidate `sendReceiptNotification` and `notifyCardHolderContacts` to one).
  3. On `ReceiptPending.update` to `submitted`, run a backend hook that creates a `TransactionAllocation` from `gl_code_selected` + `facility_id` and transitions the parent `BankTransaction` to `coded`. (May also need an explicit accounting-side approval before `coded`.)
  4. Build the approval/reject admin UI for `ReceiptPending` rows.
- **Files affected:** `base44/functions/importBankTransaction/entry.ts`, `base44/functions/parseCardLastFour/entry.ts`, one of `sendReceiptNotification` or `notifyCardHolderContacts` (delete the other), new `base44/functions/onReceiptSubmitted/entry.ts`, new `src/pages/ReceiptApproval.jsx`, `src/components/finance/ReceiptsPendingWidget.jsx` (link to the new page).
- **Dependencies:** 1.1, 0.4 (cross-LLC guard), decision 6.10 on workflow priority.
- **Complexity:** M.
- **Risk:** Medium (notifies cardholders by SMS/email — duplicate-send risk during initial wire-up).
- **Test plan:**
  1. Import a CSV with a Wells Fargo line containing "...XXXX1234" in the description. Confirm `BankTransaction.card_last_four = '1234'`.
  2. Confirm `ReceiptPending` row is created and exactly one notification (email + SMS) fires per submission window. (Idempotency guard so re-imports don't double-notify.)
  3. Cardholder submits the receipt with GL code + facility. Confirm a `TransactionAllocation` row is created and the parent `BankTransaction` moves to `coded`.
  4. Accounting rejects a submission — `ReceiptPending.status='rejected'` with `rejection_reason`; cardholder notified; parent BankTransaction stays in `pending_coding`.
  5. `checkReceiptOverdue` correctly transitions `pending → overdue` after 24h.
- **CLAUDE.md interactions:** §3 rule 3 (LLC chain — receipt's facility must belong to the BankAccount's LLC).
- **Decision required:** Y (6.10 — priority and approval policy).

### 4.4 Reconciliation report PDF

- **Scope:** Per-account, per-period PDF: header (LLC, BankAccount, period, statement ending balance), summary (system cleared balance, variance, count of reconciled transactions), per-transaction detail table, signature block.
- **Files affected:** New `base44/functions/generateReconciliationReport/entry.ts` (jsPDF, letter size, mirroring `generateInvoiceDocument`'s pattern). New "Download Report" action in 2.5.
- **Dependencies:** 2.5, 0.5.
- **Complexity:** M.
- **Risk:** Low.
- **Test plan:**
  1. Reconcile a known month. Generate the PDF. Verify totals match the workspace.
  2. Facility/LLC name in PDF strips any `#NN` prefix per CLAUDE.md §3 rule 8.
  3. Locked period reports are reproducible — generating twice yields byte-equivalent or trivially-different (timestamp-only) output.
- **CLAUDE.md interactions:** §3 rule 8 (strip `#NN` prefix in PDFs).
- **Decision required:** N.

---

## Section 5 — Recommended Execution Order

**Justification:** Phase 0 ships first because every item is either a security/financial-integrity bug (0.1, 0.4) or a schema-foundation cleanup (0.3). Within Phase 1, the unified pipeline must precede any specific source so all sources land identically — CSV is the immediate business need (Plaid deferred). **Cardholder receipts (was 4.3) moves up** to immediately after Phase 1 ingestion lands, since the receipt workflow is mostly built and only needs wiring into the import pipeline. **Phase 3 cleanup runs before Phase 2 reconciliation workspace polish** — clean code first, then build new UX on top of a simplified surface. **Cash-undeposited cleanup folds into Phase 3** (`triggerUnpositedFundsAlert` and `checkUnpositedFundsMatch` are deleted entirely per resolution #12). Phase 4 last, with 4.1 conditional on resolution #7 (KEEP) and wired during Phase 1.

| # | Item | Depends on | Notes |
|---|---|---|---|
| 1 | 0.1 Multi-LLC leak | — | Highest urgency: data isolation. |
| 2 | 0.4 Cross-LLC miscoding guard | 0.1 | Pair with 0.1 to seal the LLC perimeter. |
| 3 | 0.3 Schema drift cleanup (REMOVE GL fields) | — | Aligns schema with retired-GL target. |
| 4 | 1.1 Unified import pipeline | 0.3 | Foundation for every ingestion path. |
| 5 | 4.1 Wire autoCodeTransaction on import | 1.1, 0.3 | Wired in Phase 1 (resolution #7 = KEEP). |
| 6 | 1.2 CSV import wizard | 1.1 | Business priority — CSV-only at launch. |
| 7 | 1.4 Manual entry | 1.1 | Cheap to ship alongside CSV. |
| 8 | 1.5 Backfill | 1.2 | Uses 1.2's wizard with no separate mode. |
| 9 | 4.3 Cardholder receipts (moved up) | 1.1, 0.4 | Wire during Phase 1 (resolution #10 = HIGH priority). |
| 10 | 3.1 Retire double-entry GL (delete entities + UI) | — | Resolution #1 = YES. Hard delete. |
| 11 | 3.2 Migrate report readers off ledger | 3.1 | ExecutiveOverview, FinancePLReport, FinanceExport. |
| 12 | 3.3 Remove dormant code paths + cash-undeposited flow | 3.1, 3.2 | Includes deleting `triggerUnpositedFundsAlert` + `checkUnpositedFundsMatch` (resolution #12). |
| 13 | 3.4 Historical data handling | 3.1, 3.2 | N/A for FinancialLedger (empty per resolution #11). |
| 14 | 2.4 Confirm canonical reconciliation page | 3.1 | Resolution #2: `/transaction-reconciliation`. Delete `/finance-reconciliation` + `BankMatchingTab`. |
| 15 | 2.3 Disambiguate paired_transaction_id | — | Independent; can run parallel. |
| 16 | 2.2 Internal transfer auto-classification | 2.3 | Auto-detect, suggest, require human confirm (resolution #5). |
| 17 | 2.5 Reconciliation workspace UX | 2.4, 2.3 | Variance + lock + reconcile. |
| 18 | 0.5 Period lock | 2.5 | Per-LLC; admin/accounting can lock; admin-only unlock with reason (resolution #6). |
| 19 | 2.1 Audit trail | 0.5 | Full capture, indefinite retention (resolution #9). |
| 20 | 4.4 Reconciliation report PDF | 2.5, 0.5 | Builds on canonical workspace. |
| 21 | 4.2 Multi-invoice splits | 2.5 | Resolution #8: overpayment → unapplied credit, NOT new invoice. |
| 22 | 0.2 FinancialLedger banner | N/A | RESOLVED via resolution #11 — table empty in production; no banner needed. |

---

## Section 6 — Locked Resolutions

> **Resolutions locked: 2026-05-06.** All 14 prior open decisions are resolved. This section records the binding answers; implementation phases reference these by number.

1. **RESOLVED — Retire double-entry GL: YES.** Delete all four entities (`JournalEntry`, `JournalLine`, `FinancialLedger`, `GeneralLedgerTransaction`) and their UI entirely. No automated JE writers will be built.
   - *Affects:* 0.3, 3.1, 3.2, 3.3, 3.4.

2. **RESOLVED — Canonical reconciliation page: `/transaction-reconciliation`.** Delete `/finance-reconciliation` and `BankMatchingTab` outright.
   - *Affects:* 2.4, 2.5, 4.4.

3. **RESOLVED — Plaid timing: CSV ships first; Plaid when available.** No Plaid work in MVP.
   - *Affects:* 1.2 vs. 1.3 sequencing.

4. **RESOLVED — CSV format breadth: CSV only at launch (no OFX/QFX).**
   - *Affects:* 1.2.

5. **RESOLVED — Internal transfer policy: Auto-detect, suggest pairs, require human confirm.**
   - *Affects:* 2.2.

6. **RESOLVED — Period lock authority: Per-LLC.** Admin OR Accounting role can lock when reconciled. Admin-only unlock with required reason. Audit-logged.
   - *Affects:* 0.5, 2.5.

7. **RESOLVED — `autoCodeTransaction`: KEEP and wire on import.**
   - *Affects:* 4.1, 3.3.

8. **RESOLVED — Overpayment policy: Apply excess as unapplied credit on resident's billing account; auto-apply to next invoice.** **Reject** current `PostPaymentSplitDialog.jsx` behavior of creating a new invoice for overpayment.
   - *Affects:* 4.2.

9. **RESOLVED — Audit trail: Full capture, indefinite retention.** Captures status changes, allocation CRUD, lock/unlock, pairing, reconciliation.
   - *Affects:* 2.1.

10. **RESOLVED — Cardholder receipts: HIGH priority, wire during Phase 1.**
    - *Affects:* 4.3.

11. **RESOLVED — `FinancialLedger` rows: N/A — verified empty in production.** No migration concern.
    - *Affects:* 0.2, 3.4.

12. **RESOLVED — Cash-undeposited alerts: DELETE entire flow** (`triggerUnpositedFundsAlert`, `checkUnpositedFundsMatch`). No replacement.
    - *Affects:* 3.2, 3.3.

13. **RESOLVED — Sign convention: Positive = inflow, negative = outflow.**
    - *Affects:* 1.1.

14. **RESOLVED — `FinanceExport` column shape: Redesign for the simplified model.** No legacy consumer to preserve.
    - *Affects:* 3.2.
