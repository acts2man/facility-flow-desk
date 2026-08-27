-- Pending bank (ACH) payments — a DISPLAY record, not an accounting record.
--
-- ── THE PROBLEM ─────────────────────────────────────────────────────────────
-- An ACH debit sits at Stripe status 'processing' for 3–5 business days. No
-- accounting_payment row exists until stripe-webhook sees payment_intent
-- .succeeded, and that is CORRECT: an ACH debit can still bounce, and posting
-- it early would understate the invoice.
--
-- But until it settles, NOTHING anywhere says the payment happened. A family
-- who paid $1.00 against a $1,024.20 invoice reloads /pay/<token>, still sees
-- $1,024.20, and reasonably pays again. Staff chasing the same invoice have no
-- way to know a payment is already in flight.
--
-- ── WHAT THIS IS NOT ────────────────────────────────────────────────────────
-- This table does NOT reduce accounting_invoice.balance and does NOT create an
-- accounting_payment row. The balance is the accounting truth and stays
-- untouched until money settles. Everything here exists to render one extra
-- LINE beside the balance on two screens, and nothing else consumes it.
--
-- ── RESOLUTION IS IMPLICIT — stripe-webhook is UNCHANGED ────────────────────
-- A pending row stops counting the moment a settled accounting_payment exists
-- carrying the same PaymentIntent id. stripe-webhook already writes the care
-- row with transaction_id = the bare PaymentIntent id (the fee row is
-- '<pi>:surcharge', which is why the match is on equality and not a prefix).
-- So the pending line disappears on its own when the payment books normally.
-- No webhook change, no reconciliation job, no second source of truth.
--
-- See v_invoice_pending_payment below for the one place that predicate lives.

begin;

-- ── 1. The table ────────────────────────────────────────────────────────────
-- One row per PaymentIntent that pay-portal created in 'processing' state.
-- Written by pay-portal on the service role and by nothing else.
create table if not exists public.invoice_pending_payment (
  id                 uuid primary key default gen_random_uuid(),
  invoice_id         uuid not null references public.accounting_invoice(id),
  -- UNIQUE: pay-portal's insert is best-effort and a retried request must not
  -- be able to double-count the same in-flight payment on screen.
  payment_intent_id  text not null unique,
  llc_id             text not null,
  -- The CARE portion only, in cents — the part that would reduce the balance
  -- once it settles. The surcharge never lands on the resident's balance, so it
  -- is recorded beside it rather than folded into it.
  care_amount_cents  integer not null,
  fee_cents          integer not null default 0,
  -- 'card' | 'us_bank_account', Stripe's own method type, stored verbatim.
  method_kind        text not null,
  created_at         timestamptz not null default now()
);

-- Both consumers ask the same question: "what is pending for THIS invoice".
create index if not exists idx_invoice_pending_payment_invoice_id
  on public.invoice_pending_payment (invoice_id);

comment on table public.invoice_pending_payment is
  'DISPLAY-ONLY record of a Stripe PaymentIntent still in ''processing'' (ACH, 3-5 business days). Never reduces accounting_invoice.balance and never becomes an accounting_payment — stripe-webhook writes the real payment row on payment_intent.succeeded, and this row stops counting as pending the moment that row exists (see v_invoice_pending_payment). Holds no payer identity, no Stripe keys and no payment-method details.';

comment on column public.invoice_pending_payment.care_amount_cents is
  'The care portion in cents — what the balance will drop by IF this settles. The surcharge is fee_cents and is never part of the resident''s balance.';

-- ── 2. RLS ──────────────────────────────────────────────────────────────────
-- Service-role write, authenticated read. That read posture matches
-- accounting_invoice / accounting_payment / invoice_line_item, which the CRM
-- invoice view already reads under a plain `authenticated` policy — and it is
-- deliberately looser than invoice_pay_link (service-role only, zero policies),
-- because that table holds BEARER TOKENS FOR MONEY and this one holds an
-- invoice id, an amount, and a Stripe id that cannot be used to pay anything.
-- No payer identity, no email, no last4, no key.
--
-- Writes are denied to anon/authenticated by RLS itself: an enabled table with
-- a SELECT-only policy has no matching policy for INSERT/UPDATE/DELETE, so
-- those are refused for every non-bypassing role. The REVOKEs below say the
-- same thing at the grant layer, against Supabase's default grants on new
-- public tables.
alter table public.invoice_pending_payment enable row level security;

revoke all on public.invoice_pending_payment from anon, authenticated;
grant select on public.invoice_pending_payment to authenticated;

drop policy if exists invoice_pending_payment_authenticated_read on public.invoice_pending_payment;
create policy invoice_pending_payment_authenticated_read on public.invoice_pending_payment
  for select to authenticated using (true);

-- ── 3. The staleness constant, in ONE named place ───────────────────────────
-- A BOUNCED ACH never produces an accounting_payment row. Without an upper age
-- bound, a failed debit would show as "pending" beside the balance forever and
-- understate the invoice on screen permanently — the exact failure this build
-- exists to prevent, wearing the opposite hat.
--
-- 14 days is the floor until proper decline handling lands (PR4): ACH settles
-- in 3–5 business days and an ACH return arrives within days of that, so a row
-- older than 14 days is either already settled (and excluded by the NOT EXISTS)
-- or is never settling.
--
-- This is an age comparison on a timestamptz, not a calendar-date derivation,
-- so the Pacific-time rule in CLAUDE.md §3.10 does not apply: now() - interval
-- is the same instant in every timezone.
create or replace function public.pending_payment_stale_days()
returns integer
language sql
immutable
as $$ select 14 $$;

comment on function public.pending_payment_stale_days() is
  'The one place the pending-payment staleness window is written. Consumed by v_invoice_pending_payment; both the pay page and the CRM invoice view inherit it through that view rather than carrying their own copy.';

-- ── 4. The shared predicate ─────────────────────────────────────────────────
-- "Currently pending for this invoice", expressed ONCE. Both consumers — the
-- pay-portal `quote` action and the CRM invoice view — read this view. Neither
-- re-states the not-yet-settled test or the staleness window, so they cannot
-- drift apart and start showing a family and the billing office two different
-- numbers for the same invoice.
--
-- security_invoker: the view runs with the CALLER's permissions, so the
-- authenticated policies on invoice_pending_payment and accounting_payment
-- decide what it can see. Without it the view would run as its owner and
-- silently hand back rows RLS was meant to gate.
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
  -- Settled. stripe-webhook wrote the care row under the bare PaymentIntent id;
  -- a soft-deleted (voided) payment does not count as settled, so the pending
  -- line correctly reappears if the posted payment is later voided.
  and not exists (
    select 1
    from public.accounting_payment ap
    where ap.transaction_id = ipp.payment_intent_id
      and coalesce(ap.is_soft_deleted, false) = false
  );

comment on view public.v_invoice_pending_payment is
  'The single definition of "currently pending for this invoice": an invoice_pending_payment row with NO settled accounting_payment carrying the same PaymentIntent id, and younger than pending_payment_stale_days(). Read by pay-portal (quote) and by the CRM invoice view. Do not restate this predicate anywhere else.';

-- Same read posture as the table it wraps, stated explicitly: Supabase's default
-- privileges grant ALL on a new view to anon as well, and a view whose grants
-- are wider than its table's is an invitation to a future mistake. (anon would
-- get nothing today — security_invoker means it hits the table's REVOKE — but
-- the grants should say so on their face.) service_role is untouched and keeps
-- the default grants, which is how pay-portal writes the row.
revoke all on public.v_invoice_pending_payment from anon, authenticated;
grant select on public.v_invoice_pending_payment to authenticated;

-- ── 5. Backfill: the one live pending payment ───────────────────────────────
-- pi_3U95CRIlJsdWgKUp0oUR1Jm2 — $1.01 ($1.00 care + $0.01 ACH fee) against
-- LLC0001-INV-2026-0111, submitted before this table existed and still
-- processing at Stripe. Inserted so the new display line can be verified
-- against real data rather than a fixture.
--
-- The invoice id is LOOKED UP by number, never hardcoded: a uuid pasted into a
-- migration is a uuid nobody can check. If the number does not resolve, the
-- select yields no rows and the insert is a no-op rather than an error.
--
-- ON CONFLICT DO NOTHING makes re-running the migration harmless, and — more
-- to the point — makes it harmless to run AFTER the payment has settled: the
-- row would be excluded by the view's NOT EXISTS anyway.
insert into public.invoice_pending_payment
  (invoice_id, payment_intent_id, llc_id, care_amount_cents, fee_cents, method_kind)
select inv.id, 'pi_3U95CRIlJsdWgKUp0oUR1Jm2', 'LLC-0001', 100, 1, 'us_bank_account'
from public.accounting_invoice inv
where inv.number = 'LLC0001-INV-2026-0111'
on conflict (payment_intent_id) do nothing;

commit;

-- PostgREST caches the schema; without this the new table and view 404 until
-- the API restarts on its own.
notify pgrst, 'reload schema';
