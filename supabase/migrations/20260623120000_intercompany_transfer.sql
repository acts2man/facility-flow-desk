-- Intercompany Transfer (ICT) feature.
--
-- An ICT records that one LLC paid an invoice that belongs to a different LLC
-- (a misrouted / cross-entity payment). It applies a payment to an EXISTING
-- invoice — it NEVER mints an invoice and never touches the billing engine.
--
-- RUN THIS IN THE SUPABASE EDITOR FIRST — before publishing the frontend.
-- The /intercompany-transfers page and the confirm/cancel actions will error
-- if this table / these columns don't exist yet.
--
-- Idempotent: safe to re-run.

-- 1. New table: intercompany_transfer ----------------------------------------
create table if not exists public.intercompany_transfer (
  id                   uuid primary key default gen_random_uuid(),
  from_llc_id          text,
  to_llc_id            text,
  resident_id          uuid,
  invoice_id           uuid,
  amount               numeric,
  expected_by          date,
  reference            text,
  reason               text,
  status               text default 'pending',  -- pending | confirmed | canceled
  payment_method       text default 'intercompany',
  confirmed_payment_id uuid,
  confirmed_at         timestamptz,
  confirmed_by         text,
  matched_by           text,
  canceled_at          timestamptz,
  cancel_reason        text,
  created_at           timestamptz default now(),
  created_by_email     text
);

-- Worklist reads filter by status and sort by created_at; index both.
create index if not exists intercompany_transfer_status_idx
  on public.intercompany_transfer (status);
create index if not exists intercompany_transfer_created_at_idx
  on public.intercompany_transfer (created_at desc);
create index if not exists intercompany_transfer_invoice_idx
  on public.intercompany_transfer (invoice_id);

-- 2. Two NULLABLE columns on accounting_invoice ------------------------------
-- Nullable so existing billing is undisturbed. When an ICT is created we set a
-- collections hold on the target invoice (suppresses it from collections until
-- expected_by); confirm/cancel clears these back to NULL.
alter table public.accounting_invoice
  add column if not exists collections_hold_until  date;
alter table public.accounting_invoice
  add column if not exists collections_hold_reason text;

-- 3. accounting_payment.method = 'intercompany' ------------------------------
-- The confirm action posts an AccountingPayment with method = 'intercompany'.
-- In this schema `method` is a free-text column (the method list is enumerated
-- only in the UI / adapter, not enforced by a DB CHECK or enum), so NO schema
-- change is required — 'intercompany' is accepted as-is.
--
-- If your environment DOES enforce a CHECK constraint on accounting_payment.method,
-- this block surfaces it so you can add 'intercompany' to the allow-list manually.
do $$
declare
  c record;
begin
  for c in
    select con.conname, pg_get_constraintdef(con.oid) as def
    from pg_constraint con
    join pg_class rel on rel.oid = con.conrelid
    join pg_namespace nsp on nsp.oid = rel.relnamespace
    where nsp.nspname = 'public'
      and rel.relname = 'accounting_payment'
      and con.contype = 'c'
      and pg_get_constraintdef(con.oid) ilike '%method%'
  loop
    raise notice 'accounting_payment has a CHECK constraint (%) referencing method: %. If it is an allow-list, add ''intercompany'' to it manually.', c.conname, c.def;
  end loop;
end $$;
