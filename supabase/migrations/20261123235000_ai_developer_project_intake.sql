-- Claude Chat Tracker: persistent, administrator-only project inbox.
-- Imported project context NEVER grants agent execution or publish authority.
-- No existing tables, tickets, resident records or worker switches are modified.
create table public.ai_developer_project_intake (
  id uuid primary key default gen_random_uuid(),
  source text not null default 'claude_chat_tracker'
    check (source = 'claude_chat_tracker'),
  source_id text not null check (length(source_id) between 1 and 160 and source_id ~ '^[a-zA-Z0-9_-]+$'),
  source_url text check (
    source_url is null or (
      length(source_url) <= 2048 and source_url ~ '^https://claude[.]ai/(chat|project|artifact)/[^[:space:]]+$'
    )
  ),
  title text not null check (length(btrim(title)) between 1 and 240),
  chat_status text not null check (chat_status in ('decision','working','merge','hold','moved','done')),
  area text not null check (length(area) between 1 and 80),
  owner_label text check (owner_label in ('Nina','Troy')),
  last_active date,
  verified_on date,
  verified_how text check (verified_how is null or length(verified_how) <= 600),
  scope text not null default '' check (length(scope) <= 6000),
  built text not null default '' check (length(built) <= 6000),
  outstanding text not null default '' check (length(outstanding) <= 6000),
  next_step text not null default '' check (length(next_step) <= 3000),
  -- No insert/update from this table can authorize code execution.
  requires_human_triage boolean not null default true check (requires_human_triage = true),
  approved_for_implementation boolean not null default false check (approved_for_implementation = false),
  imported_by uuid not null default auth.uid(),
  imported_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  unique (source,source_id)
);
create index ai_developer_project_intake_imported_idx on public.ai_developer_project_intake (updated_at desc);
alter table public.ai_developer_project_intake enable row level security;
revoke all on public.ai_developer_project_intake from public, anon, authenticated;
grant select, insert on public.ai_developer_project_intake to authenticated;
-- The browser may update only imported project summaries, never the source identity,
-- importer, authorization flags, or record timestamps. No DELETE grant.
grant update (source_url, title, chat_status, area, owner_label, last_active,
  verified_on, verified_how, scope, built, outstanding, next_step)
  on public.ai_developer_project_intake to authenticated;
create policy ai_dev_project_intake_read on public.ai_developer_project_intake
  for select to authenticated using ((select public.ai_developer_is_admin()));
create policy ai_dev_project_intake_create on public.ai_developer_project_intake
  for insert to authenticated with check ((select public.ai_developer_is_admin()) and imported_by = (select auth.uid()));
create policy ai_dev_project_intake_edit on public.ai_developer_project_intake
  for update to authenticated
  using ((select public.ai_developer_is_admin()))
  with check ((select public.ai_developer_is_admin()));
-- imported_by is immutable (not granted UPDATE); other active admins can update summaries.
comment on table public.ai_developer_project_intake is
  'Reviewed Claude project summaries only. Not an engineering work queue. Does not authorize implementation, publishing, database writes or release.';

-- Maintain the timestamp on any legitimate summary update without granting clients
-- permission to edit it directly. The function is invoker-owned and grants no rights.
create function public.ai_dev_project_intake_touch_updated_at()
returns trigger language plpgsql security invoker set search_path = public, pg_temp as $fn$
begin
  new.updated_at = now();
  return new;
end $fn$;
revoke all on function public.ai_dev_project_intake_touch_updated_at() from public, anon, authenticated;
create trigger ai_dev_project_intake_touch_updated_at
before update on public.ai_developer_project_intake
for each row execute function public.ai_dev_project_intake_touch_updated_at();
