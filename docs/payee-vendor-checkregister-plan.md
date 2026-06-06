# Payee/Vendor Management + CheckRegister — Feature Plan

**Status:** Plan only. **Do not implement without explicit owner sign-off.**
**Date:** 2026-05-11
**Scope:** Foundational AP-side infrastructure: a master payee/vendor list, 1099 reporting, and a CheckRegister with auto-match. Replaces an earlier check-register-only design after the 1099 scope expansion.

---

## 0. Investigation findings (read this first)

Before recommending an architecture, here is what already exists in the repo. Several surprises worth surfacing so the recommendation is grounded.

### What already exists

| Entity | State | Relevant fields |
|---|---|---|
| `Staff` | ✅ schema exists, used | Has full 1099 plumbing: `tax_id_type` enum (`ssn`/`itin`/`ein`), `tax_id_encrypted`, `tax_id_last4`, full address fields explicitly labeled "used for 1099 reporting", `assigned_facility_ids` for multi-facility 1099 routing. Role enum is **workforce-shaped** (`caregiver`, `admin`, `manager`, etc.) — doesn't semantically fit PG&E. |
| `AccountingBill` | ✅ schema exists | Has `vendor_id` field but the target Vendor entity **does not exist** — dangling FK today. |
| `AccountingPayment` | ✅ schema exists | `method` enum already includes `"check"`. No `payee_id` field today. |
| `BillingContact` | ✅ schema exists | AR-side only (who pays *us*, for invoice delivery + collections). Not a payee target. |
| `BillingEntity` | ✅ schema exists | Invoice display name. Not a payee target. |
| `VendorRule` | ✅ schema exists (rewritten in PR #22) | Auto-coding rule keyed by `vendor_name` string. Could be upgraded to reference a Payee/Vendor entity by id — see §3. |
| `Contractor` | ⚠️ **no JSONC schema** but referenced from 4 frontend pages (`ContractorPortal`, `ContractorDisbursementExport`, `PTOBalances`, `TrainingDashboard`). Either auto-created on first write, or these code paths have never executed in production. |
| `PayrollBatch`, `PayrollEntry`, `ContractorPTOBalance` | ⚠️ no JSONC schemas; referenced from `ContractorDisbursementExport` and `ContractorPortal`. Same dormancy concern. |
| `Vendor`, `Payee` | ❌ does not exist. |

### What this tells us

1. **The 1099 plumbing is already partially built on `Staff`.** Whoever set the schema up understood that 1099 reporting needed tax IDs + addresses on the workforce entity. But:
   - The `Staff.role` enum is workforce-shaped — adding `vendor_corporate` or `landlord` would feel wrong.
   - "Staff" semantically implies people who work for us, not corporate vendors we pay.

2. **`AccountingBill.vendor_id` is a real intent without a real target.** Somebody thought "bills go to a vendor" and added the FK but never built the entity. This PR's first job is to close that loop.

3. **The `Contractor` entity referenced in the existing code is a yellow flag.** Either the schema lives somewhere I can't see, or those pages crash on first use. We need to clarify before designing around them. ⚠️ **Needs human clarification.**

4. **There is no AP-side master list today.** Every payment, bill, and check is recorded with free-form text for the recipient. That's why year-end 1099 reporting isn't possible from current data.

### Owner's terminology note

You said: *"Sacramento Senior Care operates with 1099 contractors (referred to as 'staff' in current CRM nomenclature even though they're all 1099)."* This is consistent with the `Staff` schema having 1099 fields. The terminology gap is between **Staff (1099 individuals)** and **Vendors (corporate businesses)** — both are payees, both need 1099 tracking eligibility, but they're semantically different.

---

## 1. Recommendation — entity architecture

### TL;DR

**Introduce a new `Vendor` entity** as the unified master payee list. Keep `Staff` as-is (it's the workforce-facing record). Cross-link them when a 1099-eligible Staff member is also a payable Vendor.

### Why this shape

- **`Staff` stays workforce-shaped** — caregivers, admins, etc. Avoids polluting the role enum with `pg&e_utility`. Existing pages (Scheduling, PTO, Training) don't need to change.
- **`Vendor` becomes the payee target.** Every AP record (AccountingBill, CheckRegister, AccountingPayment, future ACH/wire records) references `vendor_id`. Closes the dangling `AccountingBill.vendor_id` FK.
- **One Vendor per real-world payee.** PG&E gets one Vendor record. Filipe Naikaso (a contractor who's also a Staff member) gets one Vendor record AND one Staff record, linked via `Vendor.staff_id`. The Vendor record is the canonical address for payment + 1099.
- **1099 status lives on the Vendor.** A `payee_type` enum on Vendor classifies the payee (see §1.2). Year-end report queries Vendor, not Staff.

### Alternative considered and rejected

**Alternative A — Extend `Staff` with non-workforce roles.** Reject. The semantic mismatch is large and `Staff.role` is read by Scheduling/PTO/Training — polluting it forces those features to filter "is this a real staff member or a vendor wearing staff clothing".

**Alternative B — Single `Payee` entity, migrate `Staff` 1099 fields onto it.** Reject for the MVP. The migration is invasive (Staff is heavily wired into workforce features); the value of unification is low compared to a clean `Vendor` + cross-link.

**Alternative C — Repurpose the existing `Contractor` entity.** Possibly viable, but **requires human clarification first** (see §0 finding 3). If `Contractor` is dormant, deleting it is cleaner. If it's actively used by a feature we haven't audited, repurposing it could break things.

### 1.1 New `Vendor` entity schema

```jsonc
{
  "name": "Vendor",
  "type": "object",
  "properties": {
    "llc_id": {
      "type": "string",
      "description": "Optional. When set, this vendor is LLC-scoped (only that LLC's records reference it). When null, vendor is system-wide. See §4 for the scoping decision."
    },
    "payee_type": {
      "type": "string",
      "enum": ["1099_contractor", "vendor_corporate", "employee_w2", "landlord", "government", "other"],
      "description": "Tax classification. Drives whether this payee shows up in year-end 1099-NEC report."
    },
    "display_name": {
      "type": "string",
      "description": "Name as it appears on checks and reports. For individual contractors: 'Filipe Naikaso'. For corporate: 'PG&E'."
    },
    "legal_name": {
      "type": "string",
      "description": "Optional legal name if different from display_name (for 1099 form generation)."
    },
    "dba_name": {
      "type": "string",
      "description": "Optional 'doing business as' name."
    },

    // ── Tax fields (required for 1099-eligible types) ──
    "tax_id_type": { "type": "string", "enum": ["ssn", "itin", "ein"] },
    "tax_id_encrypted": { "type": "string", "description": "Encrypted tax ID. Plaintext NEVER stored. Same pattern as Staff.tax_id_encrypted." },
    "tax_id_last4": { "type": "string", "description": "Last 4 digits for display." },
    "w9_url": { "type": "string", "description": "Supabase URL of W-9 document on file." },
    "w9_received_at": { "type": "string", "format": "date" },

    // ── Mailing address (1099 forms) ──
    "address_street": { "type": "string" },
    "address_city": { "type": "string" },
    "address_state": { "type": "string" },
    "address_zip": { "type": "string" },

    // ── Default coding hints (used by auto-match in CheckRegister + future CSV import) ──
    "default_expense_category_id": { "type": "string" },
    "default_facility_id": { "type": "string", "description": "Optional. When set, auto-fill the facility on a transaction coded to this vendor." },

    // ── Cross-links ──
    "staff_id": { "type": "string", "description": "FK to Staff record if this payee is also a workforce member. Optional." },

    // ── Status + audit ──
    "is_active": { "type": "boolean", "default": true },
    "notes": { "type": "string" },
    "created_at": { "type": "string", "format": "date-time" },
    "created_by_user_id": { "type": "string" }
  },
  "required": ["payee_type", "display_name"]
}
```

### 1.2 `payee_type` semantics

| Value | 1099-NEC eligible? | Typical example |
|---|---|---|
| `1099_contractor` | ✅ Yes (if YTD ≥ $600) | Individual caregivers paid as 1099 |
| `vendor_corporate` | ❌ No (corporations are 1099-exempt) | PG&E, SMUD, Comcast, Costco |
| `employee_w2` | ❌ No (handled via W-2, not 1099) | If/when SSC ever has W-2 employees |
| `landlord` | ⚠️ 1099-MISC, **not** 1099-NEC (Form change) | Property owners. **Out of MVP scope** but the type exists so we capture the distinction. |
| `government` | ❌ No | City of Sacramento (utility billing) |
| `other` | manual decision | Anything that doesn't fit |

For the MVP, the year-end report queries only `payee_type === '1099_contractor'` with `YTD >= 600`.

### 1.3 What happens to existing Staff records

No migration. Staff stays as-is. When SSC's accountant or admin onboards a Staff member who needs to be paid as a 1099 contractor, they:
1. Open the Staff member's profile.
2. Click **"Create Vendor Record"** (new button).
3. Form pre-fills `display_name`, `tax_id_*`, `address_*` from the Staff record. `payee_type` defaults to `1099_contractor`. `staff_id` is set automatically.
4. Save.

After this, the Staff record stays for workforce features (scheduling, PTO) and the Vendor record is the AP-side identity. Editing tax info on the Vendor record updates the Vendor record only — Staff fields are reference-only after the initial copy.

⚠️ **Open question for owner:** should the initial copy be **denormalized** (each side has its own tax_id) or **referenced** (Vendor always reads tax_id from Staff if `staff_id` is set)? Denormalized is simpler and matches Staff's standalone 1099 plumbing; referenced is more DRY but requires every Vendor reader to resolve through Staff. Recommendation: **denormalized**, with a manual "sync from Staff" button on the Vendor edit form for convenience.

---

## 2. CheckRegister design

### Premise

Today, when an admin writes a paper check (or a bank's bill-pay check), that disbursement isn't recorded in the CRM until the bank CSV is imported. The CSV row says `CHECK,1/29/2026,CHECK,-2240,...` with no payee information — only the bank's stub data. The user manually codes it from memory.

A **CheckRegister** is a forward-recording log: at the moment the check is written, the admin enters payee + amount + check number + memo. When the bank CSV is later imported, each CHECK transaction auto-matches against the register by `(bank_account_id, check_number, amount)`.

### 2.1 New `CheckRegister` entity schema

```jsonc
{
  "name": "CheckRegister",
  "type": "object",
  "properties": {
    "bank_account_id": { "type": "string", "description": "FK BankAccount." },
    "llc_id": { "type": "string", "description": "Canonical LLC code, derived from BankAccount.llc_id." },

    "check_number": { "type": "string", "description": "Stored as string to preserve leading zeros." },
    "check_date": { "type": "string", "format": "date" },
    "amount": { "type": "number", "description": "Positive number (outflow implied by entity)." },

    "vendor_id": { "type": "string", "description": "FK Vendor. Required at create time." },
    "memo": { "type": "string", "description": "Optional. Goes on the check memo line." },

    "default_expense_category_id": { "type": "string", "description": "Snapshotted from Vendor at write time. Can be overridden at coding time." },
    "default_facility_id": { "type": "string", "description": "Same — snapshotted from Vendor." },

    "status": {
      "type": "string",
      "enum": ["outstanding", "cleared", "void", "stop_payment"],
      "default": "outstanding"
    },

    "matched_bank_transaction_id": { "type": "string", "description": "Set when the CSV CHECK row matches this register entry. Null until then." },
    "matched_at": { "type": "string", "format": "date-time" },
    "matched_by": { "type": "string", "enum": ["auto", "manual"] },

    "voided_at": { "type": "string", "format": "date-time" },
    "voided_reason": { "type": "string" },

    "created_at": { "type": "string", "format": "date-time" },
    "created_by_user_id": { "type": "string" }
  },
  "required": ["bank_account_id", "llc_id", "check_number", "check_date", "amount", "vendor_id"]
}
```

### 2.2 Auto-match logic (extends `importBankTransaction`)

When `importBankTransaction` processes a row that looks like a check:

1. **Detect:** description contains "CHECK" or "DEPOSITED OR CASHED CHECK" or "CASHED CHECK" patterns from the real Wells Fargo + Chase CSVs. Or: row has a non-empty `Check or Slip #` column (Chase) / `CHECK #` column (Wells Fargo).
2. **Extract check number** from the structured CSV column (preferred) or from description (fallback regex for descriptions like `CHECK 1235`).
3. **Look up CheckRegister** by `(bank_account_id, check_number, amount, status='outstanding')`.
4. **Match found:**
   - Set `BankTransaction.vendor_id`, `BankTransaction.expense_category_hint`, `BankTransaction.facility_hint` from the register entry.
   - Update `CheckRegister.status='cleared'`, `matched_bank_transaction_id`, `matched_at`, `matched_by='auto'`.
   - `BankTransaction.status` proceeds through the normal `autoCodeTransaction` flow but with the matched payee already known.
5. **Match not found:** create the BankTransaction normally; surface in a new "Unmatched checks" view for manual reconciliation (admin can either link to an existing register entry or create a register entry retroactively).

### 2.3 `/check-register` admin page

- List view: every CheckRegister entry, filterable by status / bank account / date range / vendor.
- "+ Add Check" button → modal with: Bank account (defaults to last used), Check number (auto-suggests next sequential per account), Date, Vendor (autocomplete from Vendor list), Amount, Memo. On save, vendor's `default_expense_category_id` and `default_facility_id` are snapshotted.
- Mobile entry: a stripped-down version of the same modal for admins entering checks on the road. Same fields; submits via `base44.entities.CheckRegister.create`.
- "Outstanding checks" report: filter to `status='outstanding'`, sorted oldest first. Surfaces stale checks (>30 days outstanding).

### 2.4 Outstanding check report

Quick aging view:

| Bucket | Days outstanding |
|---|---|
| Current | 0–14 |
| Aging | 15–30 |
| Stale | 31–90 |
| Lost? | 90+ |

Per-LLC, per-bank-account totals. Click-through to the register entry. "Void" action sets status to `void` with a required reason.

### 2.5 Edge cases

- **Wrong amount:** the bank cleared a check for a different amount than recorded (rare — usually means a typo on the check or a register typo). Auto-match falls through; surfaces as unmatched. Admin manually links and corrects one side.
- **Check number reused:** banks recycle check stock occasionally. Match by `(bank_account_id, check_number, amount)` (not just number) reduces collisions.
- **Manual checks not yet entered:** CSV import surfaces an unmatched CHECK row; admin can create a backfill register entry from the CSV row's "match this" action.
- **Voided checks:** if a check is voided before clearing, register entry status is `void`. Subsequent CSV match attempts skip voided entries.
- **Stop payment:** rare but exists. Same as void with a distinct status for reporting.

---

## 3. Integration considerations

### 3.1 Cardholder receipt workflow (Phase E)

Receipts today don't capture a payee — the cardholder just submits a photo + category + facility. **No change required for MVP.**

Future enhancement (out of scope): when a CardHolder receipt is approved, automatically look up the merchant on the receipt and offer to create or link to a Vendor record. This becomes high-value when 1099-eligible card payments to individual contractors happen (rare for card transactions but possible).

### 3.2 VendorRule

Currently matches on free-form `vendor_name` string. Should upgrade to also support `vendor_id` matching:

| Current | Future |
|---|---|
| `vendor_name: "PG&E"` (substring match) | OR `vendor_id: <PG&E vendor's id>` (exact match) |

When `vendor_id` is set, the rule's category + percentage attaches by id, immune to string-typo drift. The substring path stays as a fallback for un-vendored transactions.

Recommend: **add `vendor_id` field to VendorRule in the same PR as the Vendor entity**, but keep the substring path. Once enough Vendors exist, the substring path can be deprecated (followup).

### 3.3 ACH / wire / bill-pay records

All other payment methods need the same `vendor_id` discipline so YTD totals roll up correctly. AccountingPayment already has a `method` enum that includes `check`, `ach`, `wire`. The MVP only ships CheckRegister, but **all AccountingPayment-side writers must start populating `payee_vendor_id`** so the year-end report sees the full picture.

Concretely, add `payee_vendor_id` to `AccountingPayment` and to `BankTransaction` (for non-AccountingPayment outflows). Both fields are optional but `autoCodeTransaction` + the register match flow populate them when known.

### 3.4 1099-NEC year-end report

A standalone admin page at `/finance-reports/1099-nec/:year`:

1. Query all `Vendor` where `payee_type='1099_contractor'`.
2. For each, sum YTD payment amounts via `AccountingPayment.payee_vendor_id` + `BankTransaction.vendor_id` (the register-linked rows + the CSV-auto-matched rows).
3. Filter to YTD ≥ $600.
4. Display a table with: vendor name, tax ID type, tax ID last 4, address, YTD total, W-9 on file (Y/N), W-9 received date.
5. Two actions per row: "Generate 1099 PDF" (Phase 2) and "Mark 1099 Generated" (writes to a new `Form1099` entity for audit history).

For MVP-MVP: a CSV export of the same data the accountant uses to file. Form PDF generation is **Phase 2**, deferred until 1099 season actually arrives.

---

## 4. Schema and architecture notes

### 4.1 LLC scoping decision

The question: should each Vendor be LLC-scoped, or system-wide?

- **PG&E** invoices three different LLCs separately. One PG&E vendor referenced by three LLCs is simplest.
- **A specific 1099 contractor** typically works for one LLC only. But it's plausible they work for two (you have examples of cross-LLC card holders).
- **Year-end 1099 totals** need to sum across all LLCs the contractor worked for (one 1099 per contractor per year, not per LLC).

Recommendation: **Vendors are system-wide.** `Vendor.llc_id` is optional and acts as a *display hint* (groups vendors by primary LLC in the admin list), not a hard scope. AccountingPayment and BankTransaction carry the LLC scope of the actual payment.

⚠️ **Owner sign-off needed:** confirm system-wide is right. If you want hard LLC scoping (PG&E gets three separate records, one per LLC), that's possible but complicates the 1099 rollup.

### 4.2 Indexes

- `Vendor.payee_type` — frequent filter for year-end report.
- `Vendor.display_name` — for autocomplete.
- `CheckRegister.bank_account_id + check_number + amount` — composite for the auto-match lookup. Critical for performance.
- `CheckRegister.status` — for outstanding-check report.

Base44 doesn't expose index creation directly; this is a note for whoever has admin DB access. If Base44 auto-indexes top-level fields, the schema is fine as written.

### 4.3 Audit log requirements

Changes to vendor records — **especially tax ID** — need history. Two options:

**Option A — Extend `LLCAuditLog` pattern to Vendor.**
Add `VendorAuditLog` entity with `vendor_id`, `change_type` (`tax_id`, `name`, `address`, `payee_type`, `is_active`), `old_value`, `new_value`, `changed_by`, `changed_at`.

**Option B — Generic admin action log (per FU-13).**
A future `AdminActionLog` entity handles vendor mutations and other admin-tool actions uniformly.

Recommendation: **start with Option A** (mirror the LLCAuditLog pattern that already works). When a second domain wants admin auditing (per FU-13), promote to the generic pattern.

### 4.4 Tax ID handling — security

Tax IDs are SSN-class PII. The existing pattern on `Staff` is correct: store `tax_id_encrypted` (encrypted at rest) + `tax_id_last4` (plaintext for display). Reuse the same backend functions (`encryptSSN`, `decryptSSN`, `revealSSN`) for the Vendor entity. Reveal-with-PIN flow that exists for Staff SSN access (per `SSNAccessLog`) should extend to Vendor tax IDs.

---

## 5. Build estimate breakdown

Three-phase rollout. Each phase ships as its own PR and is independently useful.

### Phase 1 — Vendor master + CheckRegister (≈ 18–24h)

| Item | Hours |
|---|---|
| `Vendor` entity schema + `CheckRegister` entity schema | 1h |
| `/vendors` admin page (list, create, edit, deactivate, payee_type filter) | 5–6h |
| Vendor↔Staff cross-link UI ("Create Vendor from Staff", "Sync from Staff" button) | 2h |
| `/check-register` admin page (list, create, void, outstanding view) | 4–5h |
| Mobile check-entry modal (reuses the same dialog component) | 1h |
| Extend `importBankTransaction` with check auto-match logic | 3–4h |
| Add `payee_vendor_id` to `AccountingPayment` + `BankTransaction` schemas (without writers yet) | 0.5h |
| Audit log (`VendorAuditLog` entity + write hooks on tax_id/payee_type/name changes) | 2h |
| `/expense-coding` and `EditCodingModal` — payee dropdown sourced from Vendor list (currently free-form vendor_name string) | 1.5–2h |
| Manual test plan + smoke fixtures | included in items above |

**Phase 1 deliverable:** admin can create vendors, link 1099 contractors to existing Staff, write checks against the register, and the CSV importer auto-matches CHECK rows to register entries with vendor + category + facility pre-populated.

### Phase 2 — 1099-NEC year-end report (≈ 5–7h)

| Item | Hours |
|---|---|
| Backend function `compute1099Eligibility(year)` — aggregates YTD from `AccountingPayment.payee_vendor_id` + `BankTransaction.vendor_id` | 2h |
| `/finance-reports/1099-nec/:year` page (table view, CSV export) | 2–3h |
| `Form1099` entity for audit history of generated forms | 0.5h |
| W-9 document upload + storage (Supabase) on Vendor edit form | 1h |

**Phase 2 deliverable:** admin runs the year-end report, exports CSV for the accountant, marks each vendor as "1099 generated" once forms are filed. No PDF form generation yet.

### Phase 3 — Polish, integrations, future-proofing (≈ 8–12h)

| Item | Hours |
|---|---|
| `VendorRule` upgrade to support `vendor_id` matching (keep substring as fallback) | 2h |
| Backfill function: scan existing `BankTransaction.vendor_name` strings and offer to create/link Vendor records (admin-driven) | 3h |
| `AccountingBill` create form starts using Vendor dropdown (closes the dangling FK) | 2h |
| ACH / wire payment writers populate `payee_vendor_id` so YTD includes non-check payments | 2h |
| Outstanding check report enhancements (aging buckets, click-through, stop-payment workflow) | 1h |
| 1099-NEC PDF form generation (`jsPDF`) | 3–4h — defer to next year if MVP year-end uses CSV export only |

**Phase 3 deliverable:** Vendor records integrated everywhere; no free-form vendor strings in new payment records; full PDF 1099 generation.

### Total estimate

| Phase | Hours | When |
|---|---|---|
| Phase 1 | 18–24h | First — required for any 1099 work |
| Phase 2 | 5–7h | Before December 2026 (1099 season) |
| Phase 3 | 8–12h | After Phase 2, before next 1099 season |
| **Grand total** | **31–43h** | Roughly 4–5 developer-days of focused work |

### Dependencies and ordering

```
Phase 1: Vendor entity → /vendors page → /check-register page → auto-match
                                                ↓
                                       (Vendor↔Staff cross-link)
                                                ↓
                              (payee_vendor_id added to AccountingPayment/BankTransaction)
                                                ↓
Phase 2: compute1099Eligibility → /1099-nec report → CSV export
                                                ↓
                                       (W-9 upload, Form1099 audit)
                                                ↓
Phase 3: VendorRule.vendor_id → AccountingBill form → ACH/wire writers → PDF generation
```

Phase 1 must ship before any other AP-side work. Phase 2 is December-deadline critical for 2026 tax year. Phase 3 is polish.

---

## 6. Open questions for owner sign-off

Before any code:

1. **`Contractor` entity (and `PayrollBatch`/`PayrollEntry`/`ContractorPTOBalance`):** are these live, dormant, or stubs? If live, we need to understand them before designing around or against. If dormant, can we plan to delete them in Phase 3 cleanup?
2. **Vendor↔Staff cross-link: denormalized or referenced?** Recommend denormalized + manual sync button. (§1.3)
3. **LLC scoping for Vendor:** system-wide (recommended) or hard-scoped per LLC? (§4.1)
4. **Audit log: domain-specific `VendorAuditLog` (recommended) or generic `AdminActionLog` (per FU-13)?** (§4.3)
5. **Tax ID reveal: PIN-protected (Staff pattern) for Vendor edit, yes or no?** Recommend yes for consistency.
6. **`payee_type` enum: are the 6 values listed enough?** (`1099_contractor`, `vendor_corporate`, `employee_w2`, `landlord`, `government`, `other`.) If you have a unique payee class (medical professionals subject to 1099-MISC, fiduciaries, etc.), call it out before schema is locked.
7. **Phase 1 scope cuts:** if 18–24h is too long for one PR, the natural split is **Phase 1a** (Vendor entity + `/vendors` page + Vendor↔Staff cross-link, ~8h) and **Phase 1b** (CheckRegister + auto-match + payee_vendor_id, ~10–14h). Acceptable?

---

## 7. Prioritization note

This is foundational AP-side infrastructure. Before scheduling, compare against the existing parking lot:

- **FU-7** Financial Snapshot $0 — small UX win using real data.
- **Phase C** retire GL stack — bigger cleanup; partially redundant with Phase 1 here (both want to clean AP).
- **FU-19** Facility create form `llc_id` — small fix, blocking before real facilities.
- **FU-21** Resident cascade-delete — pre-go-live cleanup.

If 1099 season is the binding constraint (December 2026), Phase 1 of this plan needs to start no later than late summer to leave time for Phase 2. If you have no 1099 contractors paid >= $600 yet in 2026, you have more time.

Decide priority after Phase B closes out.

---

**End of plan.** Do not implement without explicit greenlight on the open questions in §6.
