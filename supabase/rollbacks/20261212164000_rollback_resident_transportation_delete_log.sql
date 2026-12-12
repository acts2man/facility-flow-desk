-- Rollback for 20261212164000_resident_transportation_delete_log.sql.
-- WARNING: this drops the log table, so every ride-delete record in it is lost. Export it first if it matters.
-- It touches nothing else: no ride, task, policy or trigger on resident_transportation other than the one this added.

drop trigger if exists trg_resident_transportation_delete_log on public.resident_transportation;
drop function if exists public.log_resident_transportation_delete();

-- Dropping the table removes its own triggers and policy; the guard function is dropped after the table so the trigger is gone first.
drop table if exists public.resident_transportation_delete_log;
drop function if exists public.resident_transportation_delete_log_immutable();
drop function if exists public.can_view_resident_transportation_delete_log();
