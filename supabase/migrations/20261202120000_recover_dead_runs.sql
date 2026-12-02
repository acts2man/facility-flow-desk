-- A run that died mid-flight is recovered too.
--
-- 20261202080000 recovered a run parked at `plan_proposed` and DELIBERATELY left
-- `accepted` / `investigating` / `in_progress` alone, on the reasoning that such
-- a run "may still be alive". That reasoning was right for ten minutes and wrong
-- for ten hours.
--
-- Measured 2026-12-02: TKT-01060's implementation (issue #1353) sat at
-- `in_progress` for ELEVEN HOURS. The supervisor had already detected it and
-- said so on the ticket -- "Supervisor checked GitHub; no new agent activity was
-- found (possible stalled run)" -- and nothing acted on that, because no code
-- path recovers an in-flight status. The owner watched a progress bar read 64%
-- overnight.
--
-- A Claude Code run takes minutes. Two hours of silence is a dead run, not a
-- slow one, so `p_dead_run_minutes` (default 120) is a different and much longer
-- window than the 30 minutes used for a proposed plan: the cost of being wrong
-- is a duplicate dispatch, and the cost of being right is the board unfreezing.
--
-- Everything else is unchanged and still applies to BOTH branches: protection in
-- every form still stops recovery, a link with a pull request is never touched
-- (the work landed), `needs_info` is never touched (it is waiting for a person),
-- recovery is bounded per thread by the same counter, and the thread is returned
-- to `assessed` so `ai_dev_implement_candidates` can see it.

create or replace function public.ai_dev_recover_stalled_runs(
  p_dry_run boolean default true,
  p_idle_minutes integer default 30,
  p_max_recoveries integer default 2,
  p_dead_run_minutes integer default 120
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
  -- A live run must never be cut off: an hour is the floor for calling one dead.
  if coalesce(p_dead_run_minutes, 0) < 60 then
    raise exception 'a run is not dead until it has been silent for at least 60 minutes' using errcode = '22023';
  end if;

  for rec in
    select l.id as link_id, l.thread_id, l.issue_number, l.status,
           coalesce(tk.ticket_number, '(direct assignment)') as ticket_number,
           round(extract(epoch from (now() - coalesce(l.last_event_at, l.created_at))) / 60)::int as silent_minutes
      from public.ai_developer_github_link l
      join public.ai_developer_thread t on t.id = l.thread_id
      left join public.support_ticket tk on tk.id = t.ticket_id
      join public.ai_developer_assessment a on a.thread_id = t.id
       and a.revision = (select max(x.revision) from public.ai_developer_assessment x where x.thread_id = t.id)
     where l.kind = 'implement'
       and l.pr_number is null
       -- `needs_info` is deliberately absent: that one IS waiting for a person.
       and (
         (l.status = 'plan_proposed'
            and coalesce(l.last_event_at, l.created_at) < now() - make_interval(mins => p_idle_minutes))
         or
         (l.status in ('reserved', 'sent', 'accepted', 'investigating', 'in_progress')
            and coalesce(l.last_event_at, l.created_at) < now() - make_interval(mins => p_dead_run_minutes))
       )
       -- A COMPUTED finding still stops recovery. An UNVERIFIED plan-time claim
       -- does not: it is the run's own prediction (20261202060000), it is what
       -- stopped all three of these threads, and leaving it to a person meant
       -- one sat for 6.5 days. The claim is cleared below, as part of the
       -- recovery, so the sweep heals it instead of waiting to be asked.
       and coalesce(l.policy_state, 'none') <> 'protected'
       and not a.protected_area
       and a.recommendation = 'code_change'
       and cardinality(coalesce(a.questions, array[]::text[])) = 0
       and cardinality(coalesce(a.acceptance_criteria, array[]::text[])) > 0
       -- nothing NEWER in flight on this thread, and no pull request anywhere
       and not exists (
         select 1 from public.ai_developer_github_link o
          where o.thread_id = t.id and o.id <> l.id
            and (o.pr_number is not null
                 or (o.status in ('reserved','sent','accepted','investigating','in_progress','pr_ready')
                     and coalesce(o.last_event_at, o.created_at) > coalesce(l.last_event_at, l.created_at))))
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
        'ticket', rec.ticket_number, 'issue', rec.issue_number,
        'was', rec.status, 'silent_minutes', rec.silent_minutes, 'prior_recoveries', v_prior);
      if not p_dry_run and not exists (
        select 1 from public.ai_developer_message m
         where m.thread_id = rec.thread_id and m.kind = 'status'
           and m.body like 'Automatic recovery is exhausted%'
      ) then
        insert into public.ai_developer_message (thread_id, author_kind, kind, body)
        values (rec.thread_id, 'system', 'status',
          'Automatic recovery is exhausted for this work: it has stopped ' || v_prior
          || ' time(s) already and the reason is not a protected path. Someone needs to read the plan on the assignment issue.');
      end if;
      continue;
    end if;

    v_recovered := v_recovered || jsonb_build_object(
      'ticket', rec.ticket_number, 'issue', rec.issue_number, 'link_id', rec.link_id,
      'was', rec.status, 'silent_minutes', rec.silent_minutes, 'prior_recoveries', v_prior);

    if not p_dry_run then
      -- Clear the unverified claim on every link of this thread, and the thread
      -- flag, exactly as ai_dev_clear_stale_protection does. A computed finding
      -- was already excluded above, so nothing verified is cleared here.
      update public.ai_developer_github_link
         set protected_review_required = false, last_event_at = now()
       where thread_id = rec.thread_id
         and protected_review_required
         and coalesce(policy_state, 'none') = 'none'
         and pr_number is null;

      if (select protected_review from public.ai_developer_thread where id = rec.thread_id) then
        perform set_config('app.ai_dev_protection_recheck', 'on', true);
        update public.ai_developer_thread set protected_review = false, updated_at = now()
         where id = rec.thread_id;
        perform set_config('app.ai_dev_protection_recheck', '', true);
        insert into public.ai_developer_message (thread_id, author_kind, kind, body)
        values (rec.thread_id, 'system', 'status',
          'Protected-code review cleared automatically: the only protection on this work was the run''s own plan-time claim, not the computed policy check. A migration that really touches resident billing is still held by the release gate, from the file''s own text.');
      end if;

      update public.ai_developer_github_link
         set status = 'superseded',
             release_auto = false,
             failure = c_marker
               || case when rec.status = 'plan_proposed'
                       then 'this implementation stopped at a proposed plan and nothing was waiting on it, so it was returned to the queue to be dispatched again.'
                       else 'this run went silent at "' || rec.status || '" for ' || rec.silent_minutes
                            || ' minutes with no pull request, so it was treated as dead and returned to the queue.' end,
             last_event_at = now()
       where id = rec.link_id;

      update public.ai_developer_thread
         set engineering_status = 'assessed', updated_at = now()
       where id = rec.thread_id and engineering_status <> 'assessed';

      insert into public.ai_developer_message (thread_id, author_kind, kind, body)
      values (rec.thread_id, 'system', 'status',
        case when rec.status = 'plan_proposed'
             then 'Returned to the queue automatically. The previous run stopped at a proposed plan with nothing waiting on it (no protected path, no open questions), so it will be dispatched again.'
             else 'Returned to the queue automatically. The previous run went silent at "' || rec.status || '" for '
                  || rec.silent_minutes || ' minutes and produced no pull request, so it was treated as a dead run.' end);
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

revoke all on function public.ai_dev_recover_stalled_runs(boolean, integer, integer, integer) from public, anon;
grant execute on function public.ai_dev_recover_stalled_runs(boolean, integer, integer, integer) to authenticated, service_role;

-- The 3-argument signature the cron job was scheduled with still exists after a
-- `create or replace` that ADDS a defaulted argument, so the job would become
-- ambiguous. Drop the old one and re-point the job at the new signature.
drop function if exists public.ai_dev_recover_stalled_runs(boolean, integer, integer);

do $$
begin
  if exists (select 1 from cron.job where jobname = 'ai-dev-recover-stalled') then
    perform cron.unschedule('ai-dev-recover-stalled');
  end if;
  perform cron.schedule('ai-dev-recover-stalled', '*/15 * * * *',
    $job$select public.ai_dev_recover_stalled_runs(false);$job$);
end $$;
