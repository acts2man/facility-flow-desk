-- Rollback for 20261214171500_correct_contractor_payment_amount.sql.
-- Outside supabase/migrations on purpose (never applied by a merge).
--
-- Drops the four functions that migration added. It changes no table, column or
-- policy, so there is no data to restore. Payments ALREADY corrected with
-- correct_contractor_payment_amount() keep their corrected amount and the
-- "CORRECTED ..." line in their notes; to put one back, void it and record it again.

drop function if exists public.correct_contractor_payment_amount(uuid, uuid[], uuid[], text, boolean);
drop function if exists public.get_contractor_payment_correction_context(uuid);
drop function if exists public.contractor_payment_correct_block(uuid);
drop function if exists public.payout_default_pay_date(date, date);

notify pgrst, 'reload schema';
