-- ROLLBACK for supabase/migrations/20261215065100_system_alert_task_link_lock.sql. Emergency undo; not applied.
--
-- This file lives in supabase/rollbacks/, NOT supabase/migrations/, on purpose (the production applier runs every pending
-- file in supabase/migrations on merge). To use it: copy it to supabase/migrations/ under a version LATER than max(version)
-- in the live ledger (CLAUDE.md section 0A rules 1 and 3), merge, and verify.
--
-- RESTORES: any signed-in login can again set task_id on a system_alert and resolve any task-linked alert, which lets
-- public.resolve_alert_tasks() cancel someone else's task. Nothing else is touched (no table, policy or grant changes).
--
-- Trigger first, then the functions it calls (a function cannot be dropped while a trigger uses it).

drop trigger if exists system_alert_task_link_guard on public.system_alert;

drop function if exists public.system_alert_task_link_guard();
drop function if exists public.system_alert_may_resolve_task_alert(uuid, text, text[], text);

notify pgrst, 'reload schema';
