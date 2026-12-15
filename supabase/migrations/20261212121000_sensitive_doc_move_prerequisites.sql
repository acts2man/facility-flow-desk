-- Prerequisites for moving the Cheema packets and SS Card scans into the locked bucket (Step 1 of 4; nothing is moved here).
--
-- WHAT THIS ADDS, AND NOTHING ELSE:
--   1. public.resident_document_file_url_backup: one row per resident_document, holding the file_url it carried BEFORE any
--      move, so the move can be reversed. (document_id, old_file_url, saved_at.) It is written once and never edited.
--   2. resident-sensitive-documents: the per-file size cap goes from 10 MB (10485760) to 25 MB (26214400). Five of the eleven
--      current-project Cheema packets are between 10.8 and 20.0 MB; at 10 MB the locked bucket would refuse their copies, and
--      those files could not be moved. The allowed types (pdf, png, jpeg) and the private flag are NOT changed.
--
-- WHO CAN READ / WRITE THE NEW TABLE (CLAUDE.md section 0B): nobody signed in. Row security is on, there is no policy, and
-- anon / authenticated / PUBLIC hold no privilege at all. The only role that can touch it is service_role (the one-time copy
-- script and, if a move ever has to be reversed, whoever runs that), and it gets SELECT and INSERT only: no UPDATE, DELETE
-- or TRUNCATE. A saved link therefore cannot be overwritten or removed through the API. (The table owner can still maintain
-- it; that is how a mistaken row would be handled.) No foreign key to resident_document: a backup must outlive the row.
--
-- WHAT THIS DOES NOT DO: no file is copied, moved or deleted; no resident_document row, file_url, policy, grant, guard
-- trigger or function is changed; the resident-documents bucket is not touched. Cap raised, never lowered: a bucket already
-- above 25 MB (or with no cap) is left as it is.
--
-- Rollback: supabase/rollbacks/20261212121000_rollback_sensitive_doc_move_prerequisites.sql

-- ── 1. file_url backup ──────────────────────────────────────────────────────
create table if not exists public.resident_document_file_url_backup (
  document_id  uuid primary key,
  old_file_url text not null check (btrim(old_file_url) <> ''),
  saved_at     timestamptz not null default now()
);

comment on table public.resident_document_file_url_backup is
  'file_url a resident_document row carried before its file was moved to the locked bucket. Insert-only; service_role only.';

alter table public.resident_document_file_url_backup enable row level security;

revoke all on public.resident_document_file_url_backup from public, anon, authenticated;
revoke all on public.resident_document_file_url_backup from service_role;
grant select, insert on public.resident_document_file_url_backup to service_role;

-- ── 2. locked bucket: allow files up to 25 MB ───────────────────────────────
update storage.buckets
   set file_size_limit = 26214400
 where id = 'resident-sensitive-documents'
   and file_size_limit is not null
   and file_size_limit < 26214400;

notify pgrst, 'reload schema';
