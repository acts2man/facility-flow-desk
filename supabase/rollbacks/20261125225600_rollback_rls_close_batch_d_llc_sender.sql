-- Rollback for 20261125225600 (Batch D). Reopens llc_sender to every signed-in login. Not in supabase/migrations on purpose.
drop policy if exists llc_sender_select_signed_in on public.llc_sender;
alter table public.llc_sender disable row level security;
grant insert, update, delete, truncate, references, trigger on public.llc_sender to authenticated;
