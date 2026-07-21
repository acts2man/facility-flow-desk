-- Stripe settlement webhook — idempotency / event ledger
-- ─────────────────────────────────────────────────────────────────────────────
-- Records every Stripe event the shared `stripe-webhook` edge function claims,
-- so retries of the SAME event (event_id) and duplicate settlement events for
-- the same payment (payment_intent_id) never create a second accounting_payment.
--
-- Dedupe surfaces:
--   • event_id       PRIMARY KEY  — a Stripe event is claimed exactly once. A
--                                   retry of an ALREADY-PROCESSED event is a
--                                   no-op (status='processed').
--   • payment_intent_id (indexed) — payment_intent.succeeded AND charge.succeeded
--                                   can both fire for one payment; the webhook
--                                   also dedupes on the PI id (matched against
--                                   accounting_payment.transaction_id) so only
--                                   one payment row is ever written.
--
-- status lifecycle: received → processed | skipped | error
--   received  : row claimed, processing in flight
--   processed : payment recorded + invoice updated (terminal success)
--   skipped   : deliberately not actioned (invoice not found / closed / already
--               had a payment for this PI) — a settled business outcome, no retry
--   error     : unexpected failure mid-processing; the edge function returns 5xx
--               so Stripe retries, and a retry is allowed to reprocess because
--               the duplicate-suppression only fires on status='processed'.
--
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
