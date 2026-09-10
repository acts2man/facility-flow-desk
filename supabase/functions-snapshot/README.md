# Database Functions Snapshot

**Point-in-time snapshot — NOT auto-applied.**

Captured copy of the live Postgres functions in Supabase (project ref ntkmjjfjlipdqxkykrtw), public schema. These functions live only in the database; this snapshot gives them a version-controlled home.

This is a BACKUP/REFERENCE copy. Editing these files does nothing to the database. Applying one back would be a deliberate manual CREATE OR REPLACE in the Supabase SQL editor. This is a photo, not a live mirror — if a function changes in the DB later, re-run the dump to refresh.

Captured via:
SELECT p.proname, pg_get_function_identity_arguments(p.oid), pg_get_functiondef(p.oid)
FROM pg_proc p JOIN pg_namespace n ON n.oid = p.pronamespace
WHERE n.nspname = 'public' ORDER BY p.proname, args;

This snapshot includes the email-fallback fix (added al.invoice_email, res.responsible_party_email to the email coalesce) in generate_discharge_final_invoice, run_recuperative_autostop, and generate_transfer_final_invoice, matching generate_invoices_for_profile.

## get_period_payout_preview — refreshed 2026-09-10

This one keeps drifting, and each drift has nearly cost somebody's work.

* The snapshot held the **14-column** version while production was on **20**,
  after two drop-and-recreates on 2026-09-05 (LLC-aware attribution, then
  supplemental lines). Refreshed to `d09ed89ce0ae4c96b9e57c9f5219b312`.
* Within two days production had moved again: 20260905140200 patched the loan
  CTE in place (the over-collection cap, the `balance_remaining > 0` guard and
  `first_period_start`), and that snapshot was stale the moment it was written.

* And again on 2026-09-10: `20260910130000` replaced the inline `open_src` CTE
  with a call to the shared `public.payout_unsettled_days(s, e)`, so the
  2026-09-07 capture (`95f5041e…`) lasted three days.

It is now a byte-exact copy of live as of 2026-09-10:
**md5 `274d425c13ee375548fac4377c10131b`, 8230 chars.**

⚠️ **This file goes stale the moment anybody patches the function, and it gives
no warning when it has.** It is a photo. A migration under
`supabase/migrations/` may describe an EARLIER shape (already superseded) or a
LATER one (not yet applied) — neither is authoritative for what is running.
Only `pg_get_functiondef` in the database is. Read that before changing a
function, and prefer patching the live text over re-emitting a copy: see
`20260904130000`, `20260905140200` and `20260907130000` for the pattern.
