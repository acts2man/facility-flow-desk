-- Rollback of 20261229004000: placement agents back out of billing writes, resident inserts and resident documents.
create or replace function public.can_write_billing_data()
returns boolean language sql stable security definer set search_path = public, pg_temp
as $fn$
  select public.has_finance_access()
     or exists (
       select 1 from public.user_profile up
        left join public.functional_assignment fa on lower(fa.user_email) = lower(up.email)
        where up.id = auth.uid() and up.is_active = true
          and (up.role = 'admin' or up.is_admin = true
               or fa.assigned_role in ('executive_director', 'office_manager', 'compliance_manager', 'app_manager',
                                       'accounting_manager', 'resident_services_coordinator'))
     );
$fn$;
create or replace function public.can_add_resident_documents()
returns boolean language sql stable security definer set search_path = public, pg_temp
as $fn$
  select public.records_role_in(array['resident_services_coordinator','accounting_manager','executive_director','app_manager','office_manager','home_director','compliance_manager','home_overseer']);
$fn$;
alter policy resident_insert_roles on public.resident
  with check ((select public.can_change_resident_records()));
