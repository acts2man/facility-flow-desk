# Database Functions Snapshot

**Point-in-time snapshot — NOT auto-applied.**

Captured copy of the live Postgres functions in Supabase (project ref ntkmjjfjlipdqxkykrtw), public schema. These functions live only in the database; this snapshot gives them a version-controlled home.

This is a BACKUP/REFERENCE copy. Editing these files does nothing to the database. Applying one back would be a deliberate manual CREATE OR REPLACE in the Supabase SQL editor. This is a photo, not a live mirror — if a function changes in the DB later, re-run the dump to refresh.

Captured via:
SELECT p.proname, pg_get_function_identity_arguments(p.oid), pg_get_functiondef(p.oid)
FROM pg_proc p JOIN pg_namespace n ON n.oid = p.pronamespace
WHERE n.nspname = 'public' ORDER BY p.proname, args;

This snapshot includes the email-fallback fix (added al.invoice_email, res.responsible_party_email to the email coalesce) in generate_discharge_final_invoice, run_recuperative_autostop, and generate_transfer_final_invoice, matching generate_invoices_for_profile.

## get_period_payout_preview — refreshed 2026-09-05

This one had drifted badly: the snapshot still held the 14-column version while
production was on 20 columns, having been dropped and recreated twice on
2026-09-05 (LLC-aware attribution, then supplemental lines). It is now a
byte-exact copy of the live definition (md5 `d09ed89ce0ae4c96b9e57c9f5219b312`).

Note what that means for a reader: this file is the PRODUCTION function, and a
migration under `supabase/migrations/` may already describe a LATER shape that
has not been applied yet. Neither file is authoritative for "what is running
right now" — only `pg_get_functiondef` in the database is. Read that before
changing a function, not a migration and not this snapshot.
