-- Open tables, batch 2: care-home Operations records limited by role (owner decision, Troy, 2026-12-17).
--
-- facility_utility_account, facility_insurance_policy, facility_service_contract, facility_maintenance,
-- facility_association and partner_facility each had one policy (FOR ALL, true / true), so any signed-in login could
-- read and change them.
--
-- Who may read AND write now (primary functional role, active login): accounting_manager, the executive tier
-- (executive_director, app_manager, office_manager), home_director and compliance_manager (Team Lead).
-- Partner facilities follow the same list as insurance (owner: "same as Insurance").
--
-- ONE deliberate addition, READ ONLY, on three tables: resident_services_coordinator may still READ
-- facility_utility_account, facility_insurance_policy and partner_facility. get_reserve_targets() is SECURITY INVOKER
-- and sums premiums and utility amounts from those tables; the Reserve Planning section is open to that seat, and
-- without the rows it would show understated or "missing" reserve figures with nothing saying why. That seat cannot
-- write them, and the screens keep the tabs hidden from it.
--
-- Policies are ALTERed in place (same name, same FOR ALL, same role); only the predicate narrows. For the three
-- read-extended tables a second, permissive SELECT policy carries the wider read list. Nothing is dropped.
-- SECURITY DEFINER functions (reveal_facility_credential, save_facility_credential) and cascade deletes are unaffected.

create or replace function public.can_use_facility_ops_records()
returns boolean
language sql
stable
security definer
set search_path = public, pg_temp
as $$
  select exists (
    select 1
    from public.user_profile up
    join public.functional_assignment fa on lower(fa.user_email) = lower(up.email)
    where up.id = auth.uid()
      and up.is_active
      and fa.assigned_role in (
        'accounting_manager', 'executive_director', 'app_manager', 'office_manager',
        'home_director', 'compliance_manager'
      )
  );
$$;

create or replace function public.can_read_facility_ops_reserve_records()
returns boolean
language sql
stable
security definer
set search_path = public, pg_temp
as $$
  select public.can_use_facility_ops_records()
      or exists (
    select 1
    from public.user_profile up
    join public.functional_assignment fa on lower(fa.user_email) = lower(up.email)
    where up.id = auth.uid()
      and up.is_active
      and fa.assigned_role = 'resident_services_coordinator'
  );
$$;

revoke all on function public.can_use_facility_ops_records() from public, anon;
revoke all on function public.can_read_facility_ops_reserve_records() from public, anon;
grant execute on function public.can_use_facility_ops_records() to authenticated, service_role;
grant execute on function public.can_read_facility_ops_reserve_records() to authenticated, service_role;

alter policy facility_utility_account_authenticated_all on public.facility_utility_account
  using ((select public.can_use_facility_ops_records())) with check ((select public.can_use_facility_ops_records()));
alter policy facility_insurance_policy_authenticated_all on public.facility_insurance_policy
  using ((select public.can_use_facility_ops_records())) with check ((select public.can_use_facility_ops_records()));
alter policy facility_service_contract_authenticated_all on public.facility_service_contract
  using ((select public.can_use_facility_ops_records())) with check ((select public.can_use_facility_ops_records()));
alter policy facility_maintenance_authenticated_all on public.facility_maintenance
  using ((select public.can_use_facility_ops_records())) with check ((select public.can_use_facility_ops_records()));
alter policy facility_association_authenticated_all on public.facility_association
  using ((select public.can_use_facility_ops_records())) with check ((select public.can_use_facility_ops_records()));
alter policy authenticated_all on public.partner_facility
  using ((select public.can_use_facility_ops_records())) with check ((select public.can_use_facility_ops_records()));

create policy facility_utility_account_select_reserve_read on public.facility_utility_account
  for select to authenticated using ((select public.can_read_facility_ops_reserve_records()));
create policy facility_insurance_policy_select_reserve_read on public.facility_insurance_policy
  for select to authenticated using ((select public.can_read_facility_ops_reserve_records()));
create policy partner_facility_select_reserve_read on public.partner_facility
  for select to authenticated using ((select public.can_read_facility_ops_reserve_records()));
