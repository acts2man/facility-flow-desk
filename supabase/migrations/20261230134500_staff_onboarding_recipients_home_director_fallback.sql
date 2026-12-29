-- Staff onboarding: who gets an overseer-kind task when the home has no
-- assignable overseer. Owner decision 2026-12-29: logins set to "Don't assign
-- tasks" (overseers not yet started) are skipped, and the task goes to the
-- Home Director meanwhile (same fallback as licensing citation tasks), then
-- Team Leads, then the app manager, so no task goes to nobody.
-- Body is the 20261230125000 function with one new branch.

create or replace function public.staff_onboarding_recipients(p_facility uuid, p_kind text)
returns table (user_id uuid, routed_as text)
language plpgsql
stable
security definer
set search_path = public, pg_temp
as $$
begin
  if p_kind = 'overseer' then
    return query
      select distinct up.id, 'overseer'::text
        from public.user_profile up
       where coalesce(up.is_active, false)
         and not coalesce(up.exclude_from_task_assignment, false)
         and exists (select 1 from public.functional_assignment fa
                      where lower(fa.user_email) = lower(up.email)
                        and public.normalize_role(fa.assigned_role) = 'home_overseer')
         and p_facility in (select public.overseer__own_homes_of(up.id));
    if found then return; end if;
    return query
      select distinct up.id, 'home_director'::text
        from public.user_profile up
        join public.functional_assignment fa on lower(fa.user_email) = lower(up.email)
       where coalesce(up.is_active, false)
         and not coalesce(up.exclude_from_task_assignment, false)
         and public.normalize_role(fa.assigned_role) = 'home_director';
    if found then return; end if;
  end if;
  return query
    select distinct up.id, 'team_lead'::text
      from public.user_profile up
      join public.functional_assignment fa on lower(fa.user_email) = lower(up.email)
     where coalesce(up.is_active, false)
       and not coalesce(up.exclude_from_task_assignment, false)
       and public.normalize_role(fa.assigned_role) = 'compliance_manager';
  if found then return; end if;
  return query
    select up.id, 'app_manager'::text
      from public.user_profile up
      join public.functional_assignment fa on lower(fa.user_email) = lower(up.email)
     where coalesce(up.is_active, false) and public.normalize_role(fa.assigned_role) = 'app_manager'
     order by up.created_at limit 1;
end;
$$;
revoke all on function public.staff_onboarding_recipients(uuid, text) from public, anon, authenticated;
grant execute on function public.staff_onboarding_recipients(uuid, text) to service_role;
