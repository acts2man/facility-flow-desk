-- Rolls back 20261227050000_lead_read_write_roles.sql: lead returns to the single active-role-holder policy
-- (the state set by 20261222140500) and can_manage_support_tickets() to primary-role-only.
drop policy if exists lead_select_readers on public.lead;
drop policy if exists lead_insert_writers on public.lead;
drop policy if exists lead_update_writers on public.lead;
drop policy if exists lead_delete_writers on public.lead;
create policy authenticated_all on public.lead for all to authenticated
  using ((select public.can_file_incident_report())) with check ((select public.can_file_incident_report()));
drop function if exists public.can_read_leads();
drop function if exists public.can_write_leads();
create or replace function public.can_manage_support_tickets()
returns boolean language sql stable security definer set search_path = public, pg_temp as $$
  select public.support_can_access_internal_notes()
    or exists (
      select 1 from public.user_profile up
      join public.functional_assignment fa on lower(fa.user_email) = lower(up.email)
      where up.id = auth.uid() and up.is_active
        and fa.assigned_role in ('executive_director','app_manager','office_manager','it_department')
    );
$$;
