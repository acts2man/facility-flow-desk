-- lead: who reads and who changes it (owner answer to Q40, 2026-12-26).
-- Before: any active login with a functional role read and wrote every lead (20261222140500).
-- Read:  placement_agent, resident_services_coordinator, executive_director, app_manager, office_manager,
--        plus Team Leads (compliance_manager), Home Directors (home_director) and accounting_manager (backs up the RSC).
-- Write: placement_agent, resident_services_coordinator, executive_director, app_manager, office_manager.
--        Team Leads, Home Directors and accounting_manager read only.
-- Backup roles count: a role held in additional_roles counts like the primary role (an accountant who also holds
-- resident_services_coordinator as a backup gets what that role gets).
-- Also kept read-only: the seats in can_generate_lead_packet() (accounting_manager, home_director, home_overseer and the
-- pipeline seats), because the Document Generators lead picker reads leads for them (owner decision 2026-12-15).
-- Kept from can_access_pipeline(): a "Placement" tab grant and a platform admin with no functional role.
-- anon, inactive and role-less logins: nothing. Every other table, trigger and lead_status_check is unchanged.
-- Policies: the one FOR ALL policy is replaced by one policy per command, so read and write are separately legible.

create or replace function public.can_read_leads()
returns boolean language sql stable security definer set search_path = public, pg_temp as $$
  select exists (
    select 1
      from public.user_profile up
      left join public.functional_assignment fa on lower(fa.user_email) = lower(up.email)
     where up.id = auth.uid() and up.is_active
       and (
            public.normalize_role(fa.assigned_role) = any (array['placement_agent','resident_services_coordinator','executive_director','app_manager','office_manager','compliance_manager','home_director','accounting_manager'])
         or exists (select 1 from jsonb_array_elements_text(coalesce(fa.additional_roles,'[]'::jsonb)) ar
                     where public.normalize_role(ar) = any (array['placement_agent','resident_services_coordinator','executive_director','app_manager','office_manager','compliance_manager','home_director','accounting_manager']))
         or coalesce(up.tab_access,'[]'::jsonb) ? 'Placement'
         or (fa.assigned_role is null and up.role = 'admin')
       )
  )
  -- Document Generators lead picker (owner decision 2026-12-15, 20261216082000): the seats that may generate a
  -- lead's admission packet (including Administrator Overseers) must still be able to list leads. Read only.
  or public.can_generate_lead_packet();
$$;

create or replace function public.can_write_leads()
returns boolean language sql stable security definer set search_path = public, pg_temp as $$
  select exists (
    select 1
      from public.user_profile up
      left join public.functional_assignment fa on lower(fa.user_email) = lower(up.email)
     where up.id = auth.uid() and up.is_active
       and (
            public.normalize_role(fa.assigned_role) = any (array['placement_agent','resident_services_coordinator','executive_director','app_manager','office_manager'])
         or exists (select 1 from jsonb_array_elements_text(coalesce(fa.additional_roles,'[]'::jsonb)) ar
                     where public.normalize_role(ar) = any (array['placement_agent','resident_services_coordinator','executive_director','app_manager','office_manager']))
         or coalesce(up.tab_access,'[]'::jsonb) ? 'Placement'
         or (fa.assigned_role is null and up.role = 'admin')
       )
  );
$$;

revoke all on function public.can_read_leads() from public, anon;
revoke all on function public.can_write_leads() from public, anon;
grant execute on function public.can_read_leads() to authenticated, service_role;
grant execute on function public.can_write_leads() to authenticated, service_role;

drop policy if exists authenticated_all on public.lead;
create policy lead_select_readers on public.lead for select to authenticated
  using ((select public.can_read_leads()));
create policy lead_insert_writers on public.lead for insert to authenticated
  with check ((select public.can_write_leads()));
create policy lead_update_writers on public.lead for update to authenticated
  using ((select public.can_write_leads())) with check ((select public.can_write_leads()));
create policy lead_delete_writers on public.lead for delete to authenticated
  using ((select public.can_write_leads()));

-- support_ticket / ticket_* (owner answer to Q45: OK as built in 20261222...): the support-staff arm of
-- can_manage_support_tickets() now also counts a role held as a backup (additional_roles). No login holds one of
-- these four as a backup today, so nobody gains or loses access on the day this applies.
create or replace function public.can_manage_support_tickets()
returns boolean language sql stable security definer set search_path = public, pg_temp as $$
  select public.support_can_access_internal_notes()
    or exists (
      select 1 from public.user_profile up
      join public.functional_assignment fa on lower(fa.user_email) = lower(up.email)
      where up.id = auth.uid() and up.is_active
        and (
             fa.assigned_role in ('executive_director','app_manager','office_manager','it_department')
          or exists (select 1 from jsonb_array_elements_text(coalesce(fa.additional_roles,'[]'::jsonb)) ar
                      where ar in ('executive_director','app_manager','office_manager','it_department'))
        )
    );
$$;

revoke all on function public.can_manage_support_tickets() from public, anon;
grant execute on function public.can_manage_support_tickets() to authenticated, service_role;
