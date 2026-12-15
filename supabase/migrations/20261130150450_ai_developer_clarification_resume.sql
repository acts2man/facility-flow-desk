-- Reuse revision-bound reassessment for answered questions on idle tickets.
-- Existing access, evidence and dispatch checks remain in the original functions.

CREATE OR REPLACE FUNCTION public.ai_developer_request_reassessment(p_thread_id uuid, p_expected_revision integer, p_reason text, p_reconsider_assessment_protection boolean DEFAULT false)
 RETURNS uuid
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public', 'pg_temp'
AS $function$
declare
  v_actor uuid; v_request uuid;
  a public.ai_developer_assessment%rowtype;
  l public.ai_developer_github_link%rowtype;
  t public.ai_developer_thread%rowtype;
begin
  if public.ai_developer_is_admin() is not true then
    raise exception 'only an active platform administrator' using errcode = '42501';
  end if;
  v_actor := auth.uid();
  if v_actor is null then raise exception 'administrator identity missing' using errcode = '42501'; end if;
  if length(btrim(coalesce(p_reason, ''))) not between 20 and 500 then
    raise exception 'record a reason of 20 to 500 characters' using errcode = '22023';
  end if;

  -- Use the same link-before-thread lock order as the GitHub event reducer.
  select * into a from public.ai_developer_assessment where thread_id = p_thread_id;
  if not found then raise exception 'there is no prior assessment' using errcode = 'P0002'; end if;
  select * into l from public.ai_developer_github_link where id = a.link_id for update;
  select * into t from public.ai_developer_thread where id = p_thread_id for update;
  if not found or l.id is null then raise exception 'missing assessment assignment' using errcode = 'P0002'; end if;
  select * into a from public.ai_developer_assessment where thread_id = p_thread_id;
  if a.revision is distinct from p_expected_revision or a.link_id is distinct from l.id then
    raise exception 'the assessment changed, refresh it first' using errcode = 'P0001';
  end if;
  select id into v_request from public.ai_developer_reassessment
    where thread_id = p_thread_id and completed_at is null;
  if found then return v_request; end if;
  if coalesce(t.source, '') not in ('ticket_auto', 'ticket') or t.ticket_id is null or t.engineering_status is distinct from 'assessed'
     or not (t.protected_review or a.protected_area or cardinality(coalesce(a.questions, '{}'::text[])) > 0) or l.kind <> 'assess' or l.status <> 'assessed' or l.issue_number is null
     or not exists (select 1 from public.support_ticket s where s.id = t.ticket_id and s.status in ('open', 'in_progress'))
     or exists (select 1 from public.ai_developer_github_link x where x.thread_id = t.id and x.id <> l.id
         and x.status in ('reserved', 'sent', 'accepted', 'investigating', 'needs_info', 'assessed', 'plan_proposed', 'in_progress', 'pr_ready')) then
    raise exception 'only idle assessments with protection or open questions can be reassessed' using errcode = 'P0001';
  end if;
  if coalesce(p_reconsider_assessment_protection, false) and exists (
    select 1 from public.ai_developer_github_link x where x.thread_id = t.id
      and (x.protected_review_required or x.policy_state = 'protected')
  ) then
    raise exception 'this thread has a separate protected-code finding' using errcode = 'P0001';
  end if;

  insert into public.ai_developer_reassessment
    (thread_id, previous_link_id, previous_revision, previous_assessment, requested_by, reason, reconsider_assessment_protection)
  values (t.id, l.id, a.revision, to_jsonb(a), v_actor, public.ai_developer_redact(btrim(p_reason)),
          coalesce(p_reconsider_assessment_protection, false)) returning id into v_request;
  update public.ai_developer_github_link set status = 'superseded' where id = l.id;
  insert into public.ai_developer_message (thread_id, author_kind, kind, body)
  values (t.id, 'system', 'status', 'Reassessment requested for revision ' || a.revision || ' (issue #' ||
    l.issue_number || '). Previous evidence retained. Reason: ' || public.ai_developer_redact(btrim(p_reason)));
  return v_request;
end;
$function$;

CREATE OR REPLACE FUNCTION public.ai_developer_ticket_reassessment_get(p_ticket_id uuid)
 RETURNS jsonb
 LANGUAGE plpgsql
 STABLE SECURITY DEFINER
 SET search_path TO 'public', 'pg_temp'
AS $function$
begin
  if public.ai_developer_is_admin() is not true then
    raise exception 'only an active platform administrator' using errcode = '42501';
  end if;
  return (
    select jsonb_build_object('thread_id', t.id, 'revision', a.revision,
      'reassessment_pending', exists (select 1 from public.ai_developer_reassessment r
        where r.thread_id = t.id and r.completed_at is null))
    from public.ai_developer_thread t
    join public.support_ticket s on s.id = t.ticket_id
    join public.ai_developer_assessment a on a.thread_id = t.id
    where s.id = p_ticket_id and s.status in ('open', 'in_progress') and t.source in ('ticket_auto', 'ticket')
      and t.engineering_status = 'assessed' and (t.protected_review or a.protected_area or cardinality(coalesce(a.questions, '{}'::text[])) > 0)
  );
end;
$function$;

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
    'answers', coalesce(r.reason, ''));
end $function$;

revoke all on function public.ai_developer_request_reassessment(uuid, integer, text, boolean) from public, anon, authenticated;
grant execute on function public.ai_developer_request_reassessment(uuid, integer, text, boolean) to authenticated;

revoke all on function public.ai_developer_ticket_reassessment_get(uuid) from public, anon, authenticated;
grant execute on function public.ai_developer_ticket_reassessment_get(uuid) to authenticated;

revoke all on function public.ai_dev_assess_prepare(uuid) from public, anon, authenticated;
grant execute on function public.ai_dev_assess_prepare(uuid) to service_role;
