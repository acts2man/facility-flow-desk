-- Rollback for 20261204016000_overseer_timecard_lock.sql. Apply by hand (owner); it is not in supabase/migrations on purpose.
-- Removes only the one policy that migration added. An overseer can then read and write every time card again (the state read on live
-- 2026-12-04). Nothing else changes.
drop policy if exists timecard_overseer_lock on public.timecard;
notify pgrst, 'reload schema';
