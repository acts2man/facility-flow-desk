-- Open tables, batch 3 (owner decision, 2026-12-17): income pathway templates and incident reports limited by role.
--
-- income_pathway and income_pathway_step (the saved step-by-step plans) had one policy each (FOR ALL, true / true).
--   Read AND write: primary role resident_services_coordinator, accounting_manager, executive_director, app_manager,
--   office_manager (active login).
--   One read-only addition: any login that can open resident records (can_open_resident_records()) may still READ the
--   templates, because the resident Income tab lists them by name next to each resident's own steps. They cannot change them.
-- incident_report had one policy (FOR ALL, true / true).
--   Read AND update: home_director, compliance_manager (Team Lead), executive_director, app_manager, office_manager,
--   home_overseer ("for now", all homes, owner decision). No delete policy existed through the screens; delete follows the same list.
--   INSERT stays open to every active login with a role, because caregivers file incidents from the phone wizard.
-- Policies are altered in place or added; nothing is dropped. SECURITY DEFINER start_income_pathway / complete_income_step unchanged.

create or replace function public.can_manage_income_pathways()
returns boolean language sql stable security definer set search_path = public, pg_temp as $$
  select exists (
    select 1 from public.user_profile up
    join public.functional_assignment fa on lower(fa.user_email) = lower(up.email)
    where up.id = auth.uid() and up.is_active
      and fa.assigned_role in ('resident_services_coordinator','accounting_manager','executive_director','app_manager','office_manager')
  );
$$;

create or replace function public.can_use_incident_reports()
returns boolean language sql stable security definer set search_path = public, pg_temp as $$
  select exists (
    select 1 from public.user_profile up
    join public.functional_assignment fa on lower(fa.user_email) = lower(up.email)
    where up.id = auth.uid() and up.is_active
      and fa.assigned_role in ('home_director','compliance_manager','executive_director','app_manager','office_manager','home_overseer')
  );
$$;

create or replace function public.can_file_incident_report()
returns boolean language sql stable security definer set search_path = public, pg_temp as $$
  select exists (
    select 1 from public.user_profile up
    join public.functional_assignment fa on lower(fa.user_email) = lower(up.email)
    where up.id = auth.uid() and up.is_active and fa.assigned_role is not null
  );
$$;

revoke all on function public.can_manage_income_pathways() from public, anon;
revoke all on function public.can_use_incident_reports() from public, anon;
revoke all on function public.can_file_incident_report() from public, anon;
grant execute on function public.can_manage_income_pathways() to authenticated, service_role;
grant execute on function public.can_use_incident_reports() to authenticated, service_role;
grant execute on function public.can_file_incident_report() to authenticated, service_role;

alter policy authenticated_all on public.income_pathway
  using ((select public.can_manage_income_pathways())) with check ((select public.can_manage_income_pathways()));
alter policy authenticated_all on public.income_pathway_step
  using ((select public.can_manage_income_pathways())) with check ((select public.can_manage_income_pathways()));
create policy income_pathway_select_resident_readers on public.income_pathway
  for select to authenticated using ((select public.can_open_resident_records()));
create policy income_pathway_step_select_resident_readers on public.income_pathway_step
  for select to authenticated using ((select public.can_open_resident_records()));

-- incident_report: split the single FOR ALL into read/update/delete (role list) and insert (any active login with a role)
alter policy incident_report_authenticated_all on public.incident_report
  using ((select public.can_use_incident_reports())) with check ((select public.can_use_incident_reports()));
create policy incident_report_insert_any_role on public.incident_report
  for insert to authenticated with check ((select public.can_file_incident_report()));
