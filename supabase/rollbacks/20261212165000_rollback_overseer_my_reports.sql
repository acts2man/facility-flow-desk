-- Rollback for 20261212165000_overseer_my_reports.sql. Apply by hand (owner); it is not in supabase/migrations on purpose.
-- Removes only the one read-only function and the one rule row that migration added. The Reports tab then shows what it showed before
-- (the page switch page_open.my_reports is untouched by both the migration and this rollback). Nothing else changes.
drop function if exists public.overseer_my_reports(date, uuid, boolean);
delete from public.overseer_rule where key = 'my_reports_start_week';
notify pgrst, 'reload schema';
