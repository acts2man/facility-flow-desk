-- Rollback for 20261203172000_overseer_money_lock.sql. Apply by hand; it is not in supabase/migrations on purpose.
-- Removes only the three policies that migration added. An overseer can then read every invoice_line_item and
-- accounting_payment row again, and every note type of her own residents. Nothing else changes.
drop policy if exists invoice_line_item_overseer_lock on public.invoice_line_item;
drop policy if exists accounting_payment_overseer_lock on public.accounting_payment;
drop policy if exists resident_note_overseer_care_only on public.resident_note;
notify pgrst, 'reload schema';
