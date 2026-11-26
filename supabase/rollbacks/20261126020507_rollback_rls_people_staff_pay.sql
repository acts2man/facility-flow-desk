-- Rollback for the people-lane PR 2 migration (staff / staff_role_assignment pay lock). NOT in supabase/migrations on purpose.
-- Reopens both tables to every signed-in login (the state measured on live 2026-11-26) and removes the views and seat tests.
-- Reopening exposes pay rates and tax-ID last 4 to every login again: tell the owner first.
-- RESTORED to the state measured on live 2026-11-26: authenticated and anon each held all eight table privileges (select, insert, update,
-- delete, truncate, references, trigger and, on PostgreSQL 17+, maintain) on both tables; the do-not-rehire guard was SECURITY INVOKER and
-- executable by PUBLIC and anon. Everything below puts those back, MAINTAIN only on PostgreSQL 17+ (the keyword does not exist earlier).
drop policy if exists staff_select on public.staff;
drop policy if exists staff_insert on public.staff;
drop policy if exists staff_update on public.staff;
drop policy if exists staff_delete on public.staff;
create policy authenticated_all on public.staff for all to authenticated using (true) with check (true);
grant select, insert, update, delete, truncate, references, trigger on public.staff to authenticated, anon;
drop policy if exists staff_role_assignment_select on public.staff_role_assignment;
drop policy if exists staff_role_assignment_insert on public.staff_role_assignment;
drop policy if exists staff_role_assignment_update on public.staff_role_assignment;
drop policy if exists staff_role_assignment_delete on public.staff_role_assignment;
create policy authenticated_all on public.staff_role_assignment for all to authenticated using (true) with check (true);
grant select, insert, update, delete, truncate, references, trigger on public.staff_role_assignment to authenticated, anon;
do $m$
begin
  if current_setting('server_version_num')::int >= 170000 then
    execute 'grant maintain on public.staff to authenticated, anon';
    execute 'grant maintain on public.staff_role_assignment to authenticated, anon';
  end if;
end
$m$;
drop view if exists public.staff_editor;
drop view if exists public.staff_role_assignment_editor;
drop view if exists public.staff_directory;
drop view if exists public.staff_role_assignment_directory;
alter function public.block_schedule_for_do_not_rehire() security invoker;
alter function public.block_schedule_for_do_not_rehire() reset search_path;
grant execute on function public.block_schedule_for_do_not_rehire() to public, anon;
drop function if exists public.can_edit_staff_nonpay();
drop function if exists public.can_view_staff_pay();
