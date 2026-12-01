create or replace function public.ai_developer_request_reassessment(
  p_thread_id uuid, p_expected_revision integer, p_reason text,
  p_reconsider_assessment_protection boolean default false
)
returns uuid language plpgsql security definer set search_path = public, pg_temp as $body$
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
  if t.source is distinct from 'ticket_auto' or t.ticket_id is null or t.engineering_status is distinct from 'assessed'
     or not (t.protected_review or a.protected_area) or l.kind <> 'assess' or l.status <> 'assessed' or l.issue_number is null
     or not exists (select 1 from public.support_ticket s where s.id = t.ticket_id and s.status in ('open', 'in_progress'))
     or exists (select 1 from public.ai_developer_github_link x where x.thread_id = t.id and x.id <> l.id
         and x.status in ('reserved', 'sent', 'accepted', 'investigating', 'needs_info', 'assessed', 'plan_proposed', 'in_progress', 'pr_ready')) then
    raise exception 'only idle, protected assessments for open automatic tickets can be reassessed' using errcode = 'P0001';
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
$body$;
revoke all on function public.ai_developer_request_reassessment(uuid, integer, text, boolean) from public, anon, authenticated;
grant execute on function public.ai_developer_request_reassessment(uuid, integer, text, boolean) to authenticated;

-- Expose only the metadata needed for this action. Thread and message reads
-- remain on their existing owner-scoped endpoints and policies.
create or replace function public.ai_developer_ticket_reassessment_get(p_ticket_id uuid)
returns jsonb language plpgsql stable security definer set search_path = public, pg_temp as $body$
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
    where s.id = p_ticket_id and s.status in ('open', 'in_progress') and t.source = 'ticket_auto'
      and t.engineering_status = 'assessed' and (t.protected_review or a.protected_area)
  );
end;
$body$;
revoke all on function public.ai_developer_ticket_reassessment_get(uuid) from public, anon, authenticated;
grant execute on function public.ai_developer_ticket_reassessment_get(uuid) to authenticated;

