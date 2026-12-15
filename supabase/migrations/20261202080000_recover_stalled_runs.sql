-- A stalled run restarts itself. The board stops looking frozen.
--
-- Owner instruction 2026-12-02: "we need to make sure the board doesn't
-- continue to look stuck ... We need to make sure it doesn't get stuck."
--
-- WHAT KEPT GETTING STUCK. An implementation link parked at `plan_proposed`
-- was unreachable from every direction, measured today on TKT-01027, TKT-01039
-- and TKT-01056:
--   * `ai_dev_implement_candidates` skips a thread that already has an
--     implement link, so the dispatcher never looked at them;
--   * `ai_developer_request_reassessment` refuses a thread with no protection
--     and no open questions ("only idle assessments with protection or open
--     questions can be reassessed"), which is exactly what they were;
--   * `ai_developer_github_abandon` would have released them, but it requires
--     `t.created_by = auth.uid()`, so only a person in a browser can call it --
--     and until #1347 the button was not even rendered at that status.
-- Three tickets sat for a day because the reason they stopped had been fixed
-- and nothing noticed.
--
-- WHAT THIS DOES. Supersedes a stale `plan_proposed` implementation link whose
-- own assessment says the work is ready, which puts the thread back into
-- `ai_dev_implement_candidates` so the existing dispatcher picks it up. It adds
-- no new dispatcher, no new agent and no new permission.
--
-- WHAT IT DELIBERATELY WILL NOT TOUCH:
--   * a thread whose assessment records `protected_area`, or whose thread or
--     link carries a protection finding, or whose link has `policy_state =
--     'protected'` -- protected work still waits for a person;
--   * a link with a pull request (the work landed; it is not stalled);
--   * `needs_info` -- that one IS waiting for a person's answer, and
--     "recovering" it would ask the same question forever;
--   * `accepted` / `investigating` / `in_progress` -- a run that may still be
--     alive. Those have their own pickup timeout and are left alone.
--
-- WHY IT CANNOT LOOP. Recovery is bounded per thread (`p_max_recoveries`,
-- default 2) by counting the links this sweep has already superseded, which it
-- marks with a fixed prefix. A thread that stops three times is left stopped
-- and gets ONE message saying automatic recovery is exhausted, so a person sees
-- a real problem instead of a ticket silently cycling and burning runs. The
-- idle delay (`p_idle_minutes`, default 30) keeps it from racing a run that is
-- still writing its plan.

-- ── Why a superseded implementation stops blocking ──────────────────────────
-- `ai_dev_implement_candidates` refuses a thread that has ANY implement link
-- which is not 'failed' -- with one exemption, written as a literal string
-- comparison against the exact sentence migration 20261130162657 happened to
-- use:
--
--     not (status = 'superseded' and coalesce(failure = 'Report path review
--      cleared this stopped implementation under the automatic billing
--      policy.', false))
--
-- So a link released for ANY OTHER REASON still blocks its thread forever, and
-- the only way to be re-dispatched was to copy that sentence verbatim -- which
-- would state the wrong reason. This replaces the literal with one predicate
-- both release paths share, so a future release reason is added in one place
-- instead of being smuggled in as a false failure message.
create or replace function public.ai_dev_link_is_released(p_failure text)
returns boolean
language sql
immutable
set search_path = public
as $$
  select coalesce(p_failure, '') = 'Report path review cleared this stopped implementation under the automatic billing policy.'
      or coalesce(p_failure, '') like 'Recovered automatically: %';
$$;

revoke all on function public.ai_dev_link_is_released(text) from public, anon;
grant execute on function public.ai_dev_link_is_released(text) to authenticated, service_role;

create or replace function public.ai_dev_recover_stalled_runs(
  p_dry_run boolean default true,
  p_idle_minutes integer default 30,
  p_max_recoveries integer default 2
)
returns jsonb
language plpgsql
security definer
set search_path = public
as $$
declare
  rec record;
  v_recovered jsonb := '[]'::jsonb;
  v_exhausted jsonb := '[]'::jsonb;
  v_prior integer;
  c_marker constant text := 'Recovered automatically: ';
begin
  if public.ai_developer_is_admin() is not true
     and coalesce(auth.role(), '') <> 'service_role'
     and session_user not in ('postgres', 'supabase_admin') then
    raise exception 'only an active platform administrator or a server-side caller' using errcode = '42501';
  end if;
  if coalesce(p_idle_minutes, 0) < 5 then
    raise exception 'an idle delay under 5 minutes would race a run that is still working' using errcode = '22023';
  end if;

  for rec in
    select l.id as link_id, l.thread_id, l.issue_number, t.ticket_id,
           coalesce(tk.ticket_number, '(direct assignment)') as ticket_number
      from public.ai_developer_github_link l
      join public.ai_developer_thread t on t.id = l.thread_id
      left join public.support_ticket tk on tk.id = t.ticket_id
      join public.ai_developer_assessment a on a.thread_id = t.id
       and a.revision = (select max(x.revision) from public.ai_developer_assessment x where x.thread_id = t.id)
     where l.kind = 'implement'
       and l.status = 'plan_proposed'
       and l.pr_number is null
       -- protection, in every form, still stops here
       and not l.protected_review_required
       and coalesce(l.policy_state, 'none') <> 'protected'
       and not t.protected_review
       and not a.protected_area
       -- and the assessment itself has to say the work is ready
       and a.recommendation = 'code_change'
       and cardinality(coalesce(a.questions, array[]::text[])) = 0
       and cardinality(coalesce(a.acceptance_criteria, array[]::text[])) > 0
       -- never race a live run
       and coalesce(l.last_event_at, l.created_at) < now() - make_interval(mins => p_idle_minutes)
       -- nothing newer already in flight on this thread
       and not exists (
         select 1 from public.ai_developer_github_link o
          where o.thread_id = t.id and o.id <> l.id
            and (o.pr_number is not null
                 or o.status in ('reserved','sent','accepted','investigating','in_progress','pr_ready')))
     order by l.created_at
     for update of l
  loop
    select count(*) into v_prior
      from public.ai_developer_github_link x
     where x.thread_id = rec.thread_id
       and x.status = 'superseded'
       and coalesce(x.failure, '') like c_marker || '%';

    if v_prior >= greatest(coalesce(p_max_recoveries, 2), 0) then
      v_exhausted := v_exhausted || jsonb_build_object(
        'ticket', rec.ticket_number, 'issue', rec.issue_number, 'prior_recoveries', v_prior);
      if not p_dry_run then
        -- Say it ONCE, so a person sees a real problem instead of silence.
        if not exists (
          select 1 from public.ai_developer_message m
           where m.thread_id = rec.thread_id and m.kind = 'status'
             and m.body like 'Automatic recovery is exhausted%'
        ) then
          insert into public.ai_developer_message (thread_id, author_kind, kind, body)
          values (rec.thread_id, 'system', 'status',
            'Automatic recovery is exhausted for this work: it has stopped at a proposed plan '
            || v_prior || ' time(s) already and the reason is not a protected path. Someone needs to read the plan on the assignment issue.');
        end if;
      end if;
      continue;
    end if;

    v_recovered := v_recovered || jsonb_build_object(
      'ticket', rec.ticket_number, 'issue', rec.issue_number, 'link_id', rec.link_id,
      'prior_recoveries', v_prior);

    if not p_dry_run then
      update public.ai_developer_github_link
         set status = 'superseded',
             release_auto = false,
             failure = c_marker
               || 'this implementation stopped at a proposed plan and nothing was waiting on it, so it was returned to the queue to be dispatched again.',
             last_event_at = now()
       where id = rec.link_id;

      -- `ai_dev_implement_candidates` only considers a thread whose
      -- engineering_status is 'assessed'. A stopped implementation leaves it on
      -- 'in_progress', so superseding the link alone is NOT enough -- the
      -- dispatcher would still see nothing. Measured: the live proof found and
      -- superseded all four links and the candidate list stayed empty until
      -- this line existed.
      update public.ai_developer_thread
         set engineering_status = 'assessed', updated_at = now()
       where id = rec.thread_id and engineering_status <> 'assessed';

      insert into public.ai_developer_message (thread_id, author_kind, kind, body)
      values (rec.thread_id, 'system', 'status',
        'Returned to the queue automatically. The previous run stopped at a proposed plan with nothing waiting on it '
        || '(no protected path, no open questions), so it will be dispatched again.');
    end if;
  end loop;

  return jsonb_build_object(
    'dry_run', p_dry_run,
    'recovered', v_recovered,
    'recovered_count', jsonb_array_length(v_recovered),
    'exhausted', v_exhausted,
    'exhausted_count', jsonb_array_length(v_exhausted));
end;
$$;

revoke all on function public.ai_dev_recover_stalled_runs(boolean, integer, integer) from public, anon;
grant execute on function public.ai_dev_recover_stalled_runs(boolean, integer, integer) to authenticated, service_role;

-- Registered ACTIVE, on the owner's explicit instruction that the board must
-- not stay stuck. It calls SQL directly, so no edge function has to be
-- deployed by hand for it to work.
--
-- To stop it:
--   select cron.alter_job((select jobid from cron.job where jobname = 'ai-dev-recover-stalled'), active := false);
do $$
begin
  if exists (select 1 from cron.job where jobname = 'ai-dev-recover-stalled') then
    perform cron.unschedule('ai-dev-recover-stalled');
  end if;
  perform cron.schedule('ai-dev-recover-stalled', '*/15 * * * *',
    $job$select public.ai_dev_recover_stalled_runs(false);$job$);
end $$;

-- ── The dispatcher, with the brittle literal replaced ──────────────────────
-- Live's body (read from pg_proc on 2026-12-02) with exactly ONE change: the
-- inline string comparison that decides when a superseded implementation stops
-- blocking its thread now calls public.ai_dev_link_is_released(l.failure).
-- Every other condition -- both switches, the daily follow-up cap, the
-- confidence and evidence requirements, the protection tests, the in-flight
-- test, the ordering and the limit -- is unchanged, character for character.
-- `p_limit integer DEFAULT 2` on live. `create or replace` cannot remove a
-- parameter default ("cannot remove parameter defaults from existing
-- function"), so the default is restated exactly.
create or replace function public.ai_dev_implement_candidates(p_limit integer default 2)
returns jsonb
language plpgsql
security definer
set search_path = public
as $$
declare c public.ai_developer_github_config%rowtype; v_today_start timestamptz; v_fu_used integer; v_room integer;
begin
  select * into c from public.ai_developer_github_config where id;
  if not c.enabled then return jsonb_build_object('candidates', '[]'::jsonb, 'reason', 'the GitHub handoff is switched off'); end if;
  if not c.implement_enabled then return jsonb_build_object('candidates', '[]'::jsonb, 'reason', 'automatic implementation is switched off'); end if;
  v_today_start := ((now() at time zone 'America/Los_Angeles')::date)::timestamp at time zone 'America/Los_Angeles';
  select count(*) into v_fu_used from public.ai_developer_followup where dispatched_at >= v_today_start;
  v_room := greatest(0, coalesce(p_limit, 2));
  return jsonb_build_object('candidates', coalesce((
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
         and not exists (select 1 from public.ai_developer_github_link l where l.thread_id = t.id and l.kind = 'implement' and l.status <> 'failed' and not (l.status = 'superseded' and public.ai_dev_link_is_released(l.failure)))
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
end;
$$;

revoke all on function public.ai_dev_implement_candidates(integer) from public, anon;
grant execute on function public.ai_dev_implement_candidates(integer) to authenticated, service_role;
