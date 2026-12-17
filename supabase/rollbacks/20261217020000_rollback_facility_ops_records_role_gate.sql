-- Rollback for 20261217020000: puts the six policies back to true / true and removes the added ones.
drop policy facility_utility_account_select_reserve_read on public.facility_utility_account;
drop policy facility_insurance_policy_select_reserve_read on public.facility_insurance_policy;
drop policy partner_facility_select_reserve_read on public.partner_facility;
alter policy facility_utility_account_authenticated_all on public.facility_utility_account using (true) with check (true);
alter policy facility_insurance_policy_authenticated_all on public.facility_insurance_policy using (true) with check (true);
alter policy facility_service_contract_authenticated_all on public.facility_service_contract using (true) with check (true);
alter policy facility_maintenance_authenticated_all on public.facility_maintenance using (true) with check (true);
alter policy facility_association_authenticated_all on public.facility_association using (true) with check (true);
alter policy authenticated_all on public.partner_facility using (true) with check (true);
drop function public.can_read_facility_ops_reserve_records();
drop function public.can_use_facility_ops_records();
