-- Rollback for 20261215175000_invoice_auto_send_kill_switch.sql (NOT in supabase/migrations on purpose; run by hand
-- only on the owner's say-so, as a new forward migration or in the SQL editor).
--
-- The edge functions tolerate the missing column (send-invoices retries the log insert without `kind`), but they FAIL
-- CLOSED on a missing switch row. So roll the functions back (or re-seed the row) BEFORE removing the row.
drop trigger if exists trg_invoice_auto_send_watch on public.invoice_delivery_log;
drop function if exists public.invoice_auto_send_watch();
alter table public.invoice_delivery_log drop constraint if exists invoice_delivery_log_kind_check;
alter table public.invoice_delivery_log drop column if exists kind;
-- The switch row is deliberately left in place (deleting it makes the deployed functions pause sending).
-- Open alert, if any, is resolved by a person from the Alert Center.
notify pgrst, 'reload schema';
