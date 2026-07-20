-- "Cash — Not Deposited" payment flag on accounting_payment.
--
-- WHY: Owners (or a designated person) sometimes take a resident's check,
-- cash it, and keep the cash. The payment is REAL and must settle the
-- resident's invoice, but no bank deposit will ever appear for it. Such a
-- payment must therefore be EXCLUDED from bank reconciliation / deposit
-- matching (so it never shows as an expected/unmatched deposit and never
-- blocks month-close) while still counting as income on the home's P&L, and
-- it must be tracked for owner-draw vs 1099 disposition.
--
-- Three new nullable/defaulted columns make this backwards-compatible:
--   cash_not_deposited : master flag (default false => existing rows untouched)
--   cash_taken_by      : who physically took/cashed the cash
--   cash_disposition   : 'owner_draw' or '1099' (accounting disposition)
--
-- Idempotent: uses IF NOT EXISTS / DROP-then-ADD so it is safe to run against
-- a fresh build or a DB where it has already been partially applied. Does NOT
-- backfill any rows — existing payment data stays exactly as-is.

ALTER TABLE public.accounting_payment
  ADD COLUMN IF NOT EXISTS cash_not_deposited boolean NOT NULL DEFAULT false;

ALTER TABLE public.accounting_payment
  ADD COLUMN IF NOT EXISTS cash_taken_by text;

ALTER TABLE public.accounting_payment
  ADD COLUMN IF NOT EXISTS cash_disposition text;

-- Constrain cash_disposition to the two allowed values (NULL allowed for the
-- overwhelming majority of rows that are ordinary deposited payments).
ALTER TABLE public.accounting_payment
  DROP CONSTRAINT IF EXISTS accounting_payment_cash_disposition_check;

ALTER TABLE public.accounting_payment
  ADD CONSTRAINT accounting_payment_cash_disposition_check
  CHECK (cash_disposition IS NULL OR cash_disposition = ANY (ARRAY['owner_draw'::text, '1099'::text]));

-- Partial index: the "Cash Not Deposited per Home" report and the owner-draw /
-- 1099 rollups filter on cash_not_deposited = true and group by llc_id. A
-- partial index keeps it tiny (only the flagged rows) and off the hot path for
-- ordinary payments.
CREATE INDEX IF NOT EXISTS accounting_payment_cash_not_deposited_llc_idx
  ON public.accounting_payment (llc_id)
  WHERE cash_not_deposited = true;
