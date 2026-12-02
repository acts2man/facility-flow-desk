create or replace function public.overseer__role() returns text
language sql stable security definer set search_path = public as $$
  select public.normalize_role(fa.assigned_role)
  from public.user_profile up
  join public.functional_assignment fa on lower(fa.user_email) = lower(up.email)
  where up.id = auth.uid() and coalesce(up.is_active, false)
  order by fa.created_at limit 1
$$;
create or replace function public.overseer__is_overseer() returns boolean
language sql stable security definer set search_path = public as $$
  select coalesce(public.overseer__role() = 'home_overseer', false)
$$;
create or replace function public.overseer__my_homes() returns setof uuid
language sql stable security definer set search_path = public as $$
  select distinct f.id
  from public.user_facility_access u
  join public.facility f on f.id = u.facility_id and f.facility_type = 'main' and f.status = 'active'
  where u.user_id = auth.uid()
     or lower(coalesce(u.user_email, '')) = lower(coalesce((select email from public.user_profile where id = auth.uid()), '~'))
$$;
create or replace function public.overseer__home_ok(p_facility uuid) returns boolean
language sql stable security definer set search_path = public as $$
  select p_facility is not null and p_facility in (select public.overseer__my_homes())
$$;
revoke all on function public.overseer__role(), public.overseer__is_overseer(), public.overseer__my_homes(), public.overseer__home_ok(uuid) from public;
