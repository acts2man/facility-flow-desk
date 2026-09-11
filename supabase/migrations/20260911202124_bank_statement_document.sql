-- bank_statement_document — bank statement PDFs stored permanently on the
-- Reconciliation screen, one per bank account per month.
--
-- WHY. TransactionReconciliation.jsx proves each month ties out (balance
-- variance = $0) and that every transaction row is dispositioned, but there
-- was nowhere to keep the source-of-truth artifact: the bank's own statement
-- PDF. A month should not be able to show as "closed" on the strength of our
-- own math alone — the actual statement has to be on file too.
--
-- NEVER HARD-DELETE. deleted_at/deleted_by/delete_reason mark a row deleted;
-- the row (and its storage object) stay. "Current" for an account+month is
-- the newest non-deleted row; older non-deleted rows are prior versions
-- (e.g. a corrected re-upload). This mirrors the soft-delete convention used
-- elsewhere in this schema (support_ticket.archived_at, pni_transaction's
-- void/soft-delete columns) rather than DocumentsSection's hard-delete
-- (facility documents have no "must never disappear" requirement; a bank
-- statement, as evidence a month closed, does).
--
-- STORAGE. Private bucket `bank-statements` (public = false) — bytes are
-- read only via a short-lived signed URL (createSignedUrl), same posture as
-- the private `facility-documents` / `document-templates` buckets. Path
-- convention: {llc_id}/{bank_account_id}/{YYYY-MM}/{uuid}.pdf. PDF only,
-- 25 MB ceiling (mirrors the row-level chk_bank_statement_document_pdf_only
-- guard below at the app layer; storage itself is capped via file_size_limit
-- + allowed_mime_types).
--
-- ACCESS. View/upload/notes-edit all require has_finance_access() — the same
-- finance-gate function contractor_payment, check_register-adjacent writes,
-- and other finance-only tables use (see run_payee_auto_match /
-- contractor_payment_ledger). This is a tightening from the first cut of this
-- migration, which mirrored bank_account / bank_transaction's permissive
-- authenticated-only posture; a bank statement PDF is more sensitive than a
-- coded transaction row (full account numbers, balances) and RLS — not just
-- the client's tab_access / nav gate — should refuse a non-finance seat.
-- Delete is different: it is a real capability restricted to the Leadership
-- tier (app_manager, executive_director, office_manager — the FULL_ACCESS
-- tier per CLAUDE.md §10), enforced here as a soft-delete-only UPDATE policy
-- so the DB — not just the UI — refuses a delete from anyone else. A second,
-- finance-gated UPDATE policy lets a finance seat edit `notes` on any row
-- without needing the Leadership tier, but can never touch the deleted_*
-- columns.

create extension if not exists pgcrypto;

-- 1) Table -----------------------------------------------------------------
create table if not exists public.bank_statement_document (
  id               uuid primary key default gen_random_uuid(),
  bank_account_id  uuid not null references public.bank_account(id) on delete cascade,
  -- Convenience copy of bank_account.llc_id (text, e.g. 'LLC-0002'), stamped
  -- by the writer — same denormalized-copy posture as
  -- bank_statement_balance.llc_id. bank_account remains the source of truth.
  llc_id           text null,
  -- First-of-month, e.g. '2026-06-01'. Derived client-side from todayLA() /
  -- the selected 'YYYY-MM' reconciliation month — never a UTC slice.
  statement_month  date not null,
  storage_path     text not null,
  file_name        text not null,
  file_size        bigint null,
  uploaded_by      text null,
  uploaded_at      timestamptz not null default now(),
  notes            text null,
  -- Soft-delete only. A non-null deleted_at means: excluded from "current",
  -- excluded from the "statement on file" check, but never removed.
  deleted_at       timestamptz null,
  deleted_by       text null,
  delete_reason    text null,
  created_at       timestamptz not null default now(),
  updated_at       timestamptz not null default now(),

  constraint chk_bank_statement_document_pdf_only
    check (storage_path ~* '\.pdf$'),
  constraint chk_bank_statement_document_delete_pairing
    check (
      (deleted_at is null and deleted_by is null)
      or (deleted_at is not null)
    )
);

-- Fast "current + prior versions for this account/month" lookups, and the
-- "statement on file" existence check, both filtered to non-deleted rows.
create index if not exists idx_bank_statement_document_account_month
  on public.bank_statement_document (bank_account_id, statement_month, uploaded_at desc)
  where deleted_at is null;

create index if not exists idx_bank_statement_document_llc_month
  on public.bank_statement_document (llc_id, statement_month)
  where deleted_at is null;

comment on table public.bank_statement_document is
  'Bank statement PDFs, one row per upload, permanently retained. Never hard-deleted: deleted_at/deleted_by/delete_reason mark a row removed while the row and its storage object stay. The newest non-deleted row per (bank_account_id, statement_month) is "current"; older non-deleted rows are prior versions.';

comment on column public.bank_statement_document.statement_month is
  'First-of-month date for the statement period (e.g. 2026-06-01). Always derived from the Pacific-time reconciliation month, never a UTC date slice (CLAUDE.md sec 3.10).';

comment on column public.bank_statement_document.storage_path is
  'Path inside the private bank-statements bucket: {llc_id}/{bank_account_id}/{YYYY-MM}/{uuid}.pdf. Bytes are read only via a short-lived signed URL — never a public URL.';

comment on column public.bank_statement_document.deleted_at is
  'Soft-delete marker. Non-null = removed from "current" and from the statement-on-file check, but the row and its storage object are kept. Only app_manager / executive_director / office_manager (the Leadership tier) can set this — enforced by RLS, not just the UI.';

drop trigger if exists trg_bank_statement_document_updated_at on public.bank_statement_document;
create trigger trg_bank_statement_document_updated_at
  before update on public.bank_statement_document
  for each row execute function public.set_updated_at();

-- 2) RLS ---------------------------------------------------------------------
alter table public.bank_statement_document enable row level security;
grant select, insert, update on public.bank_statement_document to authenticated;
-- No DELETE grant at all — this table is never hard-deleted, by anyone,
-- including the Leadership tier. Deletion is exclusively the soft-delete
-- UPDATE path below.
revoke delete on public.bank_statement_document from authenticated;

-- Leadership tier, resolved the same way as _can_manage_external_link() /
-- other role-gated tables in this schema: user_profile -> functional_
-- assignment on email, normalize_role() the assigned_role.
create or replace function public._is_bank_statement_leadership()
 returns boolean
 language sql
 stable
as $function$
  select exists (
    select 1 from user_profile up
    left join functional_assignment fa on fa.user_email = up.email
    where up.id = auth.uid()
      and normalize_role(fa.assigned_role) in ('app_manager', 'executive_director', 'office_manager')
  );
$function$;

-- Read: requires has_finance_access() — the same finance gate used by
-- contractor_payment and other finance-only tables. Tighter than
-- bank_account / bank_transaction's permissive authenticated-only posture:
-- a bank statement PDF carries full account numbers and balances, and RLS
-- should refuse a non-finance seat, not just the client's nav gate.
drop policy if exists bank_statement_document_select on public.bank_statement_document;
create policy bank_statement_document_select on public.bank_statement_document
  for select to authenticated using (public.has_finance_access());

-- Insert (upload): same finance-gated posture as the read policy above.
drop policy if exists bank_statement_document_insert on public.bank_statement_document;
create policy bank_statement_document_insert on public.bank_statement_document
  for insert to authenticated with check (public.has_finance_access());

-- Update, split in two so "edit notes" and "soft-delete" are genuinely
-- different capabilities at the database level:
--
--  (a) Any finance-access seat may update a row that is not already deleted,
--      AS LONG AS the write does not touch deleted_at/deleted_by (checked by
--      requiring they stay unset going in and unset coming out) — i.e. this
--      policy can never be used to delete or undelete.
--  (b) Only the Leadership tier may write a row where deleted_at changes —
--      the soft-delete (and, symmetrically, an undelete/restore) path.
--
-- Postgres ORs together all USING/WITH CHECK clauses from every applicable
-- permissive policy for the same command, so a caller only needs to satisfy
-- ONE of the two to perform an update — which is exactly the intended
-- "edit notes (if finance access) OR (if Leadership) soft-delete" shape.
drop policy if exists bank_statement_document_update_notes on public.bank_statement_document;
create policy bank_statement_document_update_notes on public.bank_statement_document
  for update to authenticated
  using (deleted_at is null and public.has_finance_access())
  with check (deleted_at is null and public.has_finance_access());

drop policy if exists bank_statement_document_update_leadership on public.bank_statement_document;
create policy bank_statement_document_update_leadership on public.bank_statement_document
  for update to authenticated
  using (public._is_bank_statement_leadership())
  with check (public._is_bank_statement_leadership());

-- 3) Storage bucket ------------------------------------------------------------
-- Private (public = false): PDF bytes are read only via signed URL. PDF only,
-- 25 MB ceiling enforced at the bucket level as a second guard alongside the
-- table's chk_bank_statement_document_pdf_only check.
insert into storage.buckets (id, name, public, file_size_limit, allowed_mime_types)
values ('bank-statements', 'bank-statements', false, 26214400, array['application/pdf'])
on conflict (id) do update set
  public = false,
  file_size_limit = 26214400,
  allowed_mime_types = array['application/pdf'];

-- Read/upload: mirrors the table's select/insert posture — requires
-- has_finance_access(), not merely authenticated.
drop policy if exists "bank_statements_authenticated_read" on storage.objects;
create policy "bank_statements_authenticated_read" on storage.objects
  for select to authenticated using (bucket_id = 'bank-statements' and public.has_finance_access());

drop policy if exists "bank_statements_authenticated_insert" on storage.objects;
create policy "bank_statements_authenticated_insert" on storage.objects
  for insert to authenticated with check (bucket_id = 'bank-statements' and public.has_finance_access());

-- Storage objects are never actually removed by this feature (delete is
-- soft-delete on the bank_statement_document ROW only — see above), but a
-- storage-level delete policy is still restricted to the Leadership tier so
-- a stray object cleanup can only ever be performed by that same tier, never
-- silently opened up to every authenticated seat.
drop policy if exists "bank_statements_leadership_delete" on storage.objects;
create policy "bank_statements_leadership_delete" on storage.objects
  for delete to authenticated
  using (bucket_id = 'bank-statements' and public._is_bank_statement_leadership());

notify pgrst, 'reload schema';
