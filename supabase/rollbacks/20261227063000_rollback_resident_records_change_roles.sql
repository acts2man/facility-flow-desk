-- Restores the 20261222150500 state: any active login with a role reads and writes these 13 tables.
do $$ declare t text; p text; begin
  foreach t in array array['resident','resident_alert','bed_lease_facility','resident_billing_flag','insurance_policy','resident_hold_event','assignment','bed','room','facility','care_home','facility_document','resident_document'] loop
    foreach p in array array[t||'_select_roles', t||'_insert_roles', t||'_update_roles', t||'_delete_roles'] loop
      execute format('drop policy if exists %I on public.%I', p, t);
    end loop;
  end loop;
end $$;
create policy authenticated_all on public.resident for all to authenticated using ((select public.can_file_incident_report())) with check ((select public.can_file_incident_report()));
create policy authenticated_all on public.resident_alert for all to authenticated using ((select public.can_file_incident_report())) with check ((select public.can_file_incident_report()));
create policy authenticated_all on public.bed_lease_facility for all to authenticated using ((select public.can_file_incident_report())) with check ((select public.can_file_incident_report()));
create policy authenticated_all on public.resident_billing_flag for all to authenticated using ((select public.can_file_incident_report())) with check ((select public.can_file_incident_report()));
create policy insurance_policy_authenticated_all on public.insurance_policy for all to authenticated using ((select public.can_file_incident_report())) with check ((select public.can_file_incident_report()));
create policy authenticated_all on public.resident_hold_event for all to authenticated using ((select public.can_file_incident_report())) with check ((select public.can_file_incident_report()));
create policy authenticated_all on public.assignment for all to authenticated using ((select public.can_file_incident_report())) with check ((select public.can_file_incident_report()));
create policy authenticated_all on public.bed for all to authenticated using ((select public.can_file_incident_report())) with check ((select public.can_file_incident_report()));
create policy authenticated_all on public.room for all to authenticated using ((select public.can_file_incident_report())) with check ((select public.can_file_incident_report()));
create policy authenticated_all on public.facility for all to authenticated using ((select public.can_file_incident_report())) with check ((select public.can_file_incident_report()));
create policy authenticated_all on public.care_home for all to authenticated using ((select public.can_file_incident_report())) with check ((select public.can_file_incident_report()));
create policy facility_document_authenticated_all on public.facility_document for all to authenticated using ((select public.can_file_incident_report())) with check ((select public.can_file_incident_report()));
create policy authenticated_all on public.resident_document for all to authenticated using ((select public.can_file_incident_report())) with check ((select public.can_file_incident_report()));
drop function if exists public.can_change_resident_records();
drop function if exists public.can_update_resident_row();
drop function if exists public.can_change_resident_finance();
drop function if exists public.can_change_resident_holds();
drop function if exists public.can_change_placement_records();
drop function if exists public.can_change_home_records();
drop function if exists public.can_add_resident_documents();
drop function if exists public.records_role_in(text[]);
