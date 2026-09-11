-- Recovered from supabase_migrations.schema_migrations. Already applied in production. Do not edit.
-- Stripe fee booking (PR2): fee rows on accounting_payment
--
-- ⚠️ NOT YET APPLIED TO PRODUCTION. This is a FORWARD migration. It must be
-- applied to the live Supabase project before (or with) the matching
-- stripe-webhook deploy, because the webhook writes the columns it adds.
--
-- WHY ─────────────────────────────────────────────────────────────────────────
-- PR1's custom checkout (/pay/<token>, LLC-0013 pilot) charges care + fee as ONE
-- Stripe PaymentIntent and carries the split in metadata (care_amount_cents,
-- fee_cents, fee_kind). stripe-webhook posts ONLY the care portion against the
-- invoice and drops the fee on the floor — it is collected money that never
-- lands in the CRM ledger at all.
--
-- PR2 books it. Per Troy's locked decision the fee is COST RECOVERY, not new
-- income: it is a CONTRA to expense category 550 "Bank & Merchant Fees", the
-- same account the Stripe processing cost gets coded to when the payout lands.
-- Applies to BOTH card_surcharge and ach_processing.
--
-- ── payment_kind: THE BALANCE-EXCLUSION KEY ──────────────────────────────────
-- A fee row lives in accounting_payment (it IS money that settled, against a
-- known invoice / resident / LLC) but it is NOT a payment ON that invoice. The
-- resident does not owe it, and it must never reduce their balance, never
-- appear in AR, and never count as money applied.
--
-- payment_kind is what separates the two populations:
--   'care'            money applied to the invoice. Every pre-PR2 row.
--   'card_surcharge'  credit-card surcharge collected on top (contra 550).
--   'ach_processing'  bank-debit processing fee collected on top (contra 550).
--
-- Every consumer that sums payment rows toward an invoice balance, AR figure, or
-- statement MUST filter payment_kind = 'care'. See src/lib/paymentKind.js and
-- supabase/functions/_shared/paymentKind.ts — the shared predicate both sides
-- use so the frontend and the edge functions cannot drift apart.
--
-- NOT NULL DEFAULT 'care' is deliberate: it backfills all 1,777 existing live
-- rows in place (Postgres 11+ rewrites nothing) AND makes the safe value the one
-- you get by omission. Any writer that does not know about fees keeps producing
-- care rows, which is exactly the pre-PR2 behaviour.
--
-- ── parent_payment_intent_id ─────────────────────────────────────────────────
-- The care row and the fee row come from ONE PaymentIntent, but they cannot
-- share a transaction_id: ux_accounting_payment_transaction_id_active
-- (20260807000300) is a UNIQUE index on transaction_id, so a second row with the
-- same pi_xxx is rejected outright. The fee row therefore carries a SUFFIXED
-- transaction_id — `<pi_xxx>:surcharge` — which both dodges the collision and
-- keeps the row deduped in its own right (a webhook retry re-derives the exact
-- same suffixed id and loses to the same unique index, which the handler catches
-- as "already booked").
--
-- parent_payment_intent_id stores the UN-suffixed pi_xxx on BOTH rows' behalf
-- (the fee row sets it; the care row's transaction_id already IS it), so the
-- pair is joinable without string-slicing a suffix off:
--
--   SELECT * FROM accounting_payment
--    WHERE transaction_id = :pi OR parent_payment_intent_id = :pi;
--
-- ── expense_category_id ──────────────────────────────────────────────────────
-- NEW COLUMN, and worth stating plainly why it had to be added: accounting_payment
-- had NO category/GL column of any kind. Verified against the live schema — the
-- only expense_category_id in the database hangs off transaction_allocation
-- (keyed to bank_transaction_id NOT NULL), i.e. GL coding today happens on the
-- BANK TRANSACTION lane, not on payment rows. There was no existing column to
-- reuse, so the fee row had nowhere to record 550.
--
-- This column codes a payment row to its GL account. It is NULL for every care
-- row (a care payment is not an expense-coded object — it settles an invoice)
-- and is set to the id of expense_category code '550' on fee rows.
--
-- It is intentionally NOT the contra ARITHMETIC — nothing in this migration nets
-- the fee against 550. It records the account the fee belongs to. Actually
-- offsetting it against the Stripe processing cost happens when the payout lands
-- and is coded, which is PR3 (payout auto-reconciliation) and out of scope here.
--
-- Idempotent: every statement is IF NOT EXISTS / guarded, safe to re-run.

-- ── 1. payment_kind ──────────────────────────────────────────────────────────
ALTER TABLE public.accounting_payment
  ADD COLUMN IF NOT EXISTS payment_kind text NOT NULL DEFAULT 'care';

-- Belt to the DEFAULT's suspenders: an explicit backfill so the intent survives
-- even if the column was added by hand ahead of this file without a default.
UPDATE public.accounting_payment
   SET payment_kind = 'care'
 WHERE payment_kind IS NULL;

DO $$
BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM pg_constraint
     WHERE conrelid = 'public.accounting_payment'::regclass
       AND conname  = 'accounting_payment_payment_kind_check'
  ) THEN
    ALTER TABLE public.accounting_payment
      ADD CONSTRAINT accounting_payment_payment_kind_check
      CHECK (payment_kind IN ('care', 'card_surcharge', 'ach_processing'));
  END IF;
END $$;

COMMENT ON COLUMN public.accounting_payment.payment_kind IS
  'What this row IS. ''care'' = money applied to the invoice (the default, and '
  'every row written before PR2). ''card_surcharge'' / ''ach_processing'' = a fee '
  'collected on top of the care amount in the same Stripe PaymentIntent, coded '
  'to expense category 550 as cost recovery. FEE ROWS MUST BE EXCLUDED from '
  'every invoice-balance, amount_paid, AR and statement calculation — they are '
  'not money the resident owes. See src/lib/paymentKind.js.';

-- ── 2. parent_payment_intent_id ──────────────────────────────────────────────
ALTER TABLE public.accounting_payment
  ADD COLUMN IF NOT EXISTS parent_payment_intent_id text;

CREATE INDEX IF NOT EXISTS idx_accounting_payment_parent_pi
  ON public.accounting_payment (parent_payment_intent_id)
  WHERE parent_payment_intent_id IS NOT NULL;

COMMENT ON COLUMN public.accounting_payment.parent_payment_intent_id IS
  'The UN-suffixed Stripe payment_intent id (pi_xxx) that produced this row, so '
  'a care row and its fee row are linkable. The fee row cannot reuse pi_xxx in '
  'transaction_id (unique index ux_accounting_payment_transaction_id_active), so '
  'it stores `<pi_xxx>:surcharge` there and the bare pi_xxx here.';

-- ── 3. expense_category_id ───────────────────────────────────────────────────
ALTER TABLE public.accounting_payment
  ADD COLUMN IF NOT EXISTS expense_category_id uuid;

DO $$
BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM pg_constraint
     WHERE conrelid = 'public.accounting_payment'::regclass
       AND conname  = 'accounting_payment_expense_category_id_fkey'
  ) THEN
    ALTER TABLE public.accounting_payment
      ADD CONSTRAINT accounting_payment_expense_category_id_fkey
      FOREIGN KEY (expense_category_id) REFERENCES public.expense_category(id);
  END IF;
END $$;

CREATE INDEX IF NOT EXISTS idx_accounting_payment_expense_category
  ON public.accounting_payment (expense_category_id)
  WHERE expense_category_id IS NOT NULL;

COMMENT ON COLUMN public.accounting_payment.expense_category_id IS
  'GL account this payment row codes to. NULL for care rows (a care payment '
  'settles an invoice; it is not expense-coded). Set to expense_category code '
  '''550'' (Bank & Merchant Fees) on fee rows, where the collected surcharge / '
  'processing fee is cost recovery offsetting the Stripe cost coded to the same '
  'account when the payout lands.';

-- ── 4. Guard: a fee row is never an unclassified payment ─────────────────────
-- A row that says it is a fee must carry the GL account it recovers, and a care
-- row must not pretend to be expense-coded. This is cheap and it makes a
-- half-written fee row impossible rather than merely unlikely.
DO $$
BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM pg_constraint
     WHERE conrelid = 'public.accounting_payment'::regclass
       AND conname  = 'accounting_payment_fee_row_coded_check'
  ) THEN
    ALTER TABLE public.accounting_payment
      ADD CONSTRAINT accounting_payment_fee_row_coded_check
      CHECK (
        (payment_kind = 'care'  AND expense_category_id IS NULL)
        OR
        (payment_kind <> 'care' AND expense_category_id IS NOT NULL)
      );
  END IF;
END $$;
