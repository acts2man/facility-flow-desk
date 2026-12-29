create or replace function public.can_change_resident_holds()
returns boolean language sql stable security definer set search_path = public, pg_temp as $$
  select public.records_role_in(array['resident_services_coordinator','accounting_manager','executive_director','app_manager','office_manager','home_director','compliance_manager','home_admin']);
$$;
revoke all on function public.can_change_resident_holds() from public, anon;
grant execute on function public.can_change_resident_holds() to authenticated, service_role;
