-- Task Module v1 — rename compliance_task -> task and extend it into a
-- general-purpose task table.
--
-- IMPORTANT: This migration MUST be applied to the Supabase project BEFORE the
-- Tasks page (/tasks) is merged/published, or the page will throw on load
-- (it reads/writes the `task` table and the new columns).
--
-- The source table `compliance_task` has 0 rows and no code reads/writes it
-- (only an entity-registry alias + exposed-tables allow-list, both updated in
-- this PR), so the rename + NOT NULL column additions are safe.

begin;

-- ── 1. Rename the table ──────────────────────────────────────────────────────
alter table public.compliance_task rename to task;

-- Keep the RLS policy name aligned with the new table name (policy itself is
-- preserved across the rename; this is cosmetic). Existing policy grants ALL to
-- the authenticated role (qual/with_check = true), matching every other CRM
-- table accessed via the Supabase client.
alter policy compliance_task_authenticated_all on public.task
  rename to task_authenticated_all;

-- ── 2. Relax legacy compliance-only NOT NULLs ────────────────────────────────
-- care_home_id / task_type do not apply to manual tasks.
alter table public.task alter column care_home_id drop not null;
alter table public.task alter column task_type    drop not null;

-- ── 3. New columns ───────────────────────────────────────────────────────────
alter table public.task add column if not exists title               text;
alter table public.task add column if not exists description         text;
alter table public.task add column if not exists acceptance_criteria text;
alter table public.task add column if not exists assigned_to         uuid references public.user_profile(id);
alter table public.task add column if not exists assigned_by         uuid references public.user_profile(id);
alter table public.task add column if not exists reviewer_id         uuid references public.user_profile(id);
alter table public.task add column if not exists priority            text default 'normal';
alter table public.task add column if not exists source              text default 'manual';
alter table public.task add column if not exists rework_count        integer default 0;
alter table public.task add column if not exists submitted_at        timestamptz;
alter table public.task add column if not exists reviewed_at         timestamptz;
alter table public.task add column if not exists review_note         text;
alter table public.task add column if not exists escalated_at        timestamptz;
alter table public.task add column if not exists resident_id         uuid;   -- nullable, for phase 2
alter table public.task add column if not exists facility_id         uuid;   -- nullable, for phase 2

-- title + acceptance_criteria are required for new tasks. Table is empty, so
-- SET NOT NULL cannot fail on existing rows.
alter table public.task alter column title               set not null;
alter table public.task alter column acceptance_criteria set not null;

-- ── 4. Constraints ───────────────────────────────────────────────────────────
-- Status lifecycle: pending -> submitted -> approved | rework (-> submitted ...) | cancelled
alter table public.task alter column status set default 'pending';
alter table public.task drop constraint if exists task_status_check;
alter table public.task add  constraint task_status_check
  check (status in ('pending','submitted','approved','rework','cancelled'));

alter table public.task drop constraint if exists task_priority_check;
alter table public.task add  constraint task_priority_check
  check (priority in ('low','normal','high'));

alter table public.task drop constraint if exists task_source_check;
alter table public.task add  constraint task_source_check
  check (source in ('manual','auto'));

-- ── 5. Keep completed_flag in sync with status='approved' ────────────────────
create or replace function public.task_sync_completed_flag()
returns trigger
language plpgsql
as $$
begin
  new.completed_flag := (new.status = 'approved');
  if new.status = 'approved' and new.completed_datetime is null then
    new.completed_datetime := now();
  end if;
  new.updated_at := now();
  return new;
end;
$$;

drop trigger if exists trg_task_sync_completed_flag on public.task;
create trigger trg_task_sync_completed_flag
  before insert or update on public.task
  for each row execute function public.task_sync_completed_flag();

-- ── 6. Indexes ───────────────────────────────────────────────────────────────
create index if not exists idx_task_assigned_to_status on public.task (assigned_to, status);
create index if not exists idx_task_reviewer_status     on public.task (reviewer_id, status);
create index if not exists idx_task_due_date            on public.task (due_date);

commit;
