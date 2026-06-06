# Bank Reconciliation System — Reconciliation Audit

Read-only audit performed 2026-05-06 on branch `claude/connect-sac-crm-repo-vdE32`.
Every claim cites a file path and line. Items requiring business-side input are
flagged with "needs human clarification".

The codebase exhibits a clear bifurcation: a **simplified cash-basis pipeline**
based on `BankTransaction` + `TransactionAllocation` (used by the live UI), and a
**legacy double-entry skeleton** based on `JournalEntry` / `JournalLine` /
`FinancialLedger` / `GeneralLedgerTransaction` that is partially wired but not
end-to-end functional. Several "core" backend functions exist but are never
invoked from the application.

---

## Section 1 — Reconciliation System Inventory

| Entity | Schema location | Read sites | Write sites | Status field & transitions | Classification |
|---|---|---|---|---|---|
| BankAccount | `base44/entities/BankAccount.jsonc:1` | `src/pages/BankAccounts.jsx:32`; `src/pages/FinanceReconciliation.jsx:36`; `src/components/billing/PostPaymentDialog.jsx:73`; `src/components/billing/PostPaymentSplitDialog.jsx:83`; `src/pages/BankConnections.jsx:31`; `base44/functions/syncPlaidTransactions/entry.ts:29`; `base44/functions/consistencyAudit/entry.ts:59`; `base44/functions/seedTestData/entry.ts:58` | `src/pages/BankAccounts.jsx:40-53` (create/update/delete); `base44/functions/seedTestData/entry.ts:140` | No status enum; only `active` boolean (`BankAccount.jsonc:38`) | Core to simplified model |
| BankTransaction | `base44/entities/BankTransaction.jsonc:1` | `src/pages/FinanceDashboard.jsx:35,40,46`; `src/pages/ExpenseCoding.jsx:452`; `src/pages/CodedTransactions.jsx:99`; `src/pages/TransactionReconciliation.jsx:59`; `src/pages/AlertCenter.jsx:79`; `src/pages/DailyOperations.jsx:97`; `src/pages/ProfitabilityReport.jsx:34`; `src/pages/FinanceAlerts.jsx:46`; `src/components/AlertBadge.jsx:28`; `base44/functions/postBankTransactionToGL/entry.ts:38`; `base44/functions/matchInvoiceToTransaction/entry.ts:33-34`; `base44/functions/autoCodeTransaction/entry.ts:37`; `base44/functions/generateExpenseReport/entry.ts:45`; `base44/functions/calculateBudgetVariance/entry.ts:58` | `src/pages/ExpenseCoding.jsx:278` (→`coded`); `src/pages/TransactionReconciliation.jsx:64-92` (`reconciled`, pairing); `src/components/transactions/EditCodingModal.jsx:191`; `base44/functions/promoteFeedTransaction/entry.ts:33` (create from feed); `base44/functions/matchInvoiceToTransaction/entry.ts:89` (`reconciled`+`status:'reconciled'`); `base44/functions/postBankTransactionToGL/entry.ts:137` (sets `posted_to_gl`); `base44/functions/notifyCardHolderContacts/entry.ts:173`; `base44/functions/parseCardLastFour/entry.ts:69`; `base44/functions/validateAndCodeTransaction/entry.ts:58` | `status` enum: `pending_coding` → `coded` → `reconciled` (`BankTransaction.jsonc:38-47`); separate `reconciled` boolean (`:66-79`). ⚠️ Also written as `'approved'` checked in `postBankTransactionToGL/entry.ts:55` though that value is not in the enum — needs human clarification. | Core to simplified model |
| BankReconciliation | `base44/entities/BankReconciliation.jsonc:1` | `src/pages/FinanceReconciliation.jsx:74`; `src/components/finance/ReconciliationStatusWidget.jsx:17`; `src/components/finance/BankMatchingTab.jsx`; `src/pages/FinanceExport.jsx:73` | `src/pages/FinanceReconciliation.jsx:74`; `src/components/finance/BankMatchingTab.jsx:108` | `status` enum: `pending` → `completed` (`BankReconciliation.jsonc:22-29`). No reopen / lock semantics. | Shared / needs careful handling |
| BankTransactionPairing | `base44/entities/BankTransactionPairing.jsonc:1` | None observed beyond writes | `src/pages/TransactionReconciliation.jsx:78` | No status (`BankTransactionPairing.jsonc`). `pairing_type` enum: `intercompany_transfer`, `intercompany_loan`. | Core to simplified model |
| JournalEntry | `base44/entities/JournalEntry.jsonc:1` | `src/pages/FinanceGL.jsx:178,184` | `src/pages/FinanceGL.jsx:58,63` (manual only) | No status field. | Defined but never used (only manual GL page) |
| JournalLine | `base44/entities/JournalLine.jsonc:1` | `src/pages/FinanceGL.jsx:60,184` | `src/pages/FinanceGL.jsx:60-66` (manual only) | No status field. | Defined but never used |
| ChartOfAccounts | `base44/entities/ChartOfAccounts.jsonc:1` | `src/pages/FinanceGL.jsx:35`; `src/pages/RecurringExpenses.jsx:52`; `src/pages/FinancePLReport.jsx:41`; `src/pages/VendorRules.jsx:51`; `src/pages/ReceiptSubmission.jsx:53`; `src/components/billing/PostPaymentDialog.jsx:80`; `src/components/billing/PostPaymentSplitDialog.jsx:90` | None directly observed (no `.create` writers in scope). | `active` boolean only (`ChartOfAccounts.jsonc:35`). | Shared / needs careful handling |
| FinancialLedger | `base44/entities/FinancialLedger.jsonc:1` | `src/pages/ExecutiveOverview.jsx:61`; `src/pages/FinanceReconciliation.jsx:43`; `src/pages/FinanceExport.jsx`; `src/pages/CRMDocumentation.jsx:567` | No `.create` calls found anywhere in `src/` or `base44/functions/`. | No status field. | Defined but never used (read-only legacy table) |
| GeneralLedgerTransaction | `base44/entities/GeneralLedgerTransaction.jsonc:1` | `src/pages/FinancePLReport.jsx:30`; `src/components/finance/BankMatchingTab.jsx:39,96`; `base44/functions/checkUnpositedFundsMatch/entry.ts:46,80,92` | `base44/functions/postBankTransactionToGL/entry.ts:109`; `base44/functions/triggerUnpositedFundsAlert/entry.ts:32`; `base44/functions/checkUnpositedFundsMatch/entry.ts:92` (update only) | `reconciled` boolean (`GeneralLedgerTransaction.jsonc:79`); `type` enum incl. `cash_undeposited`. | Double-entry only (and only one writer that is itself dormant) |
| ExpenseCategory | `base44/entities/ExpenseCategory.jsonc:1` | `src/pages/ExpenseCoding.jsx:455`; `src/pages/CodedTransactions.jsx:108`; `src/pages/FinanceDashboard.jsx:30`; `src/pages/DailyOperations.jsx:105`; `src/pages/ExpenseCategoryManagement.jsx:56`; `src/pages/ProfitabilityReport.jsx:38`; `src/components/budget/BudgetAlertsList.jsx:24`; `src/components/facility/DefaultExpenseProfileManager.jsx:27` | `src/pages/ExpenseCategoryManagement.jsx:143-168`; `base44/functions/seedTestData/entry.ts:115`; `base44/functions/cleanupExpenseCategories/entry.ts:98` | `status` enum: `active` / `archived` (`ExpenseCategory.jsonc:25-32`). | Core to simplified model |
| TransactionAllocation | `base44/entities/TransactionAllocation.jsonc:1` | `src/pages/CodedTransactions.jsx:104`; `src/pages/FinanceDashboard.jsx:53`; `src/pages/DailyOperations.jsx:101`; `src/pages/ProfitabilityReport.jsx:30`; `src/pages/ExpenseCategoryManagement.jsx:61`; `base44/functions/postBankTransactionToGL/entry.ts:63`; `base44/functions/calculateBudgetVariance/entry.ts:71`; `base44/functions/checkBudgetAlerts/entry.ts:19`; `base44/functions/generateExpenseReport/entry.ts:42`; `base44/functions/validateAndCodeTransaction/entry.ts:34`; `base44/functions/cleanupExpenseCategories/entry.ts:83-88` | `src/pages/ExpenseCoding.jsx:284`; `src/components/transactions/EditCodingModal.jsx:198-201`; `base44/functions/autoCodeTransaction/entry.ts:108` (bulkCreate); `base44/functions/seedTestData/entry.ts:227` | No status field. | Core to simplified model |
| VendorRule | `base44/entities/VendorRule.jsonc:1` | `src/pages/ExpenseCoding.jsx:230`; `src/pages/VendorRules.jsx:39-42`; `base44/functions/autoCodeTransaction/entry.ts:53` | `src/pages/ExpenseCoding.jsx:166`; `src/pages/VendorRules.jsx:91-107`; `base44/functions/seedTestData/entry.ts:156` | `confidence` enum (`auto`/`manual`); `active` boolean. | Core to simplified model |
| DefaultExpenseProfile | `base44/entities/DefaultExpenseProfile.jsonc:1` | `src/components/facility/DefaultExpenseProfileManager.jsonc:21`; `base44/functions/autoCodeTransaction/entry.ts:76`; `base44/functions/validateDefaultExpenseProfile/entry.ts:19` | `src/components/facility/DefaultExpenseProfileManager.jsx:54-72`; `base44/functions/seedTestData/entry.ts:179` | No status field. | Core to simplified model |

### Entity prose summaries

- **BankAccount** (`BankAccount.jsonc:1-52`): Per-LLC account with `account_name`, `bank_name` enum (Wells Fargo / Chase only — `:14-19`), `account_type` (Checking/Savings), `last_four`, `plaid_connected`, `active`. Lifecycle: created/edited via `BankAccounts.jsx`; soft-deactivate via `active`.
- **BankTransaction** (`BankTransaction.jsonc:1-115`): Master record once a transaction is "in the system". Required fields are `amount`, `transaction_date`, `description`. Carries both a status enum and a parallel `reconciled` boolean (`:66-79`); these can drift. `posted_to_gl`/`gl_transaction_id`/`posted_at` are referenced in `postBankTransactionToGL` (`entry.ts:46,137-141`) but **not declared in the schema** — needs human clarification. Lifecycle: created via `promoteFeedTransaction` from `BankFeedTransaction`, coded via `ExpenseCoding`, reconciled via `TransactionReconciliation` or auto-reconciled via `matchInvoiceToTransaction`.
- **BankReconciliation** (`BankReconciliation.jsonc:1-40`): A statement-period reconciliation header with `statement_start`, `statement_end`, `ending_balance`. Created when user clicks Save in `FinanceReconciliation.jsx:74` and on bank-matching success in `BankMatchingTab.jsx:108`. Does NOT lock the period; underlying transactions remain editable (only `BankTransaction.reconciled=true` triggers `validateTransactionEdit` enforcement).
- **BankTransactionPairing** (`BankTransactionPairing.jsonc:1-45`): Records the link between two halves of an intercompany move. Bidirectional `paired_transaction_id` is also written back to both `BankTransaction` rows (`TransactionReconciliation.jsx:85-94`).
- **JournalEntry / JournalLine** (`JournalEntry.jsonc`, `JournalLine.jsonc`): Classical debit/credit journal pair. Only `FinanceGL.jsx` creates/edits them; no automated workflow writes JEs. `external_uid` (`JournalEntry.jsonc:15`) suggests planned dedup but no consumer.
- **ChartOfAccounts** (`ChartOfAccounts.jsonc:1-47`): Per-LLC account list (codes, types Asset/Expense/Revenue/Non-Expense). Read by GL screens, recurring-expense and post-payment dialogs. No automated CoA creator in repo.
- **FinancialLedger** (`FinancialLedger.jsonc:1-54`): Hybrid (debit/credit + amount + transaction_type). Read by Executive Overview and Finance Reconciliation; **no `.create` calls anywhere** in `src/` or `base44/functions/`. Likely populated by historical migration only — needs human clarification.
- **GeneralLedgerTransaction** (`GeneralLedgerTransaction.jsonc:1-97`): Single-line GL with type enum incl. `cash_undeposited`. Written only by `postBankTransactionToGL` (dormant — see §2) and `triggerUnpositedFundsAlert`. Consumed by `FinancePLReport`, `BankMatchingTab`, and `checkUnpositedFundsMatch`.
- **ExpenseCategory** (`ExpenseCategory.jsonc:1-48`): Integer code + name + group enum. Used as the coding target on allocations. Has `archived` lifecycle.
- **TransactionAllocation** (`TransactionAllocation.jsonc:1-40`): Splits a `BankTransaction` across `(facility, expense_category, optional resident XOR staff)`. ⚠️ `gl_code` is required by `postBankTransactionToGL/entry.ts:73-78` but is **not in the schema** — needs human clarification.
- **VendorRule** (`VendorRule.jsonc:1-49`): Auto-coding rule. ⚠️ Schema declares `vendor_name_pattern`, `suggested_gl_code`, `suggested_facility_id`, `confidence` (`:9-29`), but the UI (`ExpenseCoding.jsx:166-170`, `:236-243`) and `autoCodeTransaction` (`entry.ts:53-69`) read/write `vendor_name`, `expense_category_id`, `default_allocation_percentage`, `is_active`, `allocation_rules`. Schema and runtime do not agree — needs human clarification.
- **DefaultExpenseProfile** (`DefaultExpenseProfile.jsonc:1-28`): Per-facility allocation template summing to 100%; consumed only by `autoCodeTransaction` (which is dormant — see §2).

---

## Section 2 — Reconciliation Workflow Mapping

### Step 1 — IMPORT

| Entry point | File:line | State |
|---|---|---|
| Plaid sync (UI trigger) | `src/pages/BankConnections.jsx:109` (`syncPlaidTransactions`) | BUILT |
| Plaid link token | `src/pages/BankConnections.jsx:56` (`getPlaidLinkToken`) | BUILT |
| Plaid token exchange | `src/pages/BankConnections.jsx:71` (`exchangePlaidToken`) → writes `PlaidConnection` (`base44/functions/exchangePlaidToken/entry.ts:48-65`) | BUILT |
| Plaid feed import | `base44/functions/syncPlaidTransactions/entry.ts:73` writes `BankFeedTransaction` | BUILT |
| Feed → BankTransaction promotion | `base44/functions/syncPlaidTransactions/entry.ts:87` invokes `promoteFeedTransaction`; `base44/functions/promoteFeedTransaction/entry.ts:33` creates BankTransaction | BUILT |
| CSV upload | (no `*.csv` upload page found in `src/pages/` for transactions) | MISSING |
| Manual entry of BankTransaction | (no UI page found that calls `BankTransaction.create` directly) | MISSING |
| Webhook ingestion | (no Plaid webhook function present) | MISSING |
| `seedTestData` (dev only) | `base44/functions/seedTestData/entry.ts:203` | BUILT (dev/test) |

⚠️ Needs human clarification: how do non-Plaid bank statements (e.g. accounts not connected) get into the system? Plaid is currently the only production import path.

### Step 2 — AUTO-CODING

| Entry point | File:line | State |
|---|---|---|
| `autoCodeTransaction` function | `base44/functions/autoCodeTransaction/entry.ts:1-125` | DORMANT |
| Frontend invocations of `autoCodeTransaction` | `grep "autoCodeTransaction" src/` returns only a doc string in `src/pages/CRMDocumentation.jsx:574` | DORMANT (never invoked) |
| Inline UI auto-suggest from VendorRule | `src/pages/ExpenseCoding.jsx:230-247` reads `VendorRule.list()` and pre-populates allocations client-side | PARTIAL (works but bypasses `autoCodeTransaction`; reads fields not in `VendorRule.jsonc`) |
| `validateAndCodeTransaction` | `base44/functions/validateAndCodeTransaction/entry.ts:27-58` | ⚠️ Backend exists; not seen invoked from `src/` — needs human clarification |

`autoCodeTransaction` (1) tries `VendorRule` exact match by normalized vendor name and uses `rule.allocation_rules[]` (`entry.ts:52-69`); (2) falls back to `DefaultExpenseProfile` for the transaction's facility (`:75-94`); (3) bulk-creates `TransactionAllocation` rows (`:108`). The function is functional but appears to be unwired from the live workflow.

### Step 3 — MANUAL CODING

| Entry point | File:line | State |
|---|---|---|
| `/expense-coding` page | `src/pages/ExpenseCoding.jsx:43-455` | BUILT |
| Loads `pending_coding` queue | `src/pages/ExpenseCoding.jsx:452` | BUILT |
| Sets status to `coded` | `src/pages/ExpenseCoding.jsx:278-281` | BUILT |
| Writes `TransactionAllocation` rows | `src/pages/ExpenseCoding.jsx:283-285` | BUILT |
| Vendor-rule creation prompt | `src/pages/ExpenseCoding.jsx:162-178` | BUILT |
| Edit modal | `src/components/transactions/EditCodingModal.jsx:191-201` | BUILT |
| Reconciled-edit guard (client-side) | `src/pages/ExpenseCoding.jsx:268-270` | BUILT |
| Server-side guard | `base44/functions/validateTransactionEdit/entry.ts:25-37` | BUILT but ⚠️ no callers found in `src/` |

### Step 4 — MATCHING

| Entry point | File:line | State |
|---|---|---|
| `matchInvoiceToTransaction` (deposits → invoices) | `base44/functions/matchInvoiceToTransaction/entry.ts:1-144` | BUILT |
| UI trigger | `src/pages/DailyOperations.jsx:117` (`run_all`) | BUILT |
| `checkUnpositedFundsMatch` | `base44/functions/checkUnpositedFundsMatch/entry.ts:1-164` (cron) | BUILT |
| `triggerUnpositedFundsAlert` | `base44/functions/triggerUnpositedFundsAlert/entry.ts:32` | BUILT |
| Bank-feed ↔ GLT manual match (UI) | `src/components/finance/BankMatchingTab.jsx:29-108` | BUILT |
| Deposit-to-payment side effect | `matchInvoiceToTransaction/entry.ts:104-116` creates `AccountingPayment` and updates `AccountingInvoice` | BUILT |

`matchInvoiceToTransaction` scoring: amount exact = +2; date within 3d = +2 (10d = +1); payer-name word overlap = +1; threshold ≥4 auto-reconciles (`entry.ts:51-95`). When auto-reconciled it writes `BankTransaction.reconciled=true`, `status='reconciled'`, **and** `paired_transaction_id = bestMatch.id` even though that field is supposed to point to another `BankTransaction` (`BankTransaction.jsonc:88-91`). ⚠️ This conflates the bank-pairing slot with invoice linking.

### Step 5 — RECONCILIATION

| Entry point | File:line | State |
|---|---|---|
| `/transaction-reconciliation` (per-month, per-`BankTransaction`) | `src/pages/TransactionReconciliation.jsx:43-359` | BUILT |
| `/finance-reconciliation` (statement vs `FinancialLedger`) | `src/pages/FinanceReconciliation.jsx:19-237` | BUILT |
| Bank Matching tab inside Finance Reconciliation | `src/pages/FinanceReconciliation.jsx:132`; `src/components/finance/BankMatchingTab.jsx:1-108` | BUILT |
| Status widget | `src/components/finance/ReconciliationStatusWidget.jsx:17` | BUILT |

The two pages overlap and use **different source data**:

- `TransactionReconciliation.jsx` lists `BankTransaction` grouped by `statement_month`; toggling the checkbox sets `reconciled=true`/`reconciled_at`/`reconciled_by_user_id` on each `BankTransaction` (`:62-73`). It does NOT create a `BankReconciliation` record.
- `FinanceReconciliation.jsx` lists `FinancialLedger` rows for the LLC + bank account, and on Save creates a `BankReconciliation` record (`:74-82`) but does **not** mark the underlying `FinancialLedger` rows as cleared. The `BankReconciliation` row is therefore disconnected from any per-line reconciled state.
- `BankMatchingTab` operates on `BankFeedTransaction` ↔ `GeneralLedgerTransaction` and creates a `BankReconciliation` (`BankMatchingTab.jsx:108`) when each match completes.

⚠️ Needs human clarification: which of these three flows is the canonical one?

### Step 6 — JOURNAL ENTRY CREATION

| Entry point | File:line | State |
|---|---|---|
| `postBankTransactionToGL` | `base44/functions/postBankTransactionToGL/entry.ts:1-159` | DORMANT |
| Frontend invocations of `postBankTransactionToGL` | grep returns ZERO callers in `src/` | DORMANT |
| Manual JE writer | `src/pages/FinanceGL.jsx:58-66` | BUILT (manual only) |
| `triggerUnpositedFundsAlert` writes GLT directly | `base44/functions/triggerUnpositedFundsAlert/entry.ts:32` | BUILT |
| Any auto-writer of `JournalEntry` / `JournalLine` from a workflow | NONE | MISSING |
| Any auto-writer of `FinancialLedger` | NONE FOUND in repo (zero `.create` calls) | MISSING |

`postBankTransactionToGL` reads `TransactionAllocation`, validates each has `gl_code` and that the sum matches the transaction amount within $0.01, derives type from sign of `bankTxn.amount`, and creates one `GeneralLedgerTransaction` per allocation line. It is fully implemented but unreachable through current UI. It also references `bankTxn.posted_to_gl` / `gl_transaction_id` / `posted_at` and `bankTxn.status === 'approved'` — none of which appear in `BankTransaction.jsonc`.

### Step 7 — LOCKING

A search across `base44/entities/`, `base44/functions/`, and `src/` for `lock`, `locked`, `frozen`, `close period`, `period_lock`, `closed_period` returned no reconciliation-related hits. The only "locked" semantics are:

- `BankTransaction.reconciled === true` blocks edits in UI (`src/pages/ExpenseCoding.jsx:268-270`) and (in theory) server-side (`base44/functions/validateTransactionEdit/entry.ts:25-37`, no callers found).

**There is no period-lock concept anywhere.** A user can edit/delete reconciled transactions or post-dated transactions into a closed month with no programmatic guard outside the per-row `reconciled` flag.

---

## Section 3 — Cross-Module Interaction Map

### A) BILLING / INVOICES

- `matchInvoiceToTransaction/entry.ts:98-101` updates `AccountingInvoice` to `status:'paid', balance:0` on auto-match.
- `matchInvoiceToTransaction/entry.ts:104-116` creates an `AccountingPayment` linked to `bank_transaction_id`.
- Manual posting from billing: `src/components/billing/PostPaymentDialog.jsx:183` and `PostPaymentSplitDialog.jsx:270` create `AccountingPayment` rows; `:221` and `:308` update invoice status. `PostPaymentSplitDialog.jsx:330` can create a new invoice during split (overpayment / credit memo handling — needs human clarification on intent).
- ⚠️ No write-off, no credit-memo, no balance-recalc helper found beyond direct invoice updates. Balance is set imperatively, not recomputed.

### B) RESIDENTS

- `BankTransaction.facility_id` (`BankTransaction.jsonc:9`) and `TransactionAllocation.resident_id` / `staff_id` (`TransactionAllocation.jsonc:17-23`) are the only resident links from the bank side.
- `matchInvoiceToTransaction/entry.ts:106-107` propagates `resident_id` from invoice into the `AccountingPayment`.
- ⚠️ No code path links a move-in deposit, move-out refund, hold, or transfer event to a `BankTransaction` automatically — needs human clarification on whether move-in deposits are expected to flow through reconciliation.

### C) PAYMENTS

- `AccountingPayment.create` writers: `PostPaymentDialog.jsx:183`, `PostPaymentSplitDialog.jsx:270`, `matchInvoiceToTransaction/entry.ts:104`.
- Multi-invoice splits use a shared `reference_number` (`PostPaymentSplitDialog.jsx:42, 280`). Each row is its own `AccountingPayment`; allocation in `Transactions.jsx:122-131` uses `reference_number` to group them.
- `BankTransaction → AccountingPayment` linkage uses `bank_transaction_id` field on `AccountingPayment` (set in `matchInvoiceToTransaction/entry.ts:112`). ⚠️ Field is not in `BankTransaction.jsonc` schema; must be on `AccountingPayment` (out of audit scope).

### D) REPORTING

| Report function | Source entities | Breaks if JournalEntry/FinancialLedger/GLT removed? |
|---|---|---|
| `getAccountsReceivableReport` | `AccountingInvoice`, `Resident`, `PayerAlias`, `Facility` (`getAccountsReceivableReport/entry.ts:34,76,86,96`) | No |
| `getRevenueByPayerReport` | `AccountingInvoice`, `PayerAlias` (`entry.ts:41,90`) | No |
| `getRevenueByFacilityReport` | `AccountingInvoice`, `Facility` (`entry.ts:42,69`) | No |
| `getRevenueByPeriodReport` | `AccountingInvoice` (`entry.ts:42`) | No |
| `generateExpenseReport` | `BankTransaction` + `TransactionAllocation` (`entry.ts:42,45`) | No |
| `calculateBudgetVariance` | `BankTransaction`, `TransactionAllocation` (`entry.ts:58,71`) | No |
| `checkBudgetAlerts` | `TransactionAllocation` (`entry.ts:19`) | No |
| `FinancePLReport.jsx` | `GeneralLedgerTransaction`, `ChartOfAccounts` (`:30,41`) | **YES — would break** |
| `ExecutiveOverview.jsx` (ledger card) | `FinancialLedger` (`:61`) | **YES — would break** |
| `FinanceReconciliation.jsx` (ledger tab) | `FinancialLedger` (`:43`) | **YES — would break** |
| `FinanceGL.jsx` | `JournalEntry`, `JournalLine`, `ChartOfAccounts` (`:35,58,60,178,184`) | **YES — would break** |
| `BankMatchingTab.jsx` | `GeneralLedgerTransaction`, `BankFeedTransaction` (`:29,39`) | **YES — would break** |
| `checkUnpositedFundsMatch` | `GeneralLedgerTransaction` (`entry.ts:46,80,92`) | **YES — would break** |

### E) TRANSFERS

- `BankTransactionPairing` entity + `BankTransaction.paired_transaction_id` / `pairing_type` is the only mechanism (`TransactionReconciliation.jsx:75-94`; `BankTransaction.jsonc:88-99`).
- ⚠️ No automatic detection: pairing is 100% user-initiated via `TransactionPairingDialog`. There is no rule that excludes paired transfers from P&L computations (`generateExpenseReport/entry.ts:42-45` does not filter by `pairing_type`).
- `matchInvoiceToTransaction/entry.ts:94` overloads `paired_transaction_id` to point at an invoice — see §2 step 4.

### F) MULTI-LLC ISOLATION

- `llc_id` is **declared** on `BankAccount` (required, `BankAccount.jsonc:47`), `BankTransaction` (`:5`, optional), `JournalEntry` (required, `:21`), `JournalLine` (required, `JournalLine.jsonc:8,27`), `FinancialLedger` (required, `:51`), `GeneralLedgerTransaction` (required, `GeneralLedgerTransaction.jsonc:91`), `ChartOfAccounts` (required, `:41`), `BankReconciliation` (required, `:34`), `BankFeedTransaction` (required, `BankFeedTransaction.jsonc:57`), `PlaidConnection` (required, `:51`), `VendorRule` (optional/global, `VendorRule.jsonc:5-7`).
- `llc_id` is **NOT** declared on `BankTransactionPairing`, `TransactionAllocation`, `ExpenseCategory`, `DefaultExpenseProfile` — meaning intercompany pairings, allocations, and category lookups have no per-LLC scoping at the schema level.
- Frontend filtering: most finance pages use `LLCContext` and gate `enabled: !!selectedLLCId && selectedLLCId !== "all"` (e.g. `FinanceReconciliation.jsx:37,47`). However `TransactionReconciliation.jsx:59` lists ALL `BankTransaction` records with no LLC filter. ⚠️ `ExpenseCoding.jsx:452` likewise pulls global `pending_coding` — a user could code transactions that belong to a different LLC if access controls don't enforce it. Needs human clarification on whether RLS handles this server-side.
- No "cross-LLC miscoding" guard found anywhere in `base44/functions/`.

### G) AUDIT TRAIL

- `BillingAuditLog` is read in `Transactions.jsx:54` but **not written** by any reconciliation function (grep of `postBankTransactionToGL`, `autoCodeTransaction`, `matchInvoiceToTransaction`, `promoteFeedTransaction`, `syncPlaidTransactions`, `validateTransactionEdit` returns nothing).
- `LLCAuditLog` — no writes from any reconciliation flow.
- `ActivityLog` — no writes from any reconciliation flow.
- `AccountingAuditLog` — no entity file by that exact name; not written from reconciliation flows.

⚠️ Reconciliation/coding actions are **not audited**. The only persisted forensic data is the field stamps `coded_by_user_id`/`coded_at`/`reconciled_by_user_id`/`reconciled_at` on `BankTransaction` itself.

---

## Section 4 — Simplification Impact Analysis

Target model: BankTransaction is single source of truth, three states `pending_coding → coded → reconciled`, no JournalEntry on reconcile, internal transfers excluded from P&L, period lock prevents post-reconciliation edits.

### WHAT BREAKS

1. `src/pages/FinancePLReport.jsx:30,41` reads `GeneralLedgerTransaction` + `ChartOfAccounts`; without GLT this report is empty.
2. `src/pages/FinanceGL.jsx` (entire page) is dedicated to manual `JournalEntry` / `JournalLine` editing.
3. `src/pages/ExecutiveOverview.jsx:61` "exec-ledger" card reads `FinancialLedger`.
4. `src/pages/FinanceReconciliation.jsx:43` "Ledger Reconciliation" tab depends on `FinancialLedger`.
5. `src/components/finance/BankMatchingTab.jsx:29,39` matches `BankFeedTransaction` against `GeneralLedgerTransaction`.
6. `base44/functions/checkUnpositedFundsMatch/entry.ts:46,80` (and its alert flow) operates entirely on `GeneralLedgerTransaction` rows of type `cash_undeposited`.
7. `base44/functions/triggerUnpositedFundsAlert/entry.ts:32` creates GLT records as part of the alert flow.
8. `base44/functions/postBankTransactionToGL/entry.ts` (entire function) becomes dead code.
9. `src/pages/FinanceExport.jsx:73` exports `BankReconciliation` and likely other GL data — needs human clarification on whether export targets must remain stable.

### WHAT NEEDS TO BE BUILT

1. **Period lock**. No `period_lock`, `closed_period`, `accounting_period` entity or field exists anywhere. A new entity (or fields on `BankAccount`/LLC config) is required, plus enforcement in `validateTransactionEdit/entry.ts` (currently only checks the per-row `reconciled` flag, `:25-37`).
2. **Internal transfer classifier**. Pairing today is manual via `TransactionPairingDialog` invoked from `TransactionReconciliation.jsx:322-329`. Auto-detection (matching outflow on LLC A to inflow on LLC B by date+amount) does not exist.
3. **P&L exclusion of transfers**. `generateExpenseReport/entry.ts:42-45` and `calculateBudgetVariance/entry.ts:58-71` do not consult `pairing_type` or `paired_transaction_id`. `ProfitabilityReport.jsx:34` likewise has no exclusion.
4. **Variance calculator**. `FinanceReconciliation.jsx:68-71` computes `difference = statementBal - clearedBalance` only on the legacy `FinancialLedger` tab. No equivalent against `BankTransaction` rows exists in `TransactionReconciliation.jsx`.
5. **Reconciliation report**. `BankReconciliation` headers are stored (`FinanceReconciliation.jsx:74`; `BankMatchingTab.jsx:108`) but there is no report page that lists historical reconciliations with their detail — only a status widget (`ReconciliationStatusWidget.jsx:17`).
6. **Server-side enforcement of edit guard**. `validateTransactionEdit/entry.ts` exists but has no callers in `src/`.

### WHAT'S ALREADY IN GOOD SHAPE

1. `BankTransaction.status` enum is exactly the three target states (`BankTransaction.jsonc:38-47`).
2. `BankTransaction` carries `coded_by_user_id`, `coded_at`, `reconciled_by_user_id`, `reconciled_at` (`:53-79`).
3. `TransactionAllocation` already supports facility/resident/staff splits (`TransactionAllocation.jsonc:5-32`).
4. Plaid → Feed → BankTransaction promotion is end-to-end functional (`syncPlaidTransactions/entry.ts:73-92`; `promoteFeedTransaction/entry.ts:33-54`).
5. Manual coding UI is complete (`ExpenseCoding.jsx:200-455`).
6. Per-row reconciliation toggle is complete (`TransactionReconciliation.jsx:62-73`).
7. Pairing UI exists (`TransactionReconciliation.jsx:75-105`).
8. Vendor rule autosuggest works client-side (`ExpenseCoding.jsx:230-247`).

### MIGRATION CONCERNS

1. **Existing `JournalEntry`/`JournalLine` rows** created by users in `FinanceGL.jsx:58-66` would need migration policy (preserve read-only vs. delete).
2. **Existing `FinancialLedger` rows**: source unknown — no `.create` call exists in current code, so existing rows came from migration or manual seed. Needs human clarification.
3. **Existing `GeneralLedgerTransaction` rows** created via `postBankTransactionToGL` (if it was ever run) or `triggerUnpositedFundsAlert` would orphan if the entity is dropped. The `cash_undeposited` alert flow (`checkUnpositedFundsMatch`) needs to be re-implemented on top of the simplified model.
4. **Historical `BankReconciliation` rows** were created with two different shapes — `FinanceReconciliation.jsx:74-82` writes per-LLC/per-account/per-period statements, while `BankMatchingTab.jsx:108` writes one per matched-feed-row. Reports built on these will see mixed semantics. Needs human clarification.
5. **`BankTransaction.paired_transaction_id` overloaded** by `matchInvoiceToTransaction/entry.ts:94` to point at an invoice rather than another bank transaction. Any migration that re-introduces a strict transfer pair semantics must clean up these rows.
6. **Schema drift on `VendorRule`** (see §1 entity prose). Field rename or schema fix is required before relying on auto-coding.
7. **Schema drift on `TransactionAllocation` and `BankTransaction`** — `gl_code`, `posted_to_gl`, `gl_transaction_id`, `posted_at` are written by code but absent from JSONC. Drop them (cash-basis target) or add them to schema.
8. **Legacy callers**: `FinanceGL.jsx`, `FinancePLReport.jsx`, `ExecutiveOverview.jsx` (ledger card), `FinanceReconciliation.jsx` (ledger tab), `BankMatchingTab.jsx`, `checkUnpositedFundsMatch`, `triggerUnpositedFundsAlert`, `FinanceExport.jsx` will all need refactor or removal.

---

## Section 5 — Key Questions for Human Decision

1. **Is double-entry GL still a business requirement?** `JournalEntry`/`JournalLine` are only writable via the manual `FinanceGL.jsx` page; `FinancialLedger` has zero programmatic writers in repo. If the answer is "no", we can collapse the model. If "yes", much more work is required because no automated workflow currently produces JEs.
2. **Which reconciliation page is canonical: `/transaction-reconciliation` (per-`BankTransaction`) or `/finance-reconciliation` (statement-vs-`FinancialLedger`)?** They use different source data and only one creates a `BankReconciliation` header.
3. **What is the policy for the "undeposited funds" alert flow?** `checkUnpositedFundsMatch` and `triggerUnpositedFundsAlert` operate exclusively on `GeneralLedgerTransaction` rows of type `cash_undeposited`. If we drop GLT, the cash/check deposit-tracking SLA disappears. Is this monitoring actively used?
4. **For non-Plaid bank accounts, how do transactions enter the system?** No CSV import page, no manual `BankTransaction.create` UI, no webhook function exists. Is Plaid the sole production path or are statements being entered out-of-band?
5. **How should internal/intercompany transfers be detected?** Today pairing is 100% manual. Does the business want auto-pair (by amount + date + opposite-LLC), and what is the canonical list of transfer counterparties?
6. **Should reconciled transactions be editable by anyone (e.g. accounting manager) or strictly immutable?** Currently the only enforcement is a client-side check in `ExpenseCoding.jsx:268-270`; the server function `validateTransactionEdit` exists but is not called from the UI.
7. **What is the target audit-trail policy for reconciliation actions?** Today, coding/reconciling/posting writes nothing to `BillingAuditLog`, `LLCAuditLog`, `ActivityLog`, or `AccountingAuditLog`. Only field stamps on the row itself.
8. **Are write-offs and credit memos in scope?** No write-off code path exists. `PostPaymentSplitDialog.jsx:330` creates a new invoice for overpayment but the business semantics are unclear.
9. **What happens to historical `JournalEntry`, `JournalLine`, `FinancialLedger`, `GeneralLedgerTransaction` rows under simplification?** Preserve read-only, archive, or delete?
10. **What should "period lock" actually prevent — edits to coded transactions, edits to reconciled transactions, deletions, or new transactions dated into the locked period?**
