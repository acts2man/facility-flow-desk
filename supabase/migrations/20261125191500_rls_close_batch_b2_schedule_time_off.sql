-- Batch B2 of 26: close row security on schedule_assignment and time_off.
-- Needs Batch B1 (can_use_workforce_pay_tables) merged first.
-- Who reads: workforce group + Home Directors (all homes, read only);
--            Home Admins / timecard-approval box holders (their assigned homes only, read only).
-- Who writes: workforce group only. Caregivers, placement, IT, accounting-only, anon: nothing.

do $pre$
begin
  if to_regprocedure('public.can_use_workforce_pay_tables()') is null then
    raise exception 'B2 needs Batch B1 first (can_use_workforce_pay_tables is missing)';
  end if;
end
$pre$;

create or replace function public.can_read_all_schedule_rows()
returns boolean language sql stable security definer set search_path to 'public' as $fn$
  select public.can_use_workforce_pay_tables()
      or exists (
    select 1
      from user_profile up
      left join functional_assignment fa on lower(fa.user_email) = lower(up.email)
     where up.id = auth.uid()
       and up.is_active
       and normalize_role(fa.assigned_role) = 'home_director'
  );
$fn$;

create or replace function public.can_write_schedule_rows()
returns boolean language sql stable security definer set search_path to 'public' as $fn$
  select exists (
    select 1 from user_profile up
      left join functional_assignment fa on lower(fa.user_email) = lower(up.email)
     where up.id = auth.uid() and up.is_active
       and (
             normalize_role(fa.assigned_role) in ('app_manager','executive_director','office_manager','compliance_manager')
          or exists (select 1 from jsonb_array_elements_text(coalesce(up.tab_access, '[]'::jsonb)) tok
                      where tok in ('Workforce','Workforce:scheduling','Workforce:timesheets'))
          or (fa.assigned_role is null and up.role = 'admin')
       )
  );
$fn$;

create or replace function public.my_scoped_home_ids()
returns setof uuid language sql stable security definer set search_path to 'public' as $fn$
  select uf.facility_id
    from user_profile up
    left join functional_assignment fa on lower(fa.user_email) = lower(up.email)
    join user_facility_access uf on (uf.user_id = up.id or lower(uf.user_email) = lower(up.email))
   where up.id = auth.uid()
     and up.is_active
     and uf.facility_id is not null
     and (
           normalize_role(fa.assigned_role) = 'home_admin'
        or exists (select 1 from jsonb_array_elements_text(coalesce(up.tab_access, '[]'::jsonb)) tok
                    where tok = 'Workforce:timecard-approval')
     );
$fn$;

create or replace function public.my_scoped_home_staff_ids()
returns setof uuid language sql stable security definer set search_path to 'public' as $fn$
  select sra.staff_id from staff_role_assignment sra
   where sra.facility_id in (select public.my_scoped_home_ids())
  union
  select sa.staff_id from schedule_assignment sa
   where sa.facility_id in (select public.my_scoped_home_ids());
$fn$;

revoke all on function public.can_read_all_schedule_rows() from public, anon;
revoke all on function public.can_write_schedule_rows() from public, anon;
revoke all on function public.my_scoped_home_ids() from public, anon;
revoke all on function public.my_scoped_home_staff_ids() from public, anon;
grant execute on function public.can_read_all_schedule_rows() to authenticated, service_role;
grant execute on function public.can_write_schedule_rows() to authenticated, service_role;
grant execute on function public.my_scoped_home_ids() to authenticated, service_role;
grant execute on function public.my_scoped_home_staff_ids() to authenticated, service_role;

comment on function public.can_write_schedule_rows() is
  'B2: may change shifts / time off: the workforce group WITHOUT the Attendance Exceptions page box (that box reads only).';
comment on function public.can_read_all_schedule_rows() is
  'B2: may read every shift / time-off row: workforce group (can_use_workforce_pay_tables) or an active Home Director. Read only.';
comment on function public.my_scoped_home_ids() is
  'B2: homes a Home Admin (or holder of the Workforce:timecard-approval box) is assigned to in user_facility_access. Empty for everyone else. Used as an IN (select ...) so it runs once per query.';
comment on function public.my_scoped_home_staff_ids() is
  'B2: people with a role row or a shift at one of the viewer''s own homes. Empty for everyone else.';

alter table public.schedule_assignment enable row level security;
alter table public.time_off enable row level security;

create policy schedule_assignment_select_all_reader on public.schedule_assignment
  for select to authenticated using ((select public.can_read_all_schedule_rows()));
create policy schedule_assignment_select_own_homes on public.schedule_assignment
  for select to authenticated using (facility_id in (select public.my_scoped_home_ids()));
create policy schedule_assignment_insert_workforce_seat on public.schedule_assignment
  for insert to authenticated with check ((select public.can_write_schedule_rows()));
create policy schedule_assignment_update_workforce_seat on public.schedule_assignment
  for update to authenticated using ((select public.can_write_schedule_rows())) with check ((select public.can_write_schedule_rows()));
create policy schedule_assignment_delete_workforce_seat on public.schedule_assignment
  for delete to authenticated using ((select public.can_write_schedule_rows()));

create policy time_off_select_all_reader on public.time_off
  for select to authenticated using ((select public.can_read_all_schedule_rows()));
create policy time_off_select_own_homes on public.time_off
  for select to authenticated using (staff_id in (select public.my_scoped_home_staff_ids()));
create policy time_off_insert_workforce_seat on public.time_off
  for insert to authenticated with check ((select public.can_write_schedule_rows()));
create policy time_off_update_workforce_seat on public.time_off
  for update to authenticated using ((select public.can_write_schedule_rows())) with check ((select public.can_write_schedule_rows()));
create policy time_off_delete_workforce_seat on public.time_off
  for delete to authenticated using ((select public.can_write_schedule_rows()));

revoke all on public.schedule_assignment, public.time_off from public, anon;
revoke truncate, references, trigger on public.schedule_assignment, public.time_off from authenticated;

do $check$
declare t text; v_on int; v_pol int;
begin
  select count(*) into v_on from pg_class c where c.relnamespace = 'public'::regnamespace
     and c.relname in ('schedule_assignment','time_off') and c.relrowsecurity;
  if v_on <> 2 then raise exception 'B2 self-check: expected 2 tables with row security on, found %', v_on; end if;
  select count(*) into v_pol from pg_policies where schemaname = 'public' and tablename in ('schedule_assignment','time_off');
  if v_pol <> 10 then raise exception 'B2 self-check: expected 10 policies, found %', v_pol; end if;
  if exists (select 1 from pg_policies where schemaname = 'public' and tablename in ('schedule_assignment','time_off')
                and (qual = 'true' or with_check = 'true')) then
    raise exception 'B2 self-check: an open (true) policy exists';
  end if;
  foreach t in array array['schedule_assignment','time_off'] loop
    if has_table_privilege('anon', 'public.'||t, 'select') or has_table_privilege('anon', 'public.'||t, 'insert') then
      raise exception 'B2 self-check: anon still has access to %', t; end if;
    if has_table_privilege('authenticated', 'public.'||t, 'truncate') then
      raise exception 'B2 self-check: authenticated can still truncate %', t; end if;
  end loop;
  if has_function_privilege('anon', 'public.can_write_schedule_rows()', 'execute')
     or has_function_privilege('anon', 'public.can_read_all_schedule_rows()', 'execute')
     or has_function_privilege('anon', 'public.my_scoped_home_ids()', 'execute')
     or has_function_privilege('anon', 'public.my_scoped_home_staff_ids()', 'execute') then
    raise exception 'B2 self-check: anon can execute a gate function';
  end if;
end
$check$;
