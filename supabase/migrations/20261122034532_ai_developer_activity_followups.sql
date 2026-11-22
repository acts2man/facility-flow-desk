-- AI Developer: a permanent Activity Log and Follow-up Management, built as an extension of what already exists.
--
-- WHY THIS SHAPE. The CRM already holds the authoritative record of every engineering event:
--   ai_developer_github_link    one assignment: status, tests_state, policy_state, pr_*, release_state, merge_sha
--   ai_developer_github_event   the webhook ledger, de-duplicated by GitHub's delivery id
--   ai_developer_message        the agent's own finding / question / plan / result comments (github_comment_id)
--   ai_developer_assessment     the structured assessment (Stage B), with its revision
--   ai_developer_release_event  the release gate's own phases, already unique per (link, phase, commit)
-- So the activity log does NOT re-observe the world and does NOT accept hand-written history. It is DERIVED from those
-- rows at the moment they change, by triggers, and every entry carries a deterministic `event_key`: re-delivery, a replay,
-- a backfill and a second trigger firing all collapse onto the same row. Fabrication is prevented structurally - the table
-- has no write grant to any client role, and the only INSERT path is the definer-owned recorder below.
--
-- The one exception is explicit and labelled: ai_developer_activity_record_historical() lets an administrator record a fact
-- that happened before this system existed (or outside the pipeline). Those rows carry source = 'manual_admin',
-- verified = false and a mandatory evidence URL, and the dashboard renders them as administrator-recorded, never as
-- something the gate observed.
--
-- A deployment is NEVER described as completed unless the release gate itself recorded phase 'deployed' - which
-- ai_dev_gh_release_record already refuses unless the merge was recorded first (20261118020000).

-- 1. The activity log ------------------------------------------------------------------------------------------------
create table if not exists public.ai_developer_activity (
  id            bigint generated always as identity primary key,
  occurred_at   timestamptz not null,
  -- Pacific calendar day, derived in Postgres (CLAUDE.md rule 10): the dashboard groups and filters by this.
  occurred_on   date not null,
  kind          text not null check (kind in (
                  'assignment_sent', 'assessment_recorded', 'assessment_posted', 'finding_posted', 'question_posted', 'plan_proposed',
                  'protected_review', 'status_changed', 'tests_result', 'policy_result', 'pr_opened', 'pr_ready',
                  'pr_merged', 'release_blocked', 'deploy_verified', 'deploy_failed', 'health_failed',
                  'followup_created', 'followup_dispatched', 'followup_resolved', 'followup_cancelled',
                  'followup_escalated', 'historical_note')),
  outcome       text not null check (outcome in ('success', 'failure', 'pending', 'blocked', 'info')),
  summary       text not null check (length(btrim(summary)) between 3 and 400),
  source        text not null check (source in ('link', 'message', 'assessment', 'release', 'followup', 'manual_admin')),
  -- Deterministic identity of the underlying fact. The unique index is what makes recording idempotent.
  event_key     text not null,
  verified      boolean not null default false,
  thread_id     uuid references public.ai_developer_thread(id) on delete cascade,
  link_id       uuid references public.ai_developer_github_link(id) on delete set null,
  assessment_id uuid references public.ai_developer_assessment(id) on delete set null,
  followup_id   uuid,
  ticket_id     uuid references public.support_ticket(id) on delete set null,
  -- Only typed, generated references: a ticket number, an issue / pull request number, a commit sha, an evidence URL.
  refs          jsonb not null default '{}'::jsonb check (jsonb_typeof(refs) = 'object' and length(refs::text) <= 2000),
  recorded_by   uuid,
  created_at    timestamptz not null default now()
);
create unique index if not exists ai_developer_activity_event_key_uniq on public.ai_developer_activity (event_key);
create index if not exists ai_developer_activity_day_idx on public.ai_developer_activity (occurred_on desc, occurred_at desc);
create index if not exists ai_developer_activity_thread_idx on public.ai_developer_activity (thread_id, occurred_at desc);
create index if not exists ai_developer_activity_search_idx on public.ai_developer_activity using gin (to_tsvector('english', summary));

alter table public.ai_developer_activity enable row level security;
-- No policy and no grant: the log is read through ai_developer_activity_feed() and written only by the definer-owned
-- recorder. A signed-in browser cannot insert, edit or delete an entry, so the feed cannot be dressed up after the fact.
revoke all on table public.ai_developer_activity from anon, authenticated;

-- An activity row is a statement of fact about the past: it is never edited or removed.
create or replace function public.ai_dev_activity_immutable() returns trigger
language plpgsql security definer set search_path = public, pg_temp as $$
begin
  raise exception 'the activity log is append-only' using errcode = '42501';
end $$;
drop trigger if exists trg_ai_dev_activity_immutable on public.ai_developer_activity;
create trigger trg_ai_dev_activity_immutable before update or delete on public.ai_developer_activity
  for each row execute function public.ai_dev_activity_immutable();

-- 2. The recorder (internal; the only INSERT path) -------------------------------------------------------------------
create or replace function public.ai_dev_activity_record(
  p_kind text, p_outcome text, p_summary text, p_source text, p_event_key text,
  p_occurred_at timestamptz, p_verified boolean default false,
  p_thread uuid default null, p_link uuid default null, p_assessment uuid default null,
  p_followup uuid default null, p_ticket uuid default null, p_refs jsonb default '{}'::jsonb,
  p_recorded_by uuid default null) returns bigint
language plpgsql security definer set search_path = public, pg_temp as $$
declare v_id bigint; v_when timestamptz := coalesce(p_occurred_at, now());
begin
  insert into public.ai_developer_activity (
    occurred_at, occurred_on, kind, outcome, summary, source, event_key, verified,
    thread_id, link_id, assessment_id, followup_id, ticket_id, refs, recorded_by)
  values (v_when, (v_when at time zone 'America/Los_Angeles')::date, p_kind, p_outcome,
          left(btrim(public.ai_developer_redact(p_summary)), 400), p_source, p_event_key, coalesce(p_verified, false),
          p_thread, p_link, p_assessment, p_followup, p_ticket, coalesce(p_refs, '{}'::jsonb), p_recorded_by)
  on conflict (event_key) do nothing
  returning id into v_id;
  return v_id;   -- null when the fact was already recorded: that is the idempotent path, not an error
end $$;

-- Helper: the ticket number / issue / pull request / commit of an assignment, as display references only.
create or replace function public.ai_dev_activity_refs(l public.ai_developer_github_link) returns jsonb
language sql stable set search_path = public, pg_temp as $$
  select jsonb_strip_nulls(jsonb_build_object(
    'ticket_number', (select tk.ticket_number from public.ai_developer_thread th
                        join public.support_ticket tk on tk.id = th.ticket_id where th.id = l.thread_id),
    'issue_number', l.issue_number, 'issue_url', l.issue_url,
    'pr_number', l.pr_number, 'pr_url', l.pr_url,
    'commit', nullif(left(coalesce(l.merge_sha, l.pr_head_sha, ''), 40), ''),
    'assignment', l.kind || ' #' || l.seq))
$$;

-- 3. Triggers on the authoritative rows ------------------------------------------------------------------------------
-- One assignment reaching GitHub, and every later change the reducer makes to it. Each fact has its own key, so a
-- repeated webhook delivery (or the CRM's own "Refresh from GitHub" replay) records nothing new.
create or replace function public.ai_dev_activity_from_link() returns trigger
language plpgsql security definer set search_path = public, pg_temp as $$
declare v_ticket uuid; v_refs jsonb; v_num text;
begin
  select th.ticket_id into v_ticket from public.ai_developer_thread th where th.id = NEW.thread_id;
  v_refs := public.ai_dev_activity_refs(NEW);
  v_num := coalesce('#' || NEW.issue_number::text, 'the assignment');

  if NEW.status = 'sent' and (TG_OP = 'INSERT' or OLD.status is distinct from 'sent') then
    perform public.ai_dev_activity_record(
      'assignment_sent', 'success',
      case NEW.kind when 'assess' then 'Assessment assignment ' when 'implement' then 'Implementation assignment '
                    when 'followup' then 'Follow-up assignment ' else 'Investigation assignment ' end
      || v_num || ' sent to GitHub' || case when NEW.release_auto then ' (nominated for automatic release; the gate still decides)' else '' end,
      'link', 'link:' || NEW.id::text || ':sent', NEW.sent_at, false,
      NEW.thread_id, NEW.id, null, null, v_ticket, v_refs);
  end if;

  if TG_OP = 'UPDATE' and NEW.status is distinct from OLD.status then
    if NEW.status = 'protected_review' then
      perform public.ai_dev_activity_record('protected_review', 'blocked',
        'Protected-code review required for ' || v_num || ': the agent stopped and proposed a plan instead of changing files',
        'link', 'link:' || NEW.id::text || ':status:protected_review', NEW.last_event_at, true,
        NEW.thread_id, NEW.id, null, null, v_ticket, v_refs);
    elsif NEW.status = 'plan_proposed' then
      perform public.ai_dev_activity_record('plan_proposed', 'pending',
        'Plan proposed on ' || v_num || ' - waiting for an administrator', 'link',
        'link:' || NEW.id::text || ':status:plan_proposed', NEW.last_event_at, true,
        NEW.thread_id, NEW.id, null, null, v_ticket, v_refs);
    elsif NEW.status = 'failed' then
      perform public.ai_dev_activity_record('status_changed', 'failure',
        'Assignment could not be sent to GitHub: ' || coalesce(left(NEW.failure, 200), 'no reason recorded'), 'link',
        'link:' || NEW.id::text || ':status:failed', now(), false,
        NEW.thread_id, NEW.id, null, null, v_ticket, v_refs);
    elsif NEW.status in ('reserved', 'sent') then
      -- 'sent' already has its own entry above, and 'reserved' is not activity: one fact, one entry.
      null;
    else
      perform public.ai_dev_activity_record('status_changed',
        case when NEW.status in ('needs_info') then 'pending' when NEW.status = 'closed' then 'info' else 'success' end,
        case NEW.status
          when 'accepted' then 'Claude Code accepted ' || v_num
          when 'investigating' then 'Investigation started on ' || v_num
          when 'needs_info' then 'The agent asked a question on ' || v_num || ' and stopped'
          when 'assessed' then 'Assessment answered on ' || v_num
          when 'in_progress' then 'Development underway on ' || v_num
          when 'pr_ready' then 'Draft pull request ready for ' || v_num
          when 'closed' then v_num || ' closed on GitHub'
          else v_num || ' is now ' || NEW.status end,
        'link', 'link:' || NEW.id::text || ':status:' || NEW.status, NEW.last_event_at, true,
        NEW.thread_id, NEW.id, null, null, v_ticket, v_refs);
    end if;
  end if;

  -- Tests and the protected-code policy: GitHub Actions conclusions for one commit, so the commit is part of the key.
  -- tests_state is none | passed | failed; policy_state is none | clean | protected (the vocabulary the reducer writes).
  if TG_OP = 'UPDATE' and NEW.tests_state is distinct from OLD.tests_state and NEW.tests_state <> 'none' then
    perform public.ai_dev_activity_record('tests_result',
      case NEW.tests_state when 'passed' then 'success' else 'failure' end,
      'Tests and build ' || NEW.tests_state || case when NEW.pr_number is not null then ' on pull request #' || NEW.pr_number else '' end,
      'link', 'link:' || NEW.id::text || ':tests:' || NEW.tests_state || ':' || coalesce(left(NEW.pr_head_sha, 12), 'nosha'),
      NEW.last_event_at, true, NEW.thread_id, NEW.id, null, null, v_ticket, v_refs);
  end if;
  if TG_OP = 'UPDATE' and NEW.policy_state is distinct from OLD.policy_state and NEW.policy_state <> 'none' then
    perform public.ai_dev_activity_record('policy_result',
      case NEW.policy_state when 'clean' then 'success' else 'blocked' end,
      case NEW.policy_state when 'protected' then 'Protected-code review required: the pull request changes protected files'
                            else 'Protected-code check passed: no protected file is changed' end,
      'link', 'link:' || NEW.id::text || ':policy:' || NEW.policy_state || ':' || coalesce(left(NEW.pr_head_sha, 12), 'nosha'),
      NEW.last_event_at, true, NEW.thread_id, NEW.id, null, null, v_ticket, v_refs);
  end if;

  -- The pull request itself. "Opened" is keyed on the number, "merged" on the merge commit.
  if NEW.pr_number is not null and (TG_OP = 'INSERT' or OLD.pr_number is distinct from NEW.pr_number) then
    perform public.ai_dev_activity_record('pr_opened', 'success',
      'Draft pull request #' || NEW.pr_number || ' opened', 'link',
      'link:' || NEW.id::text || ':pr:' || NEW.pr_number::text, NEW.last_event_at, true,
      NEW.thread_id, NEW.id, null, null, v_ticket, v_refs);
  end if;
  if TG_OP = 'UPDATE' and coalesce(NEW.pr_draft, true) = false and coalesce(OLD.pr_draft, true) = true and NEW.pr_number is not null then
    perform public.ai_dev_activity_record('pr_ready', 'info',
      'Pull request #' || NEW.pr_number || ' marked ready for review by a person', 'link',
      'link:' || NEW.id::text || ':pr_ready:' || NEW.pr_number::text, NEW.last_event_at, true,
      NEW.thread_id, NEW.id, null, null, v_ticket, v_refs);
  end if;
  return NEW;
end $$;
drop trigger if exists trg_ai_dev_activity_from_link on public.ai_developer_github_link;
create trigger trg_ai_dev_activity_from_link after insert or update on public.ai_developer_github_link
  for each row execute function public.ai_dev_activity_from_link();

-- The agent's own comments. github_comment_id is GitHub's identity for the comment, so importing the same comment twice
-- (webhook plus the manual refresh replay) records one entry.
create or replace function public.ai_dev_activity_from_message() returns trigger
language plpgsql security definer set search_path = public, pg_temp as $$
declare v_ticket uuid; v_kind text; v_outcome text; v_summary text;
begin
  if NEW.author_kind <> 'claude_code' or NEW.kind not in ('finding', 'question', 'plan', 'result', 'assessment') then return NEW; end if;
  select th.ticket_id into v_ticket from public.ai_developer_thread th where th.id = NEW.thread_id;
  -- 'assessment' is the agent's COMMENT. The structured row parsed out of it records itself through
  -- ai_developer_assessment with the classification and the recommendation, and both carry the same timestamp - so the
  -- comment gets its own kind. Otherwise one assessment would appear twice and the daily summary would count it twice.
  -- It is kept rather than suppressed: when ai_dev_assess_problem() REFUSES a malformed block there is no structured
  -- row, and the fact that the agent did answer must not vanish with it.
  v_kind := case NEW.kind when 'finding' then 'finding_posted' when 'question' then 'question_posted'
                          when 'plan' then 'plan_proposed' when 'assessment' then 'assessment_posted'
                          else 'status_changed' end;
  v_outcome := case NEW.kind when 'question' then 'pending' when 'result' then 'info' else 'success' end;
  v_summary := case NEW.kind
                 when 'finding' then 'Investigation findings posted'
                 when 'question' then 'The agent asked for missing information'
                 when 'plan' then 'A plan was posted for review'
                 when 'assessment' then 'The agent posted its assessment'
                 else 'The agent reported the result of its run' end;
  perform public.ai_dev_activity_record(v_kind, v_outcome, v_summary, 'message',
    'message:' || coalesce(NEW.github_comment_id::text, 'local:' || NEW.id::text), NEW.created_at, NEW.github_comment_id is not null,
    NEW.thread_id, null, null, null, v_ticket, '{}'::jsonb);
  return NEW;
end $$;
drop trigger if exists trg_ai_dev_activity_from_message on public.ai_developer_message;
create trigger trg_ai_dev_activity_from_message after insert on public.ai_developer_message
  for each row execute function public.ai_dev_activity_from_message();

-- The structured assessment. Its revision is part of the key, so a corrected assessment is a second entry, not a silent edit.
create or replace function public.ai_dev_activity_from_assessment() returns trigger
language plpgsql security definer set search_path = public, pg_temp as $$
declare v_num text;
begin
  select coalesce('#' || l.issue_number::text, 'the assignment') into v_num
    from public.ai_developer_github_link l where l.id = NEW.link_id;
  perform public.ai_dev_activity_record('assessment_recorded',
    case when NEW.recommendation = 'needs_info' then 'pending' else 'success' end,
    'Assessment recorded: ' || NEW.classification || ' / ' || NEW.recommendation
      || ' (' || NEW.confidence || ' confidence'
      || case when NEW.protected_area then ', protected area' else '' end || ')'
      || case when coalesce(NEW.revision, 1) > 1 then ' - revision ' || NEW.revision else '' end,
    'assessment', 'assessment:' || NEW.id::text || ':rev:' || coalesce(NEW.revision, 1)::text,
    coalesce(NEW.updated_at, NEW.created_at), true,
    NEW.thread_id, NEW.link_id, NEW.id, null, NEW.ticket_id,
    jsonb_strip_nulls(jsonb_build_object('assignment', v_num)));
  return NEW;
end $$;
drop trigger if exists trg_ai_dev_activity_from_assessment on public.ai_developer_assessment;
create trigger trg_ai_dev_activity_from_assessment after insert or update on public.ai_developer_assessment
  for each row execute function public.ai_dev_activity_from_assessment();

-- The release gate. ai_developer_release_event is already unique per (link, phase, commit) and `deployed` is refused
-- unless the merge was recorded first, so a deployment is only ever described as verified when the gate said so.
create or replace function public.ai_dev_activity_from_release() returns trigger
language plpgsql security definer set search_path = public, pg_temp as $$
declare l public.ai_developer_github_link%rowtype; v_ticket uuid; v_sha text := left(coalesce(NEW.merge_sha, NEW.head_sha, ''), 8);
begin
  select * into l from public.ai_developer_github_link where id = NEW.link_id;
  select th.ticket_id into v_ticket from public.ai_developer_thread th where th.id = l.thread_id;
  perform public.ai_dev_activity_record(
    case NEW.phase when 'merged' then 'pr_merged' when 'deployed' then 'deploy_verified'
                   when 'deploy_failed' then 'deploy_failed' when 'health_failed' then 'health_failed'
                   else 'release_blocked' end,
    case NEW.phase when 'merged' then 'success' when 'deployed' then 'success'
                   when 'blocked' then 'blocked' else 'failure' end,
    case NEW.phase
      when 'merged' then 'Pull request #' || coalesce(l.pr_number::text, '?') || ' merged to main as ' || v_sha
      when 'deployed' then 'Deployment of ' || v_sha || ' verified by the release gate (deployment and health check both passed)'
      when 'deploy_failed' then 'The deployment of ' || v_sha || ' FAILED; automatic releases are paused'
      when 'health_failed' then 'The application health check after ' || v_sha || ' FAILED; automatic releases are paused'
      else 'The release gate held pull request #' || coalesce(l.pr_number::text, '?') || ': a person reviews it' end,
    'release', 'release:' || NEW.link_id::text || ':' || NEW.phase || ':' || coalesce(nullif(v_sha, ''), 'nosha'),
    NEW.created_at, true, l.thread_id, l.id, null, null, v_ticket, public.ai_dev_activity_refs(l));
  return NEW;
end $$;
drop trigger if exists trg_ai_dev_activity_from_release on public.ai_developer_release_event;
create trigger trg_ai_dev_activity_from_release after insert on public.ai_developer_release_event
  for each row execute function public.ai_dev_activity_from_release();

-- 4. Backfill: the history that already exists ------------------------------------------------------------------------
-- The same event_keys the triggers use, so nothing here can be recorded twice and a later trigger firing is a no-op.
do $$
-- The link loop passes the whole row to ai_dev_activity_refs(public.ai_developer_github_link), so its variable must
-- carry that composite type: a generic `record` cannot be cast to a table type and the backfill would fail the
-- moment it ran over a real row. The other three loops only read columns, so `record` is right for them.
declare lk public.ai_developer_github_link%rowtype; r record;
begin
  for lk in select * from public.ai_developer_github_link where status <> 'failed' loop
    if lk.sent_at is not null or lk.status <> 'reserved' then
    perform public.ai_dev_activity_record('assignment_sent', 'success',
      case lk.kind when 'assess' then 'Assessment assignment ' when 'implement' then 'Implementation assignment '
                  else 'Investigation assignment ' end
      || coalesce('#' || lk.issue_number::text, 'the assignment') || ' sent to GitHub',
      'link', 'link:' || lk.id::text || ':sent', coalesce(lk.sent_at, lk.created_at), false,
      lk.thread_id, lk.id, null, null,
      (select th.ticket_id from public.ai_developer_thread th where th.id = lk.thread_id),
      public.ai_dev_activity_refs(lk));
    end if;
    if lk.status not in ('reserved', 'sent') then
      perform public.ai_dev_activity_record('status_changed', 'info',
        coalesce('#' || lk.issue_number::text, 'The assignment') || ' is now ' || lk.status,
        'link', 'link:' || lk.id::text || ':status:' || lk.status, coalesce(lk.last_event_at, lk.created_at), true,
        lk.thread_id, lk.id, null, null,
        (select th.ticket_id from public.ai_developer_thread th where th.id = lk.thread_id),
        public.ai_dev_activity_refs(lk));
    end if;
    if lk.pr_number is not null then
      perform public.ai_dev_activity_record('pr_opened', 'success', 'Draft pull request #' || lk.pr_number || ' opened',
        'link', 'link:' || lk.id::text || ':pr:' || lk.pr_number::text, coalesce(lk.last_event_at, lk.created_at), true,
        lk.thread_id, lk.id, null, null,
        (select th.ticket_id from public.ai_developer_thread th where th.id = lk.thread_id),
        public.ai_dev_activity_refs(lk));
    end if;
  end loop;
  for r in select * from public.ai_developer_message where author_kind = 'claude_code' and kind in ('finding', 'question', 'plan', 'result', 'assessment') loop
    perform public.ai_dev_activity_record(
      case r.kind when 'finding' then 'finding_posted' when 'question' then 'question_posted'
                  when 'plan' then 'plan_proposed' when 'assessment' then 'assessment_posted' else 'status_changed' end,
      case r.kind when 'question' then 'pending' when 'result' then 'info' else 'success' end,
      case r.kind when 'finding' then 'Investigation findings posted' when 'question' then 'The agent asked for missing information'
                  when 'plan' then 'A plan was posted for review' when 'assessment' then 'The agent posted its assessment'
                  else 'The agent reported the result of its run' end,
      'message', 'message:' || coalesce(r.github_comment_id::text, 'local:' || r.id::text), r.created_at,
      r.github_comment_id is not null, r.thread_id, null, null, null,
      (select th.ticket_id from public.ai_developer_thread th where th.id = r.thread_id), '{}'::jsonb);
  end loop;
  for r in select * from public.ai_developer_assessment loop
    perform public.ai_dev_activity_record('assessment_recorded',
      case when r.recommendation = 'needs_info' then 'pending' else 'success' end,
      'Assessment recorded: ' || r.classification || ' / ' || r.recommendation || ' (' || r.confidence || ' confidence)',
      'assessment', 'assessment:' || r.id::text || ':rev:' || coalesce(r.revision, 1)::text,
      coalesce(r.updated_at, r.created_at), true, r.thread_id, r.link_id, r.id, null, r.ticket_id, '{}'::jsonb);
  end loop;
  for r in select * from public.ai_developer_release_event loop
    perform public.ai_dev_activity_record(
      case r.phase when 'merged' then 'pr_merged' when 'deployed' then 'deploy_verified'
                   when 'deploy_failed' then 'deploy_failed' when 'health_failed' then 'health_failed' else 'release_blocked' end,
      case r.phase when 'merged' then 'success' when 'deployed' then 'success' when 'blocked' then 'blocked' else 'failure' end,
      case r.phase when 'merged' then 'Pull request merged to main as ' || left(coalesce(r.merge_sha, ''), 8)
                   when 'deployed' then 'Deployment of ' || left(coalesce(r.merge_sha, r.head_sha, ''), 8) || ' verified by the release gate'
                   when 'deploy_failed' then 'The deployment of ' || left(coalesce(r.merge_sha, ''), 8) || ' FAILED'
                   when 'health_failed' then 'The health check after ' || left(coalesce(r.merge_sha, ''), 8) || ' FAILED'
                   else 'The release gate held the pull request for human review' end,
      'release', 'release:' || r.link_id::text || ':' || r.phase || ':' || coalesce(nullif(left(coalesce(r.merge_sha, r.head_sha, ''), 8), ''), 'nosha'),
      r.created_at, true,
      (select l.thread_id from public.ai_developer_github_link l where l.id = r.link_id), r.link_id, null, null, null, '{}'::jsonb);
  end loop;
end $$;

-- 5. Follow-up management ---------------------------------------------------------------------------------------------
-- Work an assessment or a run UNCOVERED but did not do. It is a first-class record, not a sentence inside a comment that
-- disappears when the assignment closes: nothing in the assessment or pull-request path may resolve it.
create table if not exists public.ai_developer_followup (
  id                uuid primary key default gen_random_uuid(),
  thread_id         uuid not null references public.ai_developer_thread(id) on delete cascade,
  ticket_id         uuid references public.support_ticket(id) on delete set null,
  -- The assignment and the assessment this came out of (so the trail back is never guesswork).
  origin_link_id    uuid references public.ai_developer_github_link(id) on delete set null,
  assessment_id     uuid references public.ai_developer_assessment(id) on delete set null,
  title             text not null check (length(btrim(title)) between 8 and 200),
  problem           text not null check (length(btrim(problem)) between 20 and 4000),
  expected_outcome  text not null check (length(btrim(expected_outcome)) between 10 and 2000),
  priority          text not null default 'medium' check (priority in ('high', 'medium', 'low')),
  modules           text[] not null default '{}',
  dependencies      text[] not null default '{}',
  acceptance_criteria text[] not null default '{}',
  evidence          text[] not null default '{}',
  -- Protection classification. Protected work is never dispatched automatically; it gets a prepared handoff instead.
  protected_area    boolean not null default false,
  protected_reason  text,
  status            text not null default 'open' check (status in ('open', 'dispatched', 'in_progress', 'blocked', 'resolved', 'cancelled', 'wont_do')),
  next_action       text not null check (length(btrim(next_action)) between 5 and 500),
  dispatch_link_id  uuid references public.ai_developer_github_link(id) on delete set null,
  dispatched_at     timestamptz,
  -- Resolution is only ever an explicit, verified act (see the guard below).
  resolution_note   text,
  verified_at       timestamptz,
  verified_by       uuid,
  cancel_reason     text,
  decision_note     text,
  blocked_reason    text,
  fingerprint       text not null,
  created_by        uuid,
  created_at        timestamptz not null default now(),
  updated_at        timestamptz not null default now(),
  constraint ai_developer_followup_protected_reason check (not protected_area or length(btrim(coalesce(protected_reason, ''))) >= 5)
);
-- One ACTIVE follow-up per thread per distinct problem. A genuine recurrence after cancellation is allowed; a second
-- run reporting the same residue is not.
create unique index if not exists ai_developer_followup_active_uniq
  on public.ai_developer_followup (thread_id, fingerprint)
  where status in ('open', 'dispatched', 'in_progress', 'blocked');
create index if not exists ai_developer_followup_status_idx on public.ai_developer_followup (status, priority, created_at);
create index if not exists ai_developer_followup_ticket_idx on public.ai_developer_followup (ticket_id);

alter table public.ai_developer_followup enable row level security;
revoke all on table public.ai_developer_followup from anon, authenticated;

-- The identity of a problem, not of its wording: case, punctuation and surrounding space are all normalised away, and
-- the trim happens AFTER the substitution so a trailing "!!" cannot make the same residue look new.
create or replace function public.ai_dev_followup_fingerprint(p_title text) returns text
language sql immutable set search_path = public, pg_temp as $$
  select md5(btrim(regexp_replace(lower(coalesce(p_title, '')), '[^a-z0-9]+', ' ', 'g')))
$$;

-- THE GUARD. Every write goes through an RPC (which sets app.ai_dev_followup_rpc), a follow-up is never deleted, and
-- 'resolved' is refused unless someone recorded WHAT they verified. That last rule is the point of the whole table:
-- finishing the assessment or merging the pull request cannot make the remaining work disappear.
create or replace function public.ai_dev_followup_guard() returns trigger
language plpgsql security definer set search_path = public, pg_temp as $$
begin
  if TG_OP = 'DELETE' then
    raise exception 'a follow-up is never deleted: cancel it with a reason instead' using errcode = '42501';
  end if;
  if coalesce(current_setting('app.ai_dev_followup_rpc', true), '') <> 'on' then
    raise exception 'follow-ups are written only through the ai_developer_followup_* functions' using errcode = '42501';
  end if;
  NEW.fingerprint := public.ai_dev_followup_fingerprint(NEW.title);
  NEW.updated_at := now();
  if NEW.status = 'resolved' then
    if length(btrim(coalesce(NEW.resolution_note, ''))) < 10 or NEW.verified_at is null or NEW.verified_by is null then
      raise exception 'a follow-up is resolved only with a note saying what was verified, and by whom' using errcode = 'P0001';
    end if;
  end if;
  if NEW.status = 'cancelled' and length(btrim(coalesce(NEW.cancel_reason, ''))) < 5 then
    raise exception 'cancelling a follow-up needs a reason' using errcode = 'P0001';
  end if;
  if NEW.status = 'wont_do' and length(btrim(coalesce(NEW.decision_note, ''))) < 5 then
    raise exception 'deciding not to proceed needs the decision written down' using errcode = 'P0001';
  end if;
  if NEW.status = 'blocked' and length(btrim(coalesce(NEW.blocked_reason, ''))) < 5 then
    raise exception 'marking a follow-up blocked needs the blocker written down' using errcode = 'P0001';
  end if;
  if NEW.status = 'dispatched' and NEW.protected_area then
    raise exception 'protected work is never dispatched automatically' using errcode = 'P0001';
  end if;
  return NEW;
end $$;
drop trigger if exists trg_ai_dev_followup_guard on public.ai_developer_followup;
create trigger trg_ai_dev_followup_guard before insert or update or delete on public.ai_developer_followup
  for each row execute function public.ai_dev_followup_guard();

-- Activity + ticket mirroring for follow-ups. The ticket only ever learns that follow-up work exists and that it was
-- settled - never the engineering detail, and never as a message the reporter can see.
create or replace function public.ai_dev_followup_activity() returns trigger
language plpgsql security definer set search_path = public, pg_temp as $$
declare v_tkt text; v_note text;
begin
  select tk.ticket_number into v_tkt from public.support_ticket tk where tk.id = NEW.ticket_id;
  if TG_OP = 'INSERT' then
    perform public.ai_dev_activity_record(
      case when NEW.protected_area then 'followup_escalated' else 'followup_created' end,
      case when NEW.protected_area then 'blocked' else 'info' end,
      case when NEW.protected_area
           then 'Follow-up recorded and escalated for human review (protected): ' || NEW.title
           else 'Follow-up recorded: ' || NEW.title end,
      'followup', 'followup:' || NEW.id::text || ':created', NEW.created_at, false,
      NEW.thread_id, NEW.origin_link_id, NEW.assessment_id, NEW.id, NEW.ticket_id,
      jsonb_strip_nulls(jsonb_build_object('ticket_number', v_tkt, 'priority', NEW.priority)));
    v_note := 'AI Developer: follow-up work recorded from the engineering review ('
              || NEW.priority || ' priority' || case when NEW.protected_area then ', needs human review' else '' end
              || '). It is tracked separately and stays open until it is verified or explicitly closed.';
  elsif NEW.status is distinct from OLD.status then
    perform public.ai_dev_activity_record(
      case NEW.status when 'dispatched' then 'followup_dispatched' when 'resolved' then 'followup_resolved'
                      when 'cancelled' then 'followup_cancelled' when 'wont_do' then 'followup_cancelled'
                      else 'followup_created' end,
      case NEW.status when 'resolved' then 'success' when 'blocked' then 'blocked'
                      when 'cancelled' then 'info' when 'wont_do' then 'info' else 'pending' end,
      case NEW.status
        when 'dispatched' then 'Follow-up sent to the engineering pipeline: ' || NEW.title
        when 'in_progress' then 'Follow-up under development: ' || NEW.title
        when 'blocked' then 'Follow-up blocked: ' || left(coalesce(NEW.blocked_reason, ''), 150)
        when 'resolved' then 'Follow-up verified and closed: ' || NEW.title
        when 'cancelled' then 'Follow-up cancelled: ' || left(coalesce(NEW.cancel_reason, ''), 150)
        when 'wont_do' then 'Decided not to proceed with the follow-up: ' || left(coalesce(NEW.decision_note, ''), 150)
        else 'Follow-up reopened: ' || NEW.title end,
      'followup', 'followup:' || NEW.id::text || ':' || NEW.status || ':' || extract(epoch from now())::bigint::text,
      now(), false, NEW.thread_id, coalesce(NEW.dispatch_link_id, NEW.origin_link_id), NEW.assessment_id, NEW.id, NEW.ticket_id,
      jsonb_strip_nulls(jsonb_build_object('ticket_number', v_tkt)));
    if NEW.status in ('resolved', 'cancelled', 'wont_do') then
      v_note := 'AI Developer: the follow-up recorded for this ticket was '
                || case NEW.status when 'resolved' then 'completed and verified' when 'cancelled' then 'cancelled' else 'closed without further work' end || '.';
    end if;
  end if;
  -- Internal note only (is_internal = true): stamp_first_response ignores internal notes, so this never makes a ticket
  -- look answered, and the reporter is never shown engineering detail.
  if v_note is not null and NEW.ticket_id is not null then
    insert into public.ticket_message (ticket_id, author_kind, kind, body, is_internal)
    values (NEW.ticket_id, 'ai', 'internal_note', v_note, true);
  end if;
  return NEW;
end $$;
drop trigger if exists trg_ai_dev_followup_activity on public.ai_developer_followup;
create trigger trg_ai_dev_followup_activity after insert or update on public.ai_developer_followup
  for each row execute function public.ai_dev_followup_activity();

-- 6. Follow-up write API ----------------------------------------------------------------------------------------------
-- Recording one. Used by an administrator from the dashboard and by the service role when a run reports residue.
-- Idempotent: an ACTIVE follow-up with the same normalised title on the same thread is returned, not duplicated.
create or replace function public.ai_dev_followup_write(
  p_thread uuid, p_title text, p_problem text, p_expected text, p_next_action text,
  p_priority text default 'medium', p_modules text[] default '{}', p_dependencies text[] default '{}',
  p_acceptance text[] default '{}', p_evidence text[] default '{}',
  p_protected boolean default false, p_protected_reason text default null,
  p_origin_link uuid default null, p_assessment uuid default null, p_actor uuid default null) returns uuid
language plpgsql security definer set search_path = public, pg_temp as $$
declare t public.ai_developer_thread%rowtype; v_fp text; v_id uuid;
begin
  select * into t from public.ai_developer_thread where id = p_thread;
  if not found then raise exception 'unknown thread' using errcode = 'P0002'; end if;
  v_fp := public.ai_dev_followup_fingerprint(p_title);
  select id into v_id from public.ai_developer_followup
   where thread_id = p_thread and fingerprint = v_fp and status in ('open', 'dispatched', 'in_progress', 'blocked');
  if v_id is not null then return v_id; end if;   -- already tracked: the idempotent path
  perform set_config('app.ai_dev_followup_rpc', 'on', true);
  insert into public.ai_developer_followup (thread_id, ticket_id, origin_link_id, assessment_id, title, problem,
    expected_outcome, priority, modules, dependencies, acceptance_criteria, evidence, protected_area, protected_reason,
    next_action, fingerprint, created_by)
  values (p_thread, t.ticket_id, p_origin_link, p_assessment, btrim(p_title), btrim(p_problem), btrim(p_expected),
          coalesce(p_priority, 'medium'), coalesce(p_modules, '{}'), coalesce(p_dependencies, '{}'),
          coalesce(p_acceptance, '{}'), coalesce(p_evidence, '{}'), coalesce(p_protected, false),
          p_protected_reason, btrim(p_next_action), v_fp, coalesce(p_actor, public.effective_actor_uuid()))
  returning id into v_id;
  perform set_config('app.ai_dev_followup_rpc', 'off', true);
  return v_id;
end $$;

create or replace function public.ai_developer_followup_create(
  p_thread uuid, p_title text, p_problem text, p_expected text, p_next_action text,
  p_priority text default 'medium', p_modules text[] default '{}', p_dependencies text[] default '{}',
  p_acceptance text[] default '{}', p_evidence text[] default '{}',
  p_protected boolean default false, p_protected_reason text default null) returns uuid
language plpgsql security definer set search_path = public, pg_temp as $$
begin
  if not public.ai_developer_is_admin() then raise exception 'only an active platform administrator' using errcode = '42501'; end if;
  return public.ai_dev_followup_write(p_thread, p_title, p_problem, p_expected, p_next_action, p_priority,
    p_modules, p_dependencies, p_acceptance, p_evidence, p_protected, p_protected_reason, null, null, public.effective_actor_uuid());
end $$;

-- One status move per function, each demanding what that move needs. There is deliberately no generic setter.
create or replace function public.ai_dev_followup_set_status(p_id uuid, p_status text, p_note text, p_actor uuid) returns jsonb
language plpgsql security definer set search_path = public, pg_temp as $$
declare f public.ai_developer_followup%rowtype;
begin
  select * into f from public.ai_developer_followup where id = p_id for update;
  if not found then raise exception 'unknown follow-up' using errcode = 'P0002'; end if;
  if f.status = p_status then return jsonb_build_object('changed', false, 'status', f.status); end if;
  perform set_config('app.ai_dev_followup_rpc', 'on', true);
  update public.ai_developer_followup set
    status = p_status,
    -- One assignment per column. Reopening CLEARS the closure, so a reopened follow-up can never read as verified.
    resolution_note = case when p_status = 'resolved' then btrim(p_note) when p_status = 'open' then null else resolution_note end,
    verified_at     = case when p_status = 'resolved' then now()        when p_status = 'open' then null else verified_at end,
    verified_by     = case when p_status = 'resolved' then p_actor      when p_status = 'open' then null else verified_by end,
    cancel_reason   = case when p_status = 'cancelled' then btrim(p_note) when p_status = 'open' then null else cancel_reason end,
    decision_note   = case when p_status = 'wont_do' then btrim(p_note)   when p_status = 'open' then null else decision_note end,
    blocked_reason  = case when p_status = 'blocked' then btrim(p_note)
                           when p_status in ('open', 'resolved') then null else blocked_reason end
   where id = p_id;
  perform set_config('app.ai_dev_followup_rpc', 'off', true);
  return jsonb_build_object('changed', true, 'status', p_status);
end $$;

create or replace function public.ai_developer_followup_resolve(p_id uuid, p_verified_note text) returns jsonb
language plpgsql security definer set search_path = public, pg_temp as $$
begin
  if not public.ai_developer_is_admin() then raise exception 'only an active platform administrator' using errcode = '42501'; end if;
  if length(btrim(coalesce(p_verified_note, ''))) < 10 then
    raise exception 'say what you verified (at least 10 characters): a follow-up is not closed by assumption' using errcode = 'P0001'; end if;
  return public.ai_dev_followup_set_status(p_id, 'resolved', p_verified_note, public.effective_actor_uuid());
end $$;
create or replace function public.ai_developer_followup_cancel(p_id uuid, p_reason text) returns jsonb
language plpgsql security definer set search_path = public, pg_temp as $$
begin
  if not public.ai_developer_is_admin() then raise exception 'only an active platform administrator' using errcode = '42501'; end if;
  return public.ai_dev_followup_set_status(p_id, 'cancelled', p_reason, public.effective_actor_uuid());
end $$;
create or replace function public.ai_developer_followup_wont_do(p_id uuid, p_decision text) returns jsonb
language plpgsql security definer set search_path = public, pg_temp as $$
begin
  if not public.ai_developer_is_admin() then raise exception 'only an active platform administrator' using errcode = '42501'; end if;
  return public.ai_dev_followup_set_status(p_id, 'wont_do', p_decision, public.effective_actor_uuid());
end $$;
create or replace function public.ai_developer_followup_reopen(p_id uuid, p_reason text) returns jsonb
language plpgsql security definer set search_path = public, pg_temp as $$
begin
  if not public.ai_developer_is_admin() then raise exception 'only an active platform administrator' using errcode = '42501'; end if;
  if length(btrim(coalesce(p_reason, ''))) < 5 then raise exception 'reopening needs a reason' using errcode = 'P0001'; end if;
  return public.ai_dev_followup_set_status(p_id, 'open', p_reason, public.effective_actor_uuid());
end $$;
create or replace function public.ai_developer_followup_block(p_id uuid, p_blocker text) returns jsonb
language plpgsql security definer set search_path = public, pg_temp as $$
begin
  if not public.ai_developer_is_admin() then raise exception 'only an active platform administrator' using errcode = '42501'; end if;
  return public.ai_dev_followup_set_status(p_id, 'blocked', p_blocker, public.effective_actor_uuid());
end $$;

-- The prepared handoff for protected work: everything a person needs to decide, with nothing automatic attached to it.
create or replace function public.ai_developer_followup_handoff(p_id uuid) returns jsonb
language plpgsql stable security definer set search_path = public, pg_temp as $$
declare f public.ai_developer_followup%rowtype; v_tkt text;
begin
  if not public.ai_developer_is_admin() then raise exception 'only an active platform administrator' using errcode = '42501'; end if;
  select * into f from public.ai_developer_followup where id = p_id;
  if not found then raise exception 'unknown follow-up' using errcode = 'P0002'; end if;
  select tk.ticket_number into v_tkt from public.support_ticket tk where tk.id = f.ticket_id;
  return jsonb_build_object(
    'id', f.id, 'title', f.title, 'protected_area', f.protected_area, 'protected_reason', f.protected_reason,
    'ticket_number', v_tkt, 'priority', f.priority, 'status', f.status,
    'why_a_person', case when f.protected_area
      then 'This touches protected code (' || coalesce(f.protected_reason, 'money, access or database') ||
           '). The agent may investigate it but may not change it, and it is never dispatched automatically.'
      else 'This is unprotected: it can be dispatched through the ordinary pipeline.' end,
    'handoff_text', concat_ws(E'\n\n',
      '## Follow-up ' || coalesce('from ' || v_tkt, '') || ': ' || f.title,
      '**Problem**' || E'\n' || f.problem,
      '**Expected outcome**' || E'\n' || f.expected_outcome,
      case when cardinality(f.acceptance_criteria) > 0 then '**Acceptance criteria**' || E'\n- ' || array_to_string(f.acceptance_criteria, E'\n- ') end,
      case when cardinality(f.dependencies) > 0 then '**Dependencies**' || E'\n- ' || array_to_string(f.dependencies, E'\n- ') end,
      case when cardinality(f.evidence) > 0 then '**Evidence read**' || E'\n- ' || array_to_string(f.evidence, E'\n- ') end,
      '**Next action**' || E'\n' || f.next_action));
end $$;

-- 7. Follow-up dispatch, through the pipeline that already exists -----------------------------------------------------
alter table public.ai_developer_github_config
  add column if not exists followup_dispatch_enabled boolean not null default false,
  add column if not exists followup_max_per_day integer not null default 2;
do $$ begin
  if not exists (select 1 from pg_constraint where conname = 'ai_developer_github_config_followup_cap') then
    alter table public.ai_developer_github_config add constraint ai_developer_github_config_followup_cap
      check (followup_max_per_day between 0 and 10);
  end if;
end $$;

-- The one follow-up this thread would dispatch next: highest priority, then oldest. Both _prepare and _reserve use this,
-- so they always agree on which one is being sent.
-- SETOF, not a bare composite: a scalar composite function returns one all-NULL row when nothing matches, which would
-- make `not found` false and let an empty follow-up through. With SETOF, no eligible follow-up means no row.
create or replace function public.ai_dev_followup_next(p_thread uuid) returns setof public.ai_developer_followup
language sql stable security definer set search_path = public, pg_temp as $$
  select f.* from public.ai_developer_followup f
   where f.thread_id = p_thread
     and f.status = 'open'
     and not f.protected_area
     and cardinality(f.acceptance_criteria) > 0
     and f.dispatch_link_id is null
   order by case f.priority when 'high' then 1 when 'medium' then 2 else 3 end, f.created_at
   limit 1
$$;

-- The three Stage C functions are REPLACED so that one dispatch path serves both an actionable assessment and an
-- eligible follow-up. The already-deployed ai-dev-assess function calls exactly these three and needs no change.
-- Assessments keep priority; a follow-up is considered only when the thread has no assessment waiting to be built.
create or replace function public.ai_dev_implement_candidates(p_limit integer default 2) returns jsonb
language plpgsql stable security definer set search_path = public, pg_temp as $$
declare c public.ai_developer_github_config%rowtype; v_today_start timestamptz; v_used integer; v_fu_used integer; v_room integer;
begin
  select * into c from public.ai_developer_github_config where id;
  if not c.enabled then return jsonb_build_object('candidates', '[]'::jsonb, 'reason', 'the GitHub handoff is switched off'); end if;
  if not c.implement_enabled then return jsonb_build_object('candidates', '[]'::jsonb, 'reason', 'automatic implementation is switched off'); end if;
  v_today_start := ((now() at time zone 'America/Los_Angeles')::date)::timestamp at time zone 'America/Los_Angeles';
  select count(*) into v_used from public.ai_developer_github_link where kind = 'implement' and created_at >= v_today_start;
  if v_used >= c.implement_max_per_day then return jsonb_build_object('candidates', '[]'::jsonb, 'reason', format('the daily implementation limit (%s) is already used', c.implement_max_per_day)); end if;
  select count(*) into v_fu_used from public.ai_developer_followup where dispatched_at >= v_today_start;
  v_room := greatest(0, least(coalesce(p_limit, 2), c.implement_max_per_day - v_used));
  return jsonb_build_object('limit_left', c.implement_max_per_day - v_used, 'candidates', coalesce((
    select jsonb_agg(x order by x->>'ordered_at') from (
      -- (a) an actionable assessment, exactly as before
      select jsonb_build_object('thread_id', t.id, 'ticket_id', t.ticket_id, 'ticket_number', tk.ticket_number,
                                'classification', a.classification, 'confidence', a.confidence, 'work', 'assessment',
                                'acceptance_criteria', cardinality(a.acceptance_criteria),
                                'ordered_at', to_char(a.updated_at, 'YYYY-MM-DD"T"HH24:MI:SS')) as x
        from public.ai_developer_assessment a
        join public.ai_developer_thread t on t.id = a.thread_id
        left join public.support_ticket tk on tk.id = t.ticket_id
       where a.recommendation = 'code_change' and not a.protected_area and a.confidence in ('high', 'medium')
         and cardinality(a.acceptance_criteria) > 0 and cardinality(a.evidence) > 0 and cardinality(a.questions) = 0
         and not t.protected_review and t.assess_blocked_at is null and t.engineering_status = 'assessed'
         and (t.ticket_id is null or exists (select 1 from public.support_ticket s where s.id = t.ticket_id and coalesce(s.status, 'open') in ('open', 'in_progress')))
         and not exists (select 1 from public.ai_developer_github_link l where l.thread_id = t.id and l.kind = 'implement' and l.status <> 'failed')
         and not exists (select 1 from public.ai_developer_github_link l where l.thread_id = t.id
                           and l.status in ('reserved', 'sent', 'accepted', 'investigating', 'needs_info', 'in_progress', 'pr_ready'))
      union all
      -- (b) an eligible FOLLOW-UP. Its own switch, its own daily cap, and protected work is excluded by the view itself.
      select jsonb_build_object('thread_id', t.id, 'ticket_id', t.ticket_id, 'ticket_number', tk.ticket_number,
                                'classification', 'followup', 'confidence', f.priority, 'work', 'followup',
                                'followup_id', f.id, 'acceptance_criteria', cardinality(f.acceptance_criteria),
                                'ordered_at', to_char(f.created_at, 'YYYY-MM-DD"T"HH24:MI:SS')) as x
        from public.ai_developer_followup f
        join public.ai_developer_thread t on t.id = f.thread_id
        left join public.support_ticket tk on tk.id = t.ticket_id
       where c.followup_dispatch_enabled
         and v_fu_used < c.followup_max_per_day
         and f.status = 'open' and not f.protected_area and f.dispatch_link_id is null
         and cardinality(f.acceptance_criteria) > 0
         and not t.protected_review
         and f.id = (select n.id from public.ai_dev_followup_next(t.id) n)
         and (t.ticket_id is null or exists (select 1 from public.support_ticket s where s.id = t.ticket_id and coalesce(s.status, 'open') in ('open', 'in_progress')))
         -- nothing of this thread's may be in flight, but an assignment that already FINISHED does not block follow-up work
         and not exists (select 1 from public.ai_developer_github_link l where l.thread_id = t.id
                           and l.status in ('reserved', 'sent', 'accepted', 'investigating', 'needs_info', 'in_progress', 'pr_ready'))
         -- an assessment still waiting to be built wins: it is dispatched first, on the next pass
         and not exists (select 1 from public.ai_developer_assessment a where a.thread_id = t.id
                           and a.recommendation = 'code_change' and not a.protected_area and a.confidence in ('high', 'medium')
                           and cardinality(a.acceptance_criteria) > 0 and cardinality(a.questions) = 0
                           and t.engineering_status = 'assessed')
      limit v_room) s), '[]'::jsonb));
end $$;

create or replace function public.ai_dev_implement_prepare(p_thread_id uuid) returns jsonb
language plpgsql security definer set search_path = public, pg_temp as $$
declare c public.ai_developer_github_config%rowtype; t public.ai_developer_thread%rowtype; a public.ai_developer_assessment%rowtype;
        f public.ai_developer_followup%rowtype; v_seq integer; v_prior integer; v_tkt text;
begin
  select * into c from public.ai_developer_github_config where id;
  if not c.enabled or not c.implement_enabled then raise exception 'automatic implementation is switched off' using errcode = 'P0001'; end if;
  select * into t from public.ai_developer_thread where id = p_thread_id;
  if not found then raise exception 'unknown thread' using errcode = 'P0002'; end if;
  select coalesce(max(seq), 0) + 1 into v_seq from public.ai_developer_github_link where thread_id = p_thread_id;
  select issue_number into v_prior from public.ai_developer_github_link where thread_id = p_thread_id and issue_number is not null order by seq desc limit 1;
  select tk.ticket_number into v_tkt from public.support_ticket tk where tk.id = t.ticket_id;

  select * into a from public.ai_developer_assessment where thread_id = p_thread_id;
  if found and t.engineering_status = 'assessed' then
    -- Unchanged assessment path.
    if a.protected_area or t.protected_review then raise exception 'protected work is never implemented automatically' using errcode = 'P0001'; end if;
    if a.recommendation <> 'code_change' then raise exception 'the assessment recommends %, not a code change', a.recommendation using errcode = 'P0001'; end if;
    if a.confidence = 'low' then raise exception 'a low-confidence assessment is not implemented automatically' using errcode = 'P0001'; end if;
    if cardinality(a.acceptance_criteria) = 0 or cardinality(a.evidence) = 0 then raise exception 'the assessment has no acceptance criteria or no evidence' using errcode = 'P0001'; end if;
    if cardinality(a.questions) > 0 then raise exception 'the assessment is waiting on an answer from the reporter' using errcode = 'P0001'; end if;
    return jsonb_build_object(
      'seq', v_seq, 'kind', 'implement', 'thread_id', t.id, 'prior_issue', v_prior,
      'thread', jsonb_build_object('id', t.id, 'title', public.ai_developer_redact(t.title), 'classification', t.classification,
                                   'module_id', coalesce((select m from unnest(a.modules) m limit 1), t.module_id), 'protected_review', t.protected_review),
      'context', public.ai_developer_thread_context_raw(t.id, true),
      'answers', '',
      'assessment', jsonb_build_object('intent', a.intent, 'classification', a.classification, 'confidence', a.confidence,
                                       'requirements', a.requirements, 'acceptance_criteria', a.acceptance_criteria,
                                       'cross_module_risks', a.cross_module_risks, 'regression_tests', a.regression_tests,
                                       'modules', a.modules, 'tables', a.tables, 'evidence', a.evidence, 'summary', a.summary));
  end if;

  -- Follow-up path. The payload keeps the same shape, so the deployed issue builder renders it without any change; the
  -- wording inside says plainly that this is tracked follow-up work and not a fresh assessment.
  if not c.followup_dispatch_enabled then raise exception 'automatic follow-up dispatch is switched off' using errcode = 'P0001'; end if;
  select * into f from public.ai_dev_followup_next(p_thread_id);
  if not found then raise exception 'this thread has no assessment to build and no eligible follow-up' using errcode = 'P0001'; end if;
  if f.protected_area or t.protected_review then raise exception 'protected work is never implemented automatically' using errcode = 'P0001'; end if;
  return jsonb_build_object(
    'seq', v_seq, 'kind', 'implement', 'thread_id', t.id, 'prior_issue', v_prior,
    'thread', jsonb_build_object('id', t.id, 'title', public.ai_developer_redact(t.title), 'classification', 'followup',
                                 'module_id', coalesce((select m from unnest(f.modules) m limit 1), t.module_id), 'protected_review', t.protected_review),
    'context', public.ai_developer_thread_context_raw(t.id, true),
    'answers', '',
    'assessment', jsonb_build_object(
      'intent', 'TRACKED FOLLOW-UP' || coalesce(' from ' || v_tkt, '') || ' - ' || f.title
                || '. This is residue an earlier engineering run recorded, not a fresh assessment: implement exactly this.',
      'classification', 'followup', 'confidence', f.priority,
      'requirements', array['Follow-up: ' || f.title, f.problem, 'Expected outcome: ' || f.expected_outcome] || f.dependencies,
      'acceptance_criteria', f.acceptance_criteria,
      'cross_module_risks', f.dependencies,
      'regression_tests', '{}'::text[],
      'modules', f.modules, 'tables', '{}'::text[], 'evidence', f.evidence,
      'summary', 'Follow-up recorded on ' || to_char(f.created_at, 'Mon DD') || ': ' || f.expected_outcome));
end $$;

create or replace function public.ai_dev_implement_reserve(p_thread_id uuid, p_body_sha256 text) returns jsonb
language plpgsql security definer set search_path = public, pg_temp as $$
declare c public.ai_developer_github_config%rowtype; t public.ai_developer_thread%rowtype; a public.ai_developer_assessment%rowtype;
        f public.ai_developer_followup%rowtype; l public.ai_developer_github_link%rowtype;
        v_seq integer; v_today_start timestamptz; v_used integer; v_fu_used integer; v_release boolean; v_is_followup boolean := false;
begin
  if p_body_sha256 !~ '^[0-9a-f]{64}$' then raise exception 'bad body hash' using errcode = '22023'; end if;
  select * into c from public.ai_developer_github_config where id;
  if not c.enabled or not c.implement_enabled then raise exception 'automatic implementation is switched off' using errcode = 'P0001'; end if;
  select * into t from public.ai_developer_thread where id = p_thread_id for update;
  if not found then raise exception 'unknown thread' using errcode = 'P0002'; end if;

  select * into a from public.ai_developer_assessment where thread_id = p_thread_id;
  if found and t.engineering_status = 'assessed' then
    if a.protected_area or t.protected_review then raise exception 'protected work is never implemented automatically' using errcode = 'P0001'; end if;
    if a.recommendation <> 'code_change' or a.confidence = 'low' or cardinality(a.acceptance_criteria) = 0 or cardinality(a.evidence) = 0 or cardinality(a.questions) > 0
      then raise exception 'this assessment is not eligible for automatic implementation' using errcode = 'P0001'; end if;
    if exists (select 1 from public.ai_developer_github_link where thread_id = p_thread_id and kind = 'implement' and status <> 'failed')
      then raise exception 'an implementation assignment already exists for this thread' using errcode = 'P0001'; end if;
  else
    v_is_followup := true;
    if not c.followup_dispatch_enabled then raise exception 'automatic follow-up dispatch is switched off' using errcode = 'P0001'; end if;
    select * into f from public.ai_dev_followup_next(p_thread_id);
    if not found then raise exception 'this thread has no assessment to build and no eligible follow-up' using errcode = 'P0001'; end if;
    if f.protected_area or t.protected_review then raise exception 'protected work is never implemented automatically' using errcode = 'P0001'; end if;
  end if;

  select * into l from public.ai_developer_github_link where thread_id = p_thread_id
     and status in ('reserved', 'sent', 'accepted', 'investigating', 'needs_info', 'in_progress', 'pr_ready') order by seq desc limit 1;
  if found then return jsonb_build_object('reused', true, 'link_id', l.id, 'ref', l.ref, 'seq', l.seq, 'status', l.status, 'issue_number', l.issue_number); end if;

  v_today_start := ((now() at time zone 'America/Los_Angeles')::date)::timestamp at time zone 'America/Los_Angeles';
  select count(*) into v_used from public.ai_developer_github_link where kind = 'implement' and created_at >= v_today_start;
  if v_used >= c.implement_max_per_day then raise exception 'the daily implementation limit (%) is already used', c.implement_max_per_day using errcode = 'P0001'; end if;
  if v_is_followup then
    select count(*) into v_fu_used from public.ai_developer_followup where dispatched_at >= v_today_start;
    if v_fu_used >= c.followup_max_per_day then raise exception 'the daily follow-up dispatch limit (%) is already used', c.followup_max_per_day using errcode = 'P0001'; end if;
  end if;
  select coalesce(max(seq), 0) + 1 into v_seq from public.ai_developer_github_link where thread_id = p_thread_id;
  v_release := c.release_enabled and c.implement_release_auto and not t.protected_review
               and case when v_is_followup then not f.protected_area else not a.protected_area end;
  insert into public.ai_developer_github_link (thread_id, seq, kind, body_sha256, created_by, protected_review_required, release_auto)
  values (p_thread_id, v_seq, 'implement', p_body_sha256, t.created_by, false, v_release)
  returning * into l;
  update public.ai_developer_thread set engineering_status = 'in_progress', updated_at = now() where id = p_thread_id;

  if v_is_followup then
    perform set_config('app.ai_dev_followup_rpc', 'on', true);
    update public.ai_developer_followup set status = 'dispatched', dispatch_link_id = l.id, dispatched_at = now() where id = f.id;
    perform set_config('app.ai_dev_followup_rpc', 'off', true);
    insert into public.ai_developer_message (thread_id, author_kind, kind, body) values (p_thread_id, 'system', 'status',
      'A tracked follow-up was unprotected and had acceptance criteria, so the CRM dispatched it itself: "' || f.title
      || '" (' || f.priority || ' priority, ' || cardinality(f.acceptance_criteria) || ' acceptance criteri'
      || case when cardinality(f.acceptance_criteria) = 1 then 'on' else 'a' end || ').'
      || case when v_release then ' It may be released automatically if the independent gate finds the change eligible.' else ' A person reviews the pull request.' end);
  else
    insert into public.ai_developer_message (thread_id, author_kind, kind, body) values (p_thread_id, 'system', 'status',
      'The assessment was actionable and unprotected, so the CRM sent the implementation assignment itself: '
      || cardinality(a.requirements) || ' requirement(s), ' || cardinality(a.acceptance_criteria) || ' acceptance criteri'
      || case when cardinality(a.acceptance_criteria) = 1 then 'on' else 'a' end
      || case when v_release then '. It may be released automatically if the independent gate finds the change eligible.' else '. A person reviews the pull request.' end);
  end if;
  return jsonb_build_object('reused', false, 'link_id', l.id, 'ref', l.ref, 'seq', l.seq, 'status', l.status,
                            'release_auto', v_release, 'work', case when v_is_followup then 'followup' else 'assessment' end);
end $$;

-- 8. Read APIs --------------------------------------------------------------------------------------------------------
-- The feed, grouped by Pacific day, with search and a date range. Administrator-only, like the rest of /ai-developer.
create or replace function public.ai_developer_activity_feed(
  p_from date default null, p_to date default null, p_search text default null,
  p_kinds text[] default null, p_limit integer default 200) returns jsonb
language plpgsql stable security definer set search_path = public, pg_temp as $$
declare v_limit integer := greatest(1, least(coalesce(p_limit, 200), 500)); v_q text := nullif(btrim(coalesce(p_search, '')), '');
begin
  if not public.ai_developer_is_admin() then raise exception 'only an active platform administrator' using errcode = '42501'; end if;
  return coalesce((
    select jsonb_agg(jsonb_build_object('day', day, 'count', cnt, 'items', items) order by day desc)
      from (
        select occurred_on as day, count(*) as cnt,
               jsonb_agg(jsonb_build_object(
                 'id', id, 'at', occurred_at, 'kind', kind, 'outcome', outcome, 'summary', summary,
                 'source', source, 'verified', verified, 'thread_id', thread_id, 'followup_id', followup_id,
                 'ticket_id', ticket_id, 'refs', refs) order by occurred_at desc) as items
          from (
            select * from public.ai_developer_activity
             where (p_from is null or occurred_on >= p_from)
               and (p_to is null or occurred_on <= p_to)
               and (p_kinds is null or kind = any(p_kinds))
               and (v_q is null or summary ilike '%' || v_q || '%' or refs::text ilike '%' || v_q || '%')
             order by occurred_at desc limit v_limit) r
         group by occurred_on) g), '[]'::jsonb);
end $$;

-- One day in one line, for the dashboard header. Counts only; it never invents a narrative.
create or replace function public.ai_developer_activity_summary(p_day date default null) returns jsonb
language plpgsql stable security definer set search_path = public, pg_temp as $$
declare v_day date := coalesce(p_day, (now() at time zone 'America/Los_Angeles')::date); v jsonb;
begin
  if not public.ai_developer_is_admin() then raise exception 'only an active platform administrator' using errcode = '42501'; end if;
  select jsonb_build_object(
    'day', v_day,
    'total', count(*),
    'assignments_sent', count(*) filter (where kind = 'assignment_sent'),
    'assessments', count(*) filter (where kind = 'assessment_recorded'),
    'pull_requests_opened', count(*) filter (where kind = 'pr_opened'),
    'merged', count(*) filter (where kind = 'pr_merged'),
    'deployments_verified', count(*) filter (where kind = 'deploy_verified'),
    'failures', count(*) filter (where outcome = 'failure'),
    'blocked', count(*) filter (where outcome = 'blocked'),
    'followups_recorded', count(*) filter (where kind in ('followup_created', 'followup_escalated')),
    'followups_resolved', count(*) filter (where kind = 'followup_resolved'),
    'awaiting_people', (select count(*) from public.ai_developer_followup where status in ('open', 'blocked')))
   into v from public.ai_developer_activity where occurred_on = v_day;
  return v;
end $$;

create or replace function public.ai_developer_followup_list(p_status text[] default null, p_limit integer default 100) returns jsonb
language plpgsql stable security definer set search_path = public, pg_temp as $$
begin
  if not public.ai_developer_is_admin() then raise exception 'only an active platform administrator' using errcode = '42501'; end if;
  return coalesce((select jsonb_agg(x order by x->>'rank', x->>'created_at') from (
    select jsonb_build_object(
      'id', f.id, 'thread_id', f.thread_id, 'ticket_id', f.ticket_id, 'ticket_number', tk.ticket_number,
      'title', f.title, 'problem', f.problem, 'expected_outcome', f.expected_outcome, 'priority', f.priority,
      'modules', f.modules, 'dependencies', f.dependencies, 'acceptance_criteria', f.acceptance_criteria,
      'evidence', f.evidence, 'protected_area', f.protected_area, 'protected_reason', f.protected_reason,
      'status', f.status, 'next_action', f.next_action, 'created_at', f.created_at, 'updated_at', f.updated_at,
      'dispatched_at', f.dispatched_at, 'resolution_note', f.resolution_note, 'verified_at', f.verified_at,
      'cancel_reason', f.cancel_reason, 'decision_note', f.decision_note, 'blocked_reason', f.blocked_reason,
      'issue_number', dl.issue_number, 'issue_url', dl.issue_url, 'pr_number', dl.pr_number, 'pr_url', dl.pr_url,
      'origin_issue_number', ol.issue_number, 'origin_issue_url', ol.issue_url,
      'dispatchable', (f.status = 'open' and not f.protected_area and cardinality(f.acceptance_criteria) > 0),
      'rank', case f.status when 'open' then '1' when 'blocked' then '2' when 'dispatched' then '3'
                            when 'in_progress' then '4' else '9' end
             || case f.priority when 'high' then '1' when 'medium' then '2' else '3' end) as x
      from public.ai_developer_followup f
      left join public.support_ticket tk on tk.id = f.ticket_id
      left join public.ai_developer_github_link dl on dl.id = f.dispatch_link_id
      left join public.ai_developer_github_link ol on ol.id = f.origin_link_id
     where (p_status is null or f.status = any(p_status))
     order by f.created_at desc limit greatest(1, least(coalesce(p_limit, 100), 300))) s), '[]'::jsonb);
end $$;

-- Recording something that happened before this log existed, or outside the pipeline. It is labelled as exactly that:
-- source 'manual_admin', verified = false, and an evidence URL is required so the claim can be checked.
create or replace function public.ai_developer_activity_record_historical(
  p_summary text, p_occurred_at timestamptz, p_evidence_url text,
  p_thread uuid default null, p_ticket uuid default null, p_outcome text default 'info') returns bigint
language plpgsql security definer set search_path = public, pg_temp as $$
declare v_id bigint;
begin
  if not public.ai_developer_is_admin() then raise exception 'only an active platform administrator' using errcode = '42501'; end if;
  if length(btrim(coalesce(p_summary, ''))) < 10 then raise exception 'say what happened' using errcode = 'P0001'; end if;
  if p_evidence_url !~ '^https://' then raise exception 'a historical entry needs an evidence URL so it can be checked' using errcode = 'P0001'; end if;
  if p_occurred_at is null or p_occurred_at > now() then raise exception 'a historical entry needs a past timestamp' using errcode = 'P0001'; end if;
  v_id := public.ai_dev_activity_record('historical_note', coalesce(p_outcome, 'info'),
    btrim(p_summary), 'manual_admin',
    'manual:' || md5(btrim(p_summary) || coalesce(p_evidence_url, '') || p_occurred_at::text),
    p_occurred_at, false, p_thread, null, null, null, p_ticket,
    jsonb_build_object('evidence_url', p_evidence_url, 'recorded_by_administrator', true),
    public.effective_actor_uuid());
  return v_id;
end $$;

-- 9. Grants -----------------------------------------------------------------------------------------------------------
revoke all on function
  public.ai_dev_activity_record(text, text, text, text, text, timestamptz, boolean, uuid, uuid, uuid, uuid, uuid, jsonb, uuid),
  public.ai_dev_activity_refs(public.ai_developer_github_link),
  public.ai_dev_activity_from_link(), public.ai_dev_activity_from_message(), public.ai_dev_activity_from_assessment(),
  public.ai_dev_activity_from_release(), public.ai_dev_activity_immutable(),
  public.ai_dev_followup_guard(), public.ai_dev_followup_activity(), public.ai_dev_followup_fingerprint(text),
  public.ai_dev_followup_next(uuid), public.ai_dev_followup_set_status(uuid, text, text, uuid),
  public.ai_dev_followup_write(uuid, text, text, text, text, text, text[], text[], text[], text[], boolean, text, uuid, uuid, uuid)
  from public, anon, authenticated;
-- The dashboard (an administrator's browser) reads the feed and the follow-up list and acts on follow-ups; every one of
-- these checks ai_developer_is_admin() for itself.
grant execute on function
  public.ai_developer_activity_feed(date, date, text, text[], integer),
  public.ai_developer_activity_summary(date),
  public.ai_developer_activity_record_historical(text, timestamptz, text, uuid, uuid, text),
  public.ai_developer_followup_list(text[], integer),
  public.ai_developer_followup_create(uuid, text, text, text, text, text, text[], text[], text[], text[], boolean, text),
  public.ai_developer_followup_resolve(uuid, text), public.ai_developer_followup_cancel(uuid, text),
  public.ai_developer_followup_wont_do(uuid, text), public.ai_developer_followup_reopen(uuid, text),
  public.ai_developer_followup_block(uuid, text), public.ai_developer_followup_handoff(uuid)
  to authenticated;
do $$ begin
  if exists (select 1 from pg_roles where rolname = 'service_role') then
    -- The dispatcher and the webhook reducer run as the service role; they record activity and may create a follow-up
    -- when a run reports residue. They can never resolve one.
    grant execute on function public.ai_dev_followup_write(uuid, text, text, text, text, text, text[], text[], text[], text[], boolean, text, uuid, uuid, uuid) to service_role;
    grant execute on function public.ai_dev_followup_next(uuid) to service_role;
  end if;
end $$;

-- 10. Acceptance case: TKT-01067 --------------------------------------------------------------------------------------
-- Two historical facts and one tracked follow-up. Both facts are recorded as source 'manual_admin' with an evidence URL,
-- because they happened before this log existed and were NOT observed by the gate or the webhook. In particular the
-- assessment of TKT-01067 was carried out and committed as a repository artifact; no agent-produced
-- ai_developer_assessment row exists for it, and this migration does not invent one.
-- Everything here is keyed, so replaying the migration (or a fresh database) records each fact at most once.
do $$
declare v_thread uuid; v_ticket uuid; v_link uuid; v_owner uuid; v_fu uuid;
begin
  select tk.id into v_ticket from public.support_ticket tk where tk.ticket_number = 'TKT-01067';
  if v_ticket is null then return; end if;   -- a fresh database has no live tickets: nothing to seed
  select th.id into v_thread from public.ai_developer_thread th where th.ticket_id = v_ticket;
  if v_thread is null then return; end if;
  select l.id into v_link from public.ai_developer_github_link l where l.thread_id = v_thread and l.kind = 'assess' order by l.seq desc limit 1;
  v_owner := public.ai_dev_assess_owner();

  -- Only while the pipeline has produced no assessment of its own. Once the agent's structured assessment exists, the
  -- backfill records THAT (verified, from ai_developer_assessment) and an administrator's note about the committed
  -- artifact would be a second, weaker account of the same thing.
  if not exists (select 1 from public.ai_developer_assessment a where a.thread_id = v_thread) then
    perform public.ai_dev_activity_record('historical_note', 'success',
      'Assessment of TKT-01067 completed and committed as a repository artifact before the pipeline produced one of its '
      || 'own. Recorded by an administrator from that artifact, not observed by the pipeline.',
      'manual_admin', 'manual:tkt-01067:assessment-committed', '2026-11-17 16:00:00-08'::timestamptz, false,
      v_thread, v_link, null, null, v_ticket,
      jsonb_build_object('evidence_url', 'https://github.com/acts2man/facility-flow-desk/pull/1060',
                         'evidence_path', 'docs/agent/acceptance/tkt-01067-assessment.json',
                         'recorded_by_administrator', true, 'ticket_number', 'TKT-01067'), v_owner);
  end if;

  perform public.ai_dev_activity_record('historical_note', 'success',
    'The lead-creation change from TKT-01067 was merged to main: the duplicate panel now offers "the same person '
    || 'returning to our care" as well as "a different person", and the stored override reason says which it was.',
    'manual_admin', 'manual:tkt-01067:lead-creation-merged', '2026-11-17 16:05:00-08'::timestamptz, false,
    v_thread, v_link, null, null, v_ticket,
    jsonb_build_object('evidence_url', 'https://github.com/acts2man/facility-flow-desk/pull/1060',
                       'evidence_path', 'src/components/duplicates/DuplicatePersonStop.jsx',
                       'recorded_by_administrator', true, 'ticket_number', 'TKT-01067'), v_owner);

  -- The residue the assessment named and the merged change deliberately did NOT fix. It is protected work: the complete
  -- fix needs a migration (the guard, or a lead -> resident link) and possibly a change to who may reactivate a
  -- resident, both of which the agent may never touch. So it is escalated with a prepared handoff, never dispatched.
  v_fu := public.ai_dev_followup_write(
    v_thread,
    'Converting a returning resident''s lead still meets the duplicate guard',
    'Creating the lead works now, but converting it to a resident meets guard_duplicate_person a second time, and an '
    || 'override there INSERTS A SECOND RESIDENT ROW for the same person: ConvertToResidentDialog calls Resident.create '
    || 'with source_lead_id, which exempts only the lead, so the discharged resident is still a strong match. Nothing '
    || 'downstream catches it - resident RLS is open, resident_match_key has no unique constraint and '
    || 'trg_flag_duplicate_resident only flags. The correct route, reactivating the resident, is a narrower role than '
    || 'converting (canReactivateResident vs canConvertToResident), and reactivate_resident() takes no lead argument, so '
    || 'reactivation leaves the new lead unconverted. A duplicate resident row would corrupt placement and billing, '
    || 'which derive from Assignment and from the denormalised copies kept in step by sync_resident_from_assignment.',
    'Converting a lead raised for a returning resident reactivates the existing resident record instead of creating a '
    || 'second one, closes the lead it came from, and needs no second override from the employee - without weakening the '
    || 'duplicate guard for anybody else.',
    'Owner decision first: may conversion reactivate the existing resident, and should the lead carry a link to it? '
    || 'Then one reviewed migration (the link column and the guard) plus a decision on who may take that route.',
    'high',
    array['pipeline', 'residents', 'security-access'],
    array['supabase/migrations/* is a protected path: the guard and the link column need a reviewed migration',
          'src/lib/permissions.js is a protected path: canReactivateResident vs canConvertToResident is an owner decision',
          'reactivate_resident() has no lead argument, so closing the lead needs that RPC changed too',
          'lead and resident share guard_duplicate_person, so a change there alters both create paths at once'],
    array['Converting a lead raised for a returning resident creates no second resident row',
          'The existing resident record is reactivated and the lead it came from is closed',
          'The employee is not asked to assert a second override',
          'The duplicate guard still refuses an unexplained insert for everyone else'],
    array['src/components/leads/ConvertToResidentDialog.jsx',
          'supabase/migrations/20261029132630_duplicate_person_check.sql',
          'supabase/migrations/20260723182227_reactivate_resident_rpcs.sql',
          'src/lib/permissions.js (canReactivateResident, canConvertToResident)'],
    true,
    'The fix changes resident data through a migration and touches who may reactivate a resident; both are protected paths.',
    v_link, null, v_owner);

  raise notice 'TKT-01067 acceptance case recorded (follow-up %)', v_fu;
end $$;

comment on table public.ai_developer_activity is
  'Append-only engineering activity, derived by trigger from the authoritative records (assignment, agent comment, assessment, release phase). Idempotent through event_key; no client role may write it. Rows with source = manual_admin were recorded by an administrator with evidence and are not gate-observed facts.';
comment on table public.ai_developer_followup is
  'Work an assessment or a run uncovered but did not do. Written only through the ai_developer_followup_* functions, never deleted, and resolved only with a note saying what was verified - so finishing an assessment or merging a pull request cannot make it disappear.';
