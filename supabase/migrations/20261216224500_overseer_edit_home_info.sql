-- Administrator Overseer: she may edit the contact-type facts of HER OWN homes (owner request 2026-12-16).
--
-- BEFORE: migration 20261203155000 gave care_home and facility one restrictive FOR ALL policy whose WITH CHECK was
-- "not an overseer", so an overseer could read her homes but every write was refused; the Overview tab was read only for her.
--
-- WHAT THIS DOES (only these three things):
--   1. Splits that restrictive policy per command on public.care_home and public.facility. Read: her homes only (unchanged).
--      UPDATE: allowed on her homes only. INSERT: still refused. DELETE: still refused (the *_overseer_no_delete policies are untouched).
--   2. A BEFORE UPDATE guard trigger on both tables. For a signed-in overseer it refuses (42501) any change to a column outside the
--      short list below, so the policy cannot be used to rename a home, change a license number, re-point facility_id, llc_id, etc.
--        care_home: admin_staff, address, notes, region          facility: phone, facility_email
--      Anyone who is not an overseer, SECURITY DEFINER functions, service_role and pg_cron are not touched (the guard acts only when
--      current_user = 'authenticated' and overseer_lock_applies() is true).
--   3. Adds facility.facility_email (nullable text). The Overview tab already had a "Facility Email" box that wrote a column which did
--      not exist (and a "Facility Phone" box that wrote facility_phone; the real column is facility.phone), so neither ever saved.
--
-- Not changed: overseer_lock_applies(), overseer__home_ok(), every other overseer lock, grants, facility_document, the facility
-- licence tables (still no access for her), name and care_home_license_number (read only for her).
-- ROLLBACK: supabase/rollbacks/20261216224500_rollback_overseer_edit_home_info.sql

alter table public.facility add column if not exists facility_email text;

-- 1. care_home -------------------------------------------------------------------------------------------------------------
drop policy if exists care_home_overseer_home_lock on public.care_home;
drop policy if exists care_home_overseer_select_lock on public.care_home;
create policy care_home_overseer_select_lock on public.care_home as restrictive for select to authenticated
  using (not (select public.overseer_lock_applies()) or public.overseer_home_facility_ok(facility_id));
drop policy if exists care_home_overseer_insert_lock on public.care_home;
create policy care_home_overseer_insert_lock on public.care_home as restrictive for insert to authenticated
  with check (not (select public.overseer_lock_applies()));
drop policy if exists care_home_overseer_update_lock on public.care_home;
create policy care_home_overseer_update_lock on public.care_home as restrictive for update to authenticated
  using (not (select public.overseer_lock_applies()) or public.overseer_home_facility_ok(facility_id))
  with check (not (select public.overseer_lock_applies()) or public.overseer_home_facility_ok(facility_id));

-- 2. facility --------------------------------------------------------------------------------------------------------------
drop policy if exists facility_overseer_home_lock on public.facility;
drop policy if exists facility_overseer_select_lock on public.facility;
create policy facility_overseer_select_lock on public.facility as restrictive for select to authenticated
  using (not (select public.overseer_lock_applies()) or public.overseer_home_facility_ok(id));
drop policy if exists facility_overseer_insert_lock on public.facility;
create policy facility_overseer_insert_lock on public.facility as restrictive for insert to authenticated
  with check (not (select public.overseer_lock_applies()));
drop policy if exists facility_overseer_update_lock on public.facility;
create policy facility_overseer_update_lock on public.facility as restrictive for update to authenticated
  using (not (select public.overseer_lock_applies()) or public.overseer_home_facility_ok(id))
  with check (not (select public.overseer_lock_applies()) or public.overseer_home_facility_ok(id));

-- 3. column guard ----------------------------------------------------------------------------------------------------------
-- SECURITY INVOKER on purpose: it only compares OLD and NEW and asks the (already granted) lock function.
create or replace function public.overseer_home_info_column_guard() returns trigger
language plpgsql set search_path = public, pg_temp as $$
declare
  v_allowed text[] := case tg_table_name
    when 'care_home' then array['admin_staff', 'address', 'notes', 'region']
    when 'facility'  then array['phone', 'facility_email']
    else array[]::text[] end;
begin
  if current_user = 'authenticated' and (select public.overseer_lock_applies()) then
    if (to_jsonb(new) - v_allowed - 'updated_at') is distinct from (to_jsonb(old) - v_allowed - 'updated_at') then
      raise exception 'An Administrator Overseer may change only: %', array_to_string(v_allowed, ', ')
        using errcode = '42501';
    end if;
  end if;
  return new;
end $$;

drop trigger if exists trg_care_home_overseer_column_guard on public.care_home;
create trigger trg_care_home_overseer_column_guard before update on public.care_home
  for each row execute function public.overseer_home_info_column_guard();
drop trigger if exists trg_facility_overseer_column_guard on public.facility;
create trigger trg_facility_overseer_column_guard before update on public.facility
  for each row execute function public.overseer_home_info_column_guard();
