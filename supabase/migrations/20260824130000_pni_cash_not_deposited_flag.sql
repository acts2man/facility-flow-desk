-- "Cash — Not Deposited" flag on pni_transaction (PNI deposits).
--
-- WHY: exactly the same situation the accounting_payment flag already covers
-- (see 20260720130000_cash_not_deposited_flag.sql), one table over. A resident's
-- PNI check is sometimes cashed and the cash kept: the deposit is REAL and must
-- post to that resident's PNI ledger/statement, but no bank deposit will ever
-- appear for it. Such a row must therefore be EXCLUDED from bank reconciliation
-- / deposit matching (so it never shows as an expected/unmatched deposit and
-- never blocks month-close) while still counting on the PNI balance, and it must
-- be tracked for owner-draw vs 1099 disposition.
--
-- The three columns are IDENTICAL in name, type, nullability, default and check
-- to the accounting_payment ones, so both tables feed the same owner-draw / 1099
-- reporting with no per-table special-casing:
--   cash_not_deposited : master flag (default false => existing rows untouched)
--   cash_taken_by      : who physically took/cashed the cash (custody only)
--   cash_disposition   : 'owner_draw' or '1099' (accounting disposition)
--
-- Idempotent: IF NOT EXISTS / DROP-then-ADD so it is safe to run against a fresh
-- build or a DB where it has already been partially applied. Does NOT backfill
-- any rows — existing PNI data stays exactly as-is.

ALTER TABLE public.pni_transaction
  ADD COLUMN IF NOT EXISTS cash_not_deposited boolean NOT NULL DEFAULT false;

ALTER TABLE public.pni_transaction
  ADD COLUMN IF NOT EXISTS cash_taken_by text;

ALTER TABLE public.pni_transaction
  ADD COLUMN IF NOT EXISTS cash_disposition text;

-- Constrain cash_disposition to the two allowed values (NULL allowed for the
-- overwhelming majority of rows that are ordinary deposited PNI transactions).
ALTER TABLE public.pni_transaction
  DROP CONSTRAINT IF EXISTS pni_transaction_cash_disposition_check;

ALTER TABLE public.pni_transaction
  ADD CONSTRAINT pni_transaction_cash_disposition_check
  CHECK (cash_disposition IS NULL OR cash_disposition = ANY (ARRAY['owner_draw'::text, '1099'::text]));

-- Partial index mirroring accounting_payment_cash_not_deposited_llc_idx: the
-- "Cash Not Deposited per Home" report and the owner-draw / 1099 rollups filter
-- on cash_not_deposited = true and group by llc_id. A partial index keeps it tiny
-- (only the flagged rows) and off the hot path for ordinary PNI transactions.
CREATE INDEX IF NOT EXISTS pni_transaction_cash_not_deposited_llc_idx
  ON public.pni_transaction (llc_id)
  WHERE cash_not_deposited = true;

-- PostgREST caches the schema; without this the new columns 404 until the API
-- restarts on its own.
NOTIFY pgrst, 'reload schema';
