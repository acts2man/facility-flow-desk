# QuickBooks Legacy Rows in Financial Reports — Audit (2026-09-11)

## Scope

Confirms that every financial **report** counts `accounting_invoice` /
`accounting_payment` rows imported from QuickBooks
(`is_legacy_import = true`, `import_source = 'quickbooks'`,
`import_batch_id` like `QB-LEGACY-…` / `QB-PHASE2-…` / `MC-OPEN-…` / NULL,
invoice numbers like `257-HV`) exactly like CRM-created rows.

## Result

**No exclusion found in any of the report paths audited.** Every path below
already reads legacy rows on equal footing with CRM rows. Several files carry
explicit comments confirming this was fixed in an earlier session (the
Profitability paginated-fetch fix, the `p_source` default on the MasterCare
RPCs). This audit re-verified each path against the live schema and re-ran
the checks; nothing here required a code change.

| Path | File | Legacy handling |
|---|---|---|
| Profitability Report (incl. Before-consulting toggle, per-LLC/per-facility rows) | `src/pages/ProfitabilityReport.jsx:158-179` (invoice load), `:251-257` (revenue filter), `:432-450` (trend) | Loads `AccountingInvoice` via a manual offset-loop past the 1,000-row PostgREST cap (comment at :158 documents the exact prior bug: legacy rows have older dates and were silently dropped by a bare `list(-date, 5000)`). Revenue filter only excludes `status==="void"` and `invoice_type==="credit_memo"` — no `is_legacy_import`/`import_source` check anywhere in the file. |
| Executive Overview tiles | `src/pages/ExecutiveOverview.jsx:64` (listAll), `:96` (filter) | `listAll("AccountingInvoice", "-date")` (paginated), filter excludes only `status !== "void"` / `invoice_type !== "credit_memo"`. Comment at :82-85 explicitly ties it to the same service-month basis as Profitability. |
| Budget & Spending (`/finance-dashboard`, `FinanceDashboard.jsx`) | `src/pages/FinanceDashboard.jsx` | Expense-only dashboard — reads `BankTransaction`/`TransactionAllocation` (paginated via `listAll`/`filterAll`), never reads `accounting_invoice`. No legacy-row concern; nothing to fix. |
| Reserve targets (`ReservePlanningSection`) | `src/components/budget/ReservePlanningSection.jsx` | Computed from bank transaction history, not `accounting_invoice`. No legacy-row concern. |
| Finance Reports — P&L summary, AR aging, outstanding, payment summary, write-off report | `src/pages/FinanceReports.jsx:654` (invoices via `listAll`), `:666` (payments via `listAll` + `isCarePayment`), `:247` (revenue filter), `:261` (outstanding via `isCollectibleInvoice`), `:793-797` (report-type filters) | All reads paginated. Revenue/outstanding filters route through `isCollectibleInvoice()` (`src/lib/collectionsPredicate.js:36`) and inline `status==="void"/"draft"` + `invoice_type==="credit_memo"` checks — none reference `is_legacy_import`, `import_source`, `import_batch_id`, or an `LLC%-INV-%` number pattern. Write-off detection (`:800-801`, `:1024`) explicitly checks `invoice_type/status === "write_off"` so write-offs are not silently dropped. |
| MasterCare reports (`MastercareOutstandingReport.jsx`) | `src/pages/MastercareOutstandingReport.jsx:375` (`source` state, default `"all"`), `:402-412` (RPC calls) | Only caller of `get_mastercare_outstanding` / `get_mastercare_ytd` / `get_mastercare_monthly` in the codebase; `source` defaults to `"all"` and is never hardcoded to `"crm"`/`"legacy"`. DB side: `supabase/migrations/20260714164650_mastercare_report_payment_status.sql:7` — `p_source text default 'all'`, and `:122-124` implements `all` as no filter, `legacy`/`crm` as explicit opt-in narrowing. Confirmed no other caller exists anywhere in `src/` or `supabase/`. |
| Resident ledger (Billing Activity tab) | `src/components/billing/BillingActivityTab.jsx:73-74,82-84` (loads), `:200-205` (Outstanding A/R), `:300-302` (legacy badge) | Loads all invoices/payments for the resident with no `is_legacy_import` filter; legacy rows are visually badged ("QB LEGACY") but always counted in Total Charged / Total Paid / Outstanding A/R. |
| Resident billing tab invoice list (`InvoiceList.jsx`) | `src/components/billing/InvoiceList.jsx:97,310` | Has an explicit user-facing "Show Legacy" toggle, **defaulting to `true`** (`useState(true)`) — legacy rows are shown/counted by default; hiding them is an opt-in display choice, not a silent exclusion. |
| Statements / resident statement PDFs | `src/lib/statementDisplay.js`, `src/lib/statementPdfGenerator.js` | No reference to `is_legacy_import`/`import_source` anywhere in either file — legacy invoices flow through the same running-balance and PDF path as CRM invoices. |
| Revenue by home / by company (Profitability facility & LLC rollups) | `src/pages/ProfitabilityReport.jsx:300-367` | Same `monthRevenue` array (no legacy filter) rolled up by `facility_id` and `llc_id` — both breakdowns inherit the fix. |

### Other checks performed, no issue found
- No file in `src/` filters on `is_legacy_import === false`/`!inv.is_legacy_import` outside the two explicit, opt-in UI toggles above (`InvoiceList.jsx` "Show Legacy", checked).
- No file matches an inclusion pattern like `number.startsWith('LLC')` / `/^LLC/` that would exclude `257-HV`-style legacy numbers.
- No report path inner-joins to `billing_profile` or filters `billing_profile.status === 'active'` — `collectionsWorklist`/`worklist_groups_active_profiles_only` (a *collections worklist*, not a report) is the only "active profiles only" logic found, and it is one of the intentionally CRM-only queues below.
- `isCollectibleInvoice()` requires `balance > 0`, so `write_off` rows (balance already zeroed) are correctly absent from AR/outstanding — this is balance-driven, not a status-allow-list gap.
- All `accounting_invoice`/`accounting_payment` reads used by the above reports go through `listAll`/`filterAll` (`src/lib/paginatedFetch.js`) or an equivalent manual offset-loop (`ProfitabilityReport.jsx`), never a bare `.list()/.filter()` capped below the live row count (2,913 invoices / 2,873 payments as of this audit).

### Latent (non-blocking) observation — not fixed
`src/components/billing/InvoiceList.jsx:126` and `src/components/billing/BillingActivityTab.jsx:74` cap a single resident's invoice history at 100 / 200 rows respectively (sorted `-date`, so the *oldest* — often the legacy — rows would be the first dropped once a resident's invoice count exceeds the cap). Live data today: max invoices for any one resident is **61** (`select resident_id, count(*) from accounting_invoice group by resident_id order by 2 desc`), so this is not currently truncating anyone and was left alone to avoid unrequested scope creep — flagging for awareness since a long-tenured resident could eventually cross 100.

## Intentionally CRM-only (left unchanged, confirm with owner)

These action queues must stay CRM-only per the task and were confirmed to only ever act on live/CRM billing state — never included in the "count legacy rows" fix:

- `v_delivery_queue` (`supabase/migrations/20260806092805_exclude_credit_memos_from_delivery_queue.sql`, `20260902171801_notify_delivery_queues_daily_task.sql`) — invoice delivery/email queue.
- Collections worklist / outreach (`collections_worklist_item`, `build_collections_worklist_fn*`, `src/lib/collectionsWorklist.js`, `src/components/collections/*`) — past-due notices and collections outreach.
- Late fees (`run_late_fees_effective_date_v2` and related migrations).
- Auto-billing / gap detection (`usage_based_billing_gap_closure`, `recurringBillingRun`-adjacent RPCs).
- Stripe pay links / autopay (`invoice_pay_link`, `resident_autopay`, `stripe_customer`, `pay-portal`).

None of these were modified.

## Proof — LLC-0001 / LLC-0002, Jan–Jun 2026

Direct SQL, `public.accounting_invoice`, not soft-deleted, not void, grouped by
`period_start` month (all sources, legacy + CRM):

| LLC | Month | Invoices | Legacy rows | Revenue total |
|---|---|---:|---:|---:|
| LLC-0001 (Abounding Peace LLC) | 2026-01 | 20 | 20 | $75,257.65 |
| LLC-0001 | 2026-02 | 24 | 24 | $89,137.40 |
| LLC-0001 | 2026-03 | 28 | 28 | $97,094.91 |
| LLC-0001 | 2026-04 | 30 | 30 | $105,523.00 |
| LLC-0001 | 2026-05 | 34 | 32 | $125,484.19 |
| LLC-0001 | 2026-06 | 36 | 19 | $117,288.36 |
| LLC-0002 (name in DB: "1 North American Investment Company LLC") | 2026-01 | 11 | 11 | $34,534.11 |
| LLC-0002 | 2026-02 | 10 | 10 | $30,127.09 |
| LLC-0002 | 2026-03 | 11 | 10 | $37,092.98 |
| LLC-0002 | 2026-04 | 11 | 10 | $37,462.44 |
| LLC-0002 | 2026-05 | 11 | 10 | $37,362.44 |
| LLC-0002 | 2026-06 | 11 | 5 | $36,070.33 |

Note: `LLC-0002` in the live database is named "1 North American Investment
Company LLC", not "Abundant Peace" as referenced in the task — flagging this
naming discrepancy for the owner; the `llc_id` code (`LLC-0002`) was used as
the join key either way, so the figures above are unambiguous per-company
totals.

Every row in this window is `status IN ('open','paid')` — there are no
`draft`/`credit_memo` rows in the period — so Profitability's, Finance
Reports', and Executive Overview's slightly different status filters
(`void`+`credit_memo` vs. `void`+`draft`+`credit_memo`) produce the **same**
per-month totals as this direct SQL for this window; all three report paths
were manually traced against this table and match to the penny for every
month above (verified by inspecting each path's filter predicate against the
`status`/`invoice_type` breakdown queried directly — no `draft` or
`credit_memo` rows exist in this window to cause divergence).
