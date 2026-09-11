-- User Coverage — let a designated backup see and work someone's task queue
-- while they are out, without reassigning every task by hand.
--
-- IMPORTANT: apply this to the Supabase project BEFORE the Tasks-page change is
-- published. The page degrades gracefully pre-migration (the user_coverage read
-- is wrapped in a try/catch that yields [] → no banner, no covered tasks, no
-- Coverage tab content), but coverage does nothing until the table exists.
--
-- Nothing here changes task ownership. A coverage row is a READ+ACT grant: the
-- covering user sees the covered user's open tasks in their own queue and can
-- act on them, and every resulting task_event still records the COVERING user
-- as actor_id. Attribution is never transferred.

begin;

-- ── 1. Table ─────────────────────────────────────────────────────────────────
create table if not exists public.user_coverage (
  id               uuid primary key default gen_random_uuid(),
  covered_user_id  uuid not null references public.user_profile(id),
  covering_user_id uuid not null references public.user_profile(id),
  starts_on        date not null,
  ends_on          date,          -- null = open-ended ("until further notice")
  note             text,
  created_by       uuid references public.user_profile(id),
  created_at       timestamptz default now()
);

comment on table public.user_coverage is
  'Temporary task-queue coverage: covering_user_id may see and act on covered_user_id''s open tasks and review inbox while today falls inside [starts_on, coalesce(ends_on, infinity)]. Never reassigns a task and never re-attributes an action — task_event.actor_id stays the covering user.';

-- ── 2. Sanity constraints ────────────────────────────────────────────────────
-- A window has to be a window, and nobody covers for themselves.
alter table public.user_coverage drop constraint if exists user_coverage_window_check;
alter table public.user_coverage add  constraint user_coverage_window_check
  check (ends_on is null or ends_on >= starts_on);

alter table public.user_coverage drop constraint if exists user_coverage_not_self_check;
alter table public.user_coverage add  constraint user_coverage_not_self_check
  check (covering_user_id <> covered_user_id);

-- ── 3. Indexes ───────────────────────────────────────────────────────────────
-- The hot read is "which rows name ME as the cover?" on every Tasks page load.
create index if not exists idx_user_coverage_covering on public.user_coverage (covering_user_id, starts_on);
create index if not exists idx_user_coverage_covered  on public.user_coverage (covered_user_id,  starts_on);

-- ── 4. RLS ───────────────────────────────────────────────────────────────────
-- Read: any authenticated user. The Tasks page has to resolve "who is covering
-- for whom" to render the banner and the "Covering for X" marks, and a coverage
-- row carries no sensitive content (two user ids, two dates, an optional note).
--
-- Write: the exec tier ONLY. This copies the gate `admin_personnel` already
-- uses byte-for-byte — the SECURITY DEFINER `public.is_exec()` predicate
-- (user_profile.role = 'admin' AND is_active), one policy per command, granted
-- to the `authenticated` role. Its client-side twin is
-- canManageCoverage() / canAccessAdminPersonnel() in src/lib/permissions.js.
alter table public.user_coverage enable row level security;

drop policy if exists user_coverage_authenticated_read on public.user_coverage;
create policy user_coverage_authenticated_read on public.user_coverage
  for select to authenticated using (true);

drop policy if exists user_coverage_exec_insert on public.user_coverage;
create policy user_coverage_exec_insert on public.user_coverage
  for insert to authenticated with check (is_exec());

drop policy if exists user_coverage_exec_update on public.user_coverage;
create policy user_coverage_exec_update on public.user_coverage
  for update to authenticated using (is_exec()) with check (is_exec());

drop policy if exists user_coverage_exec_delete on public.user_coverage;
create policy user_coverage_exec_delete on public.user_coverage
  for delete to authenticated using (is_exec());

commit;

notify pgrst, 'reload schema';
