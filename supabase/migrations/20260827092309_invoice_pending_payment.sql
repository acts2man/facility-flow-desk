-- Recovered from supabase_migrations.schema_migrations. Already applied in production. Do not edit.
-- Pending bank (ACH) payments — a DISPLAY record, not an accounting record.
-- Source: supabase/migrations/20260827160000_invoice_pending_payment.sql

create table if not exists public.invoice_pending_payment (
  id                 uuid primary key default gen_random_uuid(),
  invoice_id         uuid not null references public.accounting_invoice(id),
  payment_intent_id  text not null unique,
  llc_id             text not null,
  care_amount_cents  integer not null,
  fee_cents          integer not null default 0,
  method_kind        text not null,
  created_at         timestamptz not null default now()
);

create index if not exists idx_invoice_pending_payment_invoice_id
  on public.invoice_pending_payment (invoice_id);

comment on table public.invoice_pending_payment is
  'DISPLAY-ONLY record of a Stripe PaymentIntent still in ''processing'' (ACH, 3-5 business days). Never reduces accounting_invoice.balance and never becomes an accounting_payment — stripe-webhook writes the real payment row on payment_intent.succeeded, and this row stops counting as pending the moment that row exists (see v_invoice_pending_payment). Holds no payer identity, no Stripe keys and no payment-method details.';

comment on column public.invoice_pending_payment.care_amount_cents is
  'The care portion in cents — what the balance will drop by IF this settles. The surcharge is fee_cents and is never part of the resident''s balance.';

alter table public.invoice_pending_payment enable row level security;

revoke all on public.invoice_pending_payment from anon, authenticated;
grant select on public.invoice_pending_payment to authenticated;

drop policy if exists invoice_pending_payment_authenticated_read on public.invoice_pending_payment;
create policy invoice_pending_payment_authenticated_read on public.invoice_pending_payment
  for select to authenticated using (true);

create or replace function public.pending_payment_stale_days()
returns integer
language sql
immutable
as $$ select 14 $$;

comment on function public.pending_payment_stale_days() is
  'The one place the pending-payment staleness window is written. Consumed by v_invoice_pending_payment; both the pay page and the CRM invoice view inherit it through that view rather than carrying their own copy.';

create or replace view public.v_invoice_pending_payment
with (security_invoker = true) as
select
  ipp.id,
  ipp.invoice_id,
  ipp.payment_intent_id,
  ipp.llc_id,
  ipp.care_amount_cents,
  ipp.fee_cents,
  ipp.method_kind,
  ipp.created_at
from public.invoice_pending_payment ipp
where ipp.created_at > now() - make_interval(days => public.pending_payment_stale_days())
  and not exists (
    select 1
    from public.accounting_payment ap
    where ap.transaction_id = ipp.payment_intent_id
      and coalesce(ap.is_soft_deleted, false) = false
  );

comment on view public.v_invoice_pending_payment is
  'The single definition of "currently pending for this invoice": an invoice_pending_payment row with NO settled accounting_payment carrying the same PaymentIntent id, and younger than pending_payment_stale_days(). Read by pay-portal (quote) and by the CRM invoice view. Do not restate this predicate anywhere else.';

revoke all on public.v_invoice_pending_payment from anon, authenticated;
grant select on public.v_invoice_pending_payment to authenticated;

insert into public.invoice_pending_payment
  (invoice_id, payment_intent_id, llc_id, care_amount_cents, fee_cents, method_kind)
select inv.id, 'pi_3U95CRIlJsdWgKUp0oUR1Jm2', 'LLC-0001', 100, 1, 'us_bank_account'
from public.accounting_invoice inv
where inv.number = 'LLC0001-INV-2026-0111'
on conflict (payment_intent_id) do nothing;

notify pgrst, 'reload schema';
