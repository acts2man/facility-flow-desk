-- Timecard reject flow — reviewer-side rejection fields + follow-up task wiring.
--
-- IMPORTANT: apply this migration to the Supabase project BEFORE the updated
-- Timesheets reject flow is merged/published. The new code writes
-- timecard.rejection_note / rejected_by / rejected_at, creates a `task` row with
-- source='timecard_reject', and stamps task.timecard_id — all of which require
-- the columns / constraint below to exist first.
--
-- Additive only: new nullable columns + a widened CHECK. No column or data drops.

begin;

-- ── timecard: reviewer-side rejection fields ────────────────────────────────
-- Kept DISTINCT from timecard.dispute_note, which is the CAREGIVER's side (their
-- dispute of a card). rejection_note is the office/reviewer's return reason.
alter table public.timecard add column if not exists rejection_note text;
alter table public.timecard add column if not exists rejected_by    uuid;
alter table public.timecard add column if not exists rejected_at     timestamptz;

-- ── task: click-through back to the rejected card ───────────────────────────
alter table public.task add column if not exists timecard_id uuid;

create index if not exists idx_task_timecard_id on public.task (timecard_id);

-- ── task: allow the new automated source value ──────────────────────────────
-- The existing constraint only permits ('manual','auto'); the reject flow tags
-- its follow-up tasks with source='timecard_reject'. Widen (don't drop columns).
alter table public.task drop constraint if exists task_source_check;
alter table public.task add  constraint task_source_check
  check (source in ('manual','auto','timecard_reject'));

commit;
