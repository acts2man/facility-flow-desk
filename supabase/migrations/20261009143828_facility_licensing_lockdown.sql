-- ─────────────────────────────────────────────────────────────────────────────
-- Facility licensing lockdown — the OLDER care-home licensing tables.
--
-- Before this, all six tables below had one policy `<table>_authenticated_all`
-- (FOR ALL TO authenticated USING true), so every signed-in user could read
-- and write them, and anon held full table grants.
--
-- WHO — ONE rule for read AND write on all of it:
--   is_facility_licensing_access(): active user whose PRIMARY functional role
--     is executive_director, app_manager, home_director, compliance_manager or
--     office_manager. By ROLE, never by person. Modeled on
--     is_licensing_access() (same user_profile + functional_assignment join and
--     is_active check) but a SEPARATE function: it neither calls nor changes
--     is_licensing_access(), is_legal_exec() or is_exec_projects_access(), and
--     no #903 licensing_* object is touched here.
--
-- WHAT:
--   facility_license              — whole table (incl. PIN, portal login and
--                                   security-answer columns; no column split).
--   facility_licensing_visit,
--   facility_licensing_allegation,
--   facility_licensing_deficiency,
--   facility_licensing_penalty    — whole table.
--     For these five, `<table>_authenticated_all` is replaced by one policy
--     `<table>_facility_licensing_access`.
--   facility_document             — ONLY rows with entity_type = 'licensing_visit'.
--     The existing permissive policy stays as is; a RESTRICTIVE policy is
--     added that is true for every other entity_type, so every other document
--     behaves exactly as before.
--   storage.objects, bucket facility-documents — ONLY objects whose second
--     path segment is 'licensing_visit'. The app writes every facility document
--     to `<facility_id>/<entity_type>/<random>-<file>` (buildStoragePath in
--     src/lib/facilityDocumentsData.js), so that folder is exactly the
--     licensing-visit scans. Same RESTRICTIVE pattern: every other object, and
--     every other bucket, is unaffected.
--
-- ANON: every grant on the six public tables is revoked from anon. (RLS
-- already gave anon nothing — every policy is TO authenticated — this removes
-- the grants too.) Nothing else changes.
-- ─────────────────────────────────────────────────────────────────────────────

-- ── 1. The predicate ────────────────────────────────────────────────────────

create or replace function public.is_facility_licensing_access()
returns boolean
language sql
stable
security definer
set search_path = public, pg_temp
as $$
  select exists (
    select 1
    from public.user_profile up
    join public.functional_assignment fa on lower(fa.user_email) = lower(up.email)
    where up.id = auth.uid()
      and up.is_active
      and fa.assigned_role in (
        'executive_director', 'app_manager', 'home_director',
        'compliance_manager', 'office_manager'
      )
  );
$$;
comment on function public.is_facility_licensing_access() is
  'Care-home licensing gate (facility_license, facility_licensing_visit/_allegation/_deficiency/_penalty, licensing_visit documents and their facility-documents objects): active user whose PRIMARY functional role is executive_director, app_manager, home_director, compliance_manager or office_manager. Separate from is_licensing_access() (#903). Client twin: canViewFacilityLicensing().';
revoke all on function public.is_facility_licensing_access() from public, anon;
grant execute on function public.is_facility_licensing_access() to authenticated;

-- ── 2. The five whole tables ────────────────────────────────────────────────

drop policy if exists facility_license_authenticated_all on public.facility_license;
create policy facility_license_facility_licensing_access on public.facility_license
  for all to authenticated
  using (public.is_facility_licensing_access())
  with check (public.is_facility_licensing_access());

drop policy if exists facility_licensing_visit_authenticated_all on public.facility_licensing_visit;
create policy facility_licensing_visit_facility_licensing_access on public.facility_licensing_visit
  for all to authenticated
  using (public.is_facility_licensing_access())
  with check (public.is_facility_licensing_access());

drop policy if exists facility_licensing_allegation_authenticated_all on public.facility_licensing_allegation;
create policy facility_licensing_allegation_facility_licensing_access on public.facility_licensing_allegation
  for all to authenticated
  using (public.is_facility_licensing_access())
  with check (public.is_facility_licensing_access());

drop policy if exists facility_licensing_deficiency_authenticated_all on public.facility_licensing_deficiency;
create policy facility_licensing_deficiency_facility_licensing_access on public.facility_licensing_deficiency
  for all to authenticated
  using (public.is_facility_licensing_access())
  with check (public.is_facility_licensing_access());

drop policy if exists facility_licensing_penalty_authenticated_all on public.facility_licensing_penalty;
create policy facility_licensing_penalty_facility_licensing_access on public.facility_licensing_penalty
  for all to authenticated
  using (public.is_facility_licensing_access())
  with check (public.is_facility_licensing_access());

-- ── 3. facility_document: licensing_visit rows only ─────────────────────────

drop policy if exists facility_document_licensing_visit_access on public.facility_document;
create policy facility_document_licensing_visit_access on public.facility_document
  as restrictive
  for all to authenticated
  using (entity_type is distinct from 'licensing_visit' or public.is_facility_licensing_access())
  with check (entity_type is distinct from 'licensing_visit' or public.is_facility_licensing_access());

-- ── 4. facility-documents bucket: the licensing_visit folder only ───────────

drop policy if exists facility_documents_licensing_visit_access on storage.objects;
create policy facility_documents_licensing_visit_access on storage.objects
  as restrictive
  for all to authenticated
  using (
    bucket_id is distinct from 'facility-documents'
    or (storage.foldername(name))[2] is distinct from 'licensing_visit'
    or public.is_facility_licensing_access()
  )
  with check (
    bucket_id is distinct from 'facility-documents'
    or (storage.foldername(name))[2] is distinct from 'licensing_visit'
    or public.is_facility_licensing_access()
  );

-- ── 5. anon ─────────────────────────────────────────────────────────────────

revoke all on table public.facility_license              from anon;
revoke all on table public.facility_licensing_visit      from anon;
revoke all on table public.facility_licensing_allegation from anon;
revoke all on table public.facility_licensing_deficiency from anon;
revoke all on table public.facility_licensing_penalty    from anon;
revoke all on table public.facility_document             from anon;
