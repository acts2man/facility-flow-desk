-- Recovered from supabase_migrations.schema_migrations. Already applied in production. Do not edit.
-- ============================================================================
-- Hosted checkout (PR1) — invoice_pay_link, the per-LLC pilot flag, and the
-- Stripe customer map.
--
-- WHAT THIS ENABLES
-- A family paying an invoice on OUR domain (https://sacseniorcarecrm.com/pay/
-- <token>) instead of a Stripe-hosted buy.stripe.com Payment Link. The token is
-- the ONLY identity on that page: there is no login, and the pay-portal edge
-- function derives the invoice, the LLC, the amount and the Stripe key from the
-- token alone. A client NEVER supplies an invoice_id.
--
-- NOTHING HERE CHANGES THE EXISTING PAY RAIL. The 114 live buy.stripe.com links
-- on accounting_invoice.stripe_payment_url keep working untouched; send-invoices
-- only diverges for an LLC whose hosted_checkout_enabled is true, and this
-- migration defaults that flag to false for every LLC including LLC-0013 (the
-- pilot is switched on by a deliberate UPDATE, not by this deploy).
-- ============================================================================

-- ── 1. invoice_pay_link ─────────────────────────────────────────────────────
-- Modeled on public.timesheet_link (the proven anonymous-token table): a random
-- 40-hex-char token, unique, minted by a service-role edge function and redeemed
-- by a service-role edge function.
--
-- LIFETIME — deliberately NOT a timestamp. A timesheet link expires because the
-- shift it belongs to ends; an invoice link expires because the DEBT ends. So
-- there is no valid_until column: the token dies exactly when the invoice stops
-- owing money (balance <= 0, or status in paid/void/write_off), which pay-portal
-- evaluates against the live invoice row on every single action. A revoked link
-- (status = 'revoked') is dead immediately regardless of balance.
create table if not exists public.invoice_pay_link (
  id                      uuid primary key default gen_random_uuid(),
  token                   text not null unique,
  invoice_id              uuid not null references public.accounting_invoice(id) on delete cascade,
  -- TEXT LLC code ('LLC-0013'), same shape resolveStripeKey / resolveStripe
  -- PublishableKey derive their secret names from. Copied off the invoice at
  -- mint time and re-derived from the invoice on every redeem, so a link can
  -- never outlive a re-attributed invoice.
  llc_id                  text not null,
  status                  text not null default 'issued'
                            check (status in ('issued', 'used', 'revoked')),
  -- The Stripe Customer this link's payer resolved to, on THIS LLC's standalone
  -- account. Stamped on first successful payment; carried forward so a future
  -- save-card / autopay feature has a stable payer identity to attach to.
  stripe_customer_id      text,
  -- The last PaymentIntent this link created. Read back by the receipt action,
  -- which will only render a receipt for a PI whose metadata.pay_token_id
  -- matches the token presenting it.
  last_payment_intent_id  text,
  -- Double-submit guard (compare-and-swap). Claimed before the Stripe confirm
  -- and cleared on failure; a claim older than the stale window is reclaimable
  -- so a crashed request never bricks the link. See pay-portal's "pay" action.
  pay_in_flight_at        timestamptz,
  created_at              timestamptz not null default now(),
  sent_at                 timestamptz,
  used_at                 timestamptz,
  revoked_at              timestamptz
);

-- One index per lookup path the portal and the sender actually use: by token
-- (already unique, hence covered) and by invoice (send-invoices reuses a live
-- link instead of minting a second one for the same invoice).
create index if not exists idx_invoice_pay_link_invoice_id
  on public.invoice_pay_link (invoice_id);
create index if not exists idx_invoice_pay_link_status
  on public.invoice_pay_link (status) where status = 'issued';

comment on table public.invoice_pay_link is
  'Anonymous pay-link tokens for the hosted checkout page (/pay/<token>). Service-role only: RLS is enabled with NO policies, so anon and authenticated are denied and only the service role (which bypasses RLS) can read or write. Token dies when the invoice balance reaches 0 or the invoice closes — enforced in pay-portal against the live invoice, not by a stored expiry.';

-- SERVICE-ROLE ONLY. RLS is enabled with zero policies: under Postgres RLS an
-- enabled table with no matching policy denies every row to every non-bypassing
-- role, and the service role bypasses RLS entirely — so pay-portal is
-- unaffected while anon/authenticated (i.e. PostgREST) can read nothing.
--
-- This is deliberately STRICTER than timesheet_link, which ships with RLS OFF.
-- These rows are bearer tokens for money: a table with RLS off is readable
-- through PostgREST by anyone holding the anon key (which ships in the browser
-- bundle), and a leaked token list here is a leaked set of payment pages. The
-- explicit REVOKEs below are belt-and-braces against Supabase's default grants
-- to anon/authenticated on new public tables.
alter table public.invoice_pay_link enable row level security;
revoke all on public.invoice_pay_link from anon, authenticated;

-- ── 2. Per-LLC pilot flag ───────────────────────────────────────────────────
-- The ONLY switch that diverges an LLC from buy.stripe.com Payment Links to the
-- hosted checkout page. Default false = every LLC keeps the existing rail.
-- Turning the pilot on for LLC-0013 is a separate, deliberate UPDATE (PR3
-- rollout), NOT part of this migration.
alter table public.llc
  add column if not exists hosted_checkout_enabled boolean not null default false;

comment on column public.llc.hosted_checkout_enabled is
  'Pilot flag. When true, send-invoices points the invoice email''s Pay button at /pay/<token> (custom hosted checkout with a self-computed fee) instead of a Stripe Payment Link, and pay-portal will redeem tokens for this LLC. False (the default) keeps the existing buy.stripe.com behaviour byte-for-byte.';

-- ── 3. Stripe customer map ──────────────────────────────────────────────────
-- Each LLC has its OWN standalone Stripe account (see _shared/resolveStripeKey
-- .ts), so a Stripe Customer id is only meaningful WITH the LLC it was created
-- on. This map is what makes a payer identity stable across invoices: the same
-- billing email paying two different invoices for the same LLC reuses one
-- Customer, which is the prerequisite for save-card / autopay later.
create table if not exists public.stripe_customer (
  id                  uuid primary key default gen_random_uuid(),
  llc_id              text not null,
  email               text not null,
  stripe_customer_id  text not null,
  created_at          timestamptz not null default now(),
  updated_at          timestamptz not null default now()
);

-- Email match is case-insensitive: "Family@x.com" and "family@x.com" are one
-- payer and must not create two Customers on the same account.
create unique index if not exists ux_stripe_customer_llc_email
  on public.stripe_customer (llc_id, lower(email));

comment on table public.stripe_customer is
  'Maps (LLC, billing email) to a Stripe Customer id on THAT LLC''s standalone Stripe account. Service-role only. A Customer id is account-scoped, so llc_id is part of the key — never look one up without it.';

alter table public.stripe_customer enable row level security;
revoke all on public.stripe_customer from anon, authenticated;
