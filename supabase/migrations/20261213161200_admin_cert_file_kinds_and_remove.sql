-- Administrator Certificates: more than one document per certificate, and an executive-only Remove (hide, keep a copy).
-- Database part only. No screen is part of this file.
--
-- WHAT IT ADDS to public.admin_cert_file (created by 20261213063000_admin_certificate_files)
--   1. kind: certificate | approval_email | exam_results | mailing_receipt | other. NOT NULL, default 'certificate', so the
--      rows already on file read as 'certificate' and an insert that names no kind (a browser tab still on the old screen)
--      is a certificate, exactly as before.
--   2. note: optional, at most 200 characters, blank saved as NULL.
--   3. removed_at, removed_by, removed_reason (5 to 200 characters after trimming).
--   4. The one-current-file rule now covers kind = 'certificate' ONLY. Every other kind may have many current files.
--   5. A removed file is never current (is_current = false), so it never counts toward the one-current rule and a new
--      certificate-kind file can be added after the current one is removed. replaced_at is left as it was.
--   6. public.admin_cert_file_remove(file, reason): the ONLY way to remove. SECURITY DEFINER, refuses anyone for whom
--      public.is_exec_projects_access() is false (primary functional role executive_director or app_manager, active
--      login). That function is reused as it is; this file does not redefine it or add a role list.
--
-- HOW "ONLY THOSE TWO ROLES CAN REMOVE, AND NOBODY CAN UN-REMOVE FROM THE BROWSER" IS ENFORCED (three layers)
--   a. Column privilege: authenticated keeps UPDATE on is_current and replaced_at only. kind, note and the three removed_*
--      columns are not granted, so a direct browser update of any of them is refused by PostgreSQL (42501) before any
--      trigger runs.
--   b. Trigger admin_cert_file_replace_only (rewritten): for a signed-in caller, a change to the removed_* columns is
--      accepted only when ALL of these hold: the row is not already removed; the statement is not running as the
--      `authenticated` role (it is inside the owner-rights remove function); the transaction-local flag that only the
--      remove function sets is on; and is_exec_projects_access() is true. Once removed_at is set, every signed-in change
--      to the removed_* columns is refused, including from inside the remove function, so a removal cannot be undone or
--      reworded from the browser. The database stamps removed_at and removed_by; a client value is ignored.
--   c. The remove function checks is_exec_projects_access() before it writes, and is not executable by anon or PUBLIC.
--   A signed-in insert has every removed_* column reset to NULL by admin_cert_file_stamp, so a row cannot be born removed.
--
-- READ
--   Unchanged for rows that are not removed (the five seats of is_admin_cert_access()). A REMOVED row is readable only by
--   a seat that also passes is_exec_projects_access(). This narrows reading; it widens nothing.
--
-- WHAT IT DOES NOT TOUCH
--   No storage policy is added or changed: there is still no change or removal policy on the bucket, so a removed row's
--   stored object stays exactly where it is. No row is removed or rewritten except the metadata-only default that gives
--   the existing rows kind = 'certificate'. is_admin_cert_access(), is_exec_projects_access(), admin_certificate and every
--   other table are not changed.
--
-- NOT ENFORCED HERE
--   * The bucket's own read policy is the five seats for every object, removed or not. A seat outside the two executive
--     roles that already knows (or lists) a removed object's path can still open it with a signed link. Removing hides the
--     record; it does not lock the bytes.
--   * Row security is row-level: a seat that may read a row reads every column of it.
--
-- Version stamp is later than the live ledger max when written (20261213063000, read 2026-12-13). Re-check the ledger
-- right before merging (CLAUDE.md section 0A rule 3). Pinned by src/lib/__tests__/adminCertFileKindsSchema.test.js.
-- Rollback: supabase/rollbacks/20261213161200_rollback_admin_cert_file_kinds_and_remove.sql

-- ── 1. Dependency check
do $guard$
begin
  if to_regclass('public.admin_cert_file') is null
     or to_regprocedure('public.is_admin_cert_access()') is null
     or to_regprocedure('public.is_exec_projects_access()') is null
     or to_regprocedure('public.effective_actor_uuid(uuid)') is null then
    raise exception 'admin_cert_file / is_admin_cert_access() / is_exec_projects_access() / effective_actor_uuid(uuid) not found: 20261213063000_admin_certificate_files must be applied first';
  end if;
end
$guard$;

-- ── 2. New columns and their rules

alter table public.admin_cert_file
  add column kind           text not null default 'certificate',
  add column note           text,
  add column removed_at     timestamptz,
  add column removed_by     uuid,
  add column removed_reason text;

alter table public.admin_cert_file
  add constraint admin_cert_file_kind_check
    check (kind in ('certificate', 'approval_email', 'exam_results', 'mailing_receipt', 'other')),
  add constraint admin_cert_file_note_check
    check (note is null or (length(note) <= 200 and length(btrim(note)) > 0)),
  add constraint admin_cert_file_removed_reason_check
    check (removed_reason is null or (length(removed_reason) between 5 and 200 and removed_reason = btrim(removed_reason))),
  add constraint admin_cert_file_removed_together
    check ((removed_at is null) = (removed_reason is null) and (removed_by is null or removed_at is not null));

comment on column public.admin_cert_file.kind is
  'certificate | approval_email | exam_results | mailing_receipt | other. Only kind certificate is limited to one current file per certificate. Fixed after insert.';
comment on column public.admin_cert_file.note is
  'Optional short note (at most 200 characters). Fixed after insert.';
comment on column public.admin_cert_file.removed_at is
  'Set only by admin_cert_file_remove() (executive_director / app_manager). A removed file is hidden, never current, and its stored object is kept. Cannot be cleared by a signed-in login.';
comment on column public.admin_cert_file.removed_by is
  'Stamped by the database when the file is removed (effective_actor_uuid of the real login).';
comment on column public.admin_cert_file.removed_reason is
  'Why the file was removed, 5 to 200 characters. Required with removed_at.';

-- ── 3. One current file per certificate: certificate kind only; a removed file is never current

alter table public.admin_cert_file drop constraint admin_cert_file_current_or_replaced;
alter table public.admin_cert_file add constraint admin_cert_file_current_or_replaced
  check (is_current = (replaced_at is null and removed_at is null));

drop index public.admin_cert_file_one_current_per_certificate;
create unique index admin_cert_file_one_current_per_certificate
  on public.admin_cert_file (certificate_id) where is_current and kind = 'certificate';

-- ── 4. Stamps, the edit rule, and the remove function

-- SECURITY INVOKER. Same as before, plus: a signed-in insert can never arrive removed, and a blank note is saved as NULL.
create or replace function public.admin_cert_file_stamp()
returns trigger
language plpgsql
set search_path = public, pg_temp
as $$
begin
  if auth.uid() is not null then
    new.uploaded_by    := public.effective_actor_uuid(auth.uid());
    new.uploaded_at    := now();
    new.is_current     := true;
    new.replaced_at    := null;
    new.removed_at     := null;
    new.removed_by     := null;
    new.removed_reason := null;
    new.note           := nullif(btrim(new.note), '');
  end if;
  return new;
end;
$$;
revoke all on function public.admin_cert_file_stamp() from public, anon, authenticated;

-- SECURITY INVOKER. A signed-in login may do exactly two things to an existing row:
--   * mark a current file replaced (unchanged rule; replaced_at is stamped here);
--   * remove it, and only from inside admin_cert_file_remove() for an executive seat (see the header, layer b).
-- Every other column, kind and note included, is fixed after insert. A removed row cannot be changed again.
create or replace function public.admin_cert_file_replace_only()
returns trigger
language plpgsql
set search_path = public, pg_temp
as $$
begin
  if auth.uid() is not null then
    if (new.id, new.certificate_id, new.storage_path, new.file_name, new.mime_type, new.size_bytes, new.uploaded_by, new.uploaded_at, new.kind, new.note)
       is distinct from
       (old.id, old.certificate_id, old.storage_path, old.file_name, old.mime_type, old.size_bytes, old.uploaded_by, old.uploaded_at, old.kind, old.note) then
      raise exception 'A certificate document record cannot be edited. It can only be marked replaced or removed.' using errcode = '42501';
    end if;
    if old.removed_at is not null then
      raise exception 'A removed certificate document cannot be brought back or changed.' using errcode = '42501';
    end if;
    if (new.removed_at, new.removed_by, new.removed_reason) is distinct from (old.removed_at, old.removed_by, old.removed_reason) then
      if current_user = 'authenticated'
         or coalesce(current_setting('app.admin_cert_file_remove', true), '') <> 'on'
         or not public.is_exec_projects_access() then
        raise exception 'Only an Executive Director or App Manager can remove a certificate document, with Remove.' using errcode = '42501';
      end if;
      new.removed_at     := now();
      new.removed_by     := public.effective_actor_uuid(auth.uid());
      new.removed_reason := btrim(new.removed_reason);
      new.is_current     := false;
      new.replaced_at    := old.replaced_at;
      return new;
    end if;
    if not old.is_current or new.is_current is not false then
      raise exception 'A certificate file can only be marked replaced, once.' using errcode = '42501';
    end if;
    new.replaced_at := now();
  end if;
  return new;
end;
$$;
revoke all on function public.admin_cert_file_replace_only() from public, anon, authenticated;

-- SECURITY DEFINER: runs as the table owner (row security does not apply), so the gate is checked here first and again in
-- the trigger. Returns the removed file's id. Refusals: 42501 not allowed, 22023 reason length, P0002 not found / already
-- removed.
create or replace function public.admin_cert_file_remove(p_file_id uuid, p_reason text)
returns uuid
language plpgsql
security definer
set search_path = public, pg_temp
as $$
declare
  v_reason text := btrim(coalesce(p_reason, ''));
  v_id uuid;
begin
  if auth.uid() is null or not public.is_exec_projects_access() then
    raise exception 'Only an Executive Director or App Manager can remove a certificate document.' using errcode = '42501';
  end if;
  if length(v_reason) < 5 or length(v_reason) > 200 then
    raise exception 'Give a reason of 5 to 200 characters.' using errcode = '22023';
  end if;
  perform set_config('app.admin_cert_file_remove', 'on', true);
  update public.admin_cert_file
     set removed_reason = v_reason, removed_at = now()
   where id = p_file_id and removed_at is null
  returning id into v_id;
  perform set_config('app.admin_cert_file_remove', '', true);
  if v_id is null then
    raise exception 'This document was not found, or it is already removed.' using errcode = 'P0002';
  end if;
  return v_id;
end;
$$;
revoke all on function public.admin_cert_file_remove(uuid, text) from public, anon;
grant execute on function public.admin_cert_file_remove(uuid, text) to authenticated;
comment on function public.admin_cert_file_remove(uuid, text) is
  'Hides an Administrator Certificate document (sets removed_at / removed_by / removed_reason). executive_director / app_manager only (is_exec_projects_access). The stored object is kept. There is no way back from the browser.';

-- ── 5. Reading a removed row: executive seats only

alter policy admin_cert_file_select on public.admin_cert_file
  using ((select public.is_admin_cert_access()) and (removed_at is null or (select public.is_exec_projects_access())));

-- ── 6. Reload

notify pgrst, 'reload schema';
