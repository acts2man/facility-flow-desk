-- ── 2 of 5 — payment_allocation attaches to a PNI deposit as well ───────────
--
-- ONE allocation table, two possible sources. A cash-not-deposited PNI deposit
-- must produce the SAME Mark/Javier split as a cash-not-deposited payment and
-- land in the SAME owner-draw / 1099 reporting. Giving PNI its own parallel
-- table would mean every consumer (v_payout_summary, the Cash Not Deposited
-- report, the allocation editor) has to union two schemas forever. Instead the
-- existing table gains a second, mutually exclusive parent.
--
--   payment_id         NOT NULL, pni_transaction_id NULL  -> a payment split
--   payment_id NULL,   pni_transaction_id NOT NULL        -> a PNI split
--
-- Nothing about the payment path changes: payment rows keep payment_id set,
-- keep their UNIQUE (payment_id, recipient_name), and every existing query that
-- joins through payment_id keeps returning exactly the rows it returned before
-- (a PNI row has payment_id NULL and therefore cannot satisfy such a join).
--
-- Idempotent throughout — safe to re-run.

-- The second parent. ON DELETE CASCADE mirrors payment_id: deleting the deposit
-- deletes its split, because the split has no meaning without it.
ALTER TABLE public.payment_allocation
  ADD COLUMN IF NOT EXISTS pni_transaction_id uuid NULL
  REFERENCES public.pni_transaction(id) ON DELETE CASCADE;

-- payment_id must become nullable for a PNI row to exist at all. Existing rows
-- are unaffected — they all carry a payment_id, and the CHECK below keeps it
-- that way for anything that is not a PNI split.
ALTER TABLE public.payment_allocation
  ALTER COLUMN payment_id DROP NOT NULL;

-- Exactly one parent, never zero and never both. num_nonnulls() states that
-- directly; an orphan allocation row (both NULL) would be money attributed to
-- nothing, and a double-parented row would be counted twice in v_payout_summary.
ALTER TABLE public.payment_allocation
  DROP CONSTRAINT IF EXISTS payment_allocation_one_parent_check;

ALTER TABLE public.payment_allocation
  ADD CONSTRAINT payment_allocation_one_parent_check
  CHECK (num_nonnulls(payment_id, pni_transaction_id) = 1);

-- The payment side already has UNIQUE (payment_id, recipient_name). That
-- constraint gives the PNI side NO protection at all, because SQL treats every
-- NULL payment_id as distinct — so the PNI half needs its own. Same shape, same
-- guarantee: one row per recipient per source row.
CREATE UNIQUE INDEX IF NOT EXISTS payment_allocation_pni_recipient_key
  ON public.payment_allocation (pni_transaction_id, recipient_name)
  WHERE pni_transaction_id IS NOT NULL;

-- Lookup index mirroring payment_allocation_payment_idx. Partial: only PNI rows
-- are ever looked up this way, and they are a small minority of the table.
CREATE INDEX IF NOT EXISTS payment_allocation_pni_transaction_idx
  ON public.payment_allocation (pni_transaction_id)
  WHERE pni_transaction_id IS NOT NULL;

COMMENT ON COLUMN public.payment_allocation.pni_transaction_id IS
  'Set instead of payment_id when this split belongs to a cash-not-deposited pni_transaction deposit. Exactly one of (payment_id, pni_transaction_id) is non-null — see payment_allocation_one_parent_check.';

COMMENT ON TABLE public.payment_allocation IS
  'Materialised recipient split for one cash-not-deposited source row: an accounting_payment (payment_id) OR a pni_transaction deposit (pni_transaction_id), never both. source=auto rows are owned by apply_cash_allocation() / apply_cash_allocation_pni() and rebuilt freely; source=manual rows are user-authored and freeze auto-recompute for that source row.';

NOTIFY pgrst, 'reload schema';
