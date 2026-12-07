-- Rollback for 20261204011000_overseer_schedule_read.sql. Removes only what that file created.
-- Run by hand (owner) only; it is not a migration. Afterwards an overseer reads no shifts and the board shows no period.
drop policy if exists pay_period_select_overseer on public.pay_period;
drop policy if exists pay_cycle_setting_select_overseer on public.pay_cycle_setting;
drop view if exists public.schedule_assignment_overseer;
drop function if exists public.overseer_can_read_schedule(uuid);
drop function if exists public.overseer_schedule_homes();
notify pgrst, 'reload schema';
