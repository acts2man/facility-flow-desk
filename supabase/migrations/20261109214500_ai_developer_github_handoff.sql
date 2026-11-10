-- AI Developer: CRM -> GitHub engineering handoff and verified status sync.
-- REVIEW / APPLY VIA THE NORMAL MIGRATION PIPELINE ONLY (merge to main). Do not apply through the Supabase MCP.
--
-- Design (docs/agent/CLAUDE_CODE_SCHEDULED_TASK.md, docs/agent/UNIFIED_AI_SUPPORT.md):
--   * An administrator approves a redacted assignment; an edge function (service role + the CRM's GitHub App) creates ONE private-repository
--     issue per assignment. This migration records the reservation, so a double click, a retry or a crash never creates a second issue.
--   * The owner's Claude Code scheduled task runs on Anthropic's cloud under the OWNER'S subscription. Nothing in this database or in the
--     edge functions holds or needs an Anthropic credential (API key, OAuth token or routine fire token).
--   * Status flows back only from GitHub webhook deliveries whose HMAC was verified by the edge function, reduced to a handful of facts, and
--     only from senders in an explicit allow-list. Completion states are never invented: "tests passed" is a GitHub Actions conclusion,
--     "draft PR ready" is a pull_request event, the rest are labels set by the Claude Code run and are shown as reported by it.
--   * Every function below is SECURITY DEFINER; browsers write no table directly; service-only functions are granted to service_role alone.

-- 1. Config (kill switch + who is allowed to speak for GitHub) ------------------------------------------------------------------------
create table if not exists public.ai_developer_github_config (
  id boolean primary key default true check (id),
  enabled boolean not null default false,
  repo text not null default 'acts2man/facility-flow-desk' check (repo = 'acts2man/facility-flow-desk'),
  issuer_login text check (issuer_login is null or issuer_login ~ '^[A-Za-z0-9][A-Za-z0-9-]{0,38}(\[bot\])?$'),
  agent_logins text[] not null default '{}' check (cardinality(agent_logins) <= 5),
  updated_by uuid references auth.users(id),
  updated_at timestamptz not null default now()
);
insert into public.ai_developer_github_config (id) values (true) on conflict do nothing;
alter table public.ai_developer_github_config enable row level security;
revoke all on public.ai_developer_github_config from public, anon, authenticated;

-- 2. Links (one row per GitHub issue created from a thread) -------------------------------------------------------------------------------
create table if not exists public.ai_developer_github_link (
  id uuid primary key default gen_random_uuid(),
  thread_id uuid not null references public.ai_developer_thread(id) on delete cascade,
  ref uuid not null unique default gen_random_uuid(),
  seq integer not null check (seq between 1 and 50),
  kind text not null check (kind in ('initial', 'followup', 'implement')),
  body_sha256 text not null check (body_sha256 ~ '^[0-9a-f]{64}$'),
  status text not null default 'reserved' check (status in
    ('reserved', 'sent', 'accepted', 'investigating', 'needs_info', 'plan_proposed', 'in_progress', 'pr_ready', 'closed', 'failed', 'superseded')),
  status_source text not null default 'crm' check (status_source in ('crm', 'claude_code_label', 'claude_code_comment', 'github_pull_request', 'github_issue')),
  issue_number integer check (issue_number is null or issue_number between 1 and 999999999),
  issue_url text check (issue_url is null or issue_url ~ '^https://github\.com/acts2man/facility-flow-desk/issues/[0-9]{1,9}$'),
  issue_state text not null default 'open' check (issue_state in ('open', 'closed')),
  protected_review_required boolean not null default false,
  issue_modified boolean not null default false,
  tests_state text not null default 'none' check (tests_state in ('none', 'passed', 'failed')),
  policy_state text not null default 'none' check (policy_state in ('none', 'clean', 'protected')),
  pr_number integer check (pr_number is null or pr_number between 1 and 9999999),
  pr_url text check (pr_url is null or pr_url ~ '^https://github\.com/acts2man/facility-flow-desk/pull/[0-9]{1,7}$'),
  pr_draft boolean,
  pr_merged boolean not null default false,
  pr_head_sha text check (pr_head_sha is null or pr_head_sha ~ '^[0-9a-f]{40}$'),
  failure text check (failure is null or length(failure) <= 300),
  created_by uuid not null default auth.uid() references auth.users(id),
  created_at timestamptz not null default now(),
  sent_at timestamptz,
  creating_at timestamptz,
  last_event_at timestamptz,
  unique (thread_id, seq)
);
create unique index if not exists ai_developer_github_link_issue_uniq on public.ai_developer_github_link (issue_number) where issue_number is not null;
-- At most one live assignment per thread: a second click cannot create a second issue.
create unique index if not exists ai_developer_github_link_one_active on public.ai_developer_github_link (thread_id)
  where status in ('reserved', 'sent', 'accepted', 'investigating', 'needs_info', 'plan_proposed', 'in_progress', 'pr_ready');
create index if not exists ai_developer_github_link_pr_idx on public.ai_developer_github_link (pr_number) where pr_number is not null;
create index if not exists ai_developer_github_link_sha_idx on public.ai_developer_github_link (pr_head_sha) where pr_head_sha is not null;

create table if not exists public.ai_developer_github_event (
  delivery_id text primary key check (delivery_id ~ '^[A-Za-z0-9:_.-]{8,100}$'),
  event text not null check (length(event) <= 40),
  action text check (action is null or length(action) <= 40),
  link_id uuid references public.ai_developer_github_link(id) on delete set null,
  applied boolean not null default false,
  reason text check (reason is null or length(reason) <= 120),
  received_at timestamptz not null default now()
);

alter table public.ai_developer_github_link enable row level security;
alter table public.ai_developer_github_event enable row level security;
revoke all on public.ai_developer_github_link, public.ai_developer_github_event from public, anon, authenticated;
grant select on public.ai_developer_github_link to authenticated;
create policy "ai_developer_github_link_owner_select" on public.ai_developer_github_link for select to authenticated
  using (exists (select 1 from public.ai_developer_thread t join public.user_profile up on up.id = t.created_by
                  where t.id = ai_developer_github_link.thread_id and t.created_by = (select auth.uid()) and up.role = 'admin'));

create or replace function public.ai_dev_gh_rank(p_status text) returns integer language sql immutable as $$
  select case p_status when 'sent' then 0 when 'accepted' then 1 when 'investigating' then 2 when 'needs_info' then 3 when 'plan_proposed' then 3
                       when 'in_progress' then 4 when 'pr_ready' then 5 else -1 end
$$;
revoke all on function public.ai_dev_gh_rank(text) from public, anon, authenticated;

-- 3. Owner functions (authenticated administrators) -------------------------------------------------------------------------------------
create or replace function public.ai_developer_github_set_config(p_enabled boolean, p_issuer text, p_agents text[]) returns void
language plpgsql security definer set search_path = public, pg_temp as $$
declare a text;
begin
  if not public.ai_developer_is_admin() then raise exception 'only an active platform administrator' using errcode = '42501'; end if;
  if p_issuer is not null and p_issuer !~ '^[A-Za-z0-9][A-Za-z0-9-]{0,38}(\[bot\])?$' then raise exception 'issuer login is not a GitHub login' using errcode = '22023'; end if;
  foreach a in array coalesce(p_agents, '{}') loop
    if a !~ '^[A-Za-z0-9][A-Za-z0-9-]{0,38}(\[bot\])?$' then raise exception 'agent login is not a GitHub login' using errcode = '22023'; end if;
  end loop;
  if p_enabled and (p_issuer is null or cardinality(coalesce(p_agents, '{}')) = 0) then raise exception 'name the CRM app login and at least one Claude Code login before enabling' using errcode = '22023'; end if;
  if p_enabled and exists (select 1 from unnest(p_agents) x where lower(x) = lower(p_issuer)) then raise exception 'the CRM app cannot also be a Claude Code login' using errcode = '22023'; end if;
  update public.ai_developer_github_config set enabled = coalesce(p_enabled, false), issuer_login = p_issuer, agent_logins = coalesce(p_agents, '{}'), updated_by = auth.uid(), updated_at = now() where id;
end $$;

create or replace function public.ai_developer_github_get_config() returns jsonb
language plpgsql stable security definer set search_path = public, pg_temp as $$
declare c public.ai_developer_github_config%rowtype;
begin
  if not public.ai_developer_is_admin() then raise exception 'only an active platform administrator' using errcode = '42501'; end if;
  select * into c from public.ai_developer_github_config where id;
  return jsonb_build_object('enabled', c.enabled, 'repo', c.repo, 'issuer_login', c.issuer_login, 'agent_logins', to_jsonb(c.agent_logins));
end $$;

-- Everything the edge function needs to BUILD the assignment, already redacted, after proving the caller may send it.
create or replace function public.ai_developer_github_prepare(p_thread_id uuid, p_kind text) returns jsonb
language plpgsql security definer set search_path = public, pg_temp as $$
declare
  c public.ai_developer_github_config%rowtype; t public.ai_developer_thread%rowtype; prev public.ai_developer_github_link%rowtype; v_seq integer;
  v_plan public.ai_developer_message%rowtype; v_answers text; v_since timestamptz;
begin
  if not public.ai_developer_is_admin() then raise exception 'only an active platform administrator can send an assignment to GitHub' using errcode = '42501'; end if;
  if p_kind not in ('initial', 'followup', 'implement') then raise exception 'unknown assignment kind' using errcode = '22023'; end if;
  select * into c from public.ai_developer_github_config where id;
  if not c.enabled then raise exception 'the GitHub handoff is switched off' using errcode = 'P0001'; end if;
  select * into t from public.ai_developer_thread where id = p_thread_id and created_by = auth.uid();
  if not found then raise exception 'unknown thread' using errcode = 'P0002'; end if;
  if t.engineering_status = 'closed' then raise exception 'this thread is closed' using errcode = 'P0001'; end if;
  select * into prev from public.ai_developer_github_link where thread_id = p_thread_id and status not in ('failed', 'reserved') order by seq desc limit 1;   -- a failed send does not count (retry); a reserved one is handled by reserve() under the thread lock
  select coalesce(max(seq), 0) + 1 into v_seq from public.ai_developer_github_link where thread_id = p_thread_id;
  if p_kind = 'initial' and prev.id is not null then raise exception 'this thread already has a GitHub assignment: send a follow-up instead' using errcode = 'P0001'; end if;
  if p_kind <> 'initial' then
    if prev.id is null then raise exception 'send the first assignment before a follow-up' using errcode = 'P0001'; end if;
    if prev.status in ('reserved', 'sent', 'accepted', 'investigating', 'in_progress') then
      raise exception 'the previous assignment is still being worked on (%): wait, or mark it abandoned', prev.status using errcode = 'P0001';
    end if;
  end if;
  if p_kind = 'implement' then
    if prev.id is not null and prev.status = 'pr_ready' then raise exception 'the previous pull request is still open: merge or close it first' using errcode = 'P0001'; end if;
    if t.protected_review then raise exception 'protected billing / payroll / access code is never implemented by Claude Code: it produces a plan and a human applies it' using errcode = 'P0001'; end if;
    if t.engineering_status <> 'plan_approved' or t.approved_plan_message_id is null then raise exception 'approve a plan first' using errcode = 'P0001'; end if;
    select * into v_plan from public.ai_developer_message where id = t.approved_plan_message_id and thread_id = p_thread_id and kind = 'plan';
    if not found or encode(sha256(convert_to(v_plan.body, 'UTF8')), 'hex') <> t.approved_plan_sha256 then raise exception 'the approved plan changed; review it again' using errcode = 'P0001'; end if;
    if public.ai_developer_redact(v_plan.body) is distinct from v_plan.body or length(btrim(v_plan.body)) > 7000 then raise exception 'the approved plan is too long or contains text the redactor would change; revise and approve it again' using errcode = 'P0001'; end if;
  end if;
  v_since := coalesce((select max(sent_at) from public.ai_developer_github_link where thread_id = p_thread_id and sent_at is not null), t.created_at);
  select string_agg(public.ai_developer_redact(m.body), E'\n\n' order by m.id) into v_answers
    from public.ai_developer_message m where m.thread_id = p_thread_id and m.author_kind = 'owner' and m.created_at > v_since;
  return jsonb_build_object(
    'seq', v_seq, 'kind', p_kind,
    'thread', jsonb_build_object('id', t.id, 'title', public.ai_developer_redact(t.title), 'classification', t.classification, 'module_id', t.module_id, 'protected_review', t.protected_review),
    'prior_issue', prev.issue_number,
    'context', public.ai_developer_thread_context_raw(p_thread_id, true),
    'answers', left(coalesce(v_answers, ''), 4000),
    'plan', case when p_kind = 'implement' then jsonb_build_object('text', public.ai_developer_redact(v_plan.body), 'sha256', t.approved_plan_sha256) else null end);
end $$;

-- Reserve the right to create ONE issue. Idempotent for the same body; rate-limited; refuses a second live assignment.
create or replace function public.ai_developer_github_reserve(p_thread_id uuid, p_kind text, p_body_sha256 text) returns jsonb
language plpgsql security definer set search_path = public, pg_temp as $$
declare l public.ai_developer_github_link%rowtype; v_prep jsonb; v_seq integer; prev public.ai_developer_github_link%rowtype;
begin
  if p_body_sha256 is null or p_body_sha256 !~ '^[0-9a-f]{64}$' then raise exception 'body hash must be 64 hex characters' using errcode = '22023'; end if;
  perform 1 from public.ai_developer_thread where id = p_thread_id and created_by = auth.uid() for update;   -- serialises double clicks
  if not found then raise exception 'unknown thread' using errcode = 'P0002'; end if;
  -- a retry of the same approval returns the same reservation instead of creating another
  select * into l from public.ai_developer_github_link where thread_id = p_thread_id and status = 'reserved' and body_sha256 = p_body_sha256 and kind = p_kind and created_by = auth.uid();
  if found then return jsonb_build_object('link_id', l.id, 'ref', l.ref, 'seq', l.seq, 'reused', true); end if;
  v_prep := public.ai_developer_github_prepare(p_thread_id, p_kind);   -- repeats every authorisation check inside the lock
  if exists (select 1 from public.ai_developer_github_link where thread_id = p_thread_id and status = 'reserved') then
    raise exception 'an earlier assignment is still being created; try again in a minute' using errcode = 'P0001';
  end if;
  if (select count(*) from public.ai_developer_github_link where created_by = auth.uid() and created_at > now() - interval '1 hour') >= 5 then
    raise exception 'at most 5 assignments per hour' using errcode = 'P0001';
  end if;
  if (select count(*) from public.ai_developer_github_link where status in ('reserved', 'sent', 'accepted', 'investigating', 'in_progress')) >= 3 then
    raise exception 'three assignments are already running; wait for one to finish' using errcode = 'P0001';
  end if;
  v_seq := (v_prep->>'seq')::integer;
  -- the one-active-assignment index forces the earlier live assignment to be superseded here, before the new row exists
  select * into prev from public.ai_developer_github_link where thread_id = p_thread_id and status not in ('failed', 'reserved') order by seq desc limit 1;
  if prev.id is not null and prev.status in ('needs_info', 'plan_proposed', 'pr_ready') then
    update public.ai_developer_github_link set status = 'superseded' where id = prev.id;
  end if;
  insert into public.ai_developer_github_link (thread_id, seq, kind, body_sha256, protected_review_required)
  values (p_thread_id, v_seq, p_kind, p_body_sha256, coalesce((v_prep->'thread'->>'protected_review')::boolean, false)) returning * into l;
  return jsonb_build_object('link_id', l.id, 'ref', l.ref, 'seq', l.seq, 'reused', false);
end $$;

create or replace function public.ai_developer_github_abandon(p_link_id uuid) returns void
language plpgsql security definer set search_path = public, pg_temp as $$
begin
  if not public.ai_developer_is_admin() then raise exception 'only an active platform administrator' using errcode = '42501'; end if;
  update public.ai_developer_github_link l set status = 'superseded'
   where l.id = p_link_id and l.status in ('reserved', 'sent', 'accepted', 'investigating', 'needs_info', 'plan_proposed', 'in_progress', 'pr_ready')
     and exists (select 1 from public.ai_developer_thread t where t.id = l.thread_id and t.created_by = auth.uid());
  if not found then raise exception 'unknown or already finished assignment' using errcode = 'P0002'; end if;
end $$;

create or replace function public.ai_developer_github_status(p_thread_id uuid) returns jsonb
language plpgsql stable security definer set search_path = public, pg_temp as $$
begin
  if not public.ai_developer_is_admin() then raise exception 'only an active platform administrator' using errcode = '42501'; end if;
  if not exists (select 1 from public.ai_developer_thread where id = p_thread_id and created_by = auth.uid()) then raise exception 'unknown thread' using errcode = 'P0002'; end if;
  return coalesce((select jsonb_agg(jsonb_build_object(
      'id', l.id, 'seq', l.seq, 'kind', l.kind, 'status', l.status, 'status_source', l.status_source, 'issue_number', l.issue_number, 'issue_url', l.issue_url,
      'issue_state', l.issue_state, 'protected_review_required', l.protected_review_required, 'issue_modified', l.issue_modified,
      'tests_state', l.tests_state, 'policy_state', l.policy_state, 'pr_number', l.pr_number, 'pr_url', l.pr_url, 'pr_draft', l.pr_draft, 'pr_merged', l.pr_merged,
      'failure', l.failure, 'sent_at', l.sent_at, 'last_event_at', l.last_event_at) order by l.seq desc)
    from public.ai_developer_github_link l where l.thread_id = p_thread_id), '[]'::jsonb);
end $$;

-- 4. Service-only functions (edge functions with the service role) ----------------------------------------------------------------------------
create or replace function public.ai_dev_gh_resident_names() returns text[]
language sql stable security definer set search_path = public, pg_temp as $$
  select coalesce(array_agg(n), '{}') from (
    select btrim(r.first_name) || ' ' || btrim(r.last_name) as n from public.resident r
     where r.first_name is not null and r.last_name is not null and length(btrim(r.first_name) || btrim(r.last_name)) >= 5 limit 5000) x
$$;

create or replace function public.ai_dev_gh_link_for_send(p_link_id uuid) returns jsonb
language sql stable security definer set search_path = public, pg_temp as $$
  select jsonb_build_object('id', l.id, 'ref', l.ref, 'seq', l.seq, 'kind', l.kind, 'status', l.status, 'body_sha256', l.body_sha256, 'issue_number', l.issue_number,
                            'thread_id', l.thread_id, 'created_by', l.created_by)
    from public.ai_developer_github_link l where l.id = p_link_id
$$;

create or replace function public.ai_dev_gh_mark_sent(p_link_id uuid, p_issue_number integer, p_issue_url text) returns void
language plpgsql security definer set search_path = public, pg_temp as $$
declare l public.ai_developer_github_link%rowtype;
begin
  update public.ai_developer_github_link set status = 'sent', status_source = 'crm', issue_number = p_issue_number, issue_url = p_issue_url, sent_at = now(), last_event_at = now(), failure = null
   where id = p_link_id and status = 'reserved' returning * into l;
  if not found then
    select * into l from public.ai_developer_github_link where id = p_link_id;
    if found and l.status <> 'reserved' and l.issue_number = p_issue_number then return; end if;   -- already recorded (retry)
    raise exception 'this reservation is not waiting to be sent' using errcode = 'P0001';
  end if;
  insert into public.ai_developer_message (thread_id, author_kind, kind, body)
  values (l.thread_id, 'system', 'status', 'Sent to GitHub as issue #' || p_issue_number || ' (assignment ' || l.seq || ', ' || l.kind || '). The Claude Code scheduled task picks it up from there; status below comes from GitHub.');
end $$;

-- Exactly one caller may create the issue for a reservation (a double click or a retry after a crash waits two minutes before taking over).
create or replace function public.ai_dev_gh_claim_create(p_link_id uuid) returns boolean
language plpgsql security definer set search_path = public, pg_temp as $$
begin
  update public.ai_developer_github_link set creating_at = now()
   where id = p_link_id and status = 'reserved' and (creating_at is null or creating_at < now() - interval '2 minutes');
  return found;
end $$;

create or replace function public.ai_dev_gh_mark_failed(p_link_id uuid, p_reason text) returns void
language plpgsql security definer set search_path = public, pg_temp as $$
begin
  update public.ai_developer_github_link set status = 'failed', failure = left(coalesce(p_reason, 'unknown'), 300) where id = p_link_id and status = 'reserved';
end $$;

-- Apply one VERIFIED, REDUCED webhook fact. The caller (edge function) already checked the HMAC and the repository; this decides whether the sender
-- may speak, whether the event moves the link forward, and records the result. Redelivery of the same delivery id is a no-op.
create or replace function public.ai_dev_gh_apply_event(p_delivery text, p_event text, p_action text, p_summary jsonb) returns jsonb
language plpgsql security definer set search_path = public, pg_temp as $$
declare
  c public.ai_developer_github_config%rowtype; l public.ai_developer_github_link%rowtype; t public.ai_developer_thread%rowtype;
  k text := p_summary->>'kind'; v_sender text := lower(coalesce(p_summary->>'sender', ''));
  v_agent boolean; v_issuer boolean; v_issue integer; v_pr integer; v_new text; v_text text; v_rows integer; v_msg text; v_body text; v_kind text;
begin
  if p_delivery is null or p_delivery !~ '^[A-Za-z0-9:_.-]{8,100}$' then raise exception 'bad delivery id' using errcode = '22023'; end if;
  insert into public.ai_developer_github_event (delivery_id, event, action) values (p_delivery, left(coalesce(p_event, ''), 40), left(p_action, 40)) on conflict do nothing;
  get diagnostics v_rows = row_count;
  if v_rows = 0 then return jsonb_build_object('applied', false, 'reason', 'duplicate'); end if;
  select * into c from public.ai_developer_github_config where id;
  v_agent := v_sender <> '' and exists (select 1 from unnest(c.agent_logins) a where lower(a) = v_sender);
  v_issuer := v_sender <> '' and lower(coalesce(c.issuer_login, '')) = v_sender;
  if not c.enabled then update public.ai_developer_github_event set reason = 'handoff switched off' where delivery_id = p_delivery; return jsonb_build_object('applied', false, 'reason', 'handoff switched off'); end if;

  -- locate the link from facts only
  if k in ('issue_label', 'issue_closed', 'issue_reopened', 'issue_edited', 'issue_comment') and (p_summary->>'issue_number') ~ '^[0-9]{1,9}$' then
    v_issue := (p_summary->>'issue_number')::integer;
    select * into l from public.ai_developer_github_link where issue_number = v_issue for update;
  elsif k = 'pr' then
    if (p_summary->>'pr_number') ~ '^[0-9]{1,7}$' then v_pr := (p_summary->>'pr_number')::integer; end if;
    if (p_summary->>'pr_ref') ~ '^[0-9a-f-]{36}$' then select * into l from public.ai_developer_github_link where ref = (p_summary->>'pr_ref')::uuid for update; end if;
    if l.id is null and v_pr is not null then select * into l from public.ai_developer_github_link where pr_number = v_pr for update; end if;
  elsif k = 'check' then
    if (p_summary->>'check_head_sha') ~ '^[0-9a-f]{40}$' then select * into l from public.ai_developer_github_link where pr_head_sha = p_summary->>'check_head_sha' for update; end if;
  end if;
  -- Not remembered: an event can arrive before the CRM has recorded the issue number, the pull request or its head commit (a webhook race).
  -- Forgetting the delivery lets a GitHub redelivery, or "Refresh from GitHub", apply it later; an event for something that is not ours is simply dropped again.
  if l.id is null then delete from public.ai_developer_github_event where delivery_id = p_delivery; return jsonb_build_object('applied', false, 'reason', 'no matching assignment'); end if;
  select * into t from public.ai_developer_thread where id = l.thread_id for update;
  update public.ai_developer_github_event set link_id = l.id where delivery_id = p_delivery;

  if k = 'issue_label' then
    if not v_agent then update public.ai_developer_github_event set reason = 'sender not authorised' where delivery_id = p_delivery; return jsonb_build_object('applied', false, 'reason', 'sender not authorised'); end if;
    v_new := case p_summary->>'label' when 'care-hub:accepted' then 'accepted' when 'care-hub:investigating' then 'investigating' when 'care-hub:needs-info' then 'needs_info'
               when 'care-hub:plan-proposed' then 'plan_proposed' when 'care-hub:in-progress' then 'in_progress' when 'care-hub:protected-review' then 'protected_review' else null end;
    if v_new is null then update public.ai_developer_github_event set reason = 'label not tracked' where delivery_id = p_delivery; return jsonb_build_object('applied', false, 'reason', 'label not tracked'); end if;
    if v_new = 'protected_review' then
      update public.ai_developer_github_link set protected_review_required = true, last_event_at = now() where id = l.id;
      update public.ai_developer_thread set protected_review = true, updated_at = now() where id = l.thread_id;
      insert into public.ai_developer_message (thread_id, author_kind, kind, body) values (l.thread_id, 'system', 'status', 'GitHub: Requires protected-code review (reported by the Claude Code run). A person must review any change; Claude Code does not edit protected billing, payroll or access code.');
    else
      if l.status = 'reserved' then delete from public.ai_developer_github_event where delivery_id = p_delivery; return jsonb_build_object('applied', false, 'reason', 'deferred: assignment still being created'); end if;
      if l.status in ('superseded', 'failed', 'closed') or public.ai_dev_gh_rank(v_new) < public.ai_dev_gh_rank(l.status) then
        update public.ai_developer_github_event set reason = 'out of order' where delivery_id = p_delivery; return jsonb_build_object('applied', false, 'reason', 'out of order'); end if;
      update public.ai_developer_github_link set status = v_new, status_source = 'claude_code_label', last_event_at = now() where id = l.id;
      if v_new = 'in_progress' and t.engineering_status = 'plan_approved' then update public.ai_developer_thread set engineering_status = 'in_progress', updated_at = now() where id = l.thread_id; end if;
      insert into public.ai_developer_message (thread_id, author_kind, kind, body)
      values (l.thread_id, 'system', 'status', 'GitHub: ' || case v_new when 'accepted' then 'Assignment accepted' when 'investigating' then 'Investigating' when 'needs_info' then 'Waiting for clarification'
                                                        when 'plan_proposed' then 'Plan proposed' else 'Development underway' end || ' (label set by the Claude Code run on issue #' || l.issue_number || ').');
    end if;

  elsif k = 'issue_closed' then
    if not (v_agent or v_issuer) then update public.ai_developer_github_event set reason = 'sender not authorised' where delivery_id = p_delivery; return jsonb_build_object('applied', false, 'reason', 'sender not authorised'); end if;
    update public.ai_developer_github_link set issue_state = 'closed', status = case when status = 'sent' then 'closed' else status end, status_source = case when status = 'sent' then 'github_issue' else status_source end, last_event_at = now() where id = l.id;
    insert into public.ai_developer_message (thread_id, author_kind, kind, body) values (l.thread_id, 'system', 'status', 'GitHub: issue #' || l.issue_number || ' was closed.');
  elsif k = 'issue_reopened' then
    if not (v_agent or v_issuer) then update public.ai_developer_github_event set reason = 'sender not authorised' where delivery_id = p_delivery; return jsonb_build_object('applied', false, 'reason', 'sender not authorised'); end if;
    update public.ai_developer_github_link set issue_state = 'open', last_event_at = now() where id = l.id;

  elsif k = 'issue_edited' then
    if coalesce((p_summary->>'edited_body')::boolean, false) and not v_issuer then
      update public.ai_developer_github_link set issue_modified = true, last_event_at = now() where id = l.id;
      insert into public.ai_developer_message (thread_id, author_kind, kind, body) values (l.thread_id, 'system', 'status',
        'GitHub: the text of issue #' || l.issue_number || ' was edited after the CRM created it. The scheduled task verifies the integrity hash and will refuse an edited assignment; review the issue before relying on anything it does.');
    else update public.ai_developer_github_event set reason = 'edit ignored' where delivery_id = p_delivery; return jsonb_build_object('applied', false, 'reason', 'edit ignored'); end if;

  elsif k = 'issue_comment' then
    v_kind := p_summary->>'comment_kind';
    if not v_agent then update public.ai_developer_github_event set reason = 'sender not authorised' where delivery_id = p_delivery; return jsonb_build_object('applied', false, 'reason', 'sender not authorised'); end if;
    if v_kind not in ('plan', 'question', 'finding') or p_summary->>'comment_text' is null then update public.ai_developer_github_event set reason = 'comment not tracked' where delivery_id = p_delivery; return jsonb_build_object('applied', false, 'reason', 'comment not tracked'); end if;
    v_text := p_summary->>'comment_text';
    if substring(split_part(v_text, E'\n', 1) from 'ref=([0-9a-f-]{36})') is distinct from l.ref::text then
      update public.ai_developer_github_event set reason = 'reference mismatch' where delivery_id = p_delivery; return jsonb_build_object('applied', false, 'reason', 'reference mismatch'); end if;
    if l.status = 'reserved' then delete from public.ai_developer_github_event where delivery_id = p_delivery; return jsonb_build_object('applied', false, 'reason', 'deferred: assignment still being created'); end if;
    if l.status in ('superseded', 'failed', 'closed') then update public.ai_developer_github_event set reason = 'assignment not active' where delivery_id = p_delivery; return jsonb_build_object('applied', false, 'reason', 'assignment not active'); end if;
    -- hidden HTML comments and invisible / bidi characters are removed before the text is stored or shown
    v_body := left(public.ai_developer_redact(btrim(regexp_replace(regexp_replace(substring(v_text from position(E'\n' in v_text) + 1), '<!--.*?-->', '', 'g'), '[\u200b-\u200f\u202a-\u202e\u2060-\u206f\ufeff]', '', 'g'))), 7800);
    if length(btrim(v_body)) = 0 then update public.ai_developer_github_event set reason = 'empty comment' where delivery_id = p_delivery; return jsonb_build_object('applied', false, 'reason', 'empty comment'); end if;
    insert into public.ai_developer_message (thread_id, author_kind, kind, body) values (l.thread_id, 'claude_code', v_kind, v_body);
    if v_kind = 'plan' then
      update public.ai_developer_github_link set status = 'plan_proposed', status_source = 'claude_code_comment', last_event_at = now() where id = l.id and public.ai_dev_gh_rank('plan_proposed') >= public.ai_dev_gh_rank(status);
      update public.ai_developer_thread set updated_at = now(),
        engineering_status = case when engineering_status in ('discussing', 'needs_clarification', 'plan_proposed', 'plan_approved') then 'plan_proposed' else engineering_status end,
        approved_plan_message_id = case when engineering_status = 'plan_approved' then null else approved_plan_message_id end,
        approved_plan_sha256 = case when engineering_status = 'plan_approved' then null else approved_plan_sha256 end,
        plan_approved_at = case when engineering_status = 'plan_approved' then null else plan_approved_at end where id = l.thread_id;
    elsif v_kind = 'question' then
      update public.ai_developer_github_link set status = 'needs_info', status_source = 'claude_code_comment', last_event_at = now() where id = l.id and public.ai_dev_gh_rank('needs_info') >= public.ai_dev_gh_rank(status);
      update public.ai_developer_thread set updated_at = now(), engineering_status = case when engineering_status in ('discussing', 'plan_proposed') then 'needs_clarification' else engineering_status end where id = l.thread_id;
    end if;

  elsif k = 'pr' then
    if not v_agent then update public.ai_developer_github_event set reason = 'sender not authorised' where delivery_id = p_delivery; return jsonb_build_object('applied', false, 'reason', 'sender not authorised'); end if;
    if l.status = 'reserved' then delete from public.ai_developer_github_event where delivery_id = p_delivery; return jsonb_build_object('applied', false, 'reason', 'deferred: assignment still being created'); end if;
    if l.status in ('superseded', 'failed') then update public.ai_developer_github_event set reason = 'assignment not active' where delivery_id = p_delivery; return jsonb_build_object('applied', false, 'reason', 'assignment not active'); end if;
    if l.pr_number is not null and l.pr_number <> v_pr then update public.ai_developer_github_event set reason = 'different pull request' where delivery_id = p_delivery; return jsonb_build_object('applied', false, 'reason', 'different pull request'); end if;
    if (p_summary->>'pr_url') !~ '^https://github\.com/acts2man/facility-flow-desk/pull/[0-9]{1,7}$' then update public.ai_developer_github_event set reason = 'bad pull request url' where delivery_id = p_delivery; return jsonb_build_object('applied', false, 'reason', 'bad pull request url'); end if;
    update public.ai_developer_github_link set pr_number = v_pr, pr_url = p_summary->>'pr_url', pr_draft = coalesce((p_summary->>'pr_draft')::boolean, false),
           pr_merged = coalesce((p_summary->>'pr_merged')::boolean, false),
           tests_state = case when pr_head_sha is distinct from nullif(p_summary->>'pr_head_sha', '') then 'none' else tests_state end,
           policy_state = case when pr_head_sha is distinct from nullif(p_summary->>'pr_head_sha', '') then 'none' else policy_state end,
           pr_head_sha = nullif(p_summary->>'pr_head_sha', ''),
           status = case when coalesce(p_summary->>'pr_state', '') = 'open' then 'pr_ready'
                         when coalesce(p_summary->>'pr_state', '') = 'closed' then 'closed' else status end,
           status_source = case when coalesce(p_summary->>'pr_state', '') in ('open', 'closed') then 'github_pull_request' else status_source end, last_event_at = now()
     where id = l.id;
    if l.pr_number is null and coalesce(p_summary->>'pr_state', '') = 'open' then
      insert into public.ai_developer_message (thread_id, author_kind, kind, body) values (l.thread_id, 'system', 'status',
        'GitHub: Draft PR ready - ' || (p_summary->>'pr_url') || case when coalesce((p_summary->>'pr_draft')::boolean, false) then '' else ' (NOTE: it is not marked as a draft)' end || '. Verified by GitHub. Review it there; the CRM never merges or deploys.');
      if t.engineering_status in ('plan_approved', 'in_progress') then
        update public.ai_developer_thread set draft_pr_url = p_summary->>'pr_url', engineering_status = 'pr_open', updated_at = now() where id = l.thread_id;
      end if;
    end if;
    if coalesce(p_summary->>'pr_state', '') = 'closed' and not coalesce((p_summary->>'pr_merged')::boolean, false) and l.status <> 'closed' then
      insert into public.ai_developer_message (thread_id, author_kind, kind, body) values (l.thread_id, 'system', 'status', 'GitHub: the pull request was closed WITHOUT being merged. No change from it is on main. Send a follow-up if the work should continue.');
    end if;
    if coalesce((p_summary->>'pr_merged')::boolean, false) and not l.pr_merged then
      insert into public.ai_developer_message (thread_id, author_kind, kind, body) values (l.thread_id, 'system', 'status', 'GitHub: the pull request was merged on GitHub (by a person with access). Nothing here deploys it; check Netlify and Supabase.');
    end if;

  elsif k = 'check' then
    if coalesce(p_summary->>'check_app', '') <> 'github-actions' then update public.ai_developer_github_event set reason = 'check not from GitHub Actions' where delivery_id = p_delivery; return jsonb_build_object('applied', false, 'reason', 'check not from GitHub Actions'); end if;
    if p_summary->>'check_name' = 'care-hub tests (vitest and build)' then
      v_new := case p_summary->>'check_conclusion' when 'success' then 'passed' when 'failure' then 'failed' when 'timed_out' then 'failed' else null end;
      if v_new is null then update public.ai_developer_github_event set reason = 'check inconclusive' where delivery_id = p_delivery; return jsonb_build_object('applied', false, 'reason', 'check inconclusive'); end if;
      update public.ai_developer_github_link set tests_state = v_new, last_event_at = now() where id = l.id;
      insert into public.ai_developer_message (thread_id, author_kind, kind, body) values (l.thread_id, 'system', 'status', 'GitHub: tests ' || case v_new when 'passed' then 'passed' else 'FAILED' end || ' on the pull request (GitHub Actions check "care-hub tests", verified by GitHub).');
    elsif p_summary->>'check_name' = 'care-hub protected-code review required (fails when protected files change)' then
      v_new := case p_summary->>'check_conclusion' when 'success' then 'clean' when 'failure' then 'protected' else null end;
      if v_new is null then update public.ai_developer_github_event set reason = 'check inconclusive' where delivery_id = p_delivery; return jsonb_build_object('applied', false, 'reason', 'check inconclusive'); end if;
      -- sticky: once the policy check reported 'protected' for this head commit, a later 'clean' (e.g. from a look-alike job in the pull request) cannot undo it
      update public.ai_developer_github_link set policy_state = case when policy_state = 'protected' then 'protected' else v_new end, protected_review_required = protected_review_required or v_new = 'protected', last_event_at = now() where id = l.id;
      if v_new = 'protected' then
        update public.ai_developer_thread set protected_review = true, updated_at = now() where id = l.thread_id;
        insert into public.ai_developer_message (thread_id, author_kind, kind, body) values (l.thread_id, 'system', 'status', 'GitHub: Requires protected-code review - the pull request changes protected files (GitHub Actions check, verified by GitHub). A person must review every line before any merge.');
      end if;
    else update public.ai_developer_github_event set reason = 'check not tracked' where delivery_id = p_delivery; return jsonb_build_object('applied', false, 'reason', 'check not tracked'); end if;
  else
    update public.ai_developer_github_event set reason = 'event not tracked' where delivery_id = p_delivery; return jsonb_build_object('applied', false, 'reason', 'event not tracked');
  end if;
  update public.ai_developer_github_event set applied = true where delivery_id = p_delivery;
  return jsonb_build_object('applied', true, 'link_id', l.id);
end $$;

-- 5. Grants -----------------------------------------------------------------------------------------------------------------------------------
revoke all on function public.ai_developer_github_set_config(boolean, text, text[]), public.ai_developer_github_get_config(), public.ai_developer_github_prepare(uuid, text),
  public.ai_developer_github_reserve(uuid, text, text), public.ai_developer_github_abandon(uuid), public.ai_developer_github_status(uuid),
  public.ai_dev_gh_resident_names(), public.ai_dev_gh_link_for_send(uuid), public.ai_dev_gh_mark_sent(uuid, integer, text), public.ai_dev_gh_mark_failed(uuid, text), public.ai_dev_gh_claim_create(uuid),
  public.ai_dev_gh_apply_event(text, text, text, jsonb) from public, anon, authenticated;
grant execute on function public.ai_developer_github_set_config(boolean, text, text[]), public.ai_developer_github_get_config(), public.ai_developer_github_prepare(uuid, text),
  public.ai_developer_github_reserve(uuid, text, text), public.ai_developer_github_abandon(uuid), public.ai_developer_github_status(uuid) to authenticated;
do $$ begin
  if exists (select 1 from pg_roles where rolname = 'service_role') then
    grant execute on function public.ai_dev_gh_resident_names(), public.ai_dev_gh_link_for_send(uuid), public.ai_dev_gh_mark_sent(uuid, integer, text), public.ai_dev_gh_mark_failed(uuid, text), public.ai_dev_gh_claim_create(uuid),
      public.ai_dev_gh_apply_event(text, text, text, jsonb) to service_role;
  end if;
end $$;
