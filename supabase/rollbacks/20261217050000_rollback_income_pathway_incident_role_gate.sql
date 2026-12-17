drop policy if exists incident_report_insert_any_role on public.incident_report;
drop policy if exists income_pathway_select_resident_readers on public.income_pathway;
drop policy if exists income_pathway_step_select_resident_readers on public.income_pathway_step;
alter policy incident_report_authenticated_all on public.incident_report using (true) with check (true);
alter policy authenticated_all on public.income_pathway using (true) with check (true);
alter policy authenticated_all on public.income_pathway_step using (true) with check (true);
drop function if exists public.can_manage_income_pathways();
drop function if exists public.can_use_incident_reports();
drop function if exists public.can_file_incident_report();
