-- Restores the 20261203155000 policies (restrictive FOR ALL, write refused for an overseer). Leaves facility.facility_email in place.
drop trigger if exists trg_care_home_overseer_column_guard on public.care_home;
drop trigger if exists trg_facility_overseer_column_guard on public.facility;
drop function if exists public.overseer_home_info_column_guard();
drop policy if exists care_home_overseer_select_lock on public.care_home;
drop policy if exists care_home_overseer_insert_lock on public.care_home;
drop policy if exists care_home_overseer_update_lock on public.care_home;
drop policy if exists facility_overseer_select_lock on public.facility;
drop policy if exists facility_overseer_insert_lock on public.facility;
drop policy if exists facility_overseer_update_lock on public.facility;
create policy care_home_overseer_home_lock on public.care_home as restrictive for all to authenticated
  using (not (select public.overseer_lock_applies()) or public.overseer_home_facility_ok(facility_id))
  with check (not (select public.overseer_lock_applies()));
create policy facility_overseer_home_lock on public.facility as restrictive for all to authenticated
  using (not (select public.overseer_lock_applies()) or public.overseer_home_facility_ok(id))
  with check (not (select public.overseer_lock_applies()));
