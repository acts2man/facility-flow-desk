-- Task attachments get their own PRIVATE bucket, so an Administrator Overseer can attach a file to a task.
--
-- WHY. Every task Attach (card, post-update composer incl. paste-a-screenshot, create-task dialog, copy-for-correction) uploaded through
-- uploadFileToSupabase(file, "uploadStaffDocument") = the PUBLIC staff documents bucket care-home-files. The overseer storage lock
-- (overseer_files_lock_insert -> overseer_can_add_object) refuses that bucket on purpose (owner decision 2026-12-02: an overseer must not
-- reach staff documents), so her every Attach failed with "new row violates row-level security policy". That lock is NOT loosened here.
-- care-home-files is not touched at all. Task attachments simply stop living in it.
--
-- WHAT IT DOES
--   1. Bucket task-attachments: PRIVATE. file_size_limit NULL and allowed_mime_types NULL = exactly today's care-home-files limits
--      (read from live 2026-12-11: both NULL there too). The 25 MB / file-type rule stays a SCREEN rule (taskAttachmentProblem), as today.
--   2. Two storage policies (permissive, authenticated): INSERT and SELECT. No UPDATE, no DELETE policy for anyone: the app never deletes
--      or replaces a task attachment object (read 2026-12-11), so the bucket is append-only. The overseer's restrictive update/delete lock
--      (overseer_can_change_object = false) is unchanged and would refuse her anyway.
--   3. "Who may see a task's files" is NOT re-typed. The helper functions are SECURITY INVOKER and ask public.task itself, so the caller's
--      own row security decides: that is the live task_select policy (can_see_task, plus the legal_case / permit_item / licensing_item
--      branches). A Home Director who cannot open a lawsuit task cannot open its files either.
--   4. overseer_can_add_object / overseer_can_read_object name the new bucket and hand the decision to the two policies above. Nothing else
--      about the lock changes: every other bucket's answer, including care-home-files, resident-documents, resident-photos and
--      discharge-paperwork, is byte-for-byte the live function body (live md5 read 2026-12-11).
--
-- PATH RULE (first folder of the object name)
--   INSERT allowed when the first folder is
--     (a) a task the caller can see   -> card Attach and paste-a-screenshot ({taskId}/...), or
--     (b) the caller's OWN user id     -> the staging folder {uid}/{uuid}/... used by the create-task dialog (the task does not exist yet,
--         so there is nothing to check; the folder is still tied to the real login, never a free-for-all) and by copy-attachments-for-correction.
--   SELECT allowed when the first folder is
--     (a) a task the caller can see, or (b) the caller's own user id (she can open what she staged), or
--     (c) a staging file that a task or task comment the caller can see points at (task.attachments / task_comment.attachments carry its url),
--         so the assignee of a task created with files, or the fixer of a correction task, can open them.
--   A first folder that is another person's user id, or a task the caller cannot see, matches nothing.
--
-- WHO CAN DO WHAT (CLAUDE.md 0B)
--   READ  task-attachments: a signed-in login that can see the task (by task_select), the uploader for her own staging folder, anyone who can
--         see a task/comment that references the staged file. anon: nothing.
--   WRITE (insert only): a signed-in login that can see the task, or into her own uid staging folder. Nobody updates or deletes.
-- DEPLOY ORDER: apply this migration BEFORE (or together with) the code. With the code live and this migration missing the new bucket does
--   not exist: the code then falls back to care-home-files for everyone (status quo) and an overseer still gets the old refusal.
-- ROLLBACK: supabase/rollbacks/20261211134800_rollback_task_attachments_bucket.sql
-- PROOF:    bash supabase/tests/task_attachments_bucket/run_proof.sh (throwaway Postgres)

insert into storage.buckets (id, name, public, file_size_limit, allowed_mime_types)
values ('task-attachments', 'task-attachments', false, null, null)
on conflict (id) do update
  set public = false, file_size_limit = null, allowed_mime_types = null;

-- The first folder of an object name as a uuid, or NULL when it is not one (a uuid cast must never raise inside a policy).
create or replace function public.task_attachment_folder_uuid(p_name text) returns uuid
language sql immutable as $$
  select case when split_part(p_name, '/', 1) ~* '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$'
              then split_part(p_name, '/', 1)::uuid end
$$;

-- Can the CALLER see the task named by the first folder? SECURITY INVOKER on purpose: public.task's own row security answers.
create or replace function public.task_attachment_task_visible(p_name text) returns boolean
language sql stable security invoker set search_path = public as $$
  select public.task_attachment_folder_uuid(p_name) is not null
     and exists (select 1 from public.task t where t.id = public.task_attachment_folder_uuid(p_name))
$$;

-- Is the object a staged file that a task / comment the CALLER can see points at? (invoker: both tables' row security applies)
create or replace function public.task_attachment_referenced_visible(p_name text) returns boolean
language sql stable security invoker set search_path = public as $$
  select coalesce(p_name, '') <> '' and (
    exists (select 1 from public.task t
            where jsonb_typeof(t.attachments) = 'array'
              and exists (select 1 from jsonb_array_elements(t.attachments) a
                          where right(split_part(coalesce(a ->> 'url', ''), '?', 1), length('/task-attachments/' || p_name)) = '/task-attachments/' || p_name))
    or exists (select 1 from public.task_comment c
               where jsonb_typeof(c.attachments) = 'array'
                 and exists (select 1 from jsonb_array_elements(c.attachments) a
                             where right(split_part(coalesce(a ->> 'url', ''), '?', 1), length('/task-attachments/' || p_name)) = '/task-attachments/' || p_name)))
$$;

create or replace function public.task_attachment_can_add(p_name text) returns boolean
language sql stable security invoker set search_path = public as $$
  select auth.uid() is not null
     and strpos(coalesce(p_name, ''), '/') > 1
     and (public.task_attachment_task_visible(p_name) or split_part(p_name, '/', 1) = auth.uid()::text)
$$;

create or replace function public.task_attachment_can_read(p_name text) returns boolean
language sql stable security invoker set search_path = public as $$
  select auth.uid() is not null
     and (public.task_attachment_task_visible(p_name)
          or split_part(coalesce(p_name, ''), '/', 1) = auth.uid()::text
          or public.task_attachment_referenced_visible(p_name))
$$;

do $g$
declare f text;
begin
  foreach f in array array['task_attachment_folder_uuid(text)', 'task_attachment_task_visible(text)', 'task_attachment_referenced_visible(text)',
                           'task_attachment_can_add(text)', 'task_attachment_can_read(text)'] loop
    execute format('revoke all on function public.%s from public', f);
    execute format('revoke all on function public.%s from anon', f);
    execute format('grant execute on function public.%s to authenticated, service_role', f);
  end loop;
end $g$;

drop policy if exists task_attachments_insert on storage.objects;
create policy task_attachments_insert on storage.objects as permissive for insert to authenticated
  with check (bucket_id = 'task-attachments' and public.task_attachment_can_add(name));
drop policy if exists task_attachments_select on storage.objects;
create policy task_attachments_select on storage.objects as permissive for select to authenticated
  using (bucket_id = 'task-attachments' and public.task_attachment_can_read(name));

-- The overseer lock: the ONLY change is one new line in each function. Every other branch is the live body, verbatim.
create or replace function public.overseer_can_read_object(p_bucket text, p_name text) returns boolean
language sql stable security definer set search_path = public as $$
  select case
    when p_bucket = 'resident-documents' then
      public.overseer_can_access_resident(split_part(p_name, '/', 1))
      and exists (select 1 from public.resident_document d
                  where d.resident_id::text = split_part(p_name, '/', 1)
                    and d.document_type = any (public.overseer_visible_doc_types())
                    and public.overseer_url_decode(split_part(split_part(d.file_url, '/resident-documents/', 2), '?', 1)) = p_name)
    when p_bucket = 'resident-photos' then public.overseer_can_access_resident(split_part(p_name, '/', 1))
    when p_bucket = 'discharge-paperwork' then false
    when p_bucket = 'care-home-files' then false   -- staff documents live here (owner decision 2026-12-02, Option 1): an overseer cannot list or read this bucket
    when p_bucket = 'task-attachments' then true   -- the permissive task_attachments_select policy decides (which task, which login)
    else true end
$$;

create or replace function public.overseer_can_add_object(p_bucket text, p_name text) returns boolean
language sql stable security definer set search_path = public as $$
  select case
    when p_bucket = 'resident-documents' then public.overseer_can_access_resident(split_part(p_name, '/', 1))
    when p_bucket = 'walkthrough-photos' then true
    when p_bucket = 'task-attachments' then true   -- the permissive task_attachments_insert policy decides (a task she can see, or her own staging folder)
    else false end
$$;

-- create or replace keeps the grants; these are literal copies for the definer-grant guard.
revoke all on function public.overseer_can_read_object(text,text) from public, anon;
grant execute on function public.overseer_can_read_object(text,text) to authenticated, service_role;
revoke all on function public.overseer_can_add_object(text,text) from public, anon;
grant execute on function public.overseer_can_add_object(text,text) to authenticated, service_role;

notify pgrst, 'reload schema';
