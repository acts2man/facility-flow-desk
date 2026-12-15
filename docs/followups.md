# Followups — Bank Reconciliation MVP

Non-blocking items deferred from week-1 MVP. Each entry should include enough context to be picked up cold by another developer.

**Last updated:** 2026-05-06

---

## FU-1 — Facility-scope (`fac:xxx`) filtering on finance pages

**Source:** A.1.5 LLC scoping correctness pass.

**Problem.** `ScopeSelector` allows the user to pick either an LLC or a specific facility. When a facility is selected, `selectedLLCId` takes the form `"fac:<facility_id>"` and `LLCContext` returns `scopeLLCIds` as the **full LLC array** (because facility filtering was meant to happen "downstream"). No finance page actually implements the downstream facility filter today. After A.1.5, finance pages **fail loud** ("Please select a specific LLC") rather than silently showing wrong-scope data.

**Affected pages (fail-loud guard added in A.1.5):**
- `src/pages/TransactionReconciliation.jsx`
- `src/pages/FinancePLReport.jsx`

**Affected pages with no fac: handling at all (need similar guard or implementation):**
- `src/pages/RevenueLedger.jsx` — uses `scopeLLCIds.includes(...)` so facility-scope silently shows all LLCs.
- `src/pages/FinanceReports.jsx` — same shape.
- `src/pages/ExecutiveOverview.jsx` — local `selectedLLC` state, dropdown does not include facilities, so likely unaffected — verify.
- `src/pages/FinanceExport.jsx` — local state, dropdown LLC-only, likely unaffected — verify.

**Recommended approach when picked up:**
1. Add a `selectedFacilityId` consumer alongside `scopeLLCIds` (already exposed by `LLCContext`).
2. After the existing LLC filter, narrow further by `facility_id === selectedFacilityId`.
3. Remove the fail-loud guards added in A.1.5.

**Priority:** Low. Workaround: pick the parent LLC instead.

---

## FU-2 — Pre-existing unused-import lint errors on `TransactionReconciliation.jsx`

`CardHeader` and `CardTitle` are imported on line 6 but unused. Predates A.1. Trivial cleanup; out of scope for MVP.

---

## FU-3 — Multi-file CSV upload for monthly reconciliation

14 bank accounts are configured. Monthly close will involve up to 14 CSVs. The single-file wizard (B.2) is sufficient for week 1 launch, but a multi-file affordance (drop N CSVs, auto-route by saved mapping or filename heuristic) should be the next iteration. See `docs/mvp-week-1-plan.md` §B.2 14-account note.

---

## FU-4 — `ExecutiveOverview.jsx:165` comparison anomaly

Line `const occupied = activeResidents.filter(r => r.assigned_facility_id === f.id || r.llc_id === f.id).length;` compares `r.llc_id` (canonical custom code) against `f.id` (facility entity id). Almost certainly a typo for `r.assigned_facility_id === f.id` only. Pre-existing; out of A.1.5 scope.

---

## FU-5 — `/finance-pl-report` returns 404 when accessed directly

**Source:** PR #18 manual testing.

The page was reachable in the audit but returns 404 when accessed directly today. The "P&L (Income Summary)" view appears as a *report type* inside the unified `/finance-reports` page. Possibilities:

a) `FinancePLReport.jsx` is an orphaned page that should be deleted.
b) It is an embedded component imported by `/finance-reports` (and the A.1.5 fix correctly updated it through that path).
c) A route is missing.

**Resolution:** During Phase C (GL retirement), inspect whether `FinancePLReport.jsx` is imported anywhere. If it's only orphaned + GL-coupled, delete in the C.3 cleanup pass. If it's still rendered through the `/finance-reports` shell, ensure the C.2 reader migration (off `GeneralLedgerTransaction` to `TransactionAllocation` + `AccountingInvoice`) lands it correctly there.

---

## FU-6 — `/finance-export` is broken AND configured for double-entry [PHASE C — must redesign]

**Source:** PR #18 manual testing.

The export advertises Profit & Loss, AR Aging, AP Aging, General Ledger, Trial Balance, Journal Entries, Journal Lines, Financial Ledger, Bank Reconciliations, etc. — but in practice only delivered 2 files (`bank_accounts.csv` + `README.txt`) on a real run. Confirms the audit's Section 3D ("reports breaking on GL removal").

**Resolution:** Phase C cleanup item — the entire `FinanceExport.jsx` + its `STEPS` array must be redesigned for the simplified bookkeeping model. Drop the journal/ledger/trial-balance reports; replace with `BankTransaction` + `TransactionAllocation` aggregations and `AccountingInvoice`/`AccountingPayment` exports. Per Decision #14, no legacy column shape to preserve.

**Flag:** PHASE C — must redesign export for simplified bookkeeping.

---

## FU-7 — `/executive-overview` Financial Snapshot section silently shows $0 [PHASE C — reader migration]

**Source:** PR #18 manual testing.

The "Financial Snapshot" panel at the bottom of `/executive-overview` reads:

| Metric | Value | Status |
|---|---|---|
| Month Revenue | $0 | **broken** — pulls from empty `FinancialLedger` |
| AR Balance | $17.9k | works — pulls from `AccountingInvoice` |
| Avg Rev/Resident | $0 | **broken** — same root cause as Month Revenue |
| Active Staff | 65 | works — different source |

Confirms the audit's finding that ExecutiveOverview's ledger card is dead (`FinancialLedger` has zero `.create` writes). The $0 values are silently wrong, not erroring. This is exactly the dormancy class the audit predicted.

**Resolution:** Add to Phase C reader-migration scope (C.2). Rewrite Financial Snapshot revenue calcs to source from `AccountingInvoice` (revenue) and/or `BankTransaction` + `TransactionAllocation` (cash inflows) aggregations. **Concrete user-visible win after Phase C completes.**

---

## FU-8 — `RecurringExpense.gl_code` is GL-coupled

**Source:** A.2 audit.

`base44/entities/RecurringExpense.jsonc` declares a `gl_code` field, and `src/pages/RecurringExpenses.jsx` reads/writes it across multiple form controls (lines 60, 76, 107, 159, 312, 383). After the double-entry GL layer is retired (Phase C), this field becomes dead but is not in A.2 scope (A.2 only touches `TransactionAllocation`, `BankTransaction`, `VendorRule`).

**Resolution:** During Phase C cleanup, decide whether to (a) remove `gl_code` from `RecurringExpense` and replace with `expense_category_id` to align with `TransactionAllocation`, or (b) leave the field as a free-text label since recurring expenses may not need full category linkage. Recommend (a) for consistency.

---

## FU-9 — `VendorRules.jsx` admin form uses obsolete schema [BLOCKS A.2 IF NOT ADDRESSED]

**Source:** A.2 audit.

`base44/entities/VendorRule.jsonc` declares: `vendor_name_pattern`, `suggested_gl_code`, `suggested_facility_id`, `confidence`.

`src/pages/VendorRules.jsx` form binds to those declared fields directly (lines 58, 67, 79, 119, 213, 276).

But the **runtime** that actually consumes `VendorRule` (`base44/functions/autoCodeTransaction/entry.ts` + the inline rule creation in `src/pages/ExpenseCoding.jsx:294-298`) uses a different shape: `vendor_name`, `expense_category_id`, `default_allocation_percentage`, `is_active`, `allocation_rules`.

So the admin form has been creating rules that the auto-coder can't read, and the auto-coder reads rules created only by the inline "Save as Vendor Rule" flow. The admin page is effectively dead.

**A.2 will replace the schema with the runtime shape.** That breaks the admin form. Two resolution paths flagged for the human:

- **Option A (recommended):** Rewrite `VendorRules.jsx` to match the new schema. Preserves a bulk admin view of rules. ~1.5h.
- **Option B:** Delete `VendorRules.jsx` and its route. Rule creation continues via the inline `ExpenseCoding.jsx` flow, which already uses the new shape.

Pick before A.2 proceeds.

---

## FU-10 — Vendor rule facility routing strategy [RESOLVED for MVP]

**Source:** Post-A.2 production verification, decision locked 2026-05-08.

**Decision:** Vendor rules auto-code **category and percentage only**. Facility remains a **human decision per transaction**.

**Rationale:**
- Bank accounts are shared across multiple homes within an LLC; each LLC has multiple homes (with one exception).
- Same-vendor multi-home billing (PG&E, SMUD, Comcast, etc.): the vendor sends one charge per home, so multiple charges land in the same bank account each month.
- No reliable signal in transaction data to identify which home (no per-home cards, no per-home accounts; amounts may collide on budget billing).
- Manual facility selection is the correct call for MVP.

**Implementation guidance for Phase 4.1 (`autoCodeTransaction` wiring):**
- Vendor rule match → auto-fill `expense_category_id` and percentage on the suggested allocation.
- Leave `facility_id` unset on the suggestion.
- `/expense-coding` shows the transaction with category pre-filled, prompts for facility.
- Make the facility dropdown fast: per-LLC scoped, searchable, keyboard-first.

Future enhancements documented in **FU-11** (pre-allocation templates) and **FU-12** (recent-history facility suggestion).

---

## FU-11 — Pre-allocation templates [post-MVP, ~18–26h]

**Concept:** Per-LLC, per-vendor templates mapping expected billing amounts to specific facilities. When an incoming transaction matches an expected amount within tolerance, auto-route to the corresponding facility.

**Use case:** Budget-billed utilities (PG&E, SMUD) where each home has a stable monthly amount for ~6 months at a time, with charges hitting the same bank account 2–3 times per month (one per home).

### Schema sketch

`AllocationTemplate` entity:
- `name` — string
- `vendor_match` — string (substring match against `BankTransaction.vendor_name`)
- `llc_id` — canonical custom code
- `active_from` — date
- `active_until` — date
- `match_strategy` — enum: `'individual' | 'total'`
- `default_period_days` — number, default `90` (quarterly)
- `notes` — string

`AllocationTemplateLine` entity:
- `template_id` — FK
- `facility_id` — FK
- `expected_amount` — number
- `tolerance` — number, default `5` (dollars)

### Match logic at import (after VendorRule)

1. `VendorRule` match assigns vendor → category (existing).
2. `AllocationTemplate` matches vendor + LLC + active date range.
3. Find the template line whose `expected_amount` is within `tolerance` of the transaction amount.
4. **Single match** → auto-create `TransactionAllocation`, set `BankTransaction.status='coded'`, flag the transaction "auto-coded — please verify".
5. **Ambiguous match** (two facilities with the same expected amount) → leave for manual coding in `/expense-coding`.
6. **No match** → status stays `pending_coding`.

### Auto-expiry / renewal mechanism (CRITICAL — owner-requested)

- **Default active period: 90 days (quarterly), NOT 6 months.** Catches budget-billing changes faster.
- 30 days before `active_until`: in-app notification + email to finance staff: *"Template '[name]' expires in 30 days. Review amounts and renew?"*
- 7 days before expiry: escalated notification.
- On expiry: template **stops matching**; transactions fall back to manual coding. **No silent continuation with old amounts.**
- One-click renewal: *"Same amounts? [Renew for 90 days]"* or *"Update amounts and renew"*.
- `active_from` should track the bill cycle, not calendar quarters — budget-billing periods often span calendar quarter boundaries.

### Why post-MVP

Need real coding data first to identify which vendors are actually template-worthy. Building speculatively risks designing for the wrong patterns. Defer until ≥1 month of live coding data exists.

---

## FU-12 — "Recent history" facility suggestion in `/expense-coding` [Phase 4-late, ~5h]

**Concept:** When a pending transaction's vendor + amount closely matches a recently-coded transaction, surface the previous facility assignment as a one-click suggestion.

**Match window:** last 30 days, same vendor (case-insensitive `vendor_name` match), amount within ±5% **or** ±$10, whichever is larger.

### UX sketch

```
PG&E PAYMENT  $385.00  11/05
→ Auto-coded: Utilities (100%)
Facility: [Pick a home ▼]
💡 Last month, PG&E for $385.20 was assigned to Vita Bella.
   [Use Vita Bella]   [Pick different]
```

### Why earlier than FU-11

- Small build (~5h).
- Big UX win for repetitive monthly bills.
- Bridges the gap between manual selection and full templates.
- No setup overhead — uses existing `BankTransaction` + `TransactionAllocation` history.
- Could ship in Phase 4.1 alongside `autoCodeTransaction` wiring if scope allows; otherwise Phase 4-late.

---

## FU-13 — Formal audit channel for admin tools

**Source:** Seed Data Cleanup Tool build (`src/components/admin/VendorRuleCleanupTool.jsx`).

The cleanup tool currently logs deletions to `console.info` only. None of the existing audit entities fit:

- `BillingAuditLog` requires `resident_id` and constrains `entity_type` to billing-specific values (`BillingProfile`, `Invoice`, `Payment`, `LineItem`).
- `LLCAuditLog` is for LLC-meta changes only (`legal_name`, `dba_name`, `ein`, `license_number`).
- `ActivityLog` has a closed `action_type` enum that doesn't include rule deletes or other admin tool actions.

**Resolution:** Either (a) extend `ActivityLog.action_type` with admin actions (`vendor_rule_deleted`, etc.) and standardise on it for admin tools, or (b) introduce a generic `AdminActionLog` entity with free-form `action`, `entity_type`, `entity_id`, `details_json` fields. Option (b) is more flexible and avoids constantly amending the `ActivityLog` enum. Pick before adding more admin tools that delete data.

**Priority:** Low until ≥2 admin cleanup tools exist or a regulatory/audit requirement appears.

---

## FU-14 — Bank account drill-down view

**Source:** Owner diagnostic during B.2 smoke testing.

`/bank-accounts` lists all 14 accounts but is read-only — clicking a row only opens the edit form for the account record itself, not its transactions. There's no account-scoped transaction view.

`/transaction-reconciliation` is **LLC-scoped**, which is the right axis for monthly close. But for "show me everything that hit account ····2233 in January" — a bookkeeping question, not a reconciliation one — the user has to filter manually.

**Suggested implementation (post-MVP):**

- Make rows on `/bank-accounts` clickable → drill-down view for that account.
- Either a new page `/bank-accounts/:id` or a slide-out panel on the same page.
- Filterable: date range, status (`pending_coding` / `coded` / `reconciled`), text search on description.
- Includes a running balance column (would need to define balance starting point).
- Same role gate as `/bank-import` (BANK_IMPORT_ROLES) since this is a financial data view.

**Priority:** Post-MVP. Complements `/transaction-reconciliation` rather than replacing it.

---

## FU-15 — One-time backfill of legacy `llc_id` values

**Source:** Cross-LLC guard false-positive on SMUD save, diagnosed during B.2 smoke testing. **PR #40** (defensive normalization in `validateAndCodeTransaction`) made the guard format-agnostic so the bug stopped blocking work. This followup tracks the data-cleanup pass that canonicalizes the underlying values.

**Scope:** `BankAccount.llc_id` and `BankTransaction.llc_id` records that store the LLC **entity id** instead of the canonical `LLC.llc_id` custom code. Migration brings every record to the canonical form so the downstream `importBankTransaction` propagator no longer produces drifted data.

**Plan doc:** [`docs/pr2-llc-id-backfill-plan.md`](./pr2-llc-id-backfill-plan.md). Held for owner sign-off before implementation.

---

## FU-16 — Add Deno backend test scaffolding for `base44/functions`

**Source:** PR #40 (defensive `llc_id` normalization in `validateAndCodeTransaction`) was the first concrete case where I wanted to write a small unit/integration test and had no harness to run it in.

**Current state:**
- No backend test runner configured. No `*.test.ts` / `*.spec.ts` files for `base44/functions/`.
- Deno not installed locally; functions deploy directly to Base44's serverless edge without intermediate type/test checks.
- The frontend has `eslint` + `vite build` as effective sanity gates. The backend has neither.

**Resolution candidates:**
- Add Deno locally + a `*.test.ts` convention with `Deno.test()`. Low ceremony.
- Or stand up `vitest` with a TS adapter that can `import` the Deno modules — more familiar to JS-first contributors but requires shimming `Deno.serve` and `npm:` imports.
- Either way: at minimum, add manual-test docstrings to every backend function (some already have these; many don't).

**Priority:** Low. Manual test plans in PR descriptions cover correctness on the units shipped so far. Becomes urgent the first time a backend function regression slips into production undetected.

**Not blocking:** PR 2 (FU-15 backfill) will ship with a manual test plan, same pattern as PR 40.

---

## FU-17 — Apply defensive `llc_id` read-side normalization to billing PostPayment dialogs

**Source:** Tier-2 audit of llc_id read sites during the BankAccounts creation-path fix (Tier 2 of the audit performed after PR #40).

Two billing dialogs filter `BankAccount` and `ChartOfAccounts` by `llc_id` using a caller-supplied value whose format varies:

- `src/components/billing/PostPaymentDialog.jsx:73` — `BankAccount.filter({ llc_id: llcId })`
- `src/components/billing/PostPaymentSplitDialog.jsx:83` — same pattern

`llcId` is sourced from `invoice.llc_id`, `facility.llc_id`, or `resident.llc_id` (see surrounding code) — each of which could be entity id or canonical depending on when the source record was created. After the wipe+reimport, new records will be canonical, but legacy invoices and existing residents may still carry either form.

**Resolution:** Apply the PR #37 / PR #40 pattern: try canonical first, fall back to a second query with the resolved entity id. Mechanical change, ~6 lines per call site.

**Why deferred:** These dialogs aren't on the immediate verification path (SMUD expense coding). Touching them now expands scope without unblocking anything urgent. After the wipe+reimport completes and the SMUD save verifies, this becomes a clean small follow-up PR.

**Also skipped here:** `src/pages/FinanceReconciliation.jsx:36` — same bug class, but the page is scheduled for deletion in Phase C.3. Don't bother fixing it; just let the deletion handle it.

---

## FU-18 — Edit LLC dialog on `/llc-directory` does not expose `llc_id` as editable field

**Discovered:** During PR #43 verification flow (BankAccount recreation after the llc_id format fix). Two LLC records — Sacramento Senior Care LLC, Sacramento Senior Placement LLC — had null `llc_id` values and could not be corrected via the Edit LLC UI because the form does not include an `llc_id` input. Had to fix via direct DB write through Base44's admin tooling.

### Impact

- Any LLC created without a canonical code can only be corrected via direct DB manipulation.
- New LLCs created via the create flow may also be missing canonical codes (need to verify the create form sets this field — see "While you're in the file" below).
- Once the Edit form is broken, `LLC.llc_id` becomes essentially unmaintainable through normal UI.
- Same bug class as PR #43 — UI not exposing a field that should be editable, leading to data drift.

### Recommended fix

1. Audit both LLC forms on `/llc-directory`:
   - Does the **Create** form ("Add LLC") include an `llc_id` input?
   - Does the **Edit** form ("Edit LLC") include an `llc_id` input?
2. If missing in either, add it. Behavior:
   - **Required on create**, with an auto-suggest of the next available `LLC-XXXX` based on existing records.
   - **Editable on edit** if the value is currently null or empty.
   - **Read-only or warn-before-change on edit** if already populated — changing a canonical code mid-flight would break every BankAccount / BankTransaction / Facility / Resident reference that points to it.
3. Validation:
   - Must match the established pattern (`LLC-XXXX` or whatever the convention is).
   - Must be unique across all `LLC` records.
   - Must not collide with any existing `llc_id` value in `BankAccount`, `Facility`, or `BankTransaction` (sanity check; collisions there suggest a typo or a duplicate LLC).

### While you're in the file

Verify the **Create** form too. If it lets you create an LLC without an `llc_id` value, that's the upstream source of how the two Sacramento Senior records ended up null in the first place. Patching only Edit without patching Create would leave the bug producing new bad data — same lesson as A.1.5 missing `BankAccounts.jsx`.

### Scope and priority

- **Scope:** small. Form field addition + validation. Estimated 1–2 hours.
- **Priority:** should be addressed before any new LLC is created, otherwise the same null-llc_id state recurs. Not blocking current verification flow.
- **Status: RESOLVED.** Shipped in the consolidated llc_id creation-path PR (LLCList auto-generate + LLCEditDialog fill-in field). Mode B (renaming an existing populated code) is held as FU-20 until a real business need surfaces.

---

## FU-19 — Facility create form on `/pages/Facilities.jsx` does not include `llc_id` field

**Discovered:** During the consolidated creation-path audit (2026-05-10).

Facilities can be created as "shell records" with null `llc_id` because the create form doesn't capture it. This breaks every downstream finance rule that relies on `Facility.llc_id` being canonical (or even present) — the cross-LLC guard, scope filtering, etc.

**Recommended fix:** add an LLC dropdown (canonical-emitting, same pattern as the BankAccounts dropdown fixed in PR #43) to the create form. Either block creation until `llc_id` is provided, or require it via another deliberate mechanism. Editing an existing facility should also expose the field (same fill-in-or-locked pattern as FU-18's LLCEditDialog).

**Priority:** Not blocking current Phase B verification — no test facility creation in scope. Address before going live with real facility data.

**Status:** Logged. Awaiting greenlight.

---

## FU-20 — Implement Mode B canonical code rename machinery for `LLC.llc_id`

**Discovered:** During scope refinement of the consolidated llc_id fix PR (succeeding #43).

The new `LLCEditDialog` allows toggling the `llc_id` field for editing on records that already have a populated canonical code, but actually changing an existing code is **not implemented**. Save returns a clean error rather than partially writing. The destructive machinery is held until a real business need surfaces.

**What a real implementation would require:**
- Cross-entity validation: scan `BankAccount`, `BankTransaction`, `BankFeedTransaction`, `Facility`, `Resident`, `CardHolder`, `AccountingInvoice`, `AccountingPayment`, `AccountingBill`, `RecurringExpense`, `PlaidConnection`, `ChartOfAccounts`, `CollectionCase`, `CollectionEffort`, `ReceiptPending`, etc. for references to the old code and report counts before commit.
- Atomic rename: cascade-update every reference (or accept orphans for manual cleanup — design decision).
- In-flight transaction handling: what about an invoice being generated mid-rename? Lock during rename? Queue?
- Rollback story: if the cascade errors after writing some references, how do we recover?
- Audit trail: every rename event must surface in `LLCAuditLog` with the full reference count.

**Design questions to resolve when picking this up:**
1. Cascade-update all references atomically, or leave orphans for manual cleanup?
2. How to handle in-flight invoice generation runs?
3. Rollback strategy if the cascade fails mid-flight?
4. Should the rename create a permanent alias record so historical exports still resolve the old code?

**Priority:** **Cold.** Build when needed, not before. The dialog's locked-by-default field plus the explicit "not implemented" save error prevents the destructive operation in the meantime.

---

## FU-21 — Cascade-delete vs soft-archive semantics for `Resident` and dependent entities

**Discovered:** During post-PR #53 verification wipe (2026-05-11). Wiping 27 test `Resident` records left orphaned child records in multiple downstream entities:

- 35 `Lead` records with `converted_resident_id` pointing to deleted Residents
- 181 `SystemAlert` records about deleted Residents (Pending Activation, Activation Overdue, etc.)
- Likely also: notifications, tasks, audit entries

### Issue

Currently there is no cascade-delete logic. Hard-deleting a parent entity leaves child references as orphans. In test data cleanup this is annoying. In production this would cause:

- Stale alert counts after legitimate resident move-outs.
- Orphaned `Lead`s in pipeline counters.
- Phantom data in dashboards.
- Audit trail inconsistency.

### Design questions

1. Should Resident deletion cascade-delete dependent records, or set them to an archived state?
2. For production, when a resident moves out / passes away / is removed for any reason, what is the expected behavior for: their `Lead` record, their open alerts, their billing history, their move history, their audit log?
3. Should we add a "soft delete" pattern (`archived_at` column) that excludes from queries by default but preserves the record for audit?
4. If soft delete: how to handle re-activation if a resident returns? Common in senior care (hospital discharges, family relocations).

### Recommended fix (when picking up)

- Add a soft-delete pattern to `Resident` (`archived_at` field, default null).
- Update all `Resident` queries to filter `archived_at IS null` by default.
- Provide an explicit "show archived" toggle in admin views.
- Reconsider hard-delete for production — should likely be admin-only with explicit confirmation, and probably route through a backend function that handles cascade (or refuses if there are blocking references).
- Apply the same pattern to other parent entities where cascade matters (`Lead`, `BillingProfile`, etc.).

### Scope, priority, status

- **Priority:** Post-MVP architectural cleanup. Not blocking current Phase B. Should be resolved before going live with real residents.
- **Status:** Logged. Awaiting greenlight.

---

## FU-22 — `/transaction-reconciliation` LLC selector missing on the page

**Discovered:** Post-PR #53 verification (2026-05-11). Page renders "Please select a specific LLC to reconcile" but no LLC selector is visible on the page. Either the `ScopeSelector` isn't rendering, or the page expects a global scope selector that isn't present.

Logged here per owner instruction during PR #53 verification: "Either the picker isn't rendering, or the page expects a global scope selector that isn't present. Please investigate. Log as FU-22 if not a quick fix."

**Status:** Logged. To be diagnosed when picked up.

---

## FU-23 — Systemic schema-vs-platform drift audit

**Discovered:** 2026-05-11 during diagnosis of the persistent VendorRule.create 422 error (owner reported the bug survived re-publish).

### Root cause (now confirmed)

Per `docs/IMPERSONATION_LOG_SETUP.md` (existing runbook): **Base44 does not auto-deploy entity schema changes.** "Publish" deploys:
- ✅ Frontend bundle.
- ✅ Backend serverless functions (`base44/functions/`).
- ❌ Entity schemas (`base44/entities/*.jsonc`) — **never auto-deployed.**

The `@base44/sdk` does not expose a programmatic entity-creation API:
- `base44.entities.<Name>.create()` only inserts records — it cannot define new entities or modify fields.
- `@base44/vite-plugin` does not sync `base44/entities/*.jsonc` to the platform.
- No `entities/create` or admin endpoint is available on the SDK.

The supported path for schema updates is the **Base44 dashboard, manually.**

This means every prior PR that touched a JSONC schema **may or may not** be reflected in the platform schema, depending on whether someone manually updated the dashboard at the time of the merge.

### Concrete drift confirmed

| PR | Entity change | Platform state |
|---|---|---|
| #22 | `VendorRule` schema rewrite | ❌ Platform still on old schema — **owner-confirmed broken in production** |

### Likely-but-unverified drift

| PR | Entity change | Risk |
|---|---|---|
| #28 (B.1) | Added `BankTransaction.external_id` | If missing on platform, `importBankTransaction` silently drops `external_id` — degrades dedup robustness for Plaid imports |
| #31 (B.2) | Added `BankAccount.import_mapping_template` | If missing, CSV mapping persistence silently fails |
| Phase A (A.2) | `BankTransaction.status` enum should be `pending_coding \| coded \| reconciled` | If platform still has `approved` etc., post-coding flows may behave inconsistently |
| FU-15 superseded | (no schema change shipped) | n/a |

### Recommended fix

1. **Immediate (per-entity manual sync):** for VendorRule specifically — open Base44 dashboard, manually update the entity definition to match `base44/entities/VendorRule.jsonc`. Same procedure documented in `docs/IMPERSONATION_LOG_SETUP.md` for ImpersonationLog. Owner-only operation.

2. **Comprehensive audit:** sweep every entity in `base44/entities/` and compare its JSONC schema against the live platform schema in the Base44 dashboard. Document drift. Owner-only because the dashboard query is admin-gated.

3. **Process change:** every PR that modifies a `base44/entities/*.jsonc` must include a "Post-merge action: update Base44 dashboard schema" checkbox in the PR description, AND a manual verification step that the field count and required-list match. Adding this as a soft convention until the SDK or vite plugin grows automatic sync.

4. **Long-term:** advocate to Base44 (or build internally) a `syncEntitySchema` helper that reads a JSONC file and applies it to the platform. The lack of programmatic schema sync is the architectural gap; everything else is a workaround.

5. **Same pattern caught here also affects:**
   - `AccountingBill.vendor_id` is a dangling FK to a non-existent `Vendor` entity (see Payee/CheckRegister plan at `docs/payee-vendor-checkregister-plan.md` §0).
   - `Contractor`, `PayrollBatch`, `PayrollEntry`, `ContractorPTOBalance` are referenced in 4 frontend pages with no JSONC schemas at all — either dashboard-only entities (no source-of-truth in repo), or dormant code paths that never executed.

### Priority

**High.** Schema drift is the kind of bug that:
- Survives "verified working" sign-offs (the test data happens to not exercise the field).
- Becomes a P0 when the real workflow that depends on the missing field starts running.
- Is invisible to grep / lint / build — only live integration tests catch it.

Unblocking VendorRule.create is the immediate hot path. The comprehensive audit + process change should land before the Payee/Vendor Phase 1 PR ships, since that PR introduces a new entity and would compound the drift if undeployed.

### Status

**Updated 2026-05-15:** Initial diagnosis ("requires manual Base44 dashboard sync") was based on `IMPERSONATION_LOG_SETUP.md` and turned out to be incomplete. Base44 AI confirmed the corrected model:

- **Schemas live in Base44's internal database** (not on disk in this repo).
- **Base44 AI `write_file` tool** is the proven deployment path — addresses schemas by the `entities/EntityName.json` convention; updates the internal record directly.
- **GitHub→Base44 two-way sync** is reportedly active for `entities/*.json` at repo root but has never been exercised for this app (no such directory in git history). Phase 1a will be the first real test — see FU-28.

VendorRule was unblocked on May 14 via Base44 AI `write_file`. The dashboard-edit runbook in PR #91 (`docs/VENDOR_RULE_SCHEMA_SYNC.md`) is now superseded — keep the file as historical context but treat as **obsolete**.

Comprehensive drift audit (sweep every entity, compare JSONC against Base44 live registry) still pending greenlight; the corrected mechanism doesn't change the need for the audit, only how each drifted entity gets fixed (via AI `write_file` or GitHub commit, no dashboard step required).

---

## FU-24 — Decide fate of `base44/entities/*.jsonc` (116 files)

**Discovered:** 2026-05-14 during the Base44 platform investigation that followed the persistent VendorRule.create 422. The structural correction surfaced via Base44 AI: schemas live at `entities/EntityName.json` at the repo root (plain JSON, no comments). The `base44/entities/*.jsonc` directory Claude Code has been editing is **completely disconnected from Base44's deployment process**.

Every JSONC schema edit since project inception has been ignored. Affected PRs include but are not limited to:
- **PR #22** — VendorRule schema rewrite (the bug that surfaced this).
- **PR #28 (B.1)** — Added `BankTransaction.external_id`.
- **PR #31 (B.2)** — Added `BankAccount.import_mapping_template`.
- **PR #43 (A.2 cleanup)** — Various BankTransaction / TransactionAllocation field changes.
- Likely many more — comprehensive scan in FU-23.

A comprehensive entity drift audit (**FU-23**) is queued to identify all undeployed schema changes.

### Options

| Option | Action | Trade-offs |
|---|---|---|
| **(a)** | Delete all 115 `base44/entities/*.jsonc` files | Cleanest — eliminates misleading dead documentation. Loses historical record of what the JSONC believed each schema looked like at each PR; that history would only live in git. |
| **(b)** | Keep them with a prominent `base44/entities/README.md` noting they are not authoritative | Preserves history at the cost of continued confusion risk. Future contributors may still edit them by accident. |
| **(c)** | Move/rename to `entities/EntityName.json` at the repo root with plain JSON syntax | Reuses the existing schema content as a starting point for actually-deployed schemas. **Requires** verifying each JSONC against the live Base44 schema first (per FU-23 audit), since the JSONC may be ahead of, behind, or unrelated to what's actually in Base44. |

### Recommendation

**Option (a) + FU-23 first.** Run the FU-23 drift audit to know which JSONC schemas matter (i.e. which ones differ from Base44's live schemas in a way we care about). For those: re-create as `entities/*.json` at root and let Base44 deploy. For the rest: delete. Avoids carrying dead files forward.

### Until resolved

**All future schema work uses `entities/*.json` at the repo root exclusively.** Treat `base44/entities/*.jsonc` as read-only historical artifact until FU-24 is closed.

### Priority

**High.** Active confusion source. Every PR that touches a JSONC file from this point forward needs a explicit "no, that's the wrong path" reviewer check until the directory is resolved.

### Status

**Updated 2026-05-15:** Corrected model confirmed by Base44 AI (see FU-23 status update and FU-28). Schemas live in Base44's internal database; both `base44/entities/*.jsonc` and `entities/*.json` are GitHub-side artifacts of the sync, not the source of truth. JSONC path is definitively dead. JSON path at root is the live-sync target but unverified for this app.

**Recommendation refinement:** Option **(c)** is still the cleanest end state (one source of truth at `entities/*.json`), but it now depends on FU-28 verifying that GitHub→Base44 sync works in this app. If FU-28 confirms sync works: migrate the relevant JSONC schemas to JSON-at-root and delete the JSONC directory. If FU-28 fails: rely on Base44 AI `write_file` for schema work and keep `base44/entities/*.jsonc` deleted (Option **(a)**).

Either way, the JSONC files are deletable once FU-28 resolves. Until then, keep them as historical reference only — do NOT edit them.

---

## FU-28 — Verify GitHub→Base44 entity schema sync direction

**Source:** Schema sync model investigation after PR #105. Base44 AI confirmed two paths exist for schema deployment:

1. Base44 AI `write_file` tool — proven, used on May 14 to fix VendorRule.
2. GitHub commit to `entities/EntityName.json` at repo root — reportedly active two-way sync, **unverified for this app**.

The `entities/` directory has never existed in this app's git history. Path (2) has not been exercised.

### Test plan

**Phase 1a (Vendor + VendorAuditLog + CheckRegister entities) is the natural test case.** When Phase 1a ships:

1. PR includes three new files: `entities/Vendor.json`, `entities/VendorAuditLog.json`, `entities/CheckRegister.json`.
2. After merge to main, before any feature work that depends on these entities, verify:
   - Open Base44 builder, ask AI: *"List entities for app 69c4c32065e536b51efb03db. Are Vendor, VendorAuditLog, CheckRegister present?"*
   - Read one record from each entity (`BankAccount.list("", 1)` shape) and confirm no error.
   - Inspect each entity's field list in Base44's tooling — match against the JSON committed.

### Outcomes

- **Sync works:** document the latency (immediate? next preview? next Publish?), update CLAUDE.md §0 to remove the "unverified" qualifier, and proceed with all future schema work via GitHub PRs.

- **Sync fails:** document the failure mode, switch all future schema work to Base44 AI `write_file`, and update `docs/BASE44_PLATFORM_GUIDE.md` to remove the GitHub-sync path. Existing committed JSON files in `entities/` either need to be manually pushed via AI `write_file` or deleted (depending on whether the platform also reads them as a fallback).

### Priority

**Blocks Phase 1a verification.** Not blocking until Phase 1a ships, but the test is the first action after merge.

### Status

Logged. Awaiting Phase 1a as the test case.

---

## FU-26 — `parseCardLastFour` Pattern 5 regex is overly aggressive

**Source:** Diagnostic during the /expense-coding bookkeeper-readiness fixes (PR for FIX 1/2/3 in this branch).

`base44/functions/parseCardLastFour/entry.ts` Pattern 5 matches **any 4-digit sequence at the end of a description** (after a delimiter), bounded only by a `(?!\d)` lookahead to block longer numerics. This is fragile — could misread bank reference numbers as card numbers on unusual descriptions.

**Why it's lower priority now:** the same PR that logs this also gates card extraction to **outflow transactions only** (`amount < 0`). Inbound deposits, where reference numbers are most common, never run the regex anymore. So Pattern 5 fires on a much smaller surface today.

**Resolution candidates (pick when picked up):**
1. Remove Pattern 5 entirely. Accept that some outflow descriptions without explicit "card" keywords won't auto-extract — they'll fire the `card_unidentified` alert for manual assignment instead. Safest.
2. Tighten Pattern 5 to require a card-shape keyword nearby (`auth`, `pos`, `purchase`, etc.) within N characters.
3. Add an allow-list / deny-list of merchant patterns where Pattern 5 should/shouldn't run.

**Priority:** Low. The amount gate makes this much less load-bearing. Revisit if/when false positives on outflow rows are reported.

**Status:** Logged. No code change in this PR beyond the amount gate.

---

## FU-27 — Auto-populate `BankTransaction.facility_id` at import time where possible

**Source:** Diagnostic during the /expense-coding bookkeeper-readiness fixes (PR for FIX 1/2/3 in this branch).

`base44/functions/importBankTransaction/entry.ts` writes `facility_id: null` unconditionally on every import. In CRM cases where a `BankAccount` has a **1:1 mapping to a single Facility** (account dedicated to one care home), the importer could pre-populate `facility_id` from the parent BankAccount, saving the bookkeeper a click per transaction.

**Why it's lower priority:** per **FU-10** (locked decision), many bank accounts are **shared across multiple facilities within an LLC**. For those, facility assignment must remain manual. Universal auto-population is wrong; auto-population only works case-by-case.

**Resolution when picked up:**
1. Owner identifies which BankAccount records are 1:1 dedicated to a single Facility. Mark them with a new optional `BankAccount.default_facility_id` field (or `facility_id_lock`).
2. `importBankTransaction` reads that field at import: if set, populate `BankTransaction.facility_id` from it; otherwise leave null.
3. Optional UI on `/bank-accounts` to view/edit the per-account default facility.

Requires owner input on which accounts are dedicated. Schema work for the new field involves the same `entities/BankAccount.json` path correction tracked in FU-23 / FU-24.

**Priority:** Low. Bookkeeper can assign facility manually in `/expense-coding`. Becomes worthwhile when transaction volume per dedicated-account is high enough that the manual click cost outweighs the schema-add cost.

**Status:** Logged.

---

## FU-30 — Add `w9_view` action + `vendor_id` field to `SSNAccessLog` for W-9 view auditing

**Source:** PR introducing the PIN-gated Vendor W-9 view (Part 1.5).

The Vendor W-9 view is now PIN-gated via the new `verifySSNPin` Deno function. Failed PIN attempts and lockouts on the W-9 view path ARE logged to `SSNAccessLog` via the existing `failed_pin_attempt` / `pin_lockout` actions. **Successful** W-9 views are NOT logged — the `SSNAccessLog.action` enum currently is `["reveal", "edit", "failed_pin_attempt", "pin_lockout"]`, and there is no `vendor_id` column to attribute the access to.

**Resolution when picked up:**
1. Add `"w9_view"` to the `SSNAccessLog.action` enum (existing-entity enum modification; GitHub→Base44 sync deploys it, verified pattern from PR #136). Verify by writing a record with the new action — schema reads can be stale.
2. Add `vendor_id` (string, nullable) to `SSNAccessLog`.
3. Update `verifySSNPin/entry.ts`: on the success branch, write an `SSNAccessLog` row with `action: "w9_view"`, `vendor_id` from the request body, plus the existing `ip_address` / `user_agent` / `user_id` metadata.
4. Backfill the change to any other place that currently logs a "reveal" of a vendor SSN, if relevant.

The PIN verification parameter shape in `verifySSNPin` already accepts `vendor_id` and stages it on the no-op log object — the FU work is the schema + the persistence flip on the success branch.

**Priority:** Medium. Failed attempts + lockouts are already audited, so abuse detection works; the gap is the lack of a complete "who viewed which vendor's W-9 when" trail.

**Status:** Logged.

---

## FU-31 — Unified notification strategy

**Source:** Owner request during W-9 Part 2 (PR #154) — scheduled alerts already send both in-app SystemAlerts and email; the broader question of *which* channels fire for *which* alert types deserves its own design pass.

**Current state:**
- **In-app `SystemAlert`** is the default for almost everything — **passive**: only visible when someone logs into the CRM and checks the alert center.
- **Email** is added piecemeal by individual scheduled functions (`checkMCLongTermAuthExpiration`, `checkW9Expiration`, etc.) but there's no unified policy on which alerts get email backup.
- **No push notifications.** Would require a native mobile app + APNS (iOS) / FCM (Android) wiring, neither of which exist today.
- **No SMS.** No SMS provider is connected (Pingram, used in the Base44 era, is retired; the Telnyx SMS seam in `_shared/smsProvider.ts` is inert).

**Owner intent:** alerts that actively reach people — email today, eventually push/text like a native app would deliver — rather than relying on staff to check the in-app inbox.

**Resolution when picked up:**
1. Per `SystemAlert.alert_type` (or per `alert_domain`), define which channels fire: `in_app` / `email` / `sms` / `push`. Probably a config table or a centralized resolver function read by the scheduled-alert functions.
2. Reuse the existing `notify_roles` audience model to determine *who* on each channel — same recipient set, different transports.
3. Build a small `dispatchAlert` helper so every scheduled function calls one path instead of duplicating email-send logic per function.
4. Assess whether a native mobile app with push notifications is worth building. Separate decision — likely paired with caregiver-side use cases (shift reminders, clock-in nudges) that have the largest passive-vs-active gap.

**Out of scope** for individual feature PRs — needs its own design pass. Tagging here so future alert work doesn't accrete more per-function email logic without the architecture in place.

**Priority:** Medium. Email backup on the highest-stakes scheduled alerts (auth expiration, W-9 renewal, billing breaks) is already in place, so the most critical paths aren't silent. The gap is the rest.

**Status:** Logged.

---

## FU-32 — Latent recipient-resolution bug in checkMCLongTermAuthExpiration

**Source:** Surfaced while fixing the same bug in `checkW9Expiration` (PR for "fix: checkW9Expiration email recipient resolution").

`base44/functions/checkMCLongTermAuthExpiration/entry.ts` resolves email recipients with:

```ts
const rscUsers = users.filter(u => u.role === 'resident_services_coordinator');
const accountingUsers = users.filter(u => u.role === 'accounting_manager' || u.role === 'accountant');
```

This is wrong — `User.role` is the **platform** axis (`admin` / `user`). Functional roles live on `FunctionalAssignment.assigned_role` keyed by `user_email`. Result: every recipient list resolves to **empty** and the MasterCare Long-Term auth-expiration emails never go out.

The in-app `SystemAlert` half still fires correctly (it uses `notify_roles` which the front end resolves on the client side), so the bug is silent — only the email backstop is broken.

**Resolution when picked up:**
Replace the `User.list()` + filter pattern with the canonical lookup:

```ts
const assignments = await base44.asServiceRole.entities.FunctionalAssignment.filter({});
const targetEmails = [...new Set(
  (assignments || [])
    .filter((a: any) =>
      a.assigned_role === "resident_services_coordinator" ||
      a.assigned_role === "accounting_manager"
    )
    .map((a: any) => a.user_email)
    .filter(Boolean)
)];
```

Same fix applied to `checkW9Expiration` in the linked PR; copy that pattern.

While here, also grep for the same User.role mistake in other scheduled functions (likely candidates: `checkAuthorizationExpiration`, `checkInsuranceExpiration`, `checkBudgetAlerts` if they email anyone). If any are found, batch-fix them in one PR rather than one-by-one.

**Priority:** Medium — the in-app SystemAlerts still fire so the most critical signal isn't lost, but the email backstop is a silent failure on a hard-deadline workflow.

**Status:** Logged.

---

## FU-33 — VendorRule matching is inconsistent between paths

**Source:** Surfaced during Phase 1b-2b name-matcher build (PR introducing the runPayeeAutoMatch name mechanism + payment_aliases). Out of scope to fix in that PR.

VendorRule matching is implemented twice with different semantics:

- The UI coding modal (`src/pages/ExpenseCoding.jsx`) uses **case-insensitive substring match** against `rule.vendor_name` (the user's typed pattern matches anywhere in the bank-row description).
- The backend `autoCodeTransaction` Deno function uses **exact normalized match** against `rule.vendor_name` (the description must equal the rule's pattern after normalization).

The two paths can disagree on what auto-applies — a rule that looks correct in `/vendor-rules` may fire on the UI's preview but not on the backend's batch run, or vice versa. Both paths function in isolation, so this is a correctness/consistency issue rather than an outage.

**Resolution when picked up:** pick one approach (probably substring, since that's what users typed-pattern intuition expects) and unify. Update both call sites; add a comment header noting the chosen contract.

**Priority:** Low. Not blocking any feature; both paths produce results, just different ones. Visible only when a rule is added with the UI and then expected to fire from the backend importer.

**Status:** RESOLVED in the PR titled "fix: normalize VendorRule matching to substring on both paths". Both paths now use whole-word substring matching anchored on `\b` word boundaries — `src/pages/ExpenseCoding.jsx` and `base44/functions/autoCodeTransaction/entry.ts` share identical case-insensitive `\b<pattern>\b` semantics against `vendor_name || description`. Backend additionally sorts active rules by pattern length DESC so the more-specific rule wins on overlap, exposes `matched_rule_id` + `matched_rule_pattern` in the response, and logs a `console.info` line on every match. Helper text under the Vendor Name input on `/vendor-rules` advises distinctive phrases.

---

## FU-34 — normalizeForMatch duplicated across frontend and Deno engine

**Source:** Logged with the Phase 1b-2b name-matcher PR.

`normalizeForMatch(s)` exists in two places:

- `src/lib/payeeMatch.js` — the frontend copy, imported by the Vendor form's `PaymentAliasesEditor`.
- `base44/functions/runPayeeAutoMatch/entry.ts` — inline byte-for-byte copy.

Deno functions can't cross-import from the frontend module tree, so this is the same pattern already used for the inline `canAccessSSN` helper across all SSN backend functions and for `computeAdmissionCatchUp`. When normalization rules evolve, both copies must be updated together.

**Resolution when picked up:** establish a process (PR-template checkbox, or a CI grep for divergence). The trade-off space:

- Status quo: two copies, manual sync, simple build.
- Move the helper to a shared package consumed by both Vite and Deno: substantial build/tooling work that probably isn't worth it for one tiny function.
- Move the helper into a Base44 backend utility module if Base44 ever supports cross-function imports: revisit then.

**Priority:** Low. The function is small enough that drift is easy to spot in code review.

**Status:** Logged.
