# Collections <-> Payment integration: plan and review notes (PROPOSAL, not approved)

Status: NOTHING here is applied or approved. The SQL is stored as `.sql.txt` in this folder on purpose,
so merging this branch can never put it in `supabase/migrations/` and apply it.
Original proposal commit: `210802d4` on `claude/pensive-galileo-fbwzxw` (file `20261103204613_collections_payment_integration.sql`, byte-identical copy here).

## Review notes found on 2026-11-15 (read-only)
1. Version is stale. Live ledger max is `20261113210000`; the file is `20261103204613`. CLAUDE.md 0A rule 3: db push refuses it.
   Rename to a fresh UTC stamp (re-check the ledger right before merge). Contents unchanged.
2. Overlaps open draft PR #994 (`claude/collections-carry-forward-resend-gvutoh`, migration `20261102142947`).
   Both do CREATE OR REPLACE of `log_collection_effort`, `apply_collection_effort_followup`, `payment_clears_collections_queue`.
   Whichever lands second silently replaces the first one's body. The integration must be rebased onto #994's versions (or the reverse).
3. It does not touch `ensure_collection_case` (the Oct 6 fix is separate, see below).
4. Resync never clears `closed_at`, so the stuck cases that still owe money stay "stuck" by the status<>'closed' AND closed_at IS NOT NULL definition. They need a separate approved data fix.
5. Per-row trigger on `accounting_invoice` (insert, and update of balance/status/...) runs the resync for every invoice touched; bulk billing runs will call it per row. Needs the app.suppress_collections_sync hatch in bulk jobs and a timing check in the dry run.
6. `revoke ... from public, anon` leaves `authenticated` able to execute the two SECURITY DEFINER functions. Decide if that is intended.

## Plan item added: "Payment received" in the collections queue -> Post Payment (NOT in the original proposal)
Today (`src/components/collections/LogContactDialog.jsx`, disposition `partial_payment` / outcome `payment_received`) only writes a contact effort. It posts no payment.
Required behavior:
- Clicking "Payment received" on a queue row opens `PostPaymentSplitDialog` (`src/components/billing/PostPaymentSplitDialog.jsx`)
  with `residentId`, `resident`, the case payer's open `invoices` (and `prefillInvoices` = the overdue ones), and `payerAliases` pre-filled.
- On a successful post only, log the `payment_received` effort (RPC `log_collection_effort`, `p_invoice_id` = the invoice paid, `p_amount_collected` = the posted amount)
  with `performed_by = displayActor(await resolveCurrentActor())`, i.e. the logged-in user (`src/lib/billingAudit.js`). Cancelled or failed post = no effort.
- Closing stays balance-driven (collections_resync_case); the effort alone never closes a case.
- Billing-side posts keep using `collections_payment_performer()` (last real contact in `collections_attribution_days`); NULL means unattributed, never "system".
- Tests: dialog opens pre-filled; effort credited to the signed-in user; cancel logs nothing; partial leaves the case open; full overdue payment closes it.

## Ship order (recommendation)
1. Oct 6 `ensure_collection_case` fix, alone, new version stamp (live function still has the two-column ON CONFLICT; Log Activity in ResidentCollectionsTab calls it).
2. Decide/merge #994, then rebase the integration on it, re-version, run the rolled-back dry run, get approval.
3. Queue "Payment received" UI (frontend only; can ship after or with 2).
4. One-off, separately approved cleanup of the stuck cases.
