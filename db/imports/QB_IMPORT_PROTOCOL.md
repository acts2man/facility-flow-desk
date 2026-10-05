# QuickBooks → CRM Import Protocol
**Sacramento Senior Care · v1.3 · 2026-10-01**

Built from the Abounding Peace (LLC-0001) import. Every rule below exists
because something went wrong without it. Follow in order. Do not skip a
phase because a company "looks small."

---

## PHASE 0 — BEFORE TOUCHING ANYTHING

**0.1 Never trust a batch tag or a "done" marker.**
Three prior import attempts left partial data. A resident is done only when
every QuickBooks invoice, payment AND PNI entry is in the CRM and the totals
tie. Verify per resident, not per batch.

**0.2 Know the cutover.** The CRM went live May 2026. QuickBooks stopped being
the system of record then. CRM totals HIGHER than QuickBooks after May is
expected and is never an error. Only compare pre-June figures when checking
whether the two systems agree.

**0.3 Get the schema before writing any SQL.** Query
`information_schema.columns` for every target table. Then query
`pg_trigger` and read every trigger function that fires on insert.
Tonight this would have caught two blockers before they blocked.

---

## PHASE 1 — EXTRACTION (Cowork)

**1.1 Six reports per company**, All Dates, every time:
customer_list, transaction_list (add "Customer full name" column),
sales_by_product, open_invoices, deposit_detail, invoices_and_payments.

**1.2 ALWAYS save the customer list twice.** The export button silently drops
deleted customers. Abounding Peace: export gave 74, screen showed 191.
Golden Legacy: 49 vs 109. Save `_customer_list_FULL.csv` from the screen with
"Include inactive" on. Report both counts.

**1.3 Deleted accounts hold real money.** One resident had $24,662.59 in a
deleted QuickBooks account. Never skip a "(deleted)" record.

**1.4 Name variants are SEPARATE customer records.** Observed pairs:
"Diane Or"/"Diane Orr", "Jeff Walker"/"Jeffery Walker",
"Terry Palmore (MC Recup)"/"Terry Palmore(Mc Recup)",
"Miachel Chism"/"Michael Chism", "Annette Amery"/"Annette Emery",
"Loring Young (Dignity)"/"Loring Young - Dignity",
"Mark Evans (PP)"/"Mark Evans (Pp)",
"Robert 'Tray\" Monroe"/"Robert Tray Monroe",
"Janine Hanson (MC)"/"Janine Hanson MC",
"Danya Rookard Recup"/"Danya Rookard- Recup",
"David Dyer (MC)"/"David Dyer(MC)".
Pull both. Report every pair found.

**1.5 Pull individual transaction lists ONLY for residents with a real gap.**
The bulk transaction list already contains every customer. Abounding Peace has
344 customers — individual pulls for all of them is 3,000 wasted exports.
Individual pulls are for settling disagreements and for getting
payment-to-invoice pairing, which the bulk file does not carry.

---

## PHASE 2 — ANALYSIS (before any write)

**2.1 Normalise names FIRST.** Build the alias map (1.4) before any comparison.
Two residents were nearly imported twice because a misspelling looked like a
different person.

**2.2 A resident has MULTIPLE payer accounts.** Peltier: MasterCare + PP.
Shankles: ILS + Kaiser + PP. Chism: Conservator + Payee + ILS. Gomez: bare +
ILS + Kaiser. Sum all of a resident's accounts before judging their balance.
Reading one account in isolation produced a false "$18,158.90 overpayment."

**2.3 Payer roll-up accounts are not residents.** "MasterCare" at $62,558.75
and "ASC Master" at $6,006 are parent accounts containing their children's
balances. Do not treat them as debt or as people.

**2.4 Compare invoice + PNI together.** Many apparent gaps are the PNI rule
working. Joel Frantz had 15 "missing" months that were all correctly posted to
PNI. Diff against BOTH ledgers before calling anything missing.

**2.5 Classify from QuickBooks' own categories, never by amount.**
- Rent → Board and Care, Shared Room, Private Room
- PNI → PNI Purchase, Transportation Fee, Incontinence Supplies
- Invoice line → Late fee, Services (e.g. property damage)
- Write-off → Bad Debt
A $150 charge is never rent. Transport of any amount is PNI.

**2.6 QuickBooks invoice numbers are NOT unique within a company.**
Invoice #370 exists for two residents on the same date. Always suffix with
resident initials (370-TJ). Never key an import on the bare number.

**2.7 The three inclusion rules.** Import a resident if ANY is true:
2026 activity · still active in CRM · balance owing.
Apply the balance rule against the FULL customer list (1.2), not the export.

**2.8 A QuickBooks open balance after May is not evidence.** Check whether the
CRM shows it paid first. Three residents looked like $10,813.85 of uncollected
debt and were all settled in the CRM.

---

## PHASE 3 — BUILDING THE IMPORT

**3.0 READ THE FIELD BEFORE YOU DERIVE IT.**
QuickBooks already carries the answer more often than not. Three times in one
import a value was computed that the source data was stating outright:
- payer → the account name says it
- billing period → the memo says it ("Billing for 03/01/2026-03/31/2026")
- invoice status → QuickBooks has a per-invoice status field (212 paid,
  7 overdue across 219). Deriving status from a payment walk produced a
  $12,600 double count and an invalid 'partial' status.
Before computing anything, check whether the export already states it.

**3.1 Required fields — the CRM rejects invoices without these:**
`payer_alias_id`, `period_start`, `period_end`.
Map each QuickBooks account to a payer alias. Derive the period from the memo
("Billing for 03/01/2026-03/31/2026") or fall back to the invoice month.

**3.2 Dedup against EVERY existing invoice number in the LLC.**
Not just pre-June, not just the residents you're importing. Scoping the dedup
window too narrowly let three duplicates through.

**3.2b DEDUP PAYMENTS BY CHECK, NOT BY AMOUNT.**
Rule 3.2 covers invoices only. Payments need their own rule, and this gap
caused real damage.

The CRM often holds ONE source-system payment as SEVERAL rows, split across
the invoices it cleared. QuickBooks holds it as one lump. An
amount-for-amount dedup therefore finds no match and imports the whole thing
again.

Check 756728 is one $15,510 payment in QuickBooks. The CRM already held it as
seven rows totalling $16,356.72. The import added the $15,510 on top. Michael
Chism ended up with his entire QuickBooks payment history ($40,333) duplicated
against $19,911.72 already present, showing an $18,965 phantom credit.

So: dedup on the CHECK OR REFERENCE NUMBER and the sum of rows carrying it,
not on individual amounts. Where the source has one payment and the CRM has
several, treat them as the same payment. Where a reference is missing, match
on date plus the summed amount per resident.

Assert after every import: per resident, CRM payments total equals the source
system's payments total PLUS the CRM-native total (see 3.2c and Phase 5).
Four residents failed the payments-total check and nothing caught it.

**3.2c CLEAR AND REBUILD — ONLY LEGACY ROWS, NEVER CRM-NATIVE ONES.**
When the CRM already holds payments for a period and the source system holds
the same money differently, do not try to work out which rows overlap.
Reconciling two overlapping sets means judging which of two similar rows is
the duplicate, and you will get it wrong. Clear and rebuild instead — it has
one right answer.

But clear ONLY rows where `is_legacy_import = true`. Never a date window. The
CRM went live in May 2026, so any date window straddles both systems. The
window was always a proxy for "rows that came from QuickBooks"; use the real
thing — but only once you have verified the flag (3.2d). Zero nulls is not
the same as correct: `accounting_payment` had zero nulls while 243 imported
rows sat at `false`.

What a date window destroys:
- Fumiko Ferguson's $736.20 payment on 2026-05-28 (ref 2923097) exists in the
  CRM and not in QuickBooks. A clear-before-date rebuild removed it; it had to
  be restored by hand.
- Caleb MacArthur's MasterCare billing for March–May 2026 was never entered in
  QuickBooks. It was retro-billed in the CRM on 2026-06-14 as three $5,935.35
  invoices (LLC0002-INV-2026-0001/0002/0003). A date-window rebuild would have
  deleted $17,806.05 of real billing, and nothing would have flagged it,
  because QuickBooks has no record of it either.

Before clearing, classify every row in scope into three buckets and report
the counts:
- a. in the source system only → import
- b. in both → rebuild from source
- c. CRM-native, not in the source → LEAVE ALONE

Bucket (c) is retro-billing, corrections, and anything entered after the
cutover. It is real and the source system will never show it.

The cascade trigger still fires during a rebuild even when every allocation is
capped. Find and delete anything it created in the SAME transaction, before
commit: rows in the period that do not carry the rebuild's own note marker.

**3.2d TAG EVERY IMPORTED ROW AS LEGACY ON INSERT.**
Every row written by an import sets `is_legacy_import = true` in the same
INSERT. Never rely on a default. Never set it afterwards as a cleanup step.

243 payment rows across 9 residents, $498,103.11, were inserted by the
QuickBooks import without the flag. They defaulted to `false` and looked
CRM-native. That defeats 3.2c directly: the rule would have protected exactly
the rows it exists to clean up.

After any import, assert: zero rows where `is_legacy_import = false` carry an
import marker in their notes. Report the count. Include soft-deleted rows in
the check — after the 243 were re-flagged, 82 soft-deleted import rows
($181,527.13) still read `false` until they were flipped too. Corrected state:
1,964 legacy payments, zero mis-flagged in any state, live (not soft-deleted)
payments total $11,018,862.56, unchanged by the re-flag.

Markers have not been consistent, so search for every form in use, not just
the latest. On `pni_transaction` the same imported data answers to different
patterns:
- `notes LIKE 'QB legacy 2026-09-30%'` → 6
- `notes ILIKE '%QB legacy%'` → 24
- `notes ILIKE '%legacy import%'` → 90
- either of the last two → 96, of 510 live rows

Any one pattern undercounts. Roughly a fifth of PNI rows came from imports,
under at least three note formats.

**Caution: a note search produces FALSE POSITIVES.** A row that MENTIONS the
import is not a row that CAME FROM it. Two live payments match the marker
search and are correctly `is_legacy_import = false`:
- Raymundo Colburn, $383.29 — note "Omitted by legacy import". A backfill
  added BECAUSE the import missed it.
- Fumiko Ferguson, $736.20 — the note mentions the rebuild because that is
  where it was wrongly removed from, then restored (3.2c).

Read the matches before bulk-updating. Flipping these two would have
relabelled real CRM data as imported — the exact error 3.2c exists to
prevent, arriving from the opposite direction.

State of the flag by table:
- `accounting_invoice` — correct (0 mis-flagged).
- `accounting_payment` — was not; see above.
- `pni_transaction` — has NO `is_legacy_import` column. Imported PNI rows are
  identifiable only by their notes (see the pattern counts above).
  **Open gap:** add the column, backfill it from the notes markers — reading
  the matches, per the caution above — and verify the backfill before any
  rule keys on it.

**A rule that keys on a data flag is only as good as the flag.** When you
write a rule that depends on a column, verify that column is populated
correctly BEFORE relying on it, not after. 3.2c was written, and its flag
declared reliable, while 243 rows contradicted it.

**3.3 CAP EVERY ALLOCATION AT THE INVOICE'S OPEN AMOUNT.**
`cascade_payment_to_oldest` fires whenever a payment exceeds the invoice it
points at, and automatically posts the excess against that resident's oldest
open invoice for the same payer. That invoice may be one you never intended
to touch.

This applies to a single payment as much as a batch. Two separate incidents:
- Bulk import: multi-invoice payments linked to one invoice each produced 69
  spillover rows worth $87,829.48 (caught in the dry run), 57 landing on
  existing CRM invoices including October 2026 bills.
- Single resident, 9 payments inserted by hand: three checks of $1,398.07
  against $1,324.82 invoices created three spillover rows of $73.25 each
  ($219.75) on 155051-KO, an invoice none of those payments had anything to
  do with.

So: split a multi-invoice payment one row per invoice AND cap each row at that
invoice's open amount. Where a payment genuinely exceeds what it clears,
decide deliberately where the excess goes — do not let the trigger decide.

**3.4 Every payment gets an `invoice_id` where one exists — and the link must
not exceed the invoice.** Two separate defects, both real:
- First file received: 120 of its 140 payments were linked by invoice number
  (20 unlinked), but a payment covering several invoices was tied to one.
  That OVERPAID 31 invoices and, in the dry run, produced 69 spillover rows
  worth $87,829.48, 57 of which landed on existing CRM invoices including
  October 2026 bills.
- Third build: links capped, no spillover — but 25 invoices were marked paid
  for more than their linked payments covered ($52,595.65 short; 8 had no link
  at all). Invoices showing paid with nothing behind them. LLC-0001's baseline
  is 915 linked payments and 13 unapplied; match that shape.
Cap every allocation at the invoice's open amount. Where a payment clears a
pre-existing CRM invoice, leave it unlinked and SAY SO in the notes.

**3.5 Set `payment_kind` explicitly** (`care`). Never rely on defaults.

**3.6 Status comes from QuickBooks' status field (see 3.0), never from the
payment walk.** Walking payments to derive status is what produced a $12,600
double count and an invalid 'partial' status. Use the payment walk only to
decide which payment LINKS to which invoice — never to set status or balance.

**3.7 Create the placement record before the invoices.**
If QuickBooks bills a resident under an LLC the CRM has no stay for, create the
stay from the billing dates — first invoice period start = move-in, last period
end = discharge — and renumber existing stays. Otherwise the invoices belong to
a stay that does not exist.

**3.8 Write-offs import as credit memos, never as deletions.**
The history must show billed → unpaid → written off. Bad Debt is rare
(6 lines in 3,381) so treat every one as deliberate.

---

## PHASE 4 — EXECUTION

**4.1 Dry run inside BEGIN … ROLLBACK, always.** Report before/after counts,
per-resident balances, and any row the triggers touched.

**4.2 Assert expected balances and roll back on mismatch.**
State the expected figure for the IMPORTED ROWS ONLY. Insert-only cannot
change the balance of invoices that already exist — stating a resident's total
balance as the expected figure is a category error.

**4.3 Check for trigger side effects explicitly:**
spillover payment rows · changed collection_case rows · payment plans ·
worklist items.

STOP on: any spillover payment row, any change to an existing invoice,
payment, PNI, bank transaction or allocation.

REPORT, don't stop, on: collection cases whose balance_due is recalculated
and timestamp updated by the payment trigger. That is the trigger doing its
job on stale cases. Five were refreshed during the Abounding Peace load and
accepting it was correct. Confirm no case CLOSES unexpectedly.

**4.4 Invoices before payments** — payments resolve invoice_id by number.

**4.5 Never disable a trigger to get a load through.**
Not because one trigger carries everything — the audit log and the import
guard are separate triggers and would survive. The reason is simpler: a
trigger you switch off to make a load succeed is enforcing a rule the load
is breaking. Fix the load.

**4.6 ONE-OFF WRITES GET THE SAME RULES AS BATCH ONES.**
The $219.75 spillover in 3.3 happened while inserting nine rows by hand,
after the protocol warning about it was already written. A rule written for a
bulk import does not announce itself when you are doing the same work
manually. Check payments against invoices after ANY insert, not just a batch.

---

## PHASE 5 — VERIFICATION (a company is not done until all pass)

- [ ] Every QuickBooks invoice, payment and PNI entry is in the CRM
- [ ] Per-resident pre-June totals tie exactly, QuickBooks vs CRM
- [ ] Month-by-month diff (invoice + PNI) returns ZERO unexplained
- [ ] No paid invoice without a payment behind it
- [ ] No unexpected unapplied payments
- [ ] Every resident with QuickBooks activity has a stay covering it
- [ ] Open balances match the FULL customer list
- [ ] Name variants resolved to one resident each
- [ ] Per resident: CRM payments total = source system total PLUS the
      CRM-native total. Asserting against the source alone will pass while
      CRM-only money is missing — it passed for Fumiko Ferguson with $736.20
      of real CRM money gone. Report the three bucket counts (3.2c) with the
      assertion so the CRM-native figure is visible, not assumed. Invoice
      balances being correct does not prove the payment side is either: two
      residents had correct invoice balances while their payments were
      overstated by $36,402.25 and $219.75.

---

## PHASE 6 — WHEN SOMETHING BREAKS

**6.1 Check whether others share the same fuse.**
A CI check failed because one fixture date expired. Looking properly found
the same hardcoded due date 15 times across 3 files of that suite — only one
sat under the assertion that failed. Then all six CI suites were checked for
the same class of defect. Never fix only the instance that surfaced — search
for every sibling of the same defect.

**6.2 Fix the cause, not the date.**
Replacing an expired hardcoded date with a later hardcoded date resets the
timer. Make it relative to "now" so it can't expire again.

**6.3 Reproduce first, then prove the fix against the future.**
Reproduce the failure locally at today's date before changing anything. Then
re-run every suite with the clock shifted (`libfaketime`) — 45 days, 400 days,
~4 years, ~10 years — and confirm the shift reached the DATABASE, not just the
shell (`select now()` inside the shifted Postgres returned the shifted date).
A time-travel test that doesn't reach Postgres proves nothing.

**6.4 Check the things you are NOT fixing.**
Other suites kept fixed dates, and that was correct — those dates are passed
explicitly and only ever compared as "before today," which stays true forever.
Knowing WHY something is safe is part of the fix. Say what was NOT covered,
too: `supabase/tests/payout_approved_days/` has no runner, so CI never
executes it and the clock-shift sweep did not test it.

**6.5 A silent failure runs until someone looks.**
The migration pipeline sat failed for about two months (CLAUDE.md §0A). The fixture date was a bug long
before it expired. Neither announced itself. After any deploy or load, VERIFY
it landed — don't assume success because nothing errored.

**6.6 EDIT THE CANONICAL COPY, NOT YOUR LOCAL ONE.**
A document under review lives in the branch. Editing a local copy and
re-sending it silently reverts every correction made since. Same defect as
a migration applied directly while the repo holds a different version:
two copies, edits on the wrong one. Ask for the current file before
changing it.

---

## STANDING FACTS

- Invoice numbering: QuickBooks number + resident initials (`370-TJ`).
  Conflicts get more letters (`213-AMAR` vs `213-AM`).
- $150 private pay = PNI purchase, generic description if QuickBooks gives none
- Transportation fee = PNI, any amount
- Charity invoices are NOT imported; charity profiles are $0 recurring OFF
- Finish one LLC completely before starting the next
- Every write gets a rolled-back dry run showing totals first

---

## THE PATTERN BEHIND EVERY FAILURE SO FAR

Every defect in this import had one shape: **the value was right, the structure
was wrong.**

- Correct sums, missing payer → invoices invisible on screen, still in collections
- Correct sums, missing or short invoice links → invoices marked paid with $52,595.65 of nothing behind them
- Correct sums, derived status → $12,600 of debt counted twice
- Correct date, hardcoded → a test that passes until the day it doesn't

Totals are what gets checked. Structure is what the screen shows, what
collections acts on, and what breaks later.

So the test is never "does it add up." It is:
**does this row look like the rows already in the table?**

Query the existing data. Match its shape. Then check the totals.

---

## PROVENANCE

Rules here come from three sources: defects found while building the import,
defects found by Claude Code reviewing it, and defects found by Claude Code
in this document. v1.2 corrects four statements that misdescribed what
happened — including one rule (3.6) that contradicted another (3.0) and
would have reproduced the original defect.

A protocol written from memory drifts from what occurred. Check it against
the record before relying on it.

---

## WHAT ACTUALLY CAUGHT THE DEFECTS

Not review, not care, not experience. Specifically:

1. **Database guards.** `guard_invoice_import_integrity` stopped the 161-invoice
   build that had no payer: it raises on the first offender
   (`ERROR 23514: Invoice 12307-RG has no payer`) and the whole insert rolls
   back with it. Never disable a guard to get a load through.
2. **Rolled-back dry runs.** Caught the spillover (69 payments, $87,829.48
   landing on unrelated invoices) before it reached production.
3. **A second reviewer with its own access.** Claude Code found three defects
   in files already declared verified. The round trips were not waste; they
   were the only reason bad data didn't land.
4. **Independent verification after the fact.** Reading the result from a
   separate connection, rather than trusting the report.

The one row that bypassed all four — a single invoice committed by hand,
outside the process — is the only one that had to be reconciled afterwards.

**No shortcuts. The process is the product.**
