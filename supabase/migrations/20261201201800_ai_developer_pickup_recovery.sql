-- The handoff between the CRM and the Claude Code scheduled task, and what to
-- do when it does not happen.
--
-- WHAT WENT WRONG IN PRODUCTION (measured 2026-12-01).
-- Seven assignments sat at status 'sent' for about 20 hours: issues #1272,
-- #1276, #1277, #1278, #1280 (assess) and #1282, #1283 (implement). The
-- scheduled task DID fire - its last run fired at 2026-12-01T00:27:46Z, three
-- seconds after issue #1283 was created, and finished 18 seconds later
-- reporting SUCCEEDED - but it added no label and posted no comment. Pickup
-- last worked for #1263 (2026-11-30T01:30Z) and has failed for every
-- assignment since #1272 (2026-11-30T23:07Z).
--
-- Root cause, which lives OUTSIDE this repository: the task's prompt tells the
-- agent to read the issue and post comments with `gh issue ...`. Every `gh`
-- porcelain command for issues goes through GitHub's GraphQL API, which now
-- answers Claude Code sessions with HTTP 403 ("GitHub GraphQL is not available
-- from Claude Code sessions; use the REST API"). The agent cannot complete its
-- own STEP 0 validation, so by its own instructions it does nothing and ends -
-- and the run is recorded as a success. The corrected prompt is in
-- docs/agent/SCHEDULED_TASK_PROMPT.md; only the task's owner can install it,
-- so nothing in this migration can fix the happy path. What it CAN do is make
-- the failure visible and bounded instead of silent and permanent.
--
-- WHY RECOVERY DID NOT HAPPEN EITHER (a second, independent defect, fixed here).
-- ai-dev-supervisor already visits every 'sent' link every few minutes, but its
-- retry was reachable only for `kind = 'assess' AND seq = 1`:
--   * #1282 and #1283 are kind 'implement', so canRetryAssessment() refused
--     them on kind alone;
--   * all five assess links are seq 2 or 3, so the supervisor's own
--     `refData.seq === 1` gate refused them too.
-- Not one of the seven was eligible. Every one has seq >= 2, so that path has
-- never been able to recover a real backlog.
--
-- WHAT THIS MIGRATION ADDS
--  1. A third state. The CRM could tell "issue created" from "Claude accepted"
--     but had no way to see "a Claude run started". A run that starts and dies
--     looked exactly like a trigger that never fired, so recovery could not
--     choose between retrying and reporting. run_started_at records the first
--     moment a run announced itself (the care-hub:picked-up label).
--  2. Bounded recovery for EVERY kind, not just first-time assessments, with
--     the attempt counter carried per TICKET rather than per issue.
--  3. An exhausted retry that says what is wrong and what to do about it,
--     instead of leaving a row at 'sent' for ever.
--
-- WHAT IT DELIBERATELY DOES NOT DO
--  * It does not touch public.ai_dev_gh_apply_event. That reducer is the
--    authoritative, rank-ordered event path for real status changes, and "a run
--    started" is not a status change; giving it a rank between 'sent' and
--    'accepted' would have meant renumbering every rank. The new label is
--    recorded through its own small function, and the reducer keeps answering
--    'label not tracked' for it, which already changes nothing.
--  * It does not touch the daily quota. 20261130155536 already counts only the
--    FIRST assess link per thread, so a re-dispatch raised by recovery carries
--    a higher seq and is already outside the new-ticket quota. Verified against
--    that migration rather than assumed.
--  * It changes no billing, payroll, authorization or resident object.

-- ---------------------------------------------------------------- the columns
alter table public.ai_developer_github_link
  add column if not exists run_started_at timestamptz,
  add column if not exists pickup_attempts smallint not null default 0,
  add column if not exists pickup_exhausted_reason text;

comment on column public.ai_developer_github_link.run_started_at is
  'First moment a Claude Code run announced itself on this issue (the '
  'care-hub:picked-up label). NOT an acceptance: a run can start and fail. '
  'NULL after the grace period means no run ever reached this issue.';
comment on column public.ai_developer_github_link.pickup_attempts is
  'How many times THIS TICKET has been re-dispatched after a missed pickup. '
  'Carried forward onto each replacement link by trg_ai_dev_link_carry_pickup '
  'so the bound is per ticket, not per issue - a fresh link would otherwise '
  'start at zero and retry for ever.';
comment on column public.ai_developer_github_link.pickup_exhausted_reason is
  'Set when recovery gives up: the concrete reason and the recovery action a '
  'person should take. NULL while recovery is still possible.';

create index if not exists ai_developer_github_link_pickup_idx
  on public.ai_developer_github_link (status, sent_at)
  where status = 'sent' and pickup_exhausted_reason is null;

-- The attempt counter has to survive re-dispatch: recovery retires the old
-- link and the dispatcher raises a NEW one, which would start at zero and make
-- the maximum unreachable. Carrying the highest count for the ticket forward
-- makes `pickup_attempts < pickup_max_attempts` a real bound.
create or replace function public.ai_dev_link_carry_pickup()
returns trigger
language plpgsql
set search_path = public, pg_temp
as $$
begin
  if new.pickup_attempts is null or new.pickup_attempts = 0 then
    select coalesce(max(x.pickup_attempts), 0) into new.pickup_attempts
      from public.ai_developer_github_link x
     where x.thread_id = new.thread_id;
  end if;
  return new;
end $$;

drop trigger if exists trg_ai_dev_link_carry_pickup on public.ai_developer_github_link;
create trigger trg_ai_dev_link_carry_pickup
  before insert on public.ai_developer_github_link
  for each row execute function public.ai_dev_link_carry_pickup();

-- ---------------------------------------------------------------- the settings
alter table public.ai_developer_github_config
  add column if not exists pickup_recovery_enabled boolean not null default false,
  add column if not exists pickup_grace_minutes smallint not null default 6,
  add column if not exists pickup_stall_minutes smallint not null default 30,
  add column if not exists pickup_max_attempts smallint not null default 3;

do $$
begin
  if not exists (select 1 from pg_constraint where conname = 'ai_developer_github_config_pickup_check') then
    alter table public.ai_developer_github_config
      add constraint ai_developer_github_config_pickup_check
      check (pickup_grace_minutes between 2 and 1440
         and pickup_stall_minutes between 5 and 1440
         and pickup_max_attempts between 0 and 10);
  end if;
end $$;

comment on column public.ai_developer_github_config.pickup_recovery_enabled is
  'Off by default. Recovery closes an unclaimed GitHub issue and lets the '
  'dispatcher raise a fresh one, so it stays off until the owner turns it on.';
comment on column public.ai_developer_github_config.pickup_grace_minutes is
  'How long an assignment may sit at ''sent'' with NO run having started before '
  'it counts as a missed pickup. ai-dev-supervisor runs every 5 minutes, so 6 '
  'detects a miss on the first or second sweep.';
comment on column public.ai_developer_github_config.pickup_stall_minutes is
  'How long an assignment may sit at ''sent'' AFTER a run started before it '
  'counts as stalled. Longer than the grace, because a real run is working.';

-- ------------------------------------------------- "a Claude run has started"
-- Called when the care-hub:picked-up label is seen. Idempotent: the first
-- sighting wins, so a webhook redelivery or a supervisor replay cannot move the
-- timestamp. Only the configured agent identity may claim that a run started.
create or replace function public.ai_dev_gh_mark_run_started(
  p_issue_number integer, p_actor text)
returns jsonb
language plpgsql
security definer
set search_path = public, pg_temp
as $$
declare l public.ai_developer_github_link%rowtype; c public.ai_developer_github_config%rowtype;
begin
  select * into c from public.ai_developer_github_config where id;
  if not c.enabled then return jsonb_build_object('applied', false, 'reason', 'the GitHub handoff is switched off'); end if;
  if p_actor is null or not exists (
       select 1 from unnest(coalesce(c.agent_logins, '{}'::text[])) x where lower(x) = lower(p_actor)) then
    return jsonb_build_object('applied', false, 'reason', 'sender not authorised');
  end if;
  select * into l from public.ai_developer_github_link
   where issue_number = p_issue_number order by seq desc limit 1 for update;
  if l.id is null then return jsonb_build_object('applied', false, 'reason', 'no matching assignment'); end if;
  if l.run_started_at is not null then
    return jsonb_build_object('applied', false, 'reason', 'already recorded');
  end if;
  update public.ai_developer_github_link
     set run_started_at = now(), last_event_at = now()
   where id = l.id;
  insert into public.ai_developer_message (thread_id, author_kind, kind, body)
  values (l.thread_id, 'system', 'status',
          'GitHub: a Claude Code run started on issue #' || l.issue_number ||
          '. This is not an acceptance yet.');
  return jsonb_build_object('applied', true, 'link_id', l.id);
end $$;

revoke all on function public.ai_dev_gh_mark_run_started(integer, text) from public, anon;
grant execute on function public.ai_dev_gh_mark_run_started(integer, text) to service_role;

-- ------------------------------------------------------- recovery candidates
-- One row per assignment that should be recovered, carrying the reason it
-- qualifies so the caller never re-derives it. Two distinct failure modes:
--   missed_pickup : the grace passed and NO run ever started -> re-dispatch.
--   stalled_run   : a run started but never accepted -> re-dispatch once, then
--                   stop, because repeating it just restarts a run that dies.
-- Every guard lives here rather than in the caller:
--   * the link is the NEWEST for its ticket, so a retry can never run beside a
--     live assignment for the same ticket;
--   * no pull request is attached;
--   * recovery has not already been exhausted;
--   * attempts for the TICKET are under the configured maximum.
create or replace function public.ai_dev_pickup_recovery_candidates(p_limit integer default 5)
returns jsonb
language plpgsql
stable
security definer
set search_path = public, pg_temp
as $$
declare c public.ai_developer_github_config%rowtype;
begin
  select * into c from public.ai_developer_github_config where id;
  if not c.enabled then return jsonb_build_object('candidates', '[]'::jsonb, 'reason', 'the GitHub handoff is switched off'); end if;
  if not c.pickup_recovery_enabled then return jsonb_build_object('candidates', '[]'::jsonb, 'reason', 'automatic pickup recovery is switched off'); end if;
  return jsonb_build_object('candidates', coalesce((
    select jsonb_agg(to_jsonb(s) order by s.sent_at)
      from (
        select l.id as link_id, l.thread_id, l.issue_number, l.kind, l.seq, l.ref,
               l.sent_at, l.run_started_at, l.pickup_attempts,
               case when l.run_started_at is null then 'missed_pickup' else 'stalled_run' end as failure_mode,
               round(extract(epoch from (now() - l.sent_at)) / 60.0)::integer as waiting_minutes
          from public.ai_developer_github_link l
         where l.status = 'sent'
           and l.issue_number is not null
           and l.pr_number is null
           and l.pickup_exhausted_reason is null
           and l.pickup_attempts < c.pickup_max_attempts
           and not exists (select 1 from public.ai_developer_github_link x
                            where x.thread_id = l.thread_id and x.seq > l.seq)
           and case
                 when l.run_started_at is null
                   then now() - l.sent_at >= make_interval(mins => c.pickup_grace_minutes)
                 else now() - l.run_started_at >= make_interval(mins => c.pickup_stall_minutes)
                      and l.pickup_attempts = 0
               end
         order by l.sent_at
         limit least(10, greatest(0, coalesce(p_limit, 5)))
      ) s), '[]'::jsonb));
end $$;

revoke all on function public.ai_dev_pickup_recovery_candidates(integer) from public, anon;
grant execute on function public.ai_dev_pickup_recovery_candidates(integer) to service_role;

-- --------------------------------------------------------- recovery bookkeeping
-- The caller re-checks GitHub first and then reports what it did.
--   'claimed'   GitHub showed real activity after all: nothing done, nothing
--               counted, and the row is left exactly as it was.
--   'retried'   the unclaimed issue was closed; retire the link so the
--               dispatcher offers the ticket again, and count the attempt.
--   'exhausted' write the reason and the recovery action, and take the row out
--               of the candidate list for good.
-- Retiring sets status 'failed', not 'closed', deliberately: both dispatchers
-- skip a ticket whose newest link is in a live status, and
-- ai_dev_implement_candidates specifically excludes a thread while any
-- implement link is NOT 'failed'. A 'closed' link would therefore block the
-- very re-dispatch this function exists to cause.
--
-- Retiring the link is NOT enough on its own, which a live attempt on issue
-- #1283 proved on 2026-12-01: dispatching an implementation moves the thread's
-- engineering_status to 'in_progress', nothing moves it back when the
-- assignment fails, and ai_dev_implement_candidates requires 'assessed'. The
-- link was retired and the ticket STILL was not offered again. So a failed
-- implementation stranded its ticket for good - no recovery, automatic or
-- manual, could reach it. A retry therefore also returns the thread to
-- 'assessed', and only when no live link remains for it.
create or replace function public.ai_dev_pickup_recovery_record(
  p_link_id uuid, p_outcome text, p_detail text default null)
returns jsonb
language plpgsql
security definer
set search_path = public, pg_temp
as $$
declare l public.ai_developer_github_link%rowtype; c public.ai_developer_github_config%rowtype; v_reason text; v_next smallint;
begin
  if p_outcome not in ('retried', 'exhausted', 'claimed') then
    raise exception 'unknown recovery outcome' using errcode = '22023';
  end if;
  select * into c from public.ai_developer_github_config where id;
  select * into l from public.ai_developer_github_link where id = p_link_id for update;
  if l.id is null then return jsonb_build_object('applied', false, 'reason', 'no matching assignment'); end if;
  -- Re-check eligibility here, not just in the candidate list: a pull request
  -- or a status change can land between the sweep and this call.
  if l.status <> 'sent' or l.pr_number is not null or l.pickup_exhausted_reason is not null then
    return jsonb_build_object('applied', false, 'reason', 'the assignment is no longer waiting for pickup');
  end if;

  if p_outcome = 'claimed' then
    return jsonb_build_object('applied', false, 'reason', 'GitHub shows the assignment was taken after all');
  end if;

  if p_outcome = 'retried' then
    v_next := (l.pickup_attempts + 1)::smallint;
    update public.ai_developer_github_link
       set status = 'failed', status_source = 'crm',
           pickup_attempts = v_next, last_event_at = now(),
           failure = 'Not picked up by the Claude Code scheduled task. The issue was closed and the ticket will be offered again (attempt '
                     || v_next || ' of ' || c.pickup_max_attempts || ').'
     where id = l.id;
    -- Hand the ticket back to the dispatcher. Without this the thread stays at
    -- 'in_progress' and ai_dev_implement_candidates will never offer it again.
    -- Guarded on no live link remaining, so this can never reopen a ticket that
    -- another assignment is working.
    update public.ai_developer_thread t
       set engineering_status = 'assessed', updated_at = now()
     where t.id = l.thread_id
       and t.engineering_status = 'in_progress'
       and not exists (select 1 from public.ai_developer_github_link x
                        where x.thread_id = t.id
                          and x.status in ('reserved', 'sent', 'accepted', 'investigating',
                                           'needs_info', 'in_progress', 'pr_ready'));
    insert into public.ai_developer_message (thread_id, author_kind, kind, body)
    values (l.thread_id, 'system', 'status',
            'GitHub: issue #' || l.issue_number || ' was not picked up, so it was closed and the ticket will be raised again (attempt '
            || v_next || ' of ' || c.pickup_max_attempts || ').');
    return jsonb_build_object('applied', true, 'attempts', v_next,
                              'thread_reoffered', (select engineering_status = 'assessed'
                                                     from public.ai_developer_thread where id = l.thread_id));
  end if;

  -- exhausted: say what is wrong AND what a person should do about it.
  v_reason := case
    when l.run_started_at is null then
      'No Claude Code run ever started on issue #' || l.issue_number || ' after ' || l.pickup_attempts ||
      ' attempt(s). The scheduled task either did not fire or ended before it could claim the issue. '
      'What to do: open the task at claude.ai/code/routines, read its recent runs, and confirm its prompt uses `gh api` REST - '
      'GitHub GraphQL, and therefore every `gh issue` command, is refused for Claude Code sessions. '
      'The corrected prompt is in docs/agent/SCHEDULED_TASK_PROMPT.md.'
    else
      'A Claude Code run started on issue #' || l.issue_number || ' at ' ||
      to_char(l.run_started_at at time zone 'America/Los_Angeles', 'Mon DD HH24:MI') ||
      ' PT but never accepted the assignment. Retrying would restart a run that fails the same way. '
      'What to do: open that run from claude.ai/code/routines and read where it stopped. The issue is still open and the '
      'ticket can be dispatched again by hand once the cause is fixed.'
  end;
  if p_detail is not null and length(btrim(p_detail)) > 0 then
    v_reason := v_reason || ' Last observed detail: ' || left(btrim(p_detail), 300) || '.';
  end if;
  update public.ai_developer_github_link
     set pickup_exhausted_reason = v_reason, last_event_at = now()
   where id = l.id;
  insert into public.ai_developer_message (thread_id, author_kind, kind, body)
  values (l.thread_id, 'system', 'status', 'GitHub: automatic recovery gave up. ' || v_reason);
  return jsonb_build_object('applied', true, 'exhausted', true, 'reason', v_reason);
end $$;

revoke all on function public.ai_dev_pickup_recovery_record(uuid, text, text) from public, anon;
grant execute on function public.ai_dev_pickup_recovery_record(uuid, text, text) to service_role;
