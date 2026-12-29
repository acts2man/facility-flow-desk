-- Resident records, placements and homes: who may CHANGE them (owner answer to Q38, 2026-12-26).
-- Before (20261222150500): every active login with a functional role could read AND write these 13 tables.
-- Now READ is unchanged (any active login with a role: caregivers, overseers and every office seat still read, because
-- their screens list residents, beds and homes). WRITE is limited by table group; a backup role (additional_roles) counts.
--   residents, resident alerts, bed-lease homes ... resident_services_coordinator, accounting_manager, executive_director,
--        app_manager, office_manager, home_director, compliance_manager (Team Lead)
--   resident update only ... the same plus placement_agent (the Assignments page re-syncs the resident after a placement)
--   billing flags, insurance policies ... resident_services_coordinator, accounting_manager, executive_director, app_manager
--   hold events ... the resident seats plus home_admin (hold dialogs)
--   assignments, beds ... the resident seats plus placement_agent (reservations) and home_overseer
--   rooms, facilities, care homes, facility documents ... the resident seats plus home_overseer
--   resident documents: INSERT = resident seats plus home_overseer (Compliance tab upload); UPDATE / DELETE = resident seats
-- Overseers keep exactly what their existing restrictive home policies allow (own homes only, picture/photo-type
-- documents only on insert, no delete); this file adds no overseer right those policies did not already bound.
-- The SECURITY INVOKER procedures activate_resident, discharge_resident, transfer_resident, swap_resident_bed_assignments,
-- convert_to_resident and sync_resident_from_assignment write these tables as the caller, so only the seats above can run them.
-- anon, inactive and role-less logins: nothing.

create or replace function public.records_role_in(p_roles text[])
returns boolean language sql stable security definer set search_path = public, pg_temp as $$
  select exists (
    select 1
      from public.user_profile up
      join public.functional_assignment fa on lower(fa.user_email) = lower(up.email)
     where up.id = auth.uid() and up.is_active
       and (public.normalize_role(fa.assigned_role) = any (p_roles)
         or exists (select 1 from jsonb_array_elements_text(coalesce(fa.additional_roles,'[]'::jsonb)) ar
                     where public.normalize_role(ar) = any (p_roles)))
  );
$$;
revoke all on function public.records_role_in(text[]) from public, anon;
grant execute on function public.records_role_in(text[]) to authenticated, service_role;

-- residents, alerts, bed-lease homes
create or replace function public.can_change_resident_records()
returns boolean language sql stable security definer set search_path = public, pg_temp as $$
  select public.records_role_in(array['resident_services_coordinator','accounting_manager','executive_director','app_manager','office_manager','home_director','compliance_manager']);
$$;
revoke all on function public.can_change_resident_records() from public, anon;
grant execute on function public.can_change_resident_records() to authenticated, service_role;

-- resident UPDATE (adds placement agents)
create or replace function public.can_update_resident_row()
returns boolean language sql stable security definer set search_path = public, pg_temp as $$
  select public.records_role_in(array['resident_services_coordinator','accounting_manager','executive_director','app_manager','office_manager','home_director','compliance_manager','placement_agent']);
$$;
revoke all on function public.can_update_resident_row() from public, anon;
grant execute on function public.can_update_resident_row() to authenticated, service_role;

-- billing flags, insurance policies
create or replace function public.can_change_resident_finance()
returns boolean language sql stable security definer set search_path = public, pg_temp as $$
  select public.records_role_in(array['resident_services_coordinator','accounting_manager','executive_director','app_manager']);
$$;
revoke all on function public.can_change_resident_finance() from public, anon;
grant execute on function public.can_change_resident_finance() to authenticated, service_role;

-- hold events
create or replace function public.can_change_resident_holds()
returns boolean language sql stable security definer set search_path = public, pg_temp as $$
  select public.records_role_in(array['resident_services_coordinator','accounting_manager','executive_director','app_manager','office_manager','home_director','compliance_manager','home_admin']);
$$;
revoke all on function public.can_change_resident_holds() from public, anon;
grant execute on function public.can_change_resident_holds() to authenticated, service_role;

-- assignments, beds
create or replace function public.can_change_placement_records()
returns boolean language sql stable security definer set search_path = public, pg_temp as $$
  select public.records_role_in(array['resident_services_coordinator','accounting_manager','executive_director','app_manager','office_manager','home_director','compliance_manager','placement_agent','home_overseer']);
$$;
revoke all on function public.can_change_placement_records() from public, anon;
grant execute on function public.can_change_placement_records() to authenticated, service_role;

-- rooms, facilities, care homes, facility documents
create or replace function public.can_change_home_records()
returns boolean language sql stable security definer set search_path = public, pg_temp as $$
  select public.records_role_in(array['resident_services_coordinator','accounting_manager','executive_director','app_manager','office_manager','home_director','compliance_manager','home_overseer']);
$$;
revoke all on function public.can_change_home_records() from public, anon;
grant execute on function public.can_change_home_records() to authenticated, service_role;

-- resident document INSERT
create or replace function public.can_add_resident_documents()
returns boolean language sql stable security definer set search_path = public, pg_temp as $$
  select public.records_role_in(array['resident_services_coordinator','accounting_manager','executive_director','app_manager','office_manager','home_director','compliance_manager','home_overseer']);
$$;
revoke all on function public.can_add_resident_documents() from public, anon;
grant execute on function public.can_add_resident_documents() to authenticated, service_role;

-- one policy per command; the read policy keeps the existing gate
drop policy if exists authenticated_all on public.resident;
create policy resident_select_roles on public.resident for select to authenticated using ((select public.can_file_incident_report()));
create policy resident_insert_roles on public.resident for insert to authenticated with check ((select public.can_change_resident_records()));
create policy resident_update_roles on public.resident for update to authenticated using ((select public.can_update_resident_row())) with check ((select public.can_update_resident_row()));
create policy resident_delete_roles on public.resident for delete to authenticated using ((select public.can_change_resident_records()));
drop policy if exists authenticated_all on public.resident_alert;
create policy resident_alert_select_roles on public.resident_alert for select to authenticated using ((select public.can_file_incident_report()));
create policy resident_alert_insert_roles on public.resident_alert for insert to authenticated with check ((select public.can_change_resident_records()));
create policy resident_alert_update_roles on public.resident_alert for update to authenticated using ((select public.can_change_resident_records())) with check ((select public.can_change_resident_records()));
create policy resident_alert_delete_roles on public.resident_alert for delete to authenticated using ((select public.can_change_resident_records()));
drop policy if exists authenticated_all on public.bed_lease_facility;
create policy bed_lease_facility_select_roles on public.bed_lease_facility for select to authenticated using ((select public.can_file_incident_report()));
create policy bed_lease_facility_insert_roles on public.bed_lease_facility for insert to authenticated with check ((select public.can_change_resident_records()));
create policy bed_lease_facility_update_roles on public.bed_lease_facility for update to authenticated using ((select public.can_change_resident_records())) with check ((select public.can_change_resident_records()));
create policy bed_lease_facility_delete_roles on public.bed_lease_facility for delete to authenticated using ((select public.can_change_resident_records()));
drop policy if exists authenticated_all on public.resident_billing_flag;
create policy resident_billing_flag_select_roles on public.resident_billing_flag for select to authenticated using ((select public.can_file_incident_report()));
create policy resident_billing_flag_insert_roles on public.resident_billing_flag for insert to authenticated with check ((select public.can_change_resident_finance()));
create policy resident_billing_flag_update_roles on public.resident_billing_flag for update to authenticated using ((select public.can_change_resident_finance())) with check ((select public.can_change_resident_finance()));
create policy resident_billing_flag_delete_roles on public.resident_billing_flag for delete to authenticated using ((select public.can_change_resident_finance()));
drop policy if exists insurance_policy_authenticated_all on public.insurance_policy;
create policy insurance_policy_select_roles on public.insurance_policy for select to authenticated using ((select public.can_file_incident_report()));
create policy insurance_policy_insert_roles on public.insurance_policy for insert to authenticated with check ((select public.can_change_resident_finance()));
create policy insurance_policy_update_roles on public.insurance_policy for update to authenticated using ((select public.can_change_resident_finance())) with check ((select public.can_change_resident_finance()));
create policy insurance_policy_delete_roles on public.insurance_policy for delete to authenticated using ((select public.can_change_resident_finance()));
drop policy if exists authenticated_all on public.resident_hold_event;
create policy resident_hold_event_select_roles on public.resident_hold_event for select to authenticated using ((select public.can_file_incident_report()));
create policy resident_hold_event_insert_roles on public.resident_hold_event for insert to authenticated with check ((select public.can_change_resident_holds()));
create policy resident_hold_event_update_roles on public.resident_hold_event for update to authenticated using ((select public.can_change_resident_holds())) with check ((select public.can_change_resident_holds()));
create policy resident_hold_event_delete_roles on public.resident_hold_event for delete to authenticated using ((select public.can_change_resident_holds()));
drop policy if exists authenticated_all on public.assignment;
create policy assignment_select_roles on public.assignment for select to authenticated using ((select public.can_file_incident_report()));
create policy assignment_insert_roles on public.assignment for insert to authenticated with check ((select public.can_change_placement_records()));
create policy assignment_update_roles on public.assignment for update to authenticated using ((select public.can_change_placement_records())) with check ((select public.can_change_placement_records()));
create policy assignment_delete_roles on public.assignment for delete to authenticated using ((select public.can_change_placement_records()));
drop policy if exists authenticated_all on public.bed;
create policy bed_select_roles on public.bed for select to authenticated using ((select public.can_file_incident_report()));
create policy bed_insert_roles on public.bed for insert to authenticated with check ((select public.can_change_placement_records()));
create policy bed_update_roles on public.bed for update to authenticated using ((select public.can_change_placement_records())) with check ((select public.can_change_placement_records()));
create policy bed_delete_roles on public.bed for delete to authenticated using ((select public.can_change_placement_records()));
drop policy if exists authenticated_all on public.room;
create policy room_select_roles on public.room for select to authenticated using ((select public.can_file_incident_report()));
create policy room_insert_roles on public.room for insert to authenticated with check ((select public.can_change_home_records()));
create policy room_update_roles on public.room for update to authenticated using ((select public.can_change_home_records())) with check ((select public.can_change_home_records()));
create policy room_delete_roles on public.room for delete to authenticated using ((select public.can_change_home_records()));
drop policy if exists authenticated_all on public.facility;
create policy facility_select_roles on public.facility for select to authenticated using ((select public.can_file_incident_report()));
create policy facility_insert_roles on public.facility for insert to authenticated with check ((select public.can_change_home_records()));
create policy facility_update_roles on public.facility for update to authenticated using ((select public.can_change_home_records())) with check ((select public.can_change_home_records()));
create policy facility_delete_roles on public.facility for delete to authenticated using ((select public.can_change_home_records()));
drop policy if exists authenticated_all on public.care_home;
create policy care_home_select_roles on public.care_home for select to authenticated using ((select public.can_file_incident_report()));
create policy care_home_insert_roles on public.care_home for insert to authenticated with check ((select public.can_change_home_records()));
create policy care_home_update_roles on public.care_home for update to authenticated using ((select public.can_change_home_records())) with check ((select public.can_change_home_records()));
create policy care_home_delete_roles on public.care_home for delete to authenticated using ((select public.can_change_home_records()));
drop policy if exists facility_document_authenticated_all on public.facility_document;
create policy facility_document_select_roles on public.facility_document for select to authenticated using ((select public.can_file_incident_report()));
create policy facility_document_insert_roles on public.facility_document for insert to authenticated with check ((select public.can_change_home_records()));
create policy facility_document_update_roles on public.facility_document for update to authenticated using ((select public.can_change_home_records())) with check ((select public.can_change_home_records()));
create policy facility_document_delete_roles on public.facility_document for delete to authenticated using ((select public.can_change_home_records()));
drop policy if exists authenticated_all on public.resident_document;
create policy resident_document_select_roles on public.resident_document for select to authenticated using ((select public.can_file_incident_report()));
create policy resident_document_insert_roles on public.resident_document for insert to authenticated with check ((select public.can_add_resident_documents()));
create policy resident_document_update_roles on public.resident_document for update to authenticated using ((select public.can_change_resident_records())) with check ((select public.can_change_resident_records()));
create policy resident_document_delete_roles on public.resident_document for delete to authenticated using ((select public.can_change_resident_records()));
