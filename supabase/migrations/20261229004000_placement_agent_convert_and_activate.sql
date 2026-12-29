-- Placement agents convert a placed lead and run the activation wizard (owner decision 2026-12-28).
--
-- Before this, a placement agent could move a lead to Placed but could not:
--   * insert the resident row (resident_insert_roles -> can_change_resident_records(), no placement_agent),
--   * add the resident's documents (can_add_resident_documents(), no placement_agent),
--   * write the billing profile, billing audit row or the Kaiser LOA invoice the activation wizard writes
--     (can_write_billing_data(), placement_agent removed on 2026-11-28 by 20261128024500).
-- The owner chose "Convert and activation" knowing it reopens billing writes for placement agents.
--
-- What changes, and nothing else:
--   1. can_write_billing_data() lists 'placement_agent' again (primary role only, as before; body otherwise live's).
--   2. can_add_resident_documents() lists 'placement_agent'.
--   3. resident INSERT uses can_update_resident_row() (which already lists placement_agent). DELETE stays on
--      can_change_resident_records(), so a placement agent still cannot delete a resident.
-- Not changed: transfer / discharge stay blocked for placement agents on screen; the Billing tab stays hidden for them.

create or replace function public.can_write_billing_data()
returns boolean
language sql
stable security definer
set search_path = public, pg_temp
as $fn$
  -- The established finance predicate, not re-implemented.
  select public.has_finance_access()
     or exists (
       select 1 from public.user_profile up
        left join public.functional_assignment fa on lower(fa.user_email) = lower(up.email)
        where up.id = auth.uid() and up.is_active = true
          and (up.role = 'admin' or up.is_admin = true
               or fa.assigned_role in ('executive_director', 'office_manager', 'compliance_manager', 'app_manager',
                                       'accounting_manager', 'resident_services_coordinator', 'placement_agent'))
     );
$fn$;
revoke all on function public.can_write_billing_data() from public, anon;
grant execute on function public.can_write_billing_data() to authenticated, service_role;

create or replace function public.can_add_resident_documents()
returns boolean
language sql
stable security definer
set search_path = public, pg_temp
as $fn$
  select public.records_role_in(array['resident_services_coordinator','accounting_manager','executive_director','app_manager','office_manager','home_director','compliance_manager','home_overseer','placement_agent']);
$fn$;
revoke all on function public.can_add_resident_documents() from public, anon;
grant execute on function public.can_add_resident_documents() to authenticated, service_role;

alter policy resident_insert_roles on public.resident
  with check ((select public.can_update_resident_row()));
