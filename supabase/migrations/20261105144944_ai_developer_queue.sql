-- AI Developer queue foundation. REVIEW / APPLY VIA NORMAL MIGRATION PIPELINE ONLY.
-- No model invocation, GitHub credentials, or worker execution occurs in Postgres.
-- The admin-only client may create and read its own jobs. Only a trusted server
-- using service_role may transition status or append events.
create table if not exists public.ai_developer_job (
  id uuid primary key default gen_random_uuid(),
  requested_by uuid not null default auth.uid() references auth.users(id),
  kind text not null check (kind in ('feature', 'bugfix')),
  title text not null check (length(btrim(title)) between 5 and 120),
  description text not null check (length(btrim(description)) between 15 and 7000),
  acceptance text not null default '' check (length(acceptance) <= 2500),
  status text not null default 'queued' check (status in (
    'queued', 'investigating', 'plan_ready', 'approved', 'implementing',
    'verifying', 'review_ready', 'blocked', 'failed', 'cancelled'
  )),
  source_sha text,
  draft_pr_url text,
  cost_usd numeric(10,4) not null default 0 check (cost_usd >= 0),
  error_summary text,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);

create table if not exists public.ai_developer_event (
  id bigint generated always as identity primary key,
  job_id uuid not null references public.ai_developer_job(id) on delete cascade,
  stage text not null,
  status text not null,
  message text not null check (length(message) <= 1500),
  cost_usd numeric(10,4) check (cost_usd >= 0),
  created_at timestamptz not null default now()
);

create index if not exists ai_developer_job_owner_created_idx
  on public.ai_developer_job(requested_by, created_at desc);
create index if not exists ai_developer_event_job_created_idx
  on public.ai_developer_event(job_id, created_at desc);

alter table public.ai_developer_job enable row level security;
alter table public.ai_developer_event enable row level security;

-- No blanket authenticated write privilege: clients cannot forge completion,
-- change a budget, publish a PR, or write worker audit events.
revoke all on public.ai_developer_job from public, anon, authenticated;
revoke all on public.ai_developer_event from public, anon, authenticated;
grant usage on schema public to authenticated;
grant select on public.ai_developer_job to authenticated;
grant insert (kind, title, description, acceptance) on public.ai_developer_job to authenticated;
grant select on public.ai_developer_event to authenticated;

-- Select a platform administrator by authoritative user_profile.role,
-- not client-provided metadata or a functional-role shortcut.
create policy "ai_developer_job_admin_select"
  on public.ai_developer_job for select to authenticated
  using (
    requested_by = (select auth.uid())
    and exists (
      select 1 from public.user_profile up
      where up.id = (select auth.uid()) and up.role = 'admin'
    )
  );

create policy "ai_developer_job_admin_insert"
  on public.ai_developer_job for insert to authenticated
  with check (
    requested_by = (select auth.uid())
    and status = 'queued'
    and cost_usd = 0
    and draft_pr_url is null
    and source_sha is null
    and exists (
      select 1 from public.user_profile up
      where up.id = (select auth.uid()) and up.role = 'admin'
    )
  );

create policy "ai_developer_event_admin_select"
  on public.ai_developer_event for select to authenticated
  using (
    exists (
      select 1 from public.ai_developer_job j
      where j.id = ai_developer_event.job_id
        and j.requested_by = (select auth.uid())
    )
  );

-- Worker writes require a separate service-role credential and an independent
-- server-side authorization check. Do not grant UPDATE/DELETE/INSERT on events
-- to browsers. No trigger or cron automatically runs queued tasks.
