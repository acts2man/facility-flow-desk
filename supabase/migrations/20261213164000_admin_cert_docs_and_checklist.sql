-- Administrator Certificates: more than one document per certificate, removal by an executive (hide, keep a copy), and an
-- editable packet checklist (database part). No screen is part of this file.
--
-- WHAT IT ADDS
--   1. public.admin_cert_file gains "kind" (certificate / approval_email / exam_results / mailing_receipt / other, NOT NULL,
--      CHECK, every existing row becomes 'certificate'), an optional "note" (at most 200 characters) and three columns that
--      record a removal: removed_at, removed_by, removed_reason (the reason is required, 5 to 200 characters).
--   2. The "one current file per certificate" rule now applies ONLY to kind = 'certificate' and ONLY to a row that is not
--      removed. Other kinds may have many current files. A removed certificate row no longer blocks a new certificate file.
--   3. Removing a document = HIDING it. The row stays, the stored object stays. Only an executive (executive_director or
--      app_manager, public.is_exec_projects_access(), reused as it is) may remove, and the database enforces it (trigger),
--      not only the screen. A removed row cannot be changed again by anyone from the browser: it cannot be un-removed.
--      The five seats that read the tab no longer read a removed row; an executive still does (for the "Removed" list).
--   4. public.admin_cert_packet_template: the packet checklist items, one row per item, per list (new_certificate /
--      renewal). Seeded from the list that was hard coded in src/lib/adminCertificates.js (PACKET_LISTS), same keys, same
--      labels, same order, so the screen looks the same. The five seats read it; only an executive adds a row or changes
--      label / sort_order / hidden. NO delete grant and no delete policy: "remove an item" means hidden = true.
--
-- WHAT IT DOES NOT TOUCH
--   The storage bucket and every storage.objects policy (no storage update or delete policy is added: a stored object can
--   still be neither changed nor removed from the browser). admin_cert_packet_item (the ticks) is not read or written:
--   an old tick stays exactly as it is, even for an item that is later hidden. admin_certificate (certificate_file_url
--   included), is_admin_cert_access() and is_exec_projects_access() are not redefined. Nothing outside the admin_cert_*
--   tables is changed.
--
-- THE TICK KEY (so existing ticks keep working)
--   admin_cert_packet_item.item_key stores "<list>:<item_key>" where <list> is 'new' or 'renewal' (src/lib/adminCertificates.js
--   packetStorageKey). The template's kind 'new_certificate' maps to the prefix 'new', 'renewal' to 'renewal'. The seed keeps
--   every old item_key unchanged, so "new:fee_check" and "renewal:fee_check" still point at the same items.
--
-- ACCESS (CLAUDE.md section 0B, secure by default)
--     admin_cert_file            read: the five seats (is_admin_cert_access()), plus a removed row only for an executive.
--                                add: the five seats. change: the five seats may mark a current file replaced (as before);
--                                only an executive may remove (set removed_reason; the database stamps removed_at and
--                                removed_by). Nothing else is changeable. No delete grant.
--     admin_cert_packet_template read: the five seats. add / change label, sort_order, hidden: executives only
--                                (is_exec_projects_access()). item_key, kind, id and created_at never change. No delete.
--   anon and PUBLIC hold nothing on the new table. A client-supplied item_key, sort_order, hidden, removed_at or removed_by
--   is overwritten or refused: the database generates the key from the label and stamps who and when.
--
-- NOT ENFORCED HERE (said so nobody has to discover it)
--   * A hidden or removed row is hidden from the screens and, for removed documents, from the five seats' reads. The
--     stored file object of a removed document is still readable by anyone who passes the storage read policy and knows its
--     path (that policy is unchanged and has no knowledge of the table).
--   * Row security is row-level: a seat that may read a row reads every column of it.
--
-- Version stamp is later than the live ledger max when written (20261213063000, read 2026-12-13). Re-check the ledger
-- right before merging (CLAUDE.md section 0A rule 3). Pinned by src/lib/__tests__/adminCertDocsChecklistSchema.test.js.
-- Rollback: supabase/rollbacks/20261213164000_rollback_admin_cert_docs_and_checklist.sql

-- ── 1. Dependency check
do $guard$
begin
  if to_regclass('public.admin_cert_file') is null
     or to_regclass('public.admin_cert_packet_item') is null
     or to_regprocedure('public.is_admin_cert_access()') is null
     or to_regprocedure('public.is_exec_projects_access()') is null then
    raise exception 'admin_cert_file / admin_cert_packet_item / is_admin_cert_access() / is_exec_projects_access() not found: 20261213063000_admin_certificate_files must be applied first';
  end if;
end
$guard$;

-- ── 2. admin_cert_file: kind, note, removal columns, the one-current rule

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
    check (note is null or length(btrim(note)) between 1 and 200),
  add constraint admin_cert_file_removed_together
    check ((removed_at is null and removed_by is null and removed_reason is null)
        or (removed_at is not null and removed_by is not null and removed_reason is not null
            and length(btrim(removed_reason)) between 5 and 200));
comment on column public.admin_cert_file.kind is
  'What the document is: certificate, approval_email, exam_results, mailing_receipt or other. Existing rows are certificate. Only a certificate-kind, non-removed row is limited to one current file per certificate.';
comment on column public.admin_cert_file.note is
  'Optional note about the document (1 to 200 characters), written when it is added; it cannot be edited afterwards.';
comment on column public.admin_cert_file.removed_at is
  'Set by the database when an executive removes the document (hides it). NULL = shown. A removed row cannot be changed again from the browser.';
comment on column public.admin_cert_file.removed_by is
  'Stamped by the database on removal (effective_actor_uuid of the real login). A client-supplied value is refused (no column grant) or overwritten.';
comment on column public.admin_cert_file.removed_reason is
  'Why an executive removed the document (5 to 200 characters, required). The stored object is NOT deleted.';

-- One current file per certificate now means: one current CERTIFICATE-kind file that is not removed.
drop index public.admin_cert_file_one_current_per_certificate;
create unique index admin_cert_file_one_current_certificate
  on public.admin_cert_file (certificate_id)
  where is_current and kind = 'certificate' and removed_at is null;

-- ── 3. admin_cert_file: stamps and the "replace or remove" rules

-- SECURITY INVOKER. A signed-in insert is always a current, NOT removed file; uploader and time come from the database.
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
  end if;
  return new;
end;
$$;
revoke all on function public.admin_cert_file_stamp() from public, anon, authenticated;

-- SECURITY INVOKER. A signed-in login may do exactly one of two things to an existing row:
--   * mark a current file replaced (as before), or
--   * REMOVE it (executives only): set removed_reason; the database stamps removed_at and removed_by.
-- A removed row can never be changed again, so a removal cannot be undone from the browser.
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
      raise exception 'A removed document cannot be changed.' using errcode = '42501';
    end if;
    if new.removed_reason is distinct from old.removed_reason then
      -- removal
      if not (select public.is_exec_projects_access()) then
        raise exception 'Only an executive can remove a document.' using errcode = '42501';
      end if;
      if new.removed_reason is null then
        raise exception 'A removal needs a reason.' using errcode = '42501';
      end if;
      if new.is_current is distinct from old.is_current or new.replaced_at is distinct from old.replaced_at then
        raise exception 'Removing a document does not replace it.' using errcode = '42501';
      end if;
      new.removed_reason := btrim(new.removed_reason);
      new.removed_at := now();
      new.removed_by := public.effective_actor_uuid(auth.uid());
    else
      -- replace (removed_at / removed_by must be exactly as stored)
      if new.removed_at is distinct from old.removed_at or new.removed_by is distinct from old.removed_by then
        raise exception 'A removal can only be recorded by removing the document.' using errcode = '42501';
      end if;
      if not old.is_current or new.is_current is not false then
        raise exception 'A certificate file can only be marked replaced, once.' using errcode = '42501';
      end if;
      new.replaced_at := now();
    end if;
  end if;
  return new;
end;
$$;
revoke all on function public.admin_cert_file_replace_only() from public, anon, authenticated;

-- ── 4. admin_cert_file: who reads a removed row, who may change a row

-- Reading: the five seats as before, except a removed row, which only an executive still reads.
alter policy admin_cert_file_select on public.admin_cert_file
  using ((select public.is_admin_cert_access()) and (removed_at is null or (select public.is_exec_projects_access())));
-- Changing: a row that is already removed is out of reach for every browser login (the trigger says so as well).
alter policy admin_cert_file_update on public.admin_cert_file
  using ((select public.is_admin_cert_access()) and removed_at is null)
  with check ((select public.is_admin_cert_access()));
-- removed_reason is the only removal column a browser may name; removed_at / removed_by are stamped by the trigger.
grant update (removed_reason) on public.admin_cert_file to authenticated;

-- ── 5. admin_cert_packet_template

create table public.admin_cert_packet_template (
  id          uuid primary key default gen_random_uuid(),
  kind        text not null check (kind in ('new_certificate', 'renewal')),
  item_key    text not null check (item_key ~ '^[a-z0-9_]{1,60}$'),
  label       text not null check (length(btrim(label)) between 1 and 120),
  sort_order  integer not null check (sort_order >= 0),
  hidden      boolean not null default false,
  created_at  timestamptz not null default now(),
  updated_at  timestamptz not null default now(),
  constraint admin_cert_packet_template_one_key_per_kind unique (kind, item_key)
);
comment on table public.admin_cert_packet_template is
  'The packet checklist items of the Administrator Certificates tab, per list (new_certificate / renewal). The five seats read it; only an executive (is_exec_projects_access()) adds a row or changes label, sort_order or hidden. item_key is generated by the database from the label, never changes and is never reused. No delete grant: an item is removed by hidden = true. Ticks live in admin_cert_packet_item as "<new|renewal>:<item_key>" and are not touched by anything here.';
comment on column public.admin_cert_packet_template.item_key is
  'Immutable key, generated by the database from the label on insert (lower case letters, digits, underscore). Not shown on any screen.';
comment on column public.admin_cert_packet_template.hidden is
  'True = the item is not shown to anyone except in the executive editor. Its old ticks stay stored.';
create index admin_cert_packet_template_order_idx on public.admin_cert_packet_template (kind, sort_order);

-- ── 6. admin_cert_packet_template: stamps, row security, grants, seed

-- SECURITY INVOKER. For a signed-in insert: the key is generated from the label (collisions get _2, _3 ...), the order
-- goes to the end of the list and the item starts shown. For a signed-in update: id, kind, item_key and created_at never
-- change; updated_at is stamped. A non-signed-in writer (the migration, the service key) is not touched.
create or replace function public.admin_cert_packet_template_stamp()
returns trigger
language plpgsql
set search_path = public, pg_temp
as $$
declare
  v_base text;
  v_key  text;
  v_i    integer := 1;
begin
  if auth.uid() is not null then
    new.label := btrim(new.label);
    if tg_op = 'INSERT' then
      v_base := btrim(lower(regexp_replace(new.label, '[^a-zA-Z0-9]+', '_', 'g')), '_');
      v_base := btrim(left(v_base, 40), '_');
      if v_base = '' then v_base := 'item'; end if;
      v_key := v_base;
      while exists (select 1 from public.admin_cert_packet_template t where t.kind = new.kind and t.item_key = v_key) loop
        v_i := v_i + 1;
        v_key := v_base || '_' || v_i;
      end loop;
      new.item_key   := v_key;
      new.sort_order := coalesce((select max(t.sort_order) from public.admin_cert_packet_template t where t.kind = new.kind), 0) + 10;
      new.hidden     := false;
      new.created_at := now();
      new.updated_at := now();
    else
      if (new.id, new.kind, new.item_key, new.created_at) is distinct from (old.id, old.kind, old.item_key, old.created_at) then
        raise exception 'A checklist item''s key and list cannot be changed.' using errcode = '42501';
      end if;
      new.updated_at := now();
    end if;
  end if;
  return new;
end;
$$;
revoke all on function public.admin_cert_packet_template_stamp() from public, anon, authenticated;
create trigger admin_cert_packet_template_stamp before insert or update on public.admin_cert_packet_template
  for each row execute function public.admin_cert_packet_template_stamp();

alter table public.admin_cert_packet_template enable row level security;
revoke all on public.admin_cert_packet_template from public, anon, authenticated;
grant select, insert on public.admin_cert_packet_template to authenticated;
grant update (label, sort_order, hidden) on public.admin_cert_packet_template to authenticated;

create policy admin_cert_packet_template_select on public.admin_cert_packet_template
  for select to authenticated using ((select public.is_admin_cert_access()));
create policy admin_cert_packet_template_insert on public.admin_cert_packet_template
  for insert to authenticated with check ((select public.is_exec_projects_access()));
-- Rows are visible to the five seats; the CHECK is the executive gate, so a seat that is not an executive is refused
-- (42501) instead of silently matching nothing.
create policy admin_cert_packet_template_update on public.admin_cert_packet_template
  for update to authenticated using ((select public.is_admin_cert_access())) with check ((select public.is_exec_projects_access()));

-- Seed: generated from PACKET_LISTS in src/lib/adminCertificates.js (same keys, labels, order). Re-running adds nothing.
insert into public.admin_cert_packet_template (kind, item_key, label, sort_order) values
  ('new_certificate', 'congratulatory_letter_copy', 'Copy of congratulatory letter', 10),
  ('new_certificate', 'extension_letter_copy', 'Copy of extension letter', 20),
  ('new_certificate', 'lic_9214_filled', 'LIC 9214 filled out', 30),
  ('new_certificate', 'ictp_certificate', 'ICTP certificate', 40),
  ('new_certificate', 'lic_508', 'LIC 508', 50),
  ('new_certificate', 'lic_9163_copy', 'Copy of LIC 9163', 60),
  ('new_certificate', 'fee_check', 'Fee check', 70),
  ('renewal', 'lic_9214_renewal', 'LIC 9214 (renewal)', 10),
  ('renewal', 'forty_hours_proof', 'Proof of 40 hours', 20),
  ('renewal', 'cultural_competency_if_needed', 'Cultural competency (if needed)', 30),
  ('renewal', 'fee_check', 'Fee check', 40),
  ('renewal', 'double_hours_if_expired', 'Double hours (if expired)', 50)
on conflict (kind, item_key) do nothing;

notify pgrst, 'reload schema';
