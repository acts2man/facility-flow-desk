-- Maintenance task type (Tier 1): who a hand-made Maintenance task goes to.
--
-- The New task dialog gains a "Maintenance" type (task_type 'maintenance_request'). Such a task is assigned to the
-- Maintenance Primary. That person is already decided by public.overseer__repair_owner() (the active Primary of
-- maintenance_group_member, else the oldest active executive director, else NULL), which the walkthrough uses for repairs.
-- overseer__repair_owner() is an internal helper the browser cannot call, so this adds ONE thin wrapper the screen can.
--
-- What it does: returns a user id. It reads, never writes. It takes no argument, so a caller cannot ask about anyone else.
-- Who can call it: signed-in logins (authenticated) and service_role. PUBLIC and anon are revoked (CLAUDE.md 0B rule 2).
-- What it exposes: the user id of the Maintenance Primary to any signed-in login. user_profile ids are already readable by
-- every signed-in login, and the task page shows the assignee's name to the task's parties, so nothing new is revealed.
--
-- Not changed: overseer__repair_owner, task_walkthrough_item_guard, maintenance_repair_list, maintenance_take_over,
-- maintenance_close, overseer_repair_state, any table, policy, trigger or grant other than the new function's own.
-- task.task_type has no CHECK constraint (src/lib/taskTypes.js), so no schema change is needed for the new value.
--
-- Rollback: supabase/rollbacks/20261208001700_rollback_maintenance_request_owner.sql

create or replace function public.maintenance_request_owner() returns uuid
language sql stable security definer set search_path = public as $$
  select public.overseer__repair_owner()
$$;

revoke all on function public.maintenance_request_owner() from public, anon;
grant execute on function public.maintenance_request_owner() to authenticated, service_role;

comment on function public.maintenance_request_owner() is
  'User id a hand-made Maintenance task is assigned to: the active Maintenance Primary, else the oldest active executive director, else NULL. Read only.';
