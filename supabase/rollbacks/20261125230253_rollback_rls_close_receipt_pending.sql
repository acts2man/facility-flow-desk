-- Rollback for the receipt_pending lock-down. Reopens the table to every signed-in login. Not in supabase/migrations on purpose.
-- NOTE: the page change in the same PR must be reverted too, or the page calls functions this drops.
drop policy if exists receipt_pending_select on public.receipt_pending;
drop policy if exists receipt_pending_insert on public.receipt_pending;
drop policy if exists receipt_pending_update on public.receipt_pending;
alter table public.receipt_pending disable row level security;
grant delete, truncate, references, trigger on public.receipt_pending to authenticated;
drop function if exists public.receipt_submission_submit(text, text, jsonb, text, uuid, text, jsonb);
drop function if exists public.receipt_submission_get(text);
