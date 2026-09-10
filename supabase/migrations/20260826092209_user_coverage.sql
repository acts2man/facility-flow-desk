-- Recovered from supabase_migrations.schema_migrations. Already applied in production. Do not edit.
-- User Coverage — let a designated backup see and work someone's task queue
-- while they are out, without reassigning every task by hand.

create table if not exists public.user_coverage (
  id               uuid primary key default gen_random_uuid(),
  covered_user_id  uuid not null references public.user_profile(id),
  covering_user_id uuid not null references public.user_profile(id),
  starts_on        date not null,
  ends_on          date,
  note             text,
  created_by       uuid references public.user_profile(id),
  created_at       timestamptz default now()
);

comment on table public.user_coverage is
  'Temporary task-queue coverage: covering_user_id may see and act on covered_user_id''s open tasks and review inbox while today falls inside [starts_on, coalesce(ends_on, infinity)]. Never reassigns a task and never re-attributes an action — task_event.actor_id stays the covering user.';

alter table public.user_coverage drop constraint if exists user_coverage_window_check;
alter table public.user_coverage add  constraint user_coverage_window_check
  check (ends_on is null or ends_on >= starts_on);

alter table public.user_coverage drop constraint if exists user_coverage_not_self_check;
alter table public.user_coverage add  constraint user_coverage_not_self_check
  check (covering_user_id <> covered_user_id);

create index if not exists idx_user_coverage_covering on public.user_coverage (covering_user_id, starts_on);
create index if not exists idx_user_coverage_covered  on public.user_coverage (covered_user_id,  starts_on);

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

notify pgrst, 'reload schema';
