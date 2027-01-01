-- An Administrator Overseer reads and writes incident reports only for her own and covered homes.
--
-- WHY (read on live 2026-01-01 with read-only SELECTs): public.incident_report carries two permissive policies and no overseer rule:
-- incident_report_authenticated_all (FOR ALL, gated by can_use_incident_reports(), which includes home_overseer) and
-- incident_report_insert_any_role. So an overseer login could read, change or delete the incident reports of EVERY home through the API,
-- although residents, homes (facility / care_home), notes and documents are already locked to her own and covered homes. The screens
-- only ever ask for one home at a time, so nothing on screen showed it. Found while checking the LIC 624 generator.
--
-- WHAT IT DOES: ONE restrictive policy, the same shape as care_home_overseer_select_lock / resident_note_overseer_home_lock. A
-- restrictive policy is ANDed with the policies already there, so it only removes rows. It is true for every login that is not an
-- overseer (public.overseer_lock_applies()), so every other role keeps exactly what it has today. For an overseer a row passes only when
-- its care_home_id names a care_home row whose facility is one of her homes (overseer__home_ok(), which already counts covered homes
-- and the 7-day grace). Read, update, delete and insert are all covered (FOR ALL, USING + WITH CHECK).
--
-- REPORTS WITH NO HOME: incident_report.care_home_id is nullable text. Live 2026-01-01: 1 report in total, 0 with no home. A report with
-- no home (or an id that names no care_home row) is shown to NO overseer and cannot be filed by one; offices and executives still see it.
-- That is deliberate (fail closed): the overseer screen always sends the care_home id of the resident's home.
--
-- PAST RESIDENTS: the rule looks at the home only, never at the resident's status, so a report about a resident who has since been
-- discharged still shows for the home she covers (PR 2147).
--
-- No new table or grant. One SECURITY DEFINER helper, with PUBLIC and anon revoked. Billing objects are not touched.
-- ROLLBACK: supabase/rollbacks/20270105221500_rollback_incident_report_overseer_home_lock.sql
-- PROOF: bash scripts/verify-incident-overseer-home-lock-sql.sh (throwaway PostgreSQL, real anon / authenticated roles).
set local lock_timeout = '3s';

create or replace function public.overseer_incident_home_ok(p_care_home text)
returns boolean
language sql stable security definer
set search_path = public, pg_temp
as $$
  select p_care_home is not null and exists (
    select 1 from public.care_home ch
    where ch.id::text = p_care_home
      and public.overseer_home_facility_ok(ch.facility_id)
  )
$$;
revoke all on function public.overseer_incident_home_ok(text) from public, anon;
grant execute on function public.overseer_incident_home_ok(text) to authenticated, service_role;

drop policy if exists incident_report_overseer_home_lock on public.incident_report;
create policy incident_report_overseer_home_lock on public.incident_report as restrictive for all to authenticated
  using ((select not public.overseer_lock_applies()) or public.overseer_incident_home_ok(care_home_id))
  with check ((select not public.overseer_lock_applies()) or public.overseer_incident_home_ok(care_home_id));

notify pgrst, 'reload schema';
