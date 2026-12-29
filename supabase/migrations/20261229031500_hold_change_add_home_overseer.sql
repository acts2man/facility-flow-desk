-- Administrator Overseers can place, update and return a hold again.
-- 20261227063000 gated resident_hold_event writes on can_change_resident_holds() but left home_overseer out, even though
-- the overseer resident view shows her the Place / Update / Mark Returned buttons. Her Mark Returned update matched zero
-- rows (row security) and the client showed "Cannot coerce the result to a single JSON object".
-- The restrictive policy resident_hold_event_overseer_home_lock still limits her to residents in her own homes.
create or replace function public.can_change_resident_holds()
returns boolean language sql stable security definer set search_path = public, pg_temp as $$
  select public.records_role_in(array['resident_services_coordinator','accounting_manager','executive_director','app_manager','office_manager','home_director','compliance_manager','home_admin','home_overseer']);
$$;
revoke all on function public.can_change_resident_holds() from public, anon;
grant execute on function public.can_change_resident_holds() to authenticated, service_role;
