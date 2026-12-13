-- Rollback for 20261212194760_private_bucket_role_rules_home_admin_overseer.sql. Run by hand; never in supabase/migrations.
-- Puts the communications and discharge select / insert / update policies back on PR A's gates, then drops the three new gates.
drop policy if exists private_buckets_comm_attachments_select on storage.objects;
drop policy if exists private_buckets_comm_attachments_insert on storage.objects;
drop policy if exists private_buckets_comm_attachments_update on storage.objects;
create policy private_buckets_comm_attachments_select on storage.objects for select to authenticated
  using (bucket_id = 'communication-attachments' and (select public.storage_can_use_communications()));
create policy private_buckets_comm_attachments_insert on storage.objects for insert to authenticated
  with check (bucket_id = 'communication-attachments' and (select public.storage_can_use_communications()));
create policy private_buckets_comm_attachments_update on storage.objects for update to authenticated
  using (bucket_id = 'communication-attachments' and (select public.storage_can_use_communications()))
  with check (bucket_id = 'communication-attachments' and (select public.storage_can_use_communications()));

drop policy if exists private_buckets_discharge_paperwork_select on storage.objects;
drop policy if exists private_buckets_discharge_paperwork_insert on storage.objects;
drop policy if exists private_buckets_discharge_paperwork_update on storage.objects;
create policy private_buckets_discharge_paperwork_select on storage.objects for select to authenticated
  using (bucket_id = 'discharge-paperwork' and (select public.can_open_resident_records()));
create policy private_buckets_discharge_paperwork_insert on storage.objects for insert to authenticated
  with check (bucket_id = 'discharge-paperwork' and (select public.can_open_resident_records()));
create policy private_buckets_discharge_paperwork_update on storage.objects for update to authenticated
  using (bucket_id = 'discharge-paperwork' and (select public.can_open_resident_records()))
  with check (bucket_id = 'discharge-paperwork' and (select public.can_open_resident_records()));

drop function if exists public.storage_can_read_communications();
drop function if exists public.storage_can_write_communications();
drop function if exists public.storage_can_use_discharge_paperwork();
