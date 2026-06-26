-- Stripe "Pay Online" payment-link columns on accounting_invoice.
--
-- The CRM stays the source of truth for the invoice document; Stripe is only the
-- pay rail. When an invoice is delivered we create a one-off Stripe Payment Link
-- (for the invoice's exact balance, on that invoice's LLC connected account) and
-- stash its URL + id here so the delivery email can render a "Pay Online" button.
--
-- ADDITIVE ONLY. Every column is nullable / defaulted and added with IF NOT
-- EXISTS, so re-running this migration is a no-op and existing rows are
-- untouched. This migration changes NO invoice amount, schedule, or status —
-- it only adds new pay-rail metadata fields.
--
-- Field notes:
--   stripe_payment_url     hosted Stripe pay page URL (link.url). NULL until a
--                          link is created; stays NULL for any LLC with no
--                          connected account (graceful no-op).
--   stripe_payment_link_id Stripe Payment Link id (link.id), for later lookup.
--   stripe_payment_status  'none' (no link yet) | 'unpaid' (link created).
--                          NOT a settlement signal — final paid status is owned
--                          by the separate payment-received webhook lane. ACH
--                          payments report "processing", not settled, so this
--                          column must never be treated as "paid" here.
--   stripe_link_amount     the invoice balance (amount due) captured at link
--                          creation time, in dollars. Used for the idempotency
--                          check: a link is reused only while this still equals
--                          the current balance.

alter table public.accounting_invoice
  add column if not exists stripe_payment_url text,
  add column if not exists stripe_payment_link_id text,
  add column if not exists stripe_payment_status text default 'none',
  add column if not exists stripe_link_amount numeric;
