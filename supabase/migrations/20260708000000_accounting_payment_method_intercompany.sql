-- Widen accounting_payment.method CHECK to allow 'intercompany'.
--
-- ALREADY APPLIED TO PRODUCTION on 2026-07-08 via direct SQL against the live
-- Supabase project (ntkmjjfjlipdqxkykrtw). This file is a RECORD-OF-LIVE-STATE
-- artifact so a schema rebuild from migrations stays in parity and never drops
-- 'intercompany' from the allowed set again. It is a no-op against the live DB.
--
-- WHY: confirmIntercompanyTransfer writes accounting_payment rows with
-- method='intercompany'. The prior constraint only allowed
-- (check/ach/wire/credit_card/cash/other), so every ICT confirm failed with:
--   "new row for relation accounting_payment violates check constraint
--    accounting_payment_method_check"
-- Adding 'intercompany' to the allowed set enables ICT payments.
--
-- Idempotent: DROP CONSTRAINT IF EXISTS then ADD, so it is safe whether run
-- against the old constraint, the new one, or a fresh build.

ALTER TABLE public.accounting_payment
  DROP CONSTRAINT IF EXISTS accounting_payment_method_check;

ALTER TABLE public.accounting_payment
  ADD CONSTRAINT accounting_payment_method_check
  CHECK (method = ANY (ARRAY['check'::text, 'ach'::text, 'wire'::text, 'credit_card'::text, 'cash'::text, 'other'::text, 'intercompany'::text]));
