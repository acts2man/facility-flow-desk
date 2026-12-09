-- Rollback for 20261209160059_medication_rbac_policies.sql. Kept OUTSIDE supabase/migrations on purpose (it must not run on a merge).
-- Restores exactly what was live on 2026-12-02: one open policy per table (authenticated_all, FOR ALL, true / true) and DELETE for authenticated.
-- It does NOT touch the overseer portal's restrictive policy or the MAR audit triggers. Re-opening these tables to every signed-in login is
-- the SAME exposure CLAUDE.md section 0B exists to prevent: run it only to undo a broken release, and say so in the PR.
-- It does not give TRUNCATE / REFERENCES / TRIGGER back to authenticated (the migration revoked them; nothing in the app uses them).
-- Per section 0A it must reach production as a migration file merged to main (or, break-glass only, with the recovery-PR steps).

drop trigger if exists trg_medication_delete_block_logs on public.medication;
drop trigger if exists trg_medication_delete_gate on public.medication;
drop trigger if exists trg_medication_log_delete_gate on public.medication_log;

drop policy if exists medication_select on public.medication;
drop policy if exists medication_insert on public.medication;
drop policy if exists medication_update on public.medication;
drop policy if exists medication_delete on public.medication;
drop policy if exists medication_log_select on public.medication_log;
drop policy if exists medication_log_insert on public.medication_log;
drop policy if exists medication_log_update on public.medication_log;
drop policy if exists medication_log_delete on public.medication_log;

drop policy if exists authenticated_all on public.medication;
create policy authenticated_all on public.medication as permissive for all to authenticated using (true) with check (true);
drop policy if exists authenticated_all on public.medication_log;
create policy authenticated_all on public.medication_log as permissive for all to authenticated using (true) with check (true);

grant delete on public.medication to authenticated;
grant delete on public.medication_log to authenticated;

drop function if exists public.medication_delete_gate();
drop function if exists public.medication_delete_block_logs();
drop function if exists public.medication_can_log(uuid);
drop function if exists public.medication_can_manage(uuid);
drop function if exists public.medication__resident_left(uuid);
drop function if exists public.medication__resident_home_ok(uuid);
drop function if exists public.medication__primary_role();
drop function if exists public.medication_access_level();

notify pgrst, 'reload schema';
