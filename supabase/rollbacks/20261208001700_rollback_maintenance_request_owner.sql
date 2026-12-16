-- Rollback for 20261208001700_maintenance_request_owner.sql.
-- Drops the one function the migration added. Nothing else was created or changed.
-- Existing tasks with task_type 'maintenance_request' are ordinary rows and are left as they are.
-- Kept outside supabase/migrations on purpose.

drop function if exists public.maintenance_request_owner();
