-- Private buckets: the owner's role decisions of 2026-12-13 for discharge-paperwork and communication-attachments (policies only).
--
-- WHAT THE OWNER DECIDED (2026-12-13) AND WHAT THIS CHANGES
--   home_admin (incl. legacy care_home_admin)  full READ / ADD / REPLACE on discharge-paperwork and communication-attachments.
--                                              (Delete is not in the decision and stays with today's seats.)
--   home_overseer                              keeps READING communication-attachments (PR A's list had dropped her). Still no add / replace /
--                                              delete there (the overseer lock refuses it), and still nothing in discharge-paperwork.
--   caregiver, care_home_staff (-> caregiver)  locked out of communications and discharge papers for now. UNCHANGED: they are in neither list.
--                                              They KEEP resident-photos (already in PR A's lists; re-proved below).
--   home_admin reading care-home-files         every NON-staff object is already readable by any active login (PR A, unchanged), so she reads
--                                              them all; staff documents stay with can_use_staff_files() (she is not on that list). Re-proved below.
--   Adding a checklist / to-do photo under care-home/<id>/ is the separate helper in 20261212194750 (PR #1500, ON HOLD by the owner until the Checklist / To-Do tabs are fixed). Not repeated here.
--
-- HOW: three small SECURITY DEFINER gates, each one `existing gate OR batch_c_seat(array[...])`, so a role is one word in one place.
--   storage_can_read_communications()   = storage_can_use_communications() OR home_admin OR home_overseer
--   storage_can_write_communications()  = storage_can_use_communications() OR home_admin           (add + replace)
--   storage_can_use_discharge_paperwork() = can_open_resident_records() OR home_admin              (read + add + replace)
-- The communications / discharge select, insert and update policies call these. The DELETE policies are not touched (still
-- storage_can_use_communications() / can_open_resident_records()). storage_can_use_communications() and can_open_resident_records() are
-- NOT edited: the second is shared with resident-document screens and must not gain home_admin.
-- No bucket is made private here; no table, grant or other policy changes. WHO READS / WRITES: see above; the proof lists every seat.
-- MERGE ORDER: stamped 20261213063200, above the live ledger max read 2026-12-13 (20261213063000) and above #1499's 20261213063100, so it must be
--   applied after #1499 (which appends pg_temp to every definer function by rule; the three gates here already end in pg_temp) and BEFORE the four
--   flips, #1480 / #1481 / #1485 / #1490 (20261213063300 - 20261213063600). Re-read the ledger max right before merging (section 0A rule 3).
-- ROLLBACK: supabase/rollbacks/20261213063200_rollback_private_bucket_role_rules_home_admin_overseer.sql
-- PROOF: supabase/tests/private_bucket_role_rules/ (rolled-back batch).

do $$
begin
  if to_regprocedure('public.storage_can_use_communications()') is null or to_regprocedure('public.storage_is_active_login()') is null then
    raise exception 'private-buckets policies (20261212194700) must be applied first';
  end if;
end $$;

create or replace function public.storage_can_read_communications()
returns boolean language sql stable security definer set search_path to 'public', 'pg_temp' as $$
  select public.storage_can_use_communications()
      or public.batch_c_seat(array['home_admin','home_overseer'], array[]::text[]);
$$;

create or replace function public.storage_can_write_communications()
returns boolean language sql stable security definer set search_path to 'public', 'pg_temp' as $$
  select public.storage_can_use_communications()
      or public.batch_c_seat(array['home_admin'], array[]::text[]);
$$;

create or replace function public.storage_can_use_discharge_paperwork()
returns boolean language sql stable security definer set search_path to 'public', 'pg_temp' as $$
  select public.can_open_resident_records()
      or public.batch_c_seat(array['home_admin'], array[]::text[]);
$$;

revoke all on function public.storage_can_read_communications() from public, anon;
revoke all on function public.storage_can_write_communications() from public, anon;
revoke all on function public.storage_can_use_discharge_paperwork() from public, anon;
grant execute on function public.storage_can_read_communications() to authenticated, service_role;
grant execute on function public.storage_can_write_communications() to authenticated, service_role;
grant execute on function public.storage_can_use_discharge_paperwork() to authenticated, service_role;

-- communication-attachments: read = read gate; add / replace = write gate; delete untouched.
drop policy if exists private_buckets_comm_attachments_select on storage.objects;
drop policy if exists private_buckets_comm_attachments_insert on storage.objects;
drop policy if exists private_buckets_comm_attachments_update on storage.objects;
create policy private_buckets_comm_attachments_select on storage.objects for select to authenticated
  using (bucket_id = 'communication-attachments' and (select public.storage_can_read_communications()));
create policy private_buckets_comm_attachments_insert on storage.objects for insert to authenticated
  with check (bucket_id = 'communication-attachments' and (select public.storage_can_write_communications()));
create policy private_buckets_comm_attachments_update on storage.objects for update to authenticated
  using (bucket_id = 'communication-attachments' and (select public.storage_can_write_communications()))
  with check (bucket_id = 'communication-attachments' and (select public.storage_can_write_communications()));

-- discharge-paperwork: read / add / replace = the discharge gate; delete untouched.
drop policy if exists private_buckets_discharge_paperwork_select on storage.objects;
drop policy if exists private_buckets_discharge_paperwork_insert on storage.objects;
drop policy if exists private_buckets_discharge_paperwork_update on storage.objects;
create policy private_buckets_discharge_paperwork_select on storage.objects for select to authenticated
  using (bucket_id = 'discharge-paperwork' and (select public.storage_can_use_discharge_paperwork()));
create policy private_buckets_discharge_paperwork_insert on storage.objects for insert to authenticated
  with check (bucket_id = 'discharge-paperwork' and (select public.storage_can_use_discharge_paperwork()));
create policy private_buckets_discharge_paperwork_update on storage.objects for update to authenticated
  using (bucket_id = 'discharge-paperwork' and (select public.storage_can_use_discharge_paperwork()))
  with check (bucket_id = 'discharge-paperwork' and (select public.storage_can_use_discharge_paperwork()));

notify pgrst, 'reload schema';
