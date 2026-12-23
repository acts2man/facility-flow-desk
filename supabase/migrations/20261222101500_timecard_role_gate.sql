-- Time cards: reads and writes follow the same seats as the scheduling rows (schedule_assignment, Batch B2).
-- Read: workforce/payroll seats + Home Directors (can_read_all_schedule_rows), the accounting manager, and
-- approvers for their own homes (my_scoped_home_ids). Write: can_write_schedule_rows() or an approver for that home.
-- The restrictive timecard_overseer_lock policy is untouched. Policies altered/added in place; nothing dropped.
create or replace function public.can_read_timecards()
returns boolean language sql stable security definer set search_path = public, pg_temp as $$
  select public.can_read_all_schedule_rows()
    or (public.can_run_payout() and exists (select 1 from public.user_profile a where a.id = auth.uid() and a.is_active))
    or exists (
      select 1 from public.user_profile up
      join public.functional_assignment fa on lower(fa.user_email) = lower(up.email)
      where up.id = auth.uid() and up.is_active and fa.assigned_role = 'accounting_manager'
    );
$$;
revoke all on function public.can_read_timecards() from public, anon;
grant execute on function public.can_read_timecards() to authenticated, service_role;

alter policy authenticated_all on public.timecard
  using ((select public.can_write_schedule_rows()) or (facility_id in (select public.my_scoped_home_ids())))
  with check ((select public.can_write_schedule_rows()) or (facility_id in (select public.my_scoped_home_ids())));
create policy timecard_select_readers on public.timecard
  for select to authenticated
  using ((select public.can_read_timecards()) or (facility_id in (select public.my_scoped_home_ids())));
