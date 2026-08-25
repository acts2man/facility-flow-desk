-- ── 1 of 5 — "Cash — Not Deposited" flag columns on pni_transaction ─────────
--
-- REPLACES 20260824130000_pni_cash_not_deposited_flag.sql, which was never
-- applied (verified 2026-08-24 against project ntkmjjfjlipdqxkykrtw:
-- information_schema.columns has no cash_* column on pni_transaction). That file
-- is deleted in this change so there is exactly one ordered set to apply.
--
-- WHY: exactly the situation the accounting_payment flag already covers
-- (20260720130000_cash_not_deposited_flag.sql), one table over. A resident's PNI
-- check is sometimes cashed and the cash kept: the deposit is REAL and must post
-- to that resident's PNI ledger/statement, but no bank deposit will ever appear
-- for it. Such a row must therefore be EXCLUDED from bank reconciliation /
-- deposit matching (so it never shows as an expected/unmatched deposit and never
-- blocks month-close) while still counting on the PNI balance, and it must feed
-- the SAME owner-draw / 1099 reporting every cash-not-deposited payment feeds.
--
-- The three columns are IDENTICAL in name, type, nullability, default and check
-- to the accounting_payment ones, so both tables feed the same reporting with no
-- per-table special-casing:
--   cash_not_deposited : master flag (default false => existing rows untouched)
--   cash_taken_by      : who physically took/cashed the cash (CUSTODY only)
--   cash_disposition   : 'owner_draw' | '1099' — the custodian's default bucket
--
-- CUSTODY vs ALLOCATION. cash_disposition is NOT the split. The split is the
-- payment_allocation rows written from cash_allocation_rule (Mark 50% owner_draw
-- class B, Javier 50% 1099 class B) — migrations 2 and 3 of this set. One person
-- routinely takes cash for a split that pays two people, which is why the two
-- concerns live in different places. cash_disposition is carried here only so
-- pni_transaction matches accounting_payment column for column (the "Cash Not
-- Deposited per Home" report reads it from both tables).
--
-- Idempotent: IF NOT EXISTS / DROP-then-ADD, safe on a fresh build or a DB where
-- it has already been partially applied. Does NOT backfill any row — existing
-- PNI data stays exactly as-is.

ALTER TABLE public.pni_transaction
  ADD COLUMN IF NOT EXISTS cash_not_deposited boolean NOT NULL DEFAULT false;

ALTER TABLE public.pni_transaction
  ADD COLUMN IF NOT EXISTS cash_taken_by text;

ALTER TABLE public.pni_transaction
  ADD COLUMN IF NOT EXISTS cash_disposition text;

-- Constrain cash_disposition to the two allowed values (NULL allowed for the
-- overwhelming majority of rows, which are ordinary deposited PNI transactions).
ALTER TABLE public.pni_transaction
  DROP CONSTRAINT IF EXISTS pni_transaction_cash_disposition_check;

ALTER TABLE public.pni_transaction
  ADD CONSTRAINT pni_transaction_cash_disposition_check
  CHECK (cash_disposition IS NULL OR cash_disposition = ANY (ARRAY['owner_draw'::text, '1099'::text]));

-- Partial index mirroring accounting_payment_cash_not_deposited_llc_idx: the
-- "Cash Not Deposited per Home" report and the owner-draw / 1099 rollups filter
-- on cash_not_deposited = true and group by llc_id. A partial index keeps it
-- tiny (only the flagged rows) and off the hot path for ordinary PNI rows.
CREATE INDEX IF NOT EXISTS pni_transaction_cash_not_deposited_llc_idx
  ON public.pni_transaction (llc_id)
  WHERE cash_not_deposited = true;

COMMENT ON COLUMN public.pni_transaction.cash_not_deposited IS
  'True when this PNI check was cashed and the cash kept. The row still posts to the resident PNI ledger but will never appear as a bank deposit, so it is excluded from deposit matching / bank reconciliation and is split across recipients by apply_cash_allocation_pni().';
COMMENT ON COLUMN public.pni_transaction.cash_taken_by IS
  'CUSTODY only — who physically took the cash. Says nothing about whose owner-draw / 1099 bucket the money lands in; that is payment_allocation.';
COMMENT ON COLUMN public.pni_transaction.cash_disposition IS
  'Custodian default bucket (owner_draw | 1099), mirroring accounting_payment.cash_disposition. Not the split — the split is payment_allocation.';

-- PostgREST caches the schema; without this the new columns 404 (and the
-- Deposit Matching PNI candidate query, which already filters
-- cash_not_deposited = false, keeps failing) until the API restarts on its own.
NOTIFY pgrst, 'reload schema';
