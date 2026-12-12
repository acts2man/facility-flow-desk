-- Rollback for 20261212190000_approval_request_notify_executives.sql. Removes the function only. It wrote nothing outside system_alert rows
-- that the screen would have written itself; those rows are left in place (they are ordinary approval alerts).
drop function if exists public.task_approval_notify_executives(uuid);
