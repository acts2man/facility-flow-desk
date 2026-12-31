-- Incident reports on the resident's record (Diana's request, 2026-12-30).
-- incident_report already names ONE resident (client_profile_id). Two additive columns:
--   involved_resident_ids: other residents the same report is about (resident ids as text, like client_profile_id)
--   scan_files: scanned / signed copies attached to the report ([{file_url, name, uploaded_at}])
-- No policy, grant or trigger changes: who can read / update incident reports stays exactly as set by
-- 20261217050000 (home_director, compliance_manager, executive_director, app_manager, office_manager, home_overseer;
-- insert open to any active login with a role). Nothing dropped; existing rows (0 on live 2026-12-31) get the defaults.
set local lock_timeout = '3s';

alter table public.incident_report
  add column if not exists involved_resident_ids text[] not null default '{}',
  add column if not exists scan_files jsonb not null default '[]'::jsonb;

create index if not exists incident_report_involved_resident_ids_gin
  on public.incident_report using gin (involved_resident_ids);
