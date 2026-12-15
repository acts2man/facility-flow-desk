# Invoice overlap guard (Build 1)

Migration `20261215174500_invoice_period_overlap_guard.sql` (draft; not live until merged and applied by the merge deploy).
Rollback `supabase/rollbacks/20261215174500_rollback_invoice_period_overlap_guard.sql` (outside `supabase/migrations` on purpose).
Proof `supabase/tests/invoice_overlap_guard/` (`PROOF_RESULT.txt`: 21 PASS, 0 FAIL, every row shown). Pins: `src/lib/__tests__/invoiceOverlapGuard.test.js`, `transferFinalInvoice.test.js`.

## Why
Two real double bills (LLC0007-INV-2026-0133/0142 and 0134/0141) came from `generate_transfer_final_invoice`, whose duplicate check
only matches an invoice with the EXACT same `period_start` and `period_end`. A monthly run billed 11/1-11/30; a transfer entered
afterwards billed 11/1-11/29; the dates differ by one day, so nothing was caught.

## What it does
* `invoice_period_overlaps(profile, payer_alias, start, end)` is the one definition of an overlap: same billing profile, ignoring
  void, soft-deleted and credit-memo invoices, `start <= other_end AND end >= other_start`. `invoice_period_overlap(...)` is the
  yes/no wrapper. A NULL payer alias means any payer on that profile.
* `generate_transfer_final_invoice`: an overlap creates nothing, voids and credits nothing, returns `invoices_overlap_skipped` and a
  plain `message`, and raises ONE open billing alert (`invoice_period_overlap`, role `accounting_manager`, one per profile + period)
  naming the resident, the payer, both invoice numbers, periods and amounts. The old exact-duplicate skip stays first and silent.
* `generate_invoices_for_profile` (what `run_recurring_billing` calls): the calendar path uses the shared predicate; the usage path
  keeps its exact-match "covered" skip and now also refuses a partially overlapping segment (alert; `next_invoice_date` is NOT
  advanced, so nothing is silently dropped).
* `generate_discharge_final_invoice` and `generate_admission_catchup_for_profile` use the shared predicate.
* The transfer screen (`TransferDialog.jsx`, via `src/lib/transferFinalInvoice.js`) shows the message as a warning, and shows a
  warning instead of "processed" when the final invoice failed.

## Open question for Leadership: do transfer final invoices email themselves?
Today a transfer final invoice is `queued` and emailed about 15 minutes after creation; a discharge final invoice is held
(`not_sent`). This PR does not change that. The one place to decide it is `public.transfer_invoice_delivery_mode()`: the line
`select 'auto_send'::text;` (marked `>>> THE ONE LINE TO CHANGE <<<`). `'hold_for_review'` gives `not_sent` and no scheduled send
(proved in test vi). It is a function, not an `app_config` key, because `app_config` is writable by any signed-in user.

## Not guarded (known gaps)
* `generate_loa_invoice` (Kaiser / Sutter) still checks exact periods only.
* The edge function `triggerCatchUpOnProfileCreate` inserts invoices directly; changing it means a hand-deploy.
* Manual paths (`CreateLegacyInvoiceDialog`, `autoApplyFunds`, `InvoiceAutomation`) are deliberately not blocked: legitimate pairs exist
  (rate adjustment, returned-check fee, back billing, back rent) and were all created manually after the regular invoice.
* An adjustment invoice that exists BEFORE a regular generation makes the generator skip the regular invoice and alert; it does not guess.
* `generate_discharge_final_invoice` still skips silently (no alert); it still uses `current_date` (CLAUDE.md rule 10), untouched.
* The calendar path now ignores soft-deleted and credit-memo invoices, which it used to count as "covered".
* Resident names appear in the alert text; `system_alert` is readable by every signed-in login.

## Rollback
Apply the rollback file through a reviewed PR as a NEW migration (version later than the ledger max). It restores the four
function bodies (proved equal to the pre-change bodies) and drops the four new functions. Invoices and alerts created while the
guard was live are not touched.

## Merge checklist
1. Re-check `max(version)` in `supabase_migrations.schema_migrations` and the open PR stamps; re-stamp if needed (CLAUDE.md 0A rule 3).
2. After merge, verify in live that the four new functions exist and the four generators contain `invoice_period_overlap` (rule 4).
3. Billing-object migration: expect a held / red policy check. CLAUDE.md is protected, so this note lives here, not there.
