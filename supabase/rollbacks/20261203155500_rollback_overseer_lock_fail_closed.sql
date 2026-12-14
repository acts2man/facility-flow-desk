-- Rollback for 20261203155500_overseer_lock_fail_closed.sql (migration 7). Apply by hand; it is not in supabase/migrations on purpose.
-- Restores the migration 3 body of public.overseer_lock_applies() (fails OPEN for an inactive overseer or one with an older second role row).
-- Leaves migrations 1-6 exactly as they were.
create or replace function public.overseer_lock_applies() returns boolean
language sql stable security definer set search_path = public as $$ select public.overseer__is_overseer() $$;

revoke all on function public.overseer_lock_applies() from public, anon;
grant execute on function public.overseer_lock_applies() to authenticated, service_role;
