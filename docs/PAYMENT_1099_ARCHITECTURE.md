# Payment → 1099 Architecture

**Status:** Authoritative design contract. Every PR touching payments, vendors, check
register, staff payouts, or 1099 reporting MUST conform to this document.
**Last updated:** May 2026
**Owner:** the owner (Sacramento Senior Care)

---

## 0. How to read this document

This doc separates **what EXISTS today** from **what is DESIGNED but not yet built**.
Do not assume any "DESIGNED" section is functional. Sections are tagged:

- ✅ **BUILT** — exists and verified in Production
- 🔶 **PARTIAL** — some pieces exist, others don't
- 📐 **DESIGNED** — specified here, not yet built

When a future PR implements a 📐 section, update its tag to ✅ in the same PR.

---

## 1. The goal (the whole point of all this work)

When a payment leaves an LLC's bank account to pay a contractor, that payment must:

1. Be linked to the **specific person** who was paid (via a Vendor record)
2. Be tagged with the **specific LLC** whose account it came from
3. Accumulate into that person's **year-to-date total, broken down by LLC**
4. At year-end, produce **one 1099 per (person, LLC) combination** — because each LLC
   is a separate legal entity with its own EIN and files its own 1099s

A contractor who worked for three LLCs gets three separate 1099s, one from each LLC,
each reporting only what that LLC paid them. This is IRS-correct per-EIN reporting and
is non-negotiable.

The same chain also powers a **live payout view on each person's Staff profile**:
all checks/payments to them, total paid, YTD, divided by LLC.

---

## 2. THE SINGLE SOURCE OF TRUTH (read this twice)

The single source of truth for "who was paid, by which LLC, how much, for what" is the
**payment records themselves**. Specifically, every payment record carries this
**sacred quad**:

```
vendor_id      — WHO was paid (FK to Vendor)
llc_id         — WHICH LLC's account it came from (canonical code, e.g. LLC-0001)
category_id    — WHAT KIND of payment (FK to ExpenseCategory)
amount         — HOW MUCH
```

Payment records live in two entities:

- **BankTransaction** — every cleared bank line (the system of record once money moves)
- **CheckRegister** — checks recorded *before* they clear (forward-recording), which
  then link to their matching BankTransaction when it appears

### The cardinal rule

**Nothing stores a derived total. Ever.**

- A person's YTD total is NOT stored on the Staff record. It is **computed live** by
  summing payment records.
- The 1099 amounts are NOT stored. They are **computed live** at report time.
- If you ever find yourself adding a `ytd_total` or `total_paid` field to Staff or
  Vendor, STOP — that's the "19 locations that drift" problem. The total is always a
  query against payment records, never a stored number.

### Why this matters

The moment two places store the same total, they drift, and you can no longer trust
either. By computing every total from the one set of payment records, the staff profile
view and the 1099 report are **guaranteed to agree** — they run the same query with
different filters.

### Schema source of truth

Entity schemas live in **Base44's internal store**, not the GitHub repo. The repo's
`entities/*.json` files are documentation that can drift from live (this has happened —
see VendorAuditLog enum, May 2026). When repo and live disagree, **live Base44 is
correct**. Schema changes deploy via: new entities and new fields sync from GitHub;
enum/type modifications to existing entities require Base44 AI `write_file`. Always
verify a schema change by attempting a record write, not by reading the schema (reads
can be stale).

---

## 3. The entity chain

```
BankTransaction ──vendor_id──> Vendor ──staff_id──> Staff
       │                          │
       │                          ├── payee_type (drives 1099 form type)
       ├── llc_id                 ├── tax_id_encrypted / tax_id_last4
       ├── category_id            ├── w9_url / w9_received_at / w9_expires_at
       └── amount                 └── address (for 1099 form)

CheckRegister ──vendor_id──> Vendor   (same Vendor target)
       ├── llc_id            (forward-recorded; links to BankTransaction on clear)
       ├── check_number
       └── amount
```

### Non-negotiable linkage rules

1. **One Vendor per real-world payee.** PG&E = one Vendor. Filipe = one Vendor (even if
   he works for five LLCs — the LLC split happens on the payment records, not by
   duplicating the Vendor).
2. **One Vendor per Staff member.** A contractor who is also a Staff record links to
   exactly one Vendor via `Vendor.staff_id`. Never two.
3. **Payment-to-person linking always goes through a Vendor.** A payment is linked to a
   person by setting its `vendor_id` to a Vendor that has a `staff_id`. There is no
   direct BankTransaction→Staff link.
4. **Vendor is system-wide; the LLC split lives on the payment.** `Vendor.llc_id` is a
   display hint only, never a hard scope. The authoritative LLC for 1099 grouping is the
   payment record's `llc_id` (derived from the bank account the money came from).

---

## 4. How payments get linked to a payee (the matching layer)

Contractors are paid by **multiple methods**, and each method exposes payee identity
differently. The system must handle all of them.

| Method | Payee identifiable from bank data? | Linking strategy |
|--------|-----------------------------------|------------------|
| WF Direct Pay (ACH bill-pay) | ✅ Name in description (e.g. "WF Direct Pay-Payment- Adi Lina Tuiloma") | Match description name → Vendor |
| Zelle | ✅ Name usually in description | Match description name → Vendor |
| Paper check (CHECK / CASHED CHECK / DEPOSITED OR CASHED CHECK) | ❌ Only a check NUMBER in the CHECK # column | **Requires CheckRegister pre-entry** |
| Card purchase (CARD nnnn) | ⚠️ Card, not contractor — not contractor pay | Separate card-coding flow; not part of the 1099 chain |
| Inbound (MOBILE DEPOSIT, Mastercare Bill.com, ACRC, deposits) | n/a — incoming revenue | Not a payment to anyone; out of this chain |

### The three-state matching model (📐 DESIGNED)

Every payment that *could* be a contractor payment resolves to one of three states:

1. **Confidently matched** — description name exactly matches one Vendor, OR a check
   number matches exactly one outstanding CheckRegister entry with the same amount.
   System auto-categorizes; human spot-checks.
2. **Needs review** — name is partial/ambiguous, matches multiple vendors, or amount
   mismatches the register. System flags it; **accounting must verify before it commits**
   to the payment's vendor_id.
3. **Unmatched** — no candidate found. Surfaced for manual coding.

**Auto-match proposes; a human confirms anything not confidently matched.** Nothing is
ever silently mis-assigned to a contractor. This protects 1099 accuracy.

### The check-number reality (from real Wells Fargo CSV, April 2026)

Wells Fargo CSVs include a dedicated `CHECK #` column populated on check rows
(e.g. `CHECK,-960,4112`). So the strong match key **(bank_account_id + check_number +
amount)** is viable. But the payee NAME is never on a check row — only the number.
Therefore paper checks **cannot** be linked to a person from bank data alone; they
require Deborah's CheckRegister pre-entry. This is the entire justification for the
CheckRegister.

---

## 5. Deborah's forward-recording workflow (CheckRegister) (🔶 PARTIAL — Phase 1b)

The office manager (Deborah) cuts checks on payday before the bank statement exists. She
records each check in the CRM at the moment she writes it:

1. She enters: check number, amount, payee (Vendor), originating bank account (which
   determines the LLC), date written, and category.
2. The entry sits as `status: outstanding`.
3. Later, the bank CSV is imported. Each cleared CHECK row is matched by
   (bank_account_id + check_number + amount) against outstanding register entries.
4. **Match found:** the BankTransaction inherits vendor_id + category + facility from the
   register entry; the register entry flips to `status: cleared`; the payment is
   complete. All you do is verify it matched correctly.
5. **No match:** the CHECK row surfaces as unmatched; Deborah can create a backfill
   register entry from it.

This makes paper-check reconciliation almost fully automatic. Without it, every CHECK
row is a mystery payment.

### Contractor payouts forward-record themselves (✅ BUILT)

Steps 1–2 above no longer depend on someone remembering to type a contractor payment
into the register. Marking a worker paid on **Payout Runs** (`/payout-runs`) writes
the `CheckRegister` row automatically, inside the same transaction that stamps the
`disbursement_entry`, writes the `contractor_payment` ledger row, and settles that
worker's timecards to the batch. See
`supabase/migrations/20260903120000_payout_run_writes_check_register.sql`.

- **It happens behind an approval.** A payout run moves draft → approved → paid →
  closed (PR #713), and payments can only be recorded once the amounts are approved,
  so nothing reaches the register that nobody signed off. `payout_run_mark_paid()` is
  the single entry point; it calls `mark_disbursement_entry_paid()` per worker.

- **Every method, not just checks.** Live check, direct deposit/ACH, Zelle, cash and
  other all produce a register row; `check_register.method` carries the distinction.
  Recording only paper checks would leave the majority of outgoing contractor money
  invisible to the reconciliation view that reads this table.
- **The sacred quad is set on the write:** `vendor_id` (resolved through
  `vendor.staff_id`), `llc_id` (entry → batch → facility), `category_id` (320 Contract
  Labor unless overridden) and `amount` (the entry's NET).
- **`check_number` is whatever identifies the payment at the bank** — a check number, an
  ACH trace, a Zelle confirmation. It is never validated as numeric.
- **A worker with no linked Vendor is still paid.** No Vendor is invented and the
  payment is not skipped: the row is written with `vendor_id` null and the run surfaces
  *"no vendor record — reconciliation will not match this one"*. This is the one place a
  payment legitimately breaks rule 2 of §12, and it does so loudly rather than silently.
- **The link runs both ways.** `disbursement_entry.check_register_id` and
  `check_register.disbursement_entry_id`. Voiding either row voids the other with the
  reason carried across (database triggers, not UI code), so a void typed into
  `/check-register` behaves exactly like one issued from the payout run. Reissuing voids
  both and writes a NEW pair; a voided row is never edited back to life.
- **Still not built here:** steps 3–5 — nothing populates `matched_bank_transaction_id`
  and no matching against `BankTransaction` is performed. The columns exist on both
  tables so the matcher can be added without another migration.

### Transportation driver payouts (✅ BUILT — Phase 4, Oct 2026)

`/transportation-payouts` (Payroll group, same tier as Payout Runs) pays resident-transportation
drivers — vendors that may have no Staff record (Gina Walker, Compass). `record_transport_payout()`
writes the same pair the other paths write, in one transaction: a `check_register` row
(`check_type 'contractor'`, outstanding) and a `contractor_payment` row (`payment_type
'transportation'`, `source 'payments_ui'`, `taxable_1099`), with `vendor_id` set directly and
`staff_id` copied from `vendor.staff_id` when the driver is also staff. Allocation lines are one per
home: **240 Transportation** for rides the LLC absorbs, **960 Reimbursable – Resident** for rides
backbilled to the resident's PNI account. Rides link to the ledger row
(`resident_transportation.contractor_payment_id`); voiding the payment — on Payments, or on the Check
Register (a transportation-only register→ledger cascade; the general one covers Payout Run checks
only) — releases the rides. Pay periods: rides 1st–15th paid the 20th, 16th–end paid the 5th, by
appointment date (`transport_payout_period()`).

**Protections (owner decision 2026-10-16, after an independent review):**
- Only `record_transport_payout` and the void/restore triggers may set or clear
  `resident_transportation.contractor_payment_id` (trigger `trg_transport_ride_payout_guard`,
  transaction-local flag `app.transport_payout_link`). Any other write that touches it is refused
  (42501), including service-role and SQL-editor writes; a deliberate manual fix must set the flag.
- `contractor_payment.transport_ride_ids` lists the rides a payout paid (set only by the RPC).
  For those payouts: voiding the payment voids its check and vice versa (rides released);
  restoring the check restores the payment and re-marks the rides, or is refused if any ride was
  paid again / changed / no longer adds up; the payment and its check are never deleted (void
  instead); amount, payee, LLC, type, dates, bank account and coding can't be edited, live or
  voided (memo and check number can; a Check Register dialog save that re-sends the same lines
  is accepted). A paid ride keeps the payee it was paid to even if its driver is relinked to
  another vendor. Payments without `transport_ride_ids` (hand-typed, e.g.
  WF-101626-VB) keep their previous behaviour.
- The PNI charge description names the payee vendor (same name as the payout memo).
- **Third review (2026-10-17):**
  - A paid ride's price inputs, resident, payer, LLC and date are locked
    (`trg_transport_ride_paid_price_lock`, formerly PR #933, folded in).
  - A ride's PNI charge link (`pni_transaction_id`) is set/cleared only by the PNI sync trigger; a
    client write that supplies or changes it is refused (42501), and on a paid ride it can't change
    at all (`trg_transport_ride_zz_paid_charge_lock`, after the sync).
  - `contractor_payment.transport_ride_snapshot` records each paid ride's resident, payer, pay
    method, LLC, date, amount and payee. A restore is refused unless every ride still matches and
    the coding rebuilt from the rides (`transport_payout_allocations`) matches the check's.
  - A ride dated after today (Pacific) can't be paid; the payout's period is always the rides'
    first/last dates (the caller's period arguments are ignored).
- **Fourth review (2026-10-17):**
  - A voided (or deleted) PNI charge counts as "no charge". The PNI sync never creates, replaces
    or voids the charge of a ride that is paid before or after the write (a voided charge stays
    linked; a charge on a sent statement is left as it is), so a notes edit and voiding the payout
    from Payments or the Check Register still work. The paid-ride charge-link lock is unchanged.
  - A ride with no date can't be paid (`record_transport_payout` refuses it; the ride guard
    refuses linking an undated ride to a payment).
- **Fifth review (2026-10-17):**
  - The "no charge" holds after the payout is voided too: a ride that was ever paid by a ride
    payout and whose charge was voided, removed or written off before the write gets no new
    charge (notes, amount, restore, paying again). Rides never paid keep the Phase 3 behaviour;
    switching the payer away and back still creates a fresh charge.
  - CHECK `resident_transportation_paid_needs_date_check`: a paid ride must have a date, even on
    a write no trigger sees.
- **Sixth review (2026-10-17):**
  - A PNI charge a ride points at can't be hard-deleted (`trg_pni_transaction_ride_charge_no_delete`
    on DELETE, `..._no_truncate` on TRUNCATE), paid or unpaid ride, live or voided charge. Void or
    write off only. `pni_transaction` has no RLS, so before this any login could delete the row and
    the next ride write billed the resident again, even for a ride on a sent statement.
  - The sync never creates a new charge for a ride whose charge was voided, removed or written off,
    **paid or never paid** (this replaces the fifth review's "rides never paid keep Phase 3").
    Switching the payer away and back keeps the link to that settled charge. Still re-billed: a
    LIVE charge the sync removed because the payer changed (then changed back), and a live charge
    on a sent statement that the sync voids and replaces because the ride changed.
  - A ride payout's check or payment can't be voided once the check is cleared or matched to a bank
    line (`status = 'cleared'`, `matched_bank_transaction_id` or `matched_at`). The refusal tells
    the user to record a correction instead, or have accounting undo the bank match first.
  - A ride payout's `facility_id`, `period_start`, `period_end`, `method` and `reference` are locked
    (live or voided), and its check only takes `outstanding`, `cleared` or `void`.
- Concurrent payouts can't record the same check number twice on one bank account.

### Vendor year-to-date, auto "1099 required", W-9 flag (✅ BUILT — Phase 5, Oct 2026)

Migration `20261021035127_transportation_phase5_1099_tracking.sql`. Still **no stored totals**:

- `form_1099_report_rows(year)` is the report body (internal, no client grant);
  `get_form_1099_report(year)` is now the finance gate + a select from it (output proved
  identical on live: 202 rows, 0 differences).
- `get_vendor_1099_ytd(year, vendor_ids)` — per vendor: calendar-year total across form types,
  per-LLC split, threshold, `is_1099`, `has_w9` (the `w9_on_file` box **or** an uploaded W-9),
  and `w9_flag` (at/over the threshold, not typed `none`, no W-9). Finance or `can_run_payout()`.
  Shown on /vendors (column + "W-9 needed" filter + the edit dialog, with the LLC split), on
  /transportation-payouts (per driver) and in Record Payment.
- **Auto "1099 required":** AFTER triggers on `contractor_payment` and contractor
  `check_register` rows call `vendor_1099_auto_flag()`, which sets `vendor.is_1099 = true`
  (+ one `audit_log` row, source `system`) once the vendor's calendar-year total reaches
  `form_1099_threshold(year)`. It never clears the flag (a void lowers the total, not the flag),
  skips `form_1099_type = 'none'`, and any error is downgraded to a WARNING — it never blocks a
  payment. Live on 2026-10-16 it changed 0 vendors (every vendor over $2,000 was already 1099).
- **Record Payment warning:** `vendor_1099_payment_warnings(vendor, pay_date, amount)` —
  "at or over the threshold and no W-9", "will be marked 1099 required", or the plain "No W-9 on
  file". Returned in `record_transport_payout`'s `warnings`; the dialog shows the same thing
  before saving. Never blocks.

---

## 6. Two classification systems (do not conflate them)

Every payment carries BOTH classifications. They answer different questions.

### ExpenseCategory (`category_id`) — "What KIND of money movement is this?"

For the books, P&L, financial reporting. ✅ BUILT (categories exist). Examples from the
live list:

- 510 Rent / Lease (Fixed)
- 430 Professional Services (Admin)
- 900 Intercompany Transfers (Non-Expense)
- 910 Intercompany Loans (Non-Expense)
- 920 Owner Draw / Owner Contribution (Non-Expense)

### payee_type (on Vendor) — "What's the TAX relationship with this payee?"

Drives 1099 form type. ✅ BUILT (enum exists). 📐 DESIGNED (the routing logic that reads
it — see §7).

These overlap but are independent. A payment to SSC for an owner transfer is:
`category_id = 900 Intercompany Transfers` AND the SSC Vendor's `payee_type` is NOT
`1099_contractor` (so it's excluded from 1099s). Two systems, two jobs.

---

### Payout checks logged from Check Register (✅ BUILT 2026-12-30, migration `20261231183100`)

- The record and void logic now lives in `_record_contractor_payment_core` / `_void_contractor_payment_core`
  (no client, not even `service_role`, may execute them). `record_contractor_payment` / `void_contractor_payment`
  are thin wrappers that keep their `can_run_payout()` gate and behave exactly as before.
- `record_labor_check()` is the accountant's door (`can_log_labor_check()`): it reads `get_period_payout_preview`
  for that worker and company, refuses unless the amount equals the list's net, and passes the core the preview's
  own gross, adjustment ids and advance installment. So the sacred quad is written exactly as a Payments-page
  payout would write it, the 1099 report counts it once, and the timecards / adjustments / installment are settled.
  It stores no derived total; `labor_check_log` only links the check to the payment.
- A Check Register void of such a check runs the full payout void (timecards, adjustments, advance restored).
- No bypass flag exists. The preview's gate also answers `postgres` (the owner a SECURITY DEFINER function runs as),
  the same rule `payout_rate_at_home()` already had; a signed-in caller still gets zero rows.
- Database guards (they act only on a direct signed-in write; payout functions run as their owner and pass):
  - `record_contractor_payment` refuses a `contractor_payout` that overlaps a payout logged as a check, under the
    same advisory lock as `record_labor_check`; `record_labor_check` also locks per bank + check number.
  - `contractor_payment`: no direct insert at all; the row behind a logged check cannot be edited or deleted.
  - `check_register`: no direct `contractor` check; a check that becomes 320 Contract Labor needs a worker payee, and
    a 320 check to a worker written as a plain check needs `can_run_payout()` (Leadership override); a logged check
    keeps its amount, payee, company, bank, number, date and 320 coding, cannot be deleted or un-voided, and only a
    `can_log_labor_check()` seat may void it. Older checks already coded 320 are judged only when their 320 coding
    or payee changes.

## 7. The year-end 1099 report (🔶 PARTIAL — first cut built 2026-10-02)

### What exists (✅ BUILT)

- **`vendor.form_1099_type`** — nullable, `'nec'` | `'misc_rent'` | `'none'`
  (CHECK constraint `vendor_form_1099_type_check`). NULL = not set. Edited on the
  Vendor create/edit dialog ("1099 type", shown only while "1099 reportable" —
  `vendor.is_1099` — is checked). No existing row was backfilled by the migration;
  the owner types payees by data update.
- **`form_1099_threshold(year)`** — $600 for 2025 and earlier, $2,000 for 2026+.
- **`get_form_1099_report(year)`** — one row per (payee, form type) for a calendar
  year, computed live. Sources: `contractor_payment` (status ≠ voided, `taxable_1099`;
  **always NEC** — these are payments to workers) plus `check_register` rows with
  `check_type = 'contractor'`, status ≠ void, **only where no ledger row points at
  them** (`contractor_payment.check_register_id`) — Payout Runs write both rows for
  one payment — **and not matched by an unlinked, non-voided ledger row for the same
  payee with the same `pay_date` and `net_amount`** (the disbursement backfill wrote
  ledger rows with no `check_register_id`; the office typed the same ACHs into the
  register). **A ledger row counts `net_amount + loan_deduction`** (what was paid
  before a loan / advance installment came out; migration `20261222123700`, 2026-12-22;
  `gross` is days x rate and is not used). The duplicate test still compares the
  check with `net_amount`, the money that left the bank. One ledger row cancels at most one check; identical checks with no
  ledger row all count. `register_suppressed_count` / `_total` say what was dropped.
  Register-only money takes the vendor's `form_1099_type`, defaulting
  to NEC with `form_type_defaulted = true` so an untyped landlord is visible. Each
  row carries the per-LLC split (`by_llc`), `meets_threshold`, `w9_missing`, and
  the tax-id last 4. Finance access is re-checked inside the function.
- **`/form-1099-report`** page (Payroll nav, `PAYROLL_PATHS` tier) — grouped
  NEC / MISC-rent / not-reportable tables, year picker, threshold and missing-W-9
  filters, CSV export.
- Proof suite: `scripts/verify-form-1099-sql.sh` (`supabase/tests/form_1099`),
  run by `verify-migrations.yml`.

- **`/payout-statements`** (✅ BUILT 2026-10-19) — per-person payout statement PDFs, one
  per paying LLC, computed live from `contractor_payment` (no stored totals). Same
  exclusions as the report (voided out, `taxable_1099` only in the total). Timecard
  money (scheduled row, duplicate check) uses `payout_rate_at_home()`. See CLAUDE.md
  "1099 Payout Statements".

- **`/form-1099-filing`** (🔶 BUILT 2026-12-24, draft PR #1871, migration
  `20261224210000_form_1099_filing.sql`) — the per-(payee, LLC) view and the IRIS
  data file. `form_1099_filing_rows(year)` splits the same 1099 sum
  (`form_1099_report_rows`' `by_llc`) by paying company and applies the floor to
  what THAT company paid (the IRS floor is per issuer / EIN); TIN last 4 only;
  gate `has_finance_access()`. `form_1099_iris_export(pin, year, llc)` returns the
  full recipient TINs for one company: `has_finance_access()` AND `_can_access_ssn()`
  AND `can_run_payout()` (the page's payroll seats, no wider) AND the 6-digit PIN,
  one `ssn_access_log` row per number. It refuses, before the PIN, a company with
  no `llc` row (e.g. `UNASSIGNED`) and any year from 2027 on (no floor set yet),
  and skips recipients with no TIN, no TIN type, or a missing / malformed address
  (ZIP must be 5 digits or ZIP+4, state two letters). The page prints **Copy B**
  recipient PDFs (masked TIN, "not the official Copy A") for ready recipients of a
  ready company only. Nothing is stored. The data file's column order is **not yet
  checked against the official IRIS template** (`docs/IRIS_1099_FORMAT.md`).

**Open:** the 1099 Report (`/form-1099-report`) still applies the threshold per
payee across all LLCs; `/form-1099-filing` applies it per paying company, so the
two can differ for a payee paid by several companies. The IRIS column order is
unverified against the official template. No floor is set for 2027 on (the IRS
adjusts it for inflation): `/form-1099-filing` blocks those years until
`form_1099_threshold()` and `form1099FilingThreshold()` are updated. Attorney
gross-proceeds routing is still 📐.

### Form type is driven by `vendor.form_1099_type` (`payee_type` is the hint)

`payee_type` describes the payee; **`form_1099_type` decides the form.** The table
below is the intended mapping the owner applies when typing payees; the report
itself reads only `form_1099_type` (and treats every `contractor_payment` row as NEC):

| payee_type | Form | Box | Notes |
|-----------|------|-----|-------|
| 1099_contractor | 1099-NEC | Box 1 | The bulk of SSC's filings |
| attorney (fees) | 1099-NEC | Box 1 | Default for attorney payments — see Attorney pass-through handling below |
| landlord | 1099-MISC | Box 1 (rents) | |
| attorney (gross proceeds) | 1099-MISC | Box 10 | Per-payment flag, not per-vendor — see Attorney pass-through handling below |
| vendor_corporate | none | — | Corporations are 1099-exempt |
| government | none | — | |
| employee_w2 | W-2 (not a 1099) | — | None currently; future |
| (SSC intercompany) | none | — | payee_type not 1099_contractor → excluded |

**Today, no logic reads payee_type to route forms.** The enum is the hook; the routing
is Phase 2.

### Attorney pass-through handling (📐 DESIGNED — Phase 2)

Attorney payments default to **1099-NEC Box 1** (fees for services — almost always the
case). A small subset are **gross proceeds passing through the attorney** (e.g.
settlement funds routed through a trust account), which must go on **1099-MISC Box 10**
instead.

This is a **per-payment** property, NOT a per-vendor property — the same attorney can
receive both fees (NEC) and pass-through proceeds (MISC) in the same year. Therefore:

- At payment coding/recording time, payments to a Vendor with `payee_type = 'attorney'`
  show a checkbox: **"Gross proceeds (pass-through)?"** — default **UNCHECKED**
  (= fees = NEC).
- Checking it routes **only that specific payment** to 1099-MISC Box 10.
- The flag lives on the payment record, not the Vendor.
- Build in Phase 2 alongside the 1099 report. Until then, attorney payments all default
  to NEC.

**Schema implication (📐 DESIGNED, not built):** payment records
(`BankTransaction` and `CheckRegister`) gain an optional
`is_gross_proceeds` boolean (default `false`). Only meaningful when the
linked Vendor's `payee_type === 'attorney'`; ignored otherwise. The
sacred quad in §2 is unchanged — `is_gross_proceeds` is an attorney-only
routing modifier on top of it.

### The report experience (target)

A page at `/finance-reports/1099/:year` produces, **per form type, per LLC**, a table
where each row is one 1099 to issue:

| Contractor | LLC (issuer) | LLC EIN | YTD Paid | W-9? | Tax ID | Ready? |
|-----------|-------------|---------|----------|------|--------|--------|

- One row per (vendor, llc) combination (the per-LLC split).
- YTD computed live: sum of payment records where vendor_id = X AND llc_id = Y for the
  tax year. **Never a stored total.**
- $600 threshold applied automatically per (vendor, llc).
- "Ready?" gates on: tax ID present + W-9 on file where required. Not-ready rows show
  exactly what's missing (the early-January punch list).

### Two output batches

- **1099-NEC batch** — payee_type in (1099_contractor, attorney-fees), YTD ≥ $600, by LLC
- **1099-MISC batch** — payee_type in (landlord, attorney-gross-proceeds), YTD ≥ $600, by LLC

### Filing target

SSC files via the **IRS IRIS portal**. The CRM's job is to produce **IRIS-ready exports**
(per form type, per LLC) for portal upload. It does NOT generate the official Copy A
(IRIS does that). It does print **recipient Copy B PDFs** (`/form-1099-filing`,
`src/lib/form1099CopyBPdf.js`): masked recipient TIN, labelled as the payer's own
recipient copy, not the official IRS form, and only for a ready recipient of a ready
company.

- **MVP:** CRM produces an IRIS-compatible export; human uploads via the IRIS Taxpayer
  Portal and verifies before submitting. Human-in-the-loop is a feature for IRS filings.
- **Future (optional):** Direct IRIS A2A integration. The SSC IRIS accounts have A2A
  access. A2A is XML-schema-based, certificate-authenticated, requires an A2A TCC and the
  IRS ATS certification cycle, and is versioned annually. It is a substantial integration
  and should NOT be the first target. Prove the data is correct via one manual portal
  filing cycle before automating transmission. Revisit A2A only after the full chain is
  verified and the volume justifies the maintenance cost.

---

## 8. The Staff profile payout view (📐 DESIGNED — NOT BUILT)

On a Staff member's profile, show their payouts computed live from payment records:

- All payments to their linked Vendor
- Total paid, YTD
- **Broken down by LLC** (mirrors the 1099 grouping exactly)

Because it uses the SAME query as the 1099 report (filtered to one person), the staff
view and the 1099 report can never disagree.

---

## 9. W-9 compliance layer (🔶 PARTIAL)

W-9 status gates whether a clean 1099 can be issued.

- ✅ BUILT: upload / view / replace on Vendor (all tax_id types). EIN vendors get an
  expiration auto-set to Jan 31 of the following year; SSN/ITIN vendors have no
  expiration. PIN-gated W-9 view (PR #144). Audit via VendorAuditLog change_type "w9".
- 📐 DESIGNED (Part 2): laddered renewal alerts for EIN vendors (Jan 1/16/24/28 →
  30/15/7/3 days before Jan 31 deadline), in-app SystemAlerts to Office Manager +
  Accounting Manager roles. Missing-W-9 reminder at 7 and 30 days after vendor creation,
  for 1099-eligible vendors only (1099_contractor + attorney; MISC/NEC eligible).
- W-9 renewal applies to EIN vendors only. SSN/ITIN W-9s do not expire.

---

## 10. Out of scope for the payment → 1099 chain

- **Stripe** — inbound resident/payer revenue. A Stripe payout is a lump sum of many
  underlying transactions and requires separate detail reconciliation via Stripe's API.
  Future revenue-side integration; does NOT touch contractor pay or 1099s.
- **Intercompany consulting-fee tax treatment** — SSC may become a consulting entity
  billing the other LLCs. Whether those inter-entity payments become reportable depends
  on the final entity structure. **CPA decision, not a CRM assumption.** The CRM records
  them transparently and accurately under category 900/910/920; it does not infer their
  tax treatment.
- **Owner-distribution structuring** — large owner draws to the two beneficial owners are
  written as multiple sub-threshold checks. The CRM's role is to record these accurately
  and transparently (never to obscure them). The structure and its documentation are a
  matter for SSC's CPA/attorney. Flagged once here; not a CRM design concern beyond
  accurate recording.

---

## 11. Naming note

The CRM entity is called **Staff**, but 100% of SSC's workers are 1099 contractors, not
W-2 employees. "Staff" = "1099 contractors" throughout this system. The entity name is
not being renamed (it's wired into many routes/permissions/links and a rename is a large
cosmetic refactor with no functional benefit). If W-2 employees are ever added, the
`payee_type` enum already distinguishes `employee_w2` from `1099_contractor`.

---

## 12. Non-negotiable rules (the contract every PR must honor)

1. **No stored derived totals.** YTD and 1099 amounts are always computed live from
   payment records. Never add a `total_paid`/`ytd` field to Staff or Vendor.
2. **The sacred quad** (vendor_id + llc_id + category_id + amount) is set on every
   contractor payment record. Missing any element = the payment can't flow to 1099s
   correctly.
3. **One Vendor per payee; one Vendor per Staff.** Enforce it; never duplicate.
4. **Payment→person linking always goes through a Vendor with a staff_id.**
5. **LLC split lives on the payment, not the Vendor.** Vendor.llc_id is a hint only.
6. **Auto-match proposes; humans confirm anything not confidently matched.** No silent
   mis-assignment to contractors.
7. **`vendor.form_1099_type` drives 1099 form type** (NEC vs MISC-rent vs none) for
   contractor checks; every `contractor_payment` row is NEC. `payee_type` is the
   descriptive hint the owner uses to pick it. Don't hardcode form type anywhere else.
8. **Base44 live store is the schema source of truth**, not the repo's entities/*.json.
   Verify schema changes by writing a record, not by reading the schema.
9. **Staff payout view and 1099 report use the SAME underlying query**, different filter,
   so they always agree.
10. **A pay rate is resolved in exactly ONE place: `public.payout_rate_at_home()`.** Never
    read `staff.pay_rate` on its own, and never join `staff_role_assignment` directly from
    a day-driven query. The rate is the highest `pay_rate` on the worker's ACTIVE role
    assignments at that home, else `staff.pay_rate`, else NULL — and the helper returns
    exactly one row per `(staff_id, facility_id)`, which is the only thing standing between
    the duplicate active role rows live data carries and a doubled day count. Reading
    `staff.pay_rate` alone is how the payout preview reported "missing pay rate" for a week
    for a worker whose rate had been saved (on her role assignment, which is where the
    office enters it); joining the table directly is how another worker's days were doubled
    into a real overpayment. `get_outstanding_payouts` and `get_period_payout_preview` both
    read the helper, and so does `generate_disbursement_batch` — all three payout paths
    read one definition, so a run cannot disagree with the screens that authorise it.
    See `supabase/migrations/20260919063500_payout_rate_resolution_shared_definition.sql`
    and `20261001202130_disbursement_batch_shared_rate.sql`.
    **Default rate + home override (2026-11-04, `20261104162900_default_pay_rate.sql`).**
    `staff.pay_rate` / `pay_rate_type` is the person's DEFAULT at every home; an active
    role row's `pay_rate` is an optional "different rate at this home", and a role row
    with NULL `pay_rate` "uses the default" (never deleted: it also records where the
    person works). The lookup order above is unchanged. `create_extra_days_payout`,
    `check_orphaned_timesheet_links` and `check_ach_enrollment_gaps` now read the helper
    too (it admits `current_user = 'postgres'`, i.e. those SECURITY DEFINER callers,
    which check access first). The basis comes only from a role row that carries a rate.
    Report-only payroll-tier checks: `get_missing_pay_rates()` (no resolvable rate in the
    `payout_prep_window()`) and `get_timecard_overlaps()` (two homes, overlapping clocks).
11. **The pay BASIS is resolved in exactly ONE place too: `public.payout_rate_type_at_home()`.**
    Same contract as the rate — one row per `(staff_id, facility_id)`, ACTIVE rows only,
    aggregated before joining, falling back to `staff.pay_rate_type` — and deliberately
    coupled to the rate: the value comes from the same active role assignment whose
    `pay_rate` won. Resolving the basis off an unfiltered role row is how the payout
    engine silently dropped a worker out of a run entirely (a stale `'monthly'` on a
    TERMINATED role row hit `if coalesce(v_type,'daily') <> 'daily' then continue`), and
    joining the primary role rows directly is how the monthly branch would have written
    two `disbursement_entry` rows — two payments — for one person.
12. **One loop iteration is one payment.** Any query driving a payout loop must be
    aggregated to one row per thing being paid before it joins anything that can have
    duplicates. `staff_role_assignment` always can.

---

## 13. Build order (where each piece sits)

| Phase | Piece | Status |
|-------|-------|--------|
| 1a | Vendor master, /vendors, bulk setup, Staff↔Vendor link, audit log, PIN tax ID | ✅ BUILT |
| 1.5 | W-9 upload/view/replace, EIN expiration, upload-at-create, PIN-gated view | ✅ BUILT (PR #144) |
| W-9 Part 2 | Renewal alerts + missing-W-9 reminders | 📐 NEXT |
| 1b | CheckRegister + auto-match (Deborah's workflow) + payee_vendor_id on payment records | 🔶 PARTIAL — contractor payouts forward-record automatically from the Payout Run (§5); bank auto-match still 📐 |
| — | Description-name matching for ACH/Zelle (three-state model) | 📐 DESIGNED |
| 2 | Year-end 1099 report (NEC + MISC, per-LLC), IRIS-ready export, Staff payout view | 🔶 PARTIAL — `get_form_1099_report()` + `/form-1099-report` built (per-payee threshold, per-LLC split shown); `/form-1099-filing` built in draft PR #1871 (per-LLC threshold, Copy B PDFs, PIN-gated IRIS data file); IRIS column order not yet checked against the official template; no floor for 2027+ |
| Future | IRIS A2A direct integration; Stripe revenue reconciliation | 📐 LATER / OPTIONAL |

Phase 1b is the critical next build after W-9 Part 2 — without payment-to-vendor linking,
the YTD and 1099 numbers are empty.
