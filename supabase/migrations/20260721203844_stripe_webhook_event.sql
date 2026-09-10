-- Recovered from supabase_migrations.schema_migrations. Already applied in production. Do not edit.
-- Stripe settlement webhook — idempotency / event ledger
-- Records every Stripe event the shared `stripe-webhook` edge function claims,
-- so retries of the SAME event (event_id) and duplicate settlement events for
-- the same payment (payment_intent_id) never create a second accounting_payment.
-- Written exclusively by the service-role client inside the edge function. RLS is
-- enabled with NO policies so it is inaccessible to anon/authenticated clients;
-- the service role bypasses RLS.

CREATE TABLE IF NOT EXISTS public.stripe_webhook_event (
  event_id          text PRIMARY KEY,
  payment_intent_id text,
  invoice_id        uuid,
  llc_id            text,
  type              text,
  status            text NOT NULL DEFAULT 'received',
  received_at       timestamptz NOT NULL DEFAULT now(),
  processed_at      timestamptz,
  error             text
);

CREATE INDEX IF NOT EXISTS idx_stripe_webhook_event_payment_intent
  ON public.stripe_webhook_event USING btree (payment_intent_id);

ALTER TABLE public.stripe_webhook_event ENABLE ROW LEVEL SECURITY;

COMMENT ON TABLE public.stripe_webhook_event IS
  'Idempotency ledger for the shared Stripe settlement webhook. One row per Stripe event.id; also dedupes settlement events by payment_intent_id. Service-role only (RLS on, no policies).';
