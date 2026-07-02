-- Mixed rent + PNI check linkage: check_group_id on accounting_payment and
-- pni_transaction, plus payment_method on pni_transaction.
--
-- BUSINESS CONTEXT. Payers (e.g. CEPS) sometimes mail ONE physical check that
-- covers invoice payment(s) AND a Personal & Incidental (PNI) deposit — e.g. two
-- $500 invoices + $50 PNI paid with one $1,050 check. Today the invoice portion
-- lands in accounting_payment and the PNI portion is entered separately in the
-- PNI tab (pni_transaction), with NO link between them, so bank reconciliation
-- can never exact-sum match the $1,050 deposit. check_group_id is a shared,
-- client-minted uuid stamped on every row (payment rows + the pni_transaction
-- row) that came from one physical check, so the full deposit is traceable.
--
-- The same check_group_id is also stamped on the payment rows of any single
-- check that was split across multiple invoices (the "paid multiple invoices"
-- flow), whether or not a PNI portion is present.
--
-- ADDITIVE ONLY. Every column is nullable, added with IF NOT EXISTS, and has no
-- default — existing rows and every existing flow are untouched (a normal single
-- payment simply leaves check_group_id NULL). Re-running this migration is a
-- no-op. NO backfill: historical mixed checks stay unlinked (they predate the
-- feature and are reconciled the old way). This migration changes NO amount,
-- status, or schedule — it only adds linkage/metadata columns and their indexes.
--
-- Field notes:
--   accounting_payment.check_group_id   uuid shared across every payment row
--                                       minted from one physical check. NULL for
--                                       ordinary single-invoice, single-row
--                                       payments (no group needed).
--   pni_transaction.check_group_id      the SAME uuid as the sibling payment
--                                       rows when a PNI deposit was carved out of
--                                       a mixed check. NULL for a stand-alone PNI
--                                       deposit entered directly in the PNI tab.
--   pni_transaction.payment_method      how the PNI portion was tendered
--                                       (check / ach / wire / ...), mirroring
--                                       accounting_payment.method. NULL for
--                                       legacy / directly-entered PNI rows.

alter table public.accounting_payment
  add column if not exists check_group_id uuid;

alter table public.pni_transaction
  add column if not exists check_group_id uuid,
  add column if not exists payment_method text;

-- Lookups by group (assemble every row of one check) stay index-backed.
create index if not exists accounting_payment_check_group_id_idx
  on public.accounting_payment (check_group_id);

create index if not exists pni_transaction_check_group_id_idx
  on public.pni_transaction (check_group_id);
