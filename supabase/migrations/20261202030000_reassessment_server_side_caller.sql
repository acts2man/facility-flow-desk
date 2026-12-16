-- Let a server-side caller request a reassessment.
--
-- ai_developer_request_reassessment required ai_developer_is_admin() AND a
-- non-null auth.uid(), so it could only ever be reached from a browser. That
-- is fine for "an administrator disagrees with this assessment". It is useless
-- for the case that keeps happening: the PATH POLICY changed, and assessments
-- recorded under the old one still say protected_area = true. Nothing
-- automatic could ask for those to be looked at again, so they sat on the
-- dashboard asking a person to approve work the policy no longer protects.
--
-- Same three ways of reading the caller as ai_dev_clear_stale_protection:
-- an administrator in the app, PostgREST with the service key, or a direct
-- database session. When there is no auth.uid() the request is attributed to
-- ai_dev_assess_owner() - an active platform administrator - so the row still
-- names a real accountable seat, and the reason text says why it was raised.
--
-- EVERY eligibility rule is unchanged, byte for byte: the revision check, the
-- single-pending-request check, the idle-assessment check, and the refusal when
-- a separate protected-code finding exists. This widens WHO may ask, never WHAT
-- may be reassessed.

create or replace function public.ai_developer_request_reassessment(p_thread_id uuid, p_expected_revision integer, p_reason text, p_reconsider_assessment_protection boolean default false)
returns uuid
language plpgsql
security definer
set search_path to 'public', 'pg_temp'
as $function$
declare
  v_actor uuid; v_request uuid;
  a public.ai_developer_assessment%rowtype;
  l public.ai_developer_github_link%rowtype;
  t public.ai_developer_thread%rowtype;
begin
  if public.ai_developer_is_admin() is not true
     and coalesce(auth.role(), '') <> 'service_role'
     and session_user not in ('postgres', 'supabase_admin') then
    raise exception 'only an active platform administrator or a server-side caller' using errcode = '42501';
  end if;
  v_actor := auth.uid();
  if v_actor is null then v_actor := public.ai_dev_assess_owner(); end if;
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
  if coalesce(t.source, '') not in ('ticket_auto', 'ticket') or t.ticket_id is null or (t.engineering_status is distinct from 'assessed' and not (
       t.engineering_status = 'needs_clarification' and cardinality(coalesce(a.questions, '{}'::text[])) > 0))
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

revoke all on function public.ai_developer_request_reassessment(uuid, integer, text, boolean) from public, anon;
grant execute on function public.ai_developer_request_reassessment(uuid, integer, text, boolean) to authenticated, service_role;
