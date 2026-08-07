-- Stripe settlement dedup: PARTIAL UNIQUE index on accounting_payment.transaction_id
--
-- ⚠️ NOT YET APPLIED TO PRODUCTION. Unlike several neighbouring files, this is a
-- FORWARD migration, not a record-of-live-state artifact. It must be applied to
-- the live Supabase project before (or with) the matching stripe-webhook deploy.
--
-- WHY ─────────────────────────────────────────────────────────────────────────
-- One card payment makes Stripe fire BOTH `payment_intent.succeeded` AND
-- `charge.succeeded`, roughly 50 ms apart, as two events with two different
-- event ids. The webhook's event-id claim table (stripe_webhook_event, PK on
-- event_id) therefore does NOT dedupe them — they are genuinely distinct events.
-- The only thing standing between them and two payment rows was a read-then-
-- write check in the edge function:
--
--     SELECT id FROM accounting_payment WHERE transaction_id = <PI>   -- read
--     ... then INSERT                                                 -- write
--
-- with no constraint underneath it. Two concurrent invocations both read "no
-- payment", and both insert. This is not hypothetical: the $1.00 LLC-0013 card
-- test on 2026-07-22 double-posted exactly this way — billing_audit_log holds
-- two `payment_posted` rows for PI pi_3Tw4XxBlX6g81zOf1RyeOb4r, 3 ms apart
-- (entity_ids 92840aca-… and 3cd05e8a-…), each claiming "New balance: $0.00".
--
-- The companion change in supabase/functions/stripe-webhook/index.ts stops
-- acting on charge.succeeded at all, which removes the race at the source. This
-- index is the belt to that pair of suspenders: it makes a double-post
-- IMPOSSIBLE at the storage layer no matter which events any of the nine
-- standalone per-LLC Stripe accounts is subscribed to, now or in the future.
--
-- WHY PARTIAL ─────────────────────────────────────────────────────────────────
--   transaction_id IS NOT NULL
--     A plain unique index would be harmless for NULLs (Postgres treats NULLs as
--     distinct), but the predicate keeps the index small and states the intent:
--     this guards Stripe payments only. Verified against live data — all 1,565
--     accounting_payment rows currently have transaction_id NULL, and no writer
--     in src/ or in any RPC populates it. It is the stripe-webhook's column
--     alone. (edit_payment_amount deliberately does not copy it onto the
--     replacement row, so an amount edit cannot collide with this index.)
--
--   COALESCE(is_soft_deleted, false) = false
--     A soft-deleted / reversed payment must not block a later legitimate row
--     carrying the same PI — e.g. a payment voided and re-posted by hand. Only
--     LIVE rows compete for uniqueness.
--
-- PRE-FLIGHT (run before applying; CREATE UNIQUE INDEX errors if this returns
-- any row, and the fix is to resolve the duplicates first, never to drop the
-- predicate):
--
--   SELECT transaction_id, COUNT(*)
--     FROM public.accounting_payment
--    WHERE transaction_id IS NOT NULL
--      AND COALESCE(is_soft_deleted, false) = false
--    GROUP BY transaction_id
--   HAVING COUNT(*) > 1;
--
-- Confirmed EMPTY against production on 2026-08-07 (the two $1 test rows and
-- their invoice were deleted after the test), so this creates cleanly.
--
-- Idempotent: IF NOT EXISTS, so it is safe to re-run.

CREATE UNIQUE INDEX IF NOT EXISTS ux_accounting_payment_transaction_id_active
  ON public.accounting_payment (transaction_id)
  WHERE transaction_id IS NOT NULL
    AND COALESCE(is_soft_deleted, false) = false;

COMMENT ON INDEX public.ux_accounting_payment_transaction_id_active IS
  'One live payment per Stripe payment_intent id. Partial: ignores NULL '
  'transaction_ids (all manually-keyed cash/check/wire payments) and '
  'soft-deleted rows. Enforces at the DB layer what stripe-webhook''s '
  'read-then-write duplicate check cannot guarantee under concurrent event '
  'delivery.';
