-- Rollback for 20261212120300_appointment_overseer_tasks.sql.
-- NOT a migration: it lives outside supabase/migrations on purpose and is never applied by a deploy. Run it by hand only.
--
-- It takes away the trigger, the five functions and the unique index, and it takes the switch row out of overseer_rule.
-- It does NOT delete any task or task_event row: tasks already made stay as history, and nothing else on the task table changes.
-- After this, an appointment save does exactly what it did before the migration.

drop trigger if exists trg_appointment_overseer_tasks on public.resident_transportation;

drop function if exists public.appointment_task_from_appointment();
drop function if exists public.appointment_task_sync(uuid, boolean);
drop function if exists public.appointment_task_upsert(uuid, text, uuid, uuid, uuid, uuid, date, text, text, text, boolean, boolean);
drop function if exists public.appointment_task_overseer(uuid);
drop function if exists public.appointment_task_home(uuid);
drop function if exists public.appointment_tasks_enabled();

drop index if exists public.uq_task_appointment_pair_once;

delete from public.overseer_rule where key = 'appointment_tasks_enabled';
