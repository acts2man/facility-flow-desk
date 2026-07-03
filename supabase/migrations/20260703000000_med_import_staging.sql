-- MAR Import from Document — staging tables (PR 1 of 2).
--
-- Backs the "Import Medications from Document" feature: AI reads uploaded hospital
-- med lists (photos/PDFs) and lands the extraction in these STAGING tables ONLY.
-- A human reviews the staged lines in the PR-2 review UI and explicitly commits
-- the ones they accept into the live `medication` table. NOTHING in this feature
-- writes to `medication` / `medication_log` automatically — staging is a holding
-- pen, never the MAR itself.
--
-- RUN THIS IN THE SUPABASE SQL EDITOR FIRST — before deploying the
-- analyze-med-list edge function or publishing the PR-2 frontend. The function
-- (and the review page) will error if these tables don't exist yet.
--
-- No RLS is declared here, matching the existing intercompany_transfer and
-- mastercare_report_dispatch tables: authenticated app users read these staging
-- rows directly through the anon client, and the analyze-med-list edge function
-- writes with the service role (which bypasses RLS regardless). Idempotent: safe
-- to re-run.
--
-- FKs reference tables that live in the Base44-managed Supabase DB (resident,
-- medication) — the same tables the app already uses. They are not defined in
-- this repo's migration history, but they exist in the target database.

-- 1. med_import_batch — one row per upload/analysis event -----------------------
create table if not exists public.med_import_batch (
  id            uuid primary key default gen_random_uuid(),
  resident_id   uuid references public.resident(id) on delete cascade,
  uploaded_by   text,                       -- caller email (see auth attribution in the edge fn)
  source_files  jsonb default '[]'::jsonb,  -- array of storage object paths that were analyzed
  status        text default 'processing'
                  check (status in ('processing','ready_for_review','committed','discarded')),
  doc_summary   text,                       -- AI's 1-2 sentence description of the documents
  error_reason  text,                       -- populated when status flips to 'discarded' on failure
  llc_id        text,                       -- derived from resident -> facility -> llc_id
  created_at    timestamptz default now(),
  updated_at    timestamptz default now()
);

-- The review UI lists batches by resident and filters the actionable queue by
-- status; index both.
create index if not exists med_import_batch_resident_idx
  on public.med_import_batch (resident_id);
create index if not exists med_import_batch_status_idx
  on public.med_import_batch (status);

-- 2. med_import_line — one row per extracted medication line --------------------
create table if not exists public.med_import_line (
  id                    uuid primary key default gen_random_uuid(),
  batch_id              uuid not null references public.med_import_batch(id) on delete cascade,
  llc_id                text,
  line_no               int,
  -- Extracted fields (staging column names; mapped to live `medication` columns
  -- only when a human commits in PR 2).
  drug_name             text,
  strength              text,
  dose                  text,
  route                 text,
  frequency             text,
  prn                   boolean default false,
  prn_indication        text,
  quantity              text,
  refills               text,
  start_date            date,
  prescriber            text,
  pharmacy              text,
  source_snippet        text,               -- verbatim text this line was extracted from
  source_page           int,
  classification        text
                          check (classification in
                            ('new','duplicate_in_document','already_on_mar','conflict','excluded')),
  classification_note   text,
  -- Set to a real medication.id only for already_on_mar / conflict lines. The
  -- edge function maps the model's index back to a real UUID server-side; it
  -- never trusts a raw id from the model. ON DELETE SET NULL so removing a live
  -- med doesn't orphan / block the staged line.
  matched_medication_id uuid references public.medication(id) on delete set null,
  confidence            text check (confidence in ('high','medium','low')),
  include_by_default    boolean,            -- true only for new + high/medium confidence
  created_at            timestamptz default now(),
  updated_at            timestamptz default now()
);

-- The review UI loads all lines for a batch; index the FK it joins on.
create index if not exists med_import_line_batch_idx
  on public.med_import_line (batch_id);
