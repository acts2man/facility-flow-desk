# PostgREST 1,000-row cap — fetch audit (2026-09-11)

Supabase (via PostgREST) caps every request at **1,000 rows, silently** — no
error, no truncation flag, just fewer rows than asked for, and *which* 1,000
depends on sort order. This has already caused two production bugs:

- **Deposit Matching** — silently dropped 266 of 475 deposits.
- **Profitability Report** — silently dropped ~1,900 of 2,913 invoices.

This document is the full audit requested after the second incident: every
`base44.entities.*.list()` / `.filter()` call site that could return more than
1,000 rows, what was fixed, and what remains a documented, monitored risk.

## The fix

`src/lib/paginatedFetch.js` is now the ONE place pagination logic lives:

- `listAll(entityName, sort)` / `filterAll(entityName, query, sort)` — page an
  entity resolved by name until a page comes back short of 1,000 rows.
- `paginate(entity, method, argsBeforeLimit, { pageSize, maxPages })` — the
  shared low-level pager both of the above delegate to. Callers that already
  hold a resolved entity object, or need a bounded page count with a "did we
  hit the bound" signal (a UI truncation banner), call this directly instead
  of writing a local offset-loop.

`scripts/lint-fetch-limits.mjs` (wired into CI as
`.github/workflows/lint-fetch-limits.yml`) fails the build on any
`base44.entities.X.list(sort, N)` / `.filter(query, sort, N)` call site with a
literal `N >= 1000` outside `paginatedFetch.js` itself — the exact shape of
both prior incidents.

## What was fixed

**39 call sites** with an explicit limit of 1,000+ (the unambiguous case —
someone wrote a number believing it meant "give me everything") were
converted to `listAll()` / `filterAll()`, across 61 files. These included
every `AccountingInvoice`, `BankTransaction`, `TransactionAllocation`,
`Vendor`, `VendorRule`, `Task`, `SystemAlert`, `CollectionEffort`,
`AccountingPayment`, `BillingAuditLog`, `Resident`, `Staff`, `Facility`, and
`FunctionalAssignment` fetch that requested 1,000+ rows in one call.

**3 hand-rolled pagination loops** (each independently reinventing the same
offset-loop) were consolidated to call the shared `paginate()` helper instead:
`DepositMatching.jsx` (`fetchAllPages`/`fetchAllDeposits`), `ExpenseCoding.jsx`
(`fetchAllPending`), and `HealthCheck.jsx` (`fetchAll`).

**1 already-truncating live bug** found during the audit, not from an
explicit large limit but from a bare `.filter()` call with *no* limit at all:

| File | Call | Live count | Impact |
|---|---|---:|---|
| `src/pages/FinanceDashboard.jsx` | `BankTransaction.filter({ status: "pending_coding" })` | **1,761** (`bank_transaction` rows with `status = 'pending_coding'`) | The Finance Dashboard's "Uncoded Transactions" figure was silently capped at ~1,000 of 1,761 — already wrong, same failure class as the two prior incidents, just not yet reported. Fixed to `filterAll(...)`. |

## Full table of entities read via `list()`/`filter()`, with live row counts

Row counts are `select count(*)` against the live tables backing each entity,
taken 2026-09-11. "Scoped" means every call site for that entity filters by an
identifier that inherently bounds the result (a single resident/staff/
facility/task id, a date window, etc.) — table size does not translate to
result size for those, so a large table is not itself a red flag.

| Entity → table | Live rows | Typical call shape | Status |
|---|---:|---|---|
| `AccountingInvoice` → `accounting_invoice` | 2,913 | reports/exports, unscoped | **Fixed** (listAll, this + prior PR) |
| `BankTransaction` → `bank_transaction` | 2,116 | reports, status filters | **Fixed** (listAll/filterAll + the live truncation above) |
| `AccountingPayment` → `accounting_payment` | 2,857 | reports, unscoped | **Fixed** (listAll) |
| `BillingAuditLog` → `billing_audit_log` | 3,421 | audit trail, unscoped | **Fixed** (listAll) |
| `SystemAlert` → `system_alert` | 1,478 (688 with `resolved_at is null`) | mostly context/resident-scoped; **2 dashboard call sites** (`AccountingManagerDashboard.jsx`, `ResidentServicesCoordinatorDashboard.jsx`) run `filter({ resolved_at: null })` with no limit | **Watch list** — 688 is under the cap today but is the closest unscoped query to it; revisit if it crosses ~900 |
| `CollectionEffort` → `collection_effort` | 609 | reports | **Fixed** (listAll) |
| `CollectionCase` → `collection_case` | 353 | mostly `list("-created_date", 500)` (explicit, deliberate cap) or resident-scoped | Safe today |
| `CommunicationMessage` → `communication_message` | 8,202 | thread-scoped everywhere found | Scoped — no fix needed |
| `CommunicationThread` → `communication_thread` | 791 | mostly resident/external-key-scoped; one `filter({}, "-last_message_at", 500)` (explicit, deliberate cap) | Safe today, closest table to 1,000 among unscoped reads |
| `ResidentDocument` → `resident_document` | 1,471 | **always** `resident_id`-scoped | Scoped — no fix needed (a resident has at most dozens of documents) |
| `Timecard` → `timecard` | 2,898 | staff/date-window-scoped | Scoped — no fix needed |
| `ScheduleAssignment` → `schedule_assignment` | 15,945 | staff/date-window-scoped | Scoped — no fix needed |
| `TimesheetLink` → `timesheet_link` | 2,276 | staff/date-window-scoped | Scoped — no fix needed |
| `DisbursementEntry` → `disbursement_entry` | 3,743 | batch-scoped | Scoped — no fix needed |
| `PayrollImportDetail2024_2026` → `payroll_import_detail_2024_2026` | 5,552 | not read via this pattern in `src/` today | N/A |
| `BillingProfile` → `billing_profile` | 513 | `list()`/`filter()`, mostly resident-scoped or full-table admin reads | Safe today |
| `Resident` → `resident` | 266 | reports/exports, unscoped | **Fixed** where limit was 1,000+ (e.g. `IntercompanyTransfersReport.jsx`); several bare `.list()`/`.filter()` calls remain but the table itself is 266 rows — not at risk from its own growth rate |
| `Assignment` → `assignment` | 232 | reports, unscoped | Safe today |
| `Staff` → `staff` | 161 | reports, unscoped | **Fixed** where limit was 1,000+; bare calls elsewhere safe at current size |
| `Bed` / `Room` / `Facility` / `LLC` / `PayerAlias` / `ExpenseCategory` / `VendorRule` | 221 / 175 / 48 / 20 / 11 / 44 / 27 | reference-data dropdowns, bare `.list()` | Safe — physically bounded (facility/bed/room count is an operational ceiling, not a growth curve) |
| `InsurancePolicy` → `insurance_policy` | 254 | resident-scoped | Scoped |
| `BankAccount` / `AccountingCustomer` / `ReceiptPending` / `CardHolder` | 16 / 11 / 11 / 26 | reference data | Safe |

**Not fixed by this PR, by design:** ~850 call sites the automated scan
flagged that turned out, on inspection, to be single-record or otherwise
tightly-scoped lookups (`filter({ id })`, `filter({ resident_id })`,
`filter({ number })`, date-windowed queries, etc.) where the WHERE clause — not
the table's total size — bounds the result to a handful of rows. Rewriting
those to `listAll`/`filterAll` would add a pointless second round-trip to
every one of them for no safety benefit. The lint guard does not flag them
either, for the same reason: it targets the proven failure shape (a limit
literal >= 1,000, or a known copy-pasted offset-loop), not every possible
future one.

## Re-running this audit

```
node scripts/lint-fetch-limits.mjs
```
catches new instances of the proven failure shape automatically, in CI, on
every PR. For the broader judgment call (a previously-scoped query whose
result set has grown unbounded — e.g. `SystemAlert.filter({ resolved_at: null })`
above), re-run the `select count(*) ... where <call site's filter>` queries in
the watch-list table above periodically, or the next time this incident class
resurfaces.
