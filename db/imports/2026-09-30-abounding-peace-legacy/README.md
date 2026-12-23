# Abounding Peace (LLC-0001) — QuickBooks legacy import, v4

**Data, not schema.** These files are a record of a one-time data load. They are
**not migrations** and must **never be re-run** — every row is already in
production (Supabase project `ntkmjjfjlipdqxkykrtw`), and re-running would fail
on `uq_invoice_number_per_llc` or, worse, duplicate payments/PNI (which have no
unique key).

Applied **2026-10-01** in a single transaction via the Supabase MCP.

## Scope

QuickBooks legacy invoices, payments and PNI purchases for 8 residents in
LLC-0001 Abounding Peace: R.G., E.B., F.F., D.O.,
M.C., J.W., J.L., T.P..

| File | Table | Rows |
|---|---|---|
| `G_inv.sql` | `accounting_invoice` | 157 |
| `G_pay.sql` | `accounting_payment` | 197 (180 linked by invoice number, 17 unlinked) |
| `G_pni.sql` | `pni_transaction` | 6 |

`G_pay.sql` resolves `invoice_id` by number, so it must run after `G_inv.sql`.
Every row carries a `notes` value beginning `QB legacy 2026-09-30`.

## What the load did (verified after commit)

- Imported invoices: **$430,332.31** invoiced, **$0.00** open — all `paid`
  (status taken from QuickBooks' per-invoice status). This import is history,
  not new debt.
- Each resident's **full** balance was unchanged:

  | Resident | Full balance |
  |---|---|
  | R.G. | 8,130.00 |
  | E.B. | 39,710.00 |
  | F.F. | 6,369.80 |
  | D.O. | 17,600.00 |
  | M.C. | 16,271.04 |
  | J.W. | 0.00 |
  | J.L. | 0.00 |
  | T.P. | 1,420.07 |

- **Zero** `cascade_payment_to_oldest` spillover rows (payments are capped at
  the invoice total and only link to invoices on the same payer account).
- No existing invoice, payment, PNI, payment-allocation, bank-transaction,
  payment-plan or worklist row changed.
- The `payment_clears_collections_queue` trigger refreshed 5 existing
  `collection_case` rows (`balance_due` recomputed from open invoices,
  `last_activity_at` bumped). None closed. Accepted deliberately — the cases
  were stale and the trigger (and the audit log) stayed enabled.
- Post-commit fingerprints (md5 over every inserted column, including `md5(notes)`)
  matched the files: inv `73e149cb…`, pay `93e6387e…`, pni `79df79bb…`.

## Excluded / known gaps

- `12307-RG` (R.G., Jul 2024) was committed separately before this load
  and is not in `G_inv.sql`.
- `193483348-FF`, `193483389-FF`, `364-TP` already existed in the CRM and are
  excluded.
- E.B.'s 7 QuickBooks-overdue invoices (154974, 155068 Kaiser; 220, 277,
  331 ILS, …) were already in the CRM; none were imported.
- The 17 unlinked payments ($78,292.84) are notes-tagged "clears pre-existing
  CRM invoice" but carry no `invoice_id`, so they reduce no balance.
- D.O. (closed): her imported invoices (Aug 2025 – Feb 2026) are LLC-0001 /
  #20 Abounding Peace II. Both stays are recorded in `resident_stay` — stay 1
  Abounding Peace (LLC-0001) 2025-08-15 → 2026-03-23, stay 2 #17 Golden
  Heritage II (LLC-0003) from 2026-03-23 (current) — so the LLC-0001 tagging
  matches her placement history.
