-- Route Help & Support through the engineering dispatcher and close verified releases.

CREATE OR REPLACE FUNCTION public.ai_dev_assess_candidates(p_limit integer DEFAULT 3)
 RETURNS jsonb
 LANGUAGE plpgsql
 STABLE SECURITY DEFINER
 SET search_path TO 'public', 'pg_temp'
AS $function$
declare c public.ai_developer_github_config%rowtype; v_today_start timestamptz; v_used integer;
begin
  select * into c from public.ai_developer_github_config where id;
  if not c.enabled then return jsonb_build_object('candidates', '[]'::jsonb, 'reason', 'the GitHub handoff is switched off'); end if;
  if not c.assess_enabled then return jsonb_build_object('candidates', '[]'::jsonb, 'reason', 'automatic ticket assessment is switched off'); end if;
  v_today_start := ((now() at time zone 'America/Los_Angeles')::date)::timestamp at time zone 'America/Los_Angeles';
  select count(*) into v_used from public.ai_developer_github_link where kind = 'assess' and created_at >= v_today_start;
  if v_used >= c.assess_max_per_day then return jsonb_build_object('candidates', '[]'::jsonb, 'reason', format('the daily assessment limit (%s) is already used', c.assess_max_per_day)); end if;
  return jsonb_build_object('limit_left', c.assess_max_per_day - v_used, 'candidates', coalesce((
    select jsonb_agg(candidate.item order by candidate.priority nulls last, candidate.ticket_created, candidate.ticket_id)
      from (select jsonb_build_object(
             'ticket_id', tk.id, 'ticket_number', tk.ticket_number, 'subject', public.ai_developer_redact(tk.subject),
             'category', tk.category, 'status', tk.status, 'created_at', tk.created_at,
             'thread_id', th.id) as item, rr.requested_at as priority, tk.created_at as ticket_created, tk.id as ticket_id
      from public.support_ticket tk
      left join public.ai_developer_thread th on th.ticket_id = tk.id
      left join public.ai_developer_reassessment rr on rr.thread_id = th.id and rr.completed_at is null
     where tk.archived_at is null and coalesce(tk.status, 'open') in ('open', 'in_progress')
       and (rr.id is not null or tk.created_at > now() - make_interval(days => c.assess_lookback_days))
       and tk.created_at < now() - make_interval(mins => c.assess_min_age_minutes)
       and (rr.id is not null or not exists (select 1 from public.ai_developer_assessment a where a.ticket_id = tk.id))
       -- A thread that already has a plan, an implementation or a pull request has engineering evidence: assessing it again
       -- would duplicate work a person is already acting on. Only an untouched thread (or none at all) is a candidate.
       and (th.id is null or ((th.engineering_status in ('discussing', 'needs_clarification') or (rr.id is not null and th.engineering_status = 'assessed'))
             and th.assess_blocked_at is null
             and (rr.id is not null or not exists (select 1 from public.ai_developer_assessment a where a.thread_id = th.id))
             and not exists (select 1 from public.ai_developer_github_link l where l.thread_id = th.id
                               and l.status in ('reserved', 'sent', 'accepted', 'investigating', 'needs_info', 'assessed', 'plan_proposed', 'in_progress', 'pr_ready'))))
     order by rr.requested_at nulls last, tk.created_at, tk.id
     limit greatest(0, least(coalesce(p_limit, 3), c.assess_max_per_day - v_used))) candidate), '[]'::jsonb));
end $function$;

revoke all on function public.ai_dev_assess_candidates(integer) from public, anon, authenticated;
grant execute on function public.ai_dev_assess_candidates(integer) to service_role;

CREATE OR REPLACE FUNCTION public.ai_dev_assess_prepare(p_ticket_id uuid)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public', 'pg_temp'
AS $function$
declare c public.ai_developer_github_config%rowtype; tk public.support_ticket%rowtype; t public.ai_developer_thread%rowtype; v_owner uuid; v_seq integer; r public.ai_developer_reassessment%rowtype;
begin
  select * into c from public.ai_developer_github_config where id;
  if not c.enabled or not c.assess_enabled then raise exception 'automatic ticket assessment is switched off' using errcode = 'P0001'; end if;
  select * into tk from public.support_ticket where id = p_ticket_id;
  if not found then raise exception 'unknown ticket' using errcode = 'P0002'; end if;
  if tk.archived_at is not null or coalesce(tk.status, 'open') not in ('open', 'in_progress') then raise exception 'ticket % is %, so it is not assessed', tk.ticket_number, tk.status using errcode = 'P0001'; end if;
  if not pg_try_advisory_xact_lock(hashtextextended(p_ticket_id::text, 20261118)) then raise exception 'another assessment of this ticket is being prepared' using errcode = 'P0001'; end if;

  select * into t from public.ai_developer_thread where ticket_id = p_ticket_id;
  if not found then
    -- An autonomous thread belongs to the platform owner: they are the one person who must see it in /ai-developer, and the
    -- overview is scoped by created_by. The dispatcher has no session of its own.
    v_owner := public.ai_dev_assess_owner();
    if v_owner is null then raise exception 'no active platform administrator to own the assessment' using errcode = 'P0001'; end if;
    insert into public.ai_developer_thread (ticket_id, title, module_id, source, engineering_status, created_by)
    values (p_ticket_id, left(coalesce(tk.ticket_number, 'Ticket') || ': ' || coalesce(nullif(btrim(tk.subject), ''), 'support ticket'), 200),
            null,
            'ticket_auto', 'discussing', v_owner)
    returning * into t;
    insert into public.ai_developer_message (thread_id, author_kind, kind, body) values (t.id, 'system', 'status',
      'Opened automatically for ' || coalesce(tk.ticket_number, 'a support ticket') || '. The AI Developer will read the ticket, investigate the code behind it and post an assessment: what the reporter is trying to achieve, what kind of request it is, which modules and tables are involved, the regression risks, and the requirements with acceptance criteria.');
  end if;
  select * into r from public.ai_developer_reassessment where thread_id = t.id and completed_at is null;
  if r.id is null and exists (select 1 from public.ai_developer_assessment a where a.thread_id = t.id) then raise exception 'this ticket already has an assessment' using errcode = 'P0001'; end if;
  if t.engineering_status not in ('discussing', 'needs_clarification')
     and not (r.id is not null and t.engineering_status = 'assessed') then
    raise exception 'thread % is %, so a person is already acting on it', t.id, t.engineering_status using errcode = 'P0001'; end if;
  select coalesce(max(seq), 0) + 1 into v_seq from public.ai_developer_github_link where thread_id = t.id;
  if v_seq > 50 then raise exception 'this thread has too many assignments' using errcode = 'P0001'; end if;
  return jsonb_build_object(
    'seq', v_seq, 'kind', 'assess', 'thread_id', t.id,
    'thread', jsonb_build_object('id', t.id, 'title', public.ai_developer_redact(t.title), 'classification', t.classification,
                                 'module_id', t.module_id, 'protected_review', t.protected_review),
    'prior_issue', (select issue_number from public.ai_developer_github_link where id = r.previous_link_id),
    'context', public.ai_developer_thread_context_raw(t.id, true),
    'answers', '');
end $function$;

revoke all on function public.ai_dev_assess_prepare(uuid) from public, anon, authenticated;
grant execute on function public.ai_dev_assess_prepare(uuid) to service_role;

CREATE OR REPLACE FUNCTION public.ai_dev_assess_reserve(p_thread_id uuid, p_body_sha256 text)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public', 'pg_temp'
AS $function$
declare c public.ai_developer_github_config%rowtype; t public.ai_developer_thread%rowtype; l public.ai_developer_github_link%rowtype; v_seq integer; v_today_start timestamptz; v_used integer; r public.ai_developer_reassessment%rowtype;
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
  v_today_start := ((now() at time zone 'America/Los_Angeles')::date)::timestamp at time zone 'America/Los_Angeles';
  select count(*) into v_used from public.ai_developer_github_link where kind = 'assess' and created_at >= v_today_start;
  if v_used >= c.assess_max_per_day then raise exception 'the daily assessment limit (%) is already used', c.assess_max_per_day using errcode = 'P0001'; end if;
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

revoke all on function public.ai_dev_assess_reserve(uuid, text) from public, anon, authenticated;
grant execute on function public.ai_dev_assess_reserve(uuid, text) to service_role;

CREATE OR REPLACE FUNCTION public.ai_developer_thread_context_raw(p_thread_id uuid, p_redact boolean)
 RETURNS jsonb
 LANGUAGE plpgsql
 STABLE SECURITY DEFINER
 SET search_path TO 'public', 'pg_temp'
AS $function$
declare
  t public.ai_developer_thread%rowtype;
  tk public.support_ticket%rowtype;
  r boolean := p_redact;
begin
  select * into t from public.ai_developer_thread where id = p_thread_id;
  if not found then raise exception 'unknown thread' using errcode = 'P0002'; end if;
  if t.ticket_id is null then
    -- a direct assignment from the administrator: the request text stands in for the ticket (same shape, so one bridge serves both sources)
    return jsonb_build_object('thread_id', t.id, 'redacted', r, 'ticket', jsonb_build_object(
      'ticket_number', null, 'category', t.module_id, 'status', t.engineering_status, 'priority', null, 'created_at', t.created_at,
      'subject', case when r then public.ai_developer_redact(t.title) else t.title end,
      'description', case when r then public.ai_developer_redact(coalesce(t.request_text, '')) else coalesce(t.request_text, '') end,
      'reporter_role', 'administrator', 'referrer_path', null), 'prior_triage', null, 'messages', '[]'::jsonb);
  end if;
  select * into tk from public.support_ticket where id = t.ticket_id;
  if not found then return jsonb_build_object('thread_id', t.id, 'ticket', null); end if;
  return jsonb_build_object(
    'thread_id', t.id,
    'redacted', r,
    'ticket', jsonb_build_object(
      'ticket_number', tk.ticket_number, 'category', tk.category, 'status', tk.status, 'priority', tk.priority, 'created_at', tk.created_at,
      'subject', case when r then public.ai_developer_redact(tk.subject) else tk.subject end,
      'description', case when r then public.ai_developer_redact(tk.description) else tk.description end,
      'reporter_role', tk.page_context->>'role', 'referrer_path', tk.page_context->>'referrerPath'),
    'prior_triage', null,
    'messages', coalesce((select jsonb_agg(m order by m.created_at) from (
        select tm.created_at, tm.author_kind, tm.kind, tm.is_internal,
               left(case when r then public.ai_developer_redact(tm.body) else tm.body end, 2000) as body
          from public.ticket_message tm where tm.ticket_id = tk.id and tm.kind in ('message', 'internal_note')
            and not (tm.author_kind = 'ai' and tm.kind = 'internal_note')
         order by tm.created_at desc limit 40) m), '[]'::jsonb));
end $function$;

revoke all on function public.ai_developer_thread_context_raw(uuid, boolean) from public, anon, authenticated;

CREATE OR REPLACE FUNCTION public.ai_dev_mirror_to_ticket()
 RETURNS trigger
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public', 'pg_temp'
AS $function$
declare t public.ai_developer_thread%rowtype;
begin
  if NEW.kind not in ('status', 'assessment', 'result') then return NEW; end if;
  select * into t from public.ai_developer_thread where id = NEW.thread_id;
  if not found or t.ticket_id is null then return NEW; end if;

  insert into public.ticket_message (ticket_id, author_kind, author_name, kind, body, is_internal, metadata)
  values (t.ticket_id, 'ai', 'AI Developer', 'internal_note',
          'AI Developer: ' || left(coalesce(NEW.body, ''), 2000), true,
          jsonb_build_object('thread_id', t.id, 'thread_message_id', NEW.id, 'thread_message_kind', NEW.kind));

  return NEW;
end $function$;

revoke all on function public.ai_dev_mirror_to_ticket() from public, anon, authenticated;

CREATE OR REPLACE FUNCTION public.ai_developer_ticket_progress_overview()
 RETURNS jsonb
 LANGUAGE plpgsql
 STABLE SECURITY DEFINER
 SET search_path TO 'public', 'pg_temp'
AS $function$
begin
  if not public.ai_developer_is_admin() then
    raise exception 'only an active platform administrator' using errcode = '42501';
  end if;

  return coalesce((
    select jsonb_agg(row_json order by (row_json->>'last_sort') desc)
    from (
      select jsonb_build_object(
        'id', t.id,
        'title', t.title,
        'source', t.source,
        'ticket_id', t.ticket_id,
        'ticket_number', tk.ticket_number,
        'ticket_status', tk.status,
        'engineering_status', t.engineering_status,
        'protected_review', t.protected_review,
        'draft_pr_url', t.draft_pr_url,
        'created_at', t.created_at,
        'updated_at', t.updated_at,
        'last_sort', coalesce(l.last_event_at, t.updated_at),
        'assessment', (
          select jsonb_build_object('classification', a.classification,
             'recommendation', a.recommendation, 'questions', a.questions,
             'protected_area', a.protected_area)
          from public.ai_developer_assessment a
          where a.thread_id = t.id order by a.updated_at desc limit 1
        ),
        'link', jsonb_build_object(
          'id', l.id, 'seq', l.seq, 'kind', l.kind, 'status', l.status,
          'issue_number', l.issue_number, 'issue_url', l.issue_url,
          'tests_state', l.tests_state, 'policy_state', l.policy_state,
          'pr_number', l.pr_number, 'pr_url', l.pr_url, 'pr_draft', l.pr_draft,
          'pr_merged', l.pr_merged, 'release_state', l.release_state,
          'last_event_at', l.last_event_at
        ),
        'open_question', (
          select left(m.body, 600)
          from public.ai_developer_message m
          where m.thread_id = t.id and m.author_kind = 'claude_code'
            and m.kind = 'question'
            and not exists (
              select 1 from public.ai_developer_message reply
              where reply.thread_id = t.id and reply.author_kind = 'owner' and reply.id > m.id
            )
          order by m.id desc limit 1
        ),
        'plan_awaiting_approval', (t.engineering_status = 'plan_proposed')
      ) as row_json
      from public.ai_developer_thread t
      join public.support_ticket tk on tk.id = t.ticket_id
      join lateral (
        select link.*
        from public.ai_developer_github_link link
        where link.thread_id = t.id
        order by link.seq desc limit 1
      ) l on true
      where t.ticket_id is not null and tk.archived_at is null
        and tk.status in ('open', 'in_progress')
        and t.engineering_status <> 'closed'
        and (t.source = 'ticket_auto' or t.created_by = auth.uid())
      order by coalesce(l.last_event_at, t.updated_at) desc
      limit 100
    ) s
  ), '[]'::jsonb);
end;
$function$;

revoke all on function public.ai_developer_ticket_progress_overview() from public, anon, authenticated;
grant execute on function public.ai_developer_ticket_progress_overview() to authenticated;

CREATE OR REPLACE FUNCTION public.ai_developer_engineering_overview()
 RETURNS jsonb
 LANGUAGE plpgsql
 STABLE SECURITY DEFINER
 SET search_path TO 'public', 'pg_temp'
AS $function$
begin
  if not public.ai_developer_is_admin() then raise exception 'only an active platform administrator' using errcode = '42501'; end if;
  return coalesce((select jsonb_agg(x order by (x->>'updated_at') desc) from (
    select jsonb_build_object(
      'id', t.id, 'title', t.title, 'source', t.source, 'ticket_id', t.ticket_id, 'ticket_number', tk.ticket_number,
      'engineering_status', t.engineering_status, 'module_id', t.module_id, 'protected_review', t.protected_review,
      'draft_pr_url', t.draft_pr_url, 'created_at', t.created_at, 'updated_at', t.updated_at,
      'link', (select jsonb_build_object('id', l.id, 'seq', l.seq, 'kind', l.kind, 'status', l.status, 'status_source', l.status_source, 'issue_number', l.issue_number,
                                          'issue_url', l.issue_url, 'tests_state', l.tests_state, 'policy_state', l.policy_state, 'pr_number', l.pr_number, 'pr_url', l.pr_url,
                                          'pr_draft', l.pr_draft, 'pr_merged', l.pr_merged, 'last_event_at', l.last_event_at)
                 from public.ai_developer_github_link l where l.thread_id = t.id and l.status <> 'failed' order by l.seq desc limit 1),
      'assessment', (select jsonb_build_object('classification', a.classification, 'recommendation', a.recommendation, 'protected_area', a.protected_area,
                                               'confidence', a.confidence, 'intent', a.intent, 'requirements', cardinality(a.requirements),
                                               'acceptance_criteria', cardinality(a.acceptance_criteria), 'questions', a.questions,
                                               'risks', cardinality(a.cross_module_risks), 'revision', a.revision, 'updated_at', a.updated_at)
                       from public.ai_developer_assessment a where a.thread_id = t.id),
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
      and (tk.id is null or (tk.archived_at is null and tk.status in ('open', 'in_progress')))
    order by t.updated_at desc limit 100) s), '[]'::jsonb);
end $function$;

revoke all on function public.ai_developer_engineering_overview() from public, anon, authenticated;
grant execute on function public.ai_developer_engineering_overview() to authenticated;

-- The release recorder is the only path that sets the verified deployed state.
create function public.ai_dev_archive_deployed_ticket()
returns trigger language plpgsql security definer set search_path = public, pg_temp as $$
declare
  ticket_uuid uuid;
  reporter_reply boolean;
begin
  if not NEW.pr_merged or NEW.pr_number is null or NEW.merge_sha is null then return NEW; end if;
  select t.ticket_id into ticket_uuid from public.ai_developer_thread t where t.id = NEW.thread_id;
  if ticket_uuid is null then return NEW; end if;

  update public.support_ticket
    set status = 'resolved', archived_at = now(),
        resolution_summary = coalesce(nullif(resolution_summary, ''), 'The AI Developer verified the production release for PR #' || NEW.pr_number || '.')
    where id = ticket_uuid and status in ('open', 'in_progress') and archived_at is null;
  if not found then return NEW; end if;

  select report_to_reporter into reporter_reply from public.ai_developer_github_config where id;
  if reporter_reply and not exists (
    select 1 from public.ticket_message m where m.ticket_id = ticket_uuid and not m.is_internal
      and m.metadata ? 'ai_developer_outcome'
  ) then
    insert into public.ticket_message (ticket_id, author_kind, author_name, kind, body, is_internal, metadata)
      values (ticket_uuid, 'ai', 'AI Developer', 'message',
        'The fix for this ticket is now live. If you still see the issue, please reply so we can look again.',
        false, jsonb_build_object('ai_developer_outcome', true, 'thread_id', NEW.thread_id, 'pr_number', NEW.pr_number));
  end if;
  return NEW;
end;
$$;
revoke all on function public.ai_dev_archive_deployed_ticket() from public, anon, authenticated;
create trigger ai_dev_archive_deployed_ticket
after update of release_state on public.ai_developer_github_link
for each row when (OLD.release_state is distinct from 'deployed' and NEW.release_state = 'deployed')
execute function public.ai_dev_archive_deployed_ticket();

-- Include the current backlog while retaining the configured daily dispatch limit.
update public.ai_developer_github_config
  set assess_lookback_days = 365,
      report_to_reporter = true
  where id;

-- Archive previously completed engineering tickets without posting a second reply.
update public.support_ticket s set archived_at = now()
  where s.archived_at is null and s.status in ('resolved', 'closed')
    and exists (select 1 from public.ai_developer_thread t where t.ticket_id = s.id);
