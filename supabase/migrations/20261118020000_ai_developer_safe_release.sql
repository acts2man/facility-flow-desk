-- AI Developer: safe automatic release (server-side policy half).
--
-- WHAT THIS IS. The merge decision is made by a GitHub Actions gate (.github/workflows/care-hub-release-gate.yml, scripts/agent/release-gate.mjs) that runs
-- trusted code from main and never executes pull-request code. This migration holds the part that must live in the CRM database, because only the CRM knows
-- whether an administrator authorised it:
--   * the administrator's per-assignment choice "allow automatic release if eligible" (ai_developer_github_link.release_auto), taken when they approve the
--     previewed GitHub assignment (the issue text carries the matching line, so the SHA-256 they approved covers it); never stored for protected work;
--   * a global switch (release_enabled, OFF by default) and a pause that the system itself sets when a deployment or health check fails;
--   * a single-flight lease so two releases can never overlap;
--   * the reporting path: every gate outcome becomes a fixed-wording status message in the engineering thread.
-- Functions are service-only (called by the ai-dev-release edge function after an HMAC check) except the three administrator controls.

alter table public.ai_developer_github_config
  add column if not exists release_enabled boolean not null default false,
  add column if not exists release_paused_at timestamptz,
  add column if not exists release_paused_reason text check (release_paused_reason is null or length(release_paused_reason) <= 300),
  add column if not exists release_inflight_pr integer,
  add column if not exists release_inflight_until timestamptz;

alter table public.ai_developer_github_link
  add column if not exists release_auto boolean not null default false,
  add column if not exists release_state text not null default 'none' check (release_state in ('none', 'verifying', 'blocked', 'merged', 'deployed', 'deploy_failed', 'health_failed')),
  add column if not exists release_head_sha text check (release_head_sha is null or release_head_sha ~ '^[0-9a-f]{40}$'),
  add column if not exists merge_sha text check (merge_sha is null or merge_sha ~ '^[0-9a-f]{40}$'),
  add column if not exists release_category text check (release_category is null or release_category in ('test_only', 'frontend_allowlist'));

create table if not exists public.ai_developer_release_event (
  id bigint generated always as identity primary key,
  link_id uuid not null references public.ai_developer_github_link(id) on delete cascade,
  phase text not null check (phase in ('blocked', 'merged', 'deployed', 'deploy_failed', 'health_failed')),
  head_sha text check (head_sha is null or head_sha ~ '^[0-9a-f]{40}$'),
  merge_sha text check (merge_sha is null or merge_sha ~ '^[0-9a-f]{40}$'),
  detail jsonb not null default '{}'::jsonb check (length(detail::text) <= 4000),
  created_at timestamptz not null default now()
);
create unique index if not exists ai_developer_release_event_once on public.ai_developer_release_event (link_id, phase, coalesce(merge_sha, head_sha, ''));
alter table public.ai_developer_release_event enable row level security;
revoke all on public.ai_developer_release_event from public, anon, authenticated;

-- The reservation now carries the administrator's release choice (new parameter, default false: old callers keep working).
drop function if exists public.ai_developer_github_reserve(uuid, text, text);
create or replace function public.ai_developer_github_reserve(p_thread_id uuid, p_kind text, p_body_sha256 text, p_release_auto boolean default false) returns jsonb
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
  insert into public.ai_developer_github_link (thread_id, seq, kind, body_sha256, protected_review_required, release_auto)
  values (p_thread_id, v_seq, p_kind, p_body_sha256, coalesce((v_prep->'thread'->>'protected_review')::boolean, false),
          -- the administrator's tick is honoured only for unprotected work (the hash they approved contains the matching release line)
          coalesce(p_release_auto, false) and not coalesce((v_prep->'thread'->>'protected_review')::boolean, false)) returning * into l;
  return jsonb_build_object('link_id', l.id, 'ref', l.ref, 'seq', l.seq, 'reused', false);
end $$;

-- Status / overview rows now carry the release facts.
create or replace function public.ai_developer_github_status(p_thread_id uuid) returns jsonb
language plpgsql stable security definer set search_path = public, pg_temp as $$
begin
  if not public.ai_developer_is_admin() then raise exception 'only an active platform administrator' using errcode = '42501'; end if;
  if not exists (select 1 from public.ai_developer_thread where id = p_thread_id and created_by = auth.uid()) then raise exception 'unknown thread' using errcode = 'P0002'; end if;
  return coalesce((select jsonb_agg(jsonb_build_object(
      'id', l.id, 'seq', l.seq, 'kind', l.kind, 'status', l.status, 'status_source', l.status_source, 'issue_number', l.issue_number, 'issue_url', l.issue_url,
      'issue_state', l.issue_state, 'protected_review_required', l.protected_review_required, 'issue_modified', l.issue_modified,
      'tests_state', l.tests_state, 'policy_state', l.policy_state, 'pr_number', l.pr_number, 'pr_url', l.pr_url, 'pr_draft', l.pr_draft, 'pr_merged', l.pr_merged,
      'failure', l.failure, 'release_auto', l.release_auto, 'release_state', l.release_state, 'merge_sha', l.merge_sha, 'release_category', l.release_category, 'sent_at', l.sent_at, 'last_event_at', l.last_event_at) order by l.seq desc)
    from public.ai_developer_github_link l where l.thread_id = p_thread_id), '[]'::jsonb);
end $$;

create or replace function public.ai_developer_engineering_overview() returns jsonb
language plpgsql stable security definer set search_path = public, pg_temp as $$
begin
  if not public.ai_developer_is_admin() then raise exception 'only an active platform administrator' using errcode = '42501'; end if;
  return coalesce((select jsonb_agg(x order by (x->>'updated_at') desc) from (
    select jsonb_build_object(
      'id', t.id, 'title', t.title, 'source', t.source, 'ticket_id', t.ticket_id, 'ticket_number', tk.ticket_number,
      'engineering_status', t.engineering_status, 'module_id', t.module_id, 'protected_review', t.protected_review,
      'draft_pr_url', t.draft_pr_url, 'created_at', t.created_at, 'updated_at', t.updated_at,
      'link', (select jsonb_build_object('id', l.id, 'seq', l.seq, 'kind', l.kind, 'status', l.status, 'status_source', l.status_source, 'issue_number', l.issue_number,
                                          'issue_url', l.issue_url, 'tests_state', l.tests_state, 'policy_state', l.policy_state, 'pr_number', l.pr_number, 'pr_url', l.pr_url,
                                          'pr_draft', l.pr_draft, 'pr_merged', l.pr_merged, 'last_event_at', l.last_event_at,
                                          'release_auto', l.release_auto, 'release_state', l.release_state, 'merge_sha', l.merge_sha)
                 from public.ai_developer_github_link l where l.thread_id = t.id and l.status <> 'failed' order by l.seq desc limit 1),
      'open_question', (select left(m.body, 600) from public.ai_developer_message m
                         where m.thread_id = t.id and m.kind = 'question' and m.author_kind = 'claude_code'
                           and not exists (select 1 from public.ai_developer_message o where o.thread_id = t.id and o.author_kind = 'owner' and o.id > m.id)
                         order by m.id desc limit 1),
      'plan_awaiting_approval', (t.engineering_status = 'plan_proposed'),
      'latest_finding', (select left(m.body, 600) from public.ai_developer_message m where m.thread_id = t.id and m.kind = 'finding' and m.author_kind = 'claude_code' order by m.id desc limit 1),
      'unsent', not exists (select 1 from public.ai_developer_github_link l where l.thread_id = t.id and l.status <> 'failed')
    ) as x
    from public.ai_developer_thread t left join public.support_ticket tk on tk.id = t.ticket_id
    where t.created_by = auth.uid() and t.engineering_status <> 'closed'
    order by t.updated_at desc limit 100) s), '[]'::jsonb);
end $$;

-- Administrator controls ---------------------------------------------------------------------------------------------------------------------
create or replace function public.ai_developer_github_release_get() returns jsonb
language plpgsql stable security definer set search_path = public, pg_temp as $$
declare c public.ai_developer_github_config%rowtype;
begin
  if not public.ai_developer_is_admin() then raise exception 'only an active platform administrator' using errcode = '42501'; end if;
  select * into c from public.ai_developer_github_config where id;
  return jsonb_build_object('release_enabled', c.release_enabled, 'paused', c.release_paused_at is not null, 'paused_at', c.release_paused_at,
                            'paused_reason', c.release_paused_reason, 'inflight_pr', c.release_inflight_pr);
end $$;

create or replace function public.ai_developer_github_release_set(p_enabled boolean) returns jsonb
language plpgsql security definer set search_path = public, pg_temp as $$
begin
  if not public.ai_developer_is_admin() then raise exception 'only an active platform administrator' using errcode = '42501'; end if;
  update public.ai_developer_github_config set release_enabled = coalesce(p_enabled, false), updated_by = auth.uid(), updated_at = now() where id;
  return public.ai_developer_github_release_get();
end $$;

-- Resuming is deliberate: the system pauses itself after a failed deployment or health check and only an administrator lifts it.
create or replace function public.ai_developer_github_release_resume() returns jsonb
language plpgsql security definer set search_path = public, pg_temp as $$
begin
  if not public.ai_developer_is_admin() then raise exception 'only an active platform administrator' using errcode = '42501'; end if;
  update public.ai_developer_github_config set release_paused_at = null, release_paused_reason = null, release_inflight_pr = null, release_inflight_until = null, updated_by = auth.uid(), updated_at = now() where id;
  return public.ai_developer_github_release_get();
end $$;

-- Service-only: may this pull request be released automatically? (p_lease = take the single-flight lease, i.e. a real attempt; false = dry run)
create or replace function public.ai_dev_gh_release_authorize(p_ref uuid, p_pr integer, p_head_sha text, p_lease boolean default false) returns jsonb
language plpgsql security definer set search_path = public, pg_temp as $$
declare c public.ai_developer_github_config%rowtype; l public.ai_developer_github_link%rowtype; t public.ai_developer_thread%rowtype;
        begin
  if p_pr is null or p_pr < 1 or p_pr > 9999999 then return jsonb_build_object('authorized', false, 'reason', 'bad pull request number'); end if;
  if p_head_sha is null or p_head_sha !~ '^[0-9a-f]{40}$' then return jsonb_build_object('authorized', false, 'reason', 'bad commit'); end if;
  select * into c from public.ai_developer_github_config where id for update;
  if not c.enabled or not c.release_enabled then return jsonb_build_object('authorized', false, 'reason', 'automatic release is switched off'); end if;
  if c.release_paused_at is not null then return jsonb_build_object('authorized', false, 'reason', 'automatic release is paused after a failed deployment or health check'); end if;
  select * into l from public.ai_developer_github_link where ref = p_ref for update;
  if not found then return jsonb_build_object('authorized', false, 'reason', 'no CRM assignment has this reference'); end if;
  select * into t from public.ai_developer_thread where id = l.thread_id;
  if not l.release_auto then return jsonb_build_object('authorized', false, 'reason', 'the administrator did not allow automatic release for this assignment'); end if;
  if l.protected_review_required or t.protected_review then return jsonb_build_object('authorized', false, 'reason', 'the assignment is protected'); end if;
  if l.release_state in ('merged', 'deployed') then return jsonb_build_object('authorized', false, 'reason', 'this assignment was already released'); end if;
  if l.status not in ('sent', 'accepted', 'investigating', 'in_progress', 'pr_ready') then return jsonb_build_object('authorized', false, 'reason', 'the assignment is not active (' || l.status || ')'); end if;
  if l.created_at < now() - interval '7 days' then return jsonb_build_object('authorized', false, 'reason', 'the assignment is older than 7 days'); end if;
  if l.pr_number is not null and l.pr_number <> p_pr then return jsonb_build_object('authorized', false, 'reason', 'the pull request is not the one recorded for this assignment'); end if;
  if p_lease then
    -- The lease does NOT expire by itself: it is released only by a recorded outcome ('blocked' before a merge, 'deployed' after a verified one) or turned into
    -- a pause (failed deployment / health check), or by an administrator's resume. A gate that crashes, loses the CRM, or runs past 45 minutes after a merge
    -- therefore leaves every other release blocked (fail closed) instead of letting a second one start on an unverified main.
    if c.release_inflight_pr is not null and c.release_inflight_pr <> p_pr then
      return jsonb_build_object('authorized', false, 'reason', 'another release is underway or unsettled (pull request #' || c.release_inflight_pr || ')');
    end if;
    update public.ai_developer_github_config set release_inflight_pr = p_pr, release_inflight_until = null where id;
    update public.ai_developer_github_link set release_state = 'verifying', release_head_sha = p_head_sha where id = l.id;
  end if;
  return jsonb_build_object('authorized', true, 'link_id', l.id, 'thread_id', l.thread_id, 'issue_number', l.issue_number, 'seq', l.seq);
end $$;

-- Service-only: record one outcome of the gate in the thread. Fixed wording; the free-text fields are redacted, capped and de-duplicated per (assignment, phase, commit).
create or replace function public.ai_dev_gh_release_record(p_ref uuid, p_phase text, p_head_sha text, p_merge_sha text, p_detail jsonb) returns jsonb
language plpgsql security definer set search_path = public, pg_temp as $$
declare l public.ai_developer_github_link%rowtype; v_rows integer; v_detail jsonb := coalesce(p_detail, '{}'::jsonb); v_pr integer; v_msg text; v_codes text; v_checks text; v_reason text; v_cat text;
begin
  if p_phase not in ('blocked', 'merged', 'deployed', 'deploy_failed', 'health_failed') then raise exception 'unknown phase' using errcode = '22023'; end if;
  if p_head_sha is not null and p_head_sha !~ '^[0-9a-f]{40}$' then raise exception 'bad commit' using errcode = '22023'; end if;
  if p_merge_sha is not null and p_merge_sha !~ '^[0-9a-f]{40}$' then raise exception 'bad commit' using errcode = '22023'; end if;
  if p_phase in ('merged', 'deployed', 'deploy_failed', 'health_failed') and p_merge_sha is null then raise exception 'merge commit required' using errcode = '22023'; end if;
  select * into l from public.ai_developer_github_link where ref = p_ref for update;
  if not found then return jsonb_build_object('recorded', false, 'reason', 'unknown assignment'); end if;
  -- A deployment can settle the lease only after the merge itself was recorded. If the 'merged' report never arrived, 'deployed' is refused and the lease stays,
  -- so an unresolved reporting failure keeps every other release blocked until the merge is recorded or an administrator resumes.
  if p_phase = 'deployed' and l.release_state is distinct from 'merged' then
    return jsonb_build_object('recorded', false, 'reason', 'the merge was not recorded first');
  end if;
  insert into public.ai_developer_release_event (link_id, phase, head_sha, merge_sha, detail)
  values (l.id, p_phase, p_head_sha, p_merge_sha, jsonb_build_object('pr', v_detail->'pr', 'category', v_detail->'category')) on conflict do nothing;
  get diagnostics v_rows = row_count;
  if v_rows = 0 then return jsonb_build_object('recorded', false, 'reason', 'already recorded'); end if;
  v_pr := case when (v_detail->>'pr') ~ '^[0-9]{1,7}$' then (v_detail->>'pr')::integer end;
  v_cat := case when v_detail->>'category' in ('test_only', 'frontend_allowlist') then v_detail->>'category' end;
  select string_agg(x, ', ') into v_codes from (select left(e, 40) as x from jsonb_array_elements_text(case when jsonb_typeof(v_detail->'codes') = 'array' then v_detail->'codes' else '[]'::jsonb end) e where e ~ '^[A-Z_]{3,40}$' limit 8) s;
  select string_agg(left(coalesce(e->>'name', ''), 70) || ': ' || left(coalesce(e->>'conclusion', ''), 20), '; ') into v_checks
    from (select e from jsonb_array_elements(case when jsonb_typeof(v_detail->'checks') = 'array' then v_detail->'checks' else '[]'::jsonb end) e limit 10) s;
  v_reason := left(public.ai_developer_redact(regexp_replace(coalesce(v_detail->>'reason', ''), '[^[:print:]]', ' ', 'g')), 250);
  if p_phase = 'blocked' then
    update public.ai_developer_github_link set release_state = 'blocked', release_head_sha = coalesce(p_head_sha, release_head_sha) where id = l.id;
    update public.ai_developer_github_config set release_inflight_pr = null, release_inflight_until = null where id and release_inflight_pr is not distinct from v_pr;
    v_msg := 'GitHub: automatic release held' || coalesce(' (' || v_codes || ')', '') || case when v_reason <> '' then ' - ' || v_reason else '' end || '. A person must review the pull request; nothing was merged.';
  elsif p_phase = 'merged' then
    update public.ai_developer_github_link set release_state = 'merged', merge_sha = p_merge_sha, release_category = coalesce(v_cat, release_category), status = 'closed', status_source = 'github_pull_request', pr_merged = true, last_event_at = now() where id = l.id;
    update public.ai_developer_thread set engineering_status = 'closed', updated_at = now() where id = l.thread_id;
    v_msg := 'GitHub: pull request #' || coalesce(v_pr::text, '?') || ' was merged automatically by the release gate (commit ' || left(p_merge_sha, 8) || ', ' || coalesce(v_cat, 'eligible') || ' change; '
             || coalesce(nullif(v_detail->>'files', '') , '?') || ' file(s))' || case when v_checks is not null then '. Checks verified for the exact commit: ' || v_checks else '' end || '. Waiting for the deployment.';
  elsif p_phase = 'deployed' then
    update public.ai_developer_github_link set release_state = 'deployed', last_event_at = now() where id = l.id;
    update public.ai_developer_github_config set release_inflight_pr = null, release_inflight_until = null where id;
    v_msg := 'GitHub: deployment of commit ' || left(p_merge_sha, 8) || ' verified' || case when v_reason <> '' then ' (' || v_reason || ')' else '' end || ' and the application health checks passed. Release complete.';
  else
    update public.ai_developer_github_link set release_state = p_phase, last_event_at = now() where id = l.id;
    update public.ai_developer_github_config set release_paused_at = now(), release_paused_reason = left(p_phase || ': ' || v_reason, 300), release_inflight_pr = null, release_inflight_until = null where id;
    v_msg := 'GitHub: ' || case when p_phase = 'deploy_failed' then 'the deployment of commit ' else 'the application health check after commit ' end || left(p_merge_sha, 8) || ' FAILED'
             || case when v_reason <> '' then ' (' || v_reason || ')' else '' end || '. Automatic merging is PAUSED until an administrator resumes it in /ai-developer. The change is already on main: check the site.';
  end if;
  insert into public.ai_developer_message (thread_id, author_kind, kind, body) values (l.thread_id, 'system', 'status', v_msg);
  return jsonb_build_object('recorded', true, 'phase', p_phase);
end $$;

-- Grants ---------------------------------------------------------------------------------------------------------------------------------------
revoke all on function public.ai_developer_github_reserve(uuid, text, text, boolean), public.ai_developer_github_release_get(), public.ai_developer_github_release_set(boolean),
  public.ai_developer_github_release_resume(), public.ai_dev_gh_release_authorize(uuid, integer, text, boolean), public.ai_dev_gh_release_record(uuid, text, text, text, jsonb) from public, anon, authenticated;
revoke all on function public.ai_developer_github_status(uuid), public.ai_developer_engineering_overview() from public, anon, authenticated;
grant execute on function public.ai_developer_github_reserve(uuid, text, text, boolean), public.ai_developer_github_release_get(), public.ai_developer_github_release_set(boolean),
  public.ai_developer_github_release_resume(), public.ai_developer_github_status(uuid), public.ai_developer_engineering_overview() to authenticated;
do $$ begin
  if exists (select 1 from pg_roles where rolname = 'service_role') then
    grant execute on function public.ai_dev_gh_release_authorize(uuid, integer, text, boolean), public.ai_dev_gh_release_record(uuid, text, text, text, jsonb) to service_role;
  end if;
end $$;
