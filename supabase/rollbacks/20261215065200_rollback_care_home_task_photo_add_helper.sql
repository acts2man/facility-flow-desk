-- Rollback for 20261215065200_care_home_task_photo_add_helper.sql. Run by hand; never placed in supabase/migrations.
-- Restores the care-home-files insert policy and overseer_can_add_object to the 2026-12-13 live definitions, then drops the helper.
-- search_path is put back as 'public, pg_temp' (the state after #1499), so a rollback never reopens the temp-table hole; live today (before #1499 is applied) has 'public', which #1499 would append pg_temp to anyway.
-- Order: the policy and the overseer function call the helper, so they are put back BEFORE it is dropped.

drop policy if exists private_buckets_care_home_files_insert on storage.objects;
create policy private_buckets_care_home_files_insert on storage.objects for insert to authenticated
  with check (bucket_id = 'care-home-files'
    and ((select public.storage_can_add_care_home_file(name)) or public.task_attachment_can_add(name)));

create or replace function public.overseer_can_add_object(p_bucket text, p_name text) returns boolean
language sql stable security definer set search_path = public, pg_temp as $$
  select case
    when p_bucket = 'resident-documents' then public.overseer_can_access_resident(split_part(p_name, '/', 1))
    when p_bucket = 'walkthrough-photos' then true
    when p_bucket = 'task-attachments' then true   -- the permissive task_attachments_insert policy decides (a task she can see, exact path shape)
    when p_bucket = 'support-attachments' then exists (
      select 1 from public.support_ticket t
      where t.id::text = split_part(p_name, '/', 1)
        and t.reporter_id = auth.uid())             -- only her own ticket's folder (TKT-01081, 20261214223000)
    else false end
$$;

drop function if exists public.care_home_task_photo_can_add(text);
