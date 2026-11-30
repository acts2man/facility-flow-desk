-- Count only first assessments against the daily new-ticket quota.
-- Keep retry dispatch deduplication, eligibility, and per-pass pacing.

CREATE OR REPLACE FUNCTION public.ai_dev_assess_candidates(p_limit integer DEFAULT 3)
 RETURNS jsonb
 LANGUAGE plpgsql
 STABLE SECURITY DEFINER
 SET search_path TO 'public', 'pg_temp'
AS $function$
declare c public.ai_developer_github_config%rowtype; v_today_start timestamptz; v_left integer; v_candidates jsonb;
begin
  select * into c from public.ai_developer_github_config where id;
  if not c.enabled then return jsonb_build_object('candidates', '[]'::jsonb, 'reason', 'the GitHub handoff is switched off'); end if;
  if not c.assess_enabled then return jsonb_build_object('candidates', '[]'::jsonb, 'reason', 'automatic ticket assessment is switched off'); end if;
  v_today_start := ((now() at time zone 'America/Los_Angeles')::date)::timestamp at time zone 'America/Los_Angeles';
  select greatest(0, c.assess_max_per_day - count(*)) into v_left
    from public.ai_developer_github_link counted
    where counted.kind = 'assess' and counted.created_at >= v_today_start
      and not exists (select 1 from public.ai_developer_github_link earlier
        where earlier.thread_id = counted.thread_id and earlier.kind = 'assess' and earlier.seq < counted.seq);
  with eligible as (
    select jsonb_build_object(
      'ticket_id', tk.id, 'ticket_number', tk.ticket_number, 'subject', public.ai_developer_redact(tk.subject),
      'category', tk.category, 'status', tk.status, 'created_at', tk.created_at, 'thread_id', th.id
    ) as item, previous.has_assessment as retry, rr.requested_at as priority, tk.created_at, tk.id
    from public.support_ticket tk
    left join public.ai_developer_thread th on th.ticket_id = tk.id
    left join public.ai_developer_reassessment rr on rr.thread_id = th.id and rr.completed_at is null
    cross join lateral (
      select exists (select 1 from public.ai_developer_github_link l
        where l.thread_id = th.id and l.kind = 'assess') as has_assessment
    ) previous
     where tk.archived_at is null and coalesce(tk.status, 'open') in ('open', 'in_progress')
       and (previous.has_assessment or rr.id is not null or tk.created_at > now() - make_interval(days => c.assess_lookback_days))
       and tk.created_at < now() - make_interval(mins => c.assess_min_age_minutes)
       and (rr.id is not null or not exists (select 1 from public.ai_developer_assessment a where a.ticket_id = tk.id))
       -- A thread that already has a plan, an implementation or a pull request has engineering evidence: assessing it again
       -- would duplicate work a person is already acting on. Only an untouched thread (or none at all) is a candidate.
       and (th.id is null or ((th.engineering_status in ('discussing', 'needs_clarification') or (rr.id is not null and th.engineering_status = 'assessed'))
             and th.assess_blocked_at is null
             and (rr.id is not null or not exists (select 1 from public.ai_developer_assessment a where a.thread_id = th.id))
             and not exists (select 1 from public.ai_developer_github_link l where l.thread_id = th.id
                               and l.status in ('reserved', 'sent', 'accepted', 'investigating', 'needs_info', 'assessed', 'plan_proposed', 'in_progress', 'pr_ready'))))

  ), ranked as (
    select *, row_number() over (partition by retry order by priority nulls last, created_at, id) as position
    from eligible
  ), selected as (
    select * from ranked where retry or position <= v_left
    order by retry desc, position
    limit greatest(0, coalesce(p_limit, 3))
  )
  select coalesce(jsonb_agg(item order by retry desc, position), '[]'::jsonb)
    into v_candidates from selected;
  if v_left = 0 and jsonb_array_length(v_candidates) = 0 then
    return jsonb_build_object('candidates', v_candidates, 'reason',
      format('the daily new-ticket assessment limit (%s) is already used', c.assess_max_per_day));
  end if;
  return jsonb_build_object('limit_left', v_left, 'candidates', v_candidates);
end $function$;

CREATE OR REPLACE FUNCTION public.ai_dev_assess_reserve(p_thread_id uuid, p_body_sha256 text)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public', 'pg_temp'
AS $function$
declare c public.ai_developer_github_config%rowtype; t public.ai_developer_thread%rowtype; l public.ai_developer_github_link%rowtype; v_seq integer; v_today_start timestamptz; v_left integer; r public.ai_developer_reassessment%rowtype;
begin
  if p_body_sha256 !~ '^[0-9a-f]{64}$' then raise exception 'bad body hash' using errcode = '22023'; end if;
  select * into c from public.ai_developer_github_config where id;
  if not c.enabled or not c.assess_enabled then raise exception 'automatic ticket assessment is switched off' using errcode = 'P0001'; end if;
  select * into t from public.ai_developer_thread where id = p_thread_id for update;
  if not found then raise exception 'unknown thread' using errcode = 'P0002'; end if;
  if t.ticket_id is null then raise exception 'only a ticket thread is assessed automatically' using errcode = 'P0001'; end if;
  select * into r from public.ai_developer_reassessment where thread_id = t.id and completed_at is null;
  if not exists (select 1 from public.support_ticket where id = t.ticket_id and archived_at is null and status in ('open','in_progress')) then
    raise exception 'only active support tickets can be assessed' using errcode = 'P0001'; end if;
  if t.engineering_status not in ('discussing', 'needs_clarification')
     and not (r.id is not null and t.engineering_status = 'assessed') then
    raise exception 'thread % is %, so a person is already acting on it', t.id, t.engineering_status using errcode = 'P0001'; end if;
  if r.id is null and exists (select 1 from public.ai_developer_assessment a where a.thread_id = t.id) then raise exception 'this thread already has an assessment' using errcode = 'P0001'; end if;
  select * into l from public.ai_developer_github_link where thread_id = p_thread_id
     and status in ('reserved', 'sent', 'accepted', 'investigating', 'needs_info', 'assessed', 'plan_proposed', 'in_progress', 'pr_ready') order by seq desc limit 1;
  if found then return jsonb_build_object('reused', true, 'link_id', l.id, 'ref', l.ref, 'seq', l.seq, 'status', l.status, 'issue_number', l.issue_number); end if;
  -- Only the first assessment on a ticket uses the daily new-ticket quota.
  if not exists (select 1 from public.ai_developer_github_link
    where thread_id = p_thread_id and kind = 'assess') then
    perform pg_advisory_xact_lock(hashtextextended('ai_dev_first_assessment_quota', 0));
    v_today_start := ((now() at time zone 'America/Los_Angeles')::date)::timestamp at time zone 'America/Los_Angeles';
    select greatest(0, c.assess_max_per_day - count(*)) into v_left
      from public.ai_developer_github_link counted
      where counted.kind = 'assess' and counted.created_at >= v_today_start
        and not exists (select 1 from public.ai_developer_github_link earlier
          where earlier.thread_id = counted.thread_id and earlier.kind = 'assess' and earlier.seq < counted.seq);
    if v_left = 0 then
      raise exception 'the daily new-ticket assessment limit (%) is already used', c.assess_max_per_day using errcode = 'P0001';
    end if;
  end if;
  select coalesce(max(seq), 0) + 1 into v_seq from public.ai_developer_github_link where thread_id = p_thread_id;
  if v_seq > 50 then raise exception 'this thread has too many assignments' using errcode = 'P0001'; end if;
  insert into public.ai_developer_github_link (thread_id, seq, kind, body_sha256, created_by, protected_review_required)
  values (p_thread_id, v_seq, 'assess', p_body_sha256, t.created_by, t.protected_review and not coalesce(r.reconsider_assessment_protection, false))
  returning * into l;
  if r.id is not null then
    update public.ai_developer_reassessment set assessment_link_id = l.id where id = r.id;
  end if;
  return jsonb_build_object('reused', false, 'link_id', l.id, 'ref', l.ref, 'seq', l.seq, 'status', l.status);
end $function$;

revoke all on function public.ai_dev_assess_candidates(integer), public.ai_dev_assess_reserve(uuid, text) from public, anon, authenticated;
grant execute on function public.ai_dev_assess_candidates(integer), public.ai_dev_assess_reserve(uuid, text) to service_role;

CREATE OR REPLACE FUNCTION public.ai_developer_assess_get_config()
 RETURNS jsonb
 LANGUAGE plpgsql
 STABLE SECURITY DEFINER
 SET search_path TO 'public', 'pg_temp'
AS $function$
declare c public.ai_developer_github_config%rowtype; v_today_start timestamptz;
begin
  if not public.ai_developer_is_admin() then raise exception 'only an active platform administrator' using errcode = '42501'; end if;
  select * into c from public.ai_developer_github_config where id;
  v_today_start := ((now() at time zone 'America/Los_Angeles')::date)::timestamp at time zone 'America/Los_Angeles';
  return jsonb_build_object('handoff_enabled', c.enabled, 'assess_enabled', c.assess_enabled, 'assess_max_per_day', c.assess_max_per_day,
    'assess_min_age_minutes', c.assess_min_age_minutes, 'assess_lookback_days', c.assess_lookback_days,
    'used_today', (select count(*) from public.ai_developer_github_link counted where counted.kind = 'assess' and counted.created_at >= v_today_start
      and not exists (select 1 from public.ai_developer_github_link earlier where earlier.thread_id = counted.thread_id
        and earlier.kind = 'assess' and earlier.seq < counted.seq)),
    'waiting', (select count(*) from public.support_ticket tk left join public.ai_developer_thread th on th.ticket_id = tk.id
                 where coalesce(tk.status, 'open') in ('open', 'in_progress')
                   and not exists (select 1 from public.ai_developer_assessment a where a.ticket_id = tk.id)
                   and (th.id is null or th.engineering_status <> 'closed')));
end $function$;
revoke all on function public.ai_developer_assess_get_config() from public, anon, authenticated;
grant execute on function public.ai_developer_assess_get_config() to authenticated;
