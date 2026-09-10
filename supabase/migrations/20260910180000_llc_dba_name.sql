-- ============================================================================
-- llc.dba_name — the DBA / operating name an LLC is actually known by
-- ============================================================================
-- WHY. The llc table stored only the registered legal name. LLC-0002 reads
-- "1 North American Investment Company LLC" everywhere, but the business — and
-- its own bank statement ("JAVIER CASTRO JR DBA ABUNDANT PEACE") — knows it as
-- Abundant Peace. Nobody in the office thinks of an entity by its legal name,
-- so entity pickers, reconciliation headers and reports all showed a name staff
-- did not recognise. dba_name carries the operating name; the shared label
-- helper (src/lib/llcLabel.js) renders it in place of the legal name on screen
-- while invoices, statements and exports keep the legal name.
--
-- RECONCILE, NOT A CHANGE OF DATA. This column ALREADY EXISTS in the live
-- database (added directly, ahead of this migration), and application code
-- already SELECTs it — src/lib/paymentsData.js runs
-- `select('llc_id, name, dba_name')` against this table and THROWS on error, so
-- a fresh environment rebuilt from migrations without this column would break
-- the Payments screens. This migration exists to bring the migration history in
-- line with live. On live it is a no-op (IF NOT EXISTS); on a fresh build it
-- creates the column the code already depends on.
--
-- NULLABLE, NO DEFAULT, NO BACKFILL. Most LLCs have no DBA; a NULL dba_name
-- means "no DBA" and every display form falls back cleanly to the legal name.
-- The operating names are supplied by a person through the LLC admin screen —
-- this migration intentionally seeds nothing, so the two operating names that
-- already exist on live (LLC-0002, LLC-0004) are preserved by the IF NOT EXISTS
-- guard rather than overwritten here.
-- ============================================================================

alter table public.llc
  add column if not exists dba_name text;

comment on column public.llc.dba_name is
  'DBA / operating name the business is actually known by (e.g. "Abundant Peace" for the LLC whose legal name is "1 North American Investment Company LLC"). NULLABLE — most LLCs have none, and NULL means "no DBA": the app''s shared label helper (src/lib/llcLabel.js) then falls back to the legal name. Shown in place of the legal name on operational screens (entity pickers, reconciliation, reports); invoices, statements and 1099/tax-facing exports still use the legal name (llc.name).';
