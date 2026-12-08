-- Rollback for 20261207055500_overseer_tuesday_ranking.sql. Apply by hand (owner); it is not in supabase/migrations on purpose.
-- Removes only the one read-only function that migration added. The Today tab then falls back to the plain list of her homes
-- (the section hides itself when the ranking call fails). Nothing else changes.
drop function if exists public.overseer_tuesday_ranking();
notify pgrst, 'reload schema';
