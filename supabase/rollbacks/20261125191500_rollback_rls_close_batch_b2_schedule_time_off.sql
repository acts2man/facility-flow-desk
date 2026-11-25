-- Rollback for Batch B2 (not a migration; run by hand only if B2 must be undone).
begin;
drop policy if exists schedule_assignment_select_all_reader on public.schedule_assignment;
drop policy if exists schedule_assignment_select_own_homes on public.schedule_assignment;
drop policy if exists schedule_assignment_insert_workforce_seat on public.schedule_assignment;
drop policy if exists schedule_assignment_update_workforce_seat on public.schedule_assignment;
drop policy if exists schedule_assignment_delete_workforce_seat on public.schedule_assignment;
drop policy if exists time_off_select_all_reader on public.time_off;
drop policy if exists time_off_select_own_homes on public.time_off;
drop policy if exists time_off_insert_workforce_seat on public.time_off;
drop policy if exists time_off_update_workforce_seat on public.time_off;
drop policy if exists time_off_delete_workforce_seat on public.time_off;
alter table public.schedule_assignment disable row level security;
alter table public.time_off disable row level security;
grant truncate, references, trigger on public.schedule_assignment, public.time_off to authenticated;
drop function if exists public.my_scoped_home_staff_ids();
drop function if exists public.my_scoped_home_ids();
drop function if exists public.can_write_schedule_rows();
drop function if exists public.can_read_all_schedule_rows();
do $c$ begin
  if exists (select 1 from pg_class where oid in ('public.schedule_assignment'::regclass,'public.time_off'::regclass) and relrowsecurity) then
    raise exception 'rollback: RLS still on'; end if;
  if exists (select 1 from pg_policies where schemaname='public' and tablename in ('schedule_assignment','time_off')) then
    raise exception 'rollback: policies remain'; end if;
end $c$;
commit;
