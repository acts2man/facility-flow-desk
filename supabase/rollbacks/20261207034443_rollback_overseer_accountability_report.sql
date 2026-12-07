-- Rollback for 20261207034443_overseer_accountability_report.sql. Nothing is stored by that migration, so this only removes
-- the three functions. Kept outside supabase/migrations on purpose (it must never be applied by a deploy).
drop function if exists public.overseer_accountability_report(date);
drop function if exists public.overseer_accountability__overseers();
drop function if exists public.can_view_overseer_accountability();
notify pgrst, 'reload schema';
