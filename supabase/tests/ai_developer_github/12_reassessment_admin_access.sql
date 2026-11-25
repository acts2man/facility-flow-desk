-- Synthetic proof for operators whose account does not own the ticket thread.
begin;
do $proof$
declare
  v_owner uuid := '00000000-0000-0000-0000-00000000000a';
  v_admin uuid := '00000000-0000-4000-8000-000000099891';
  v_member uuid := '00000000-0000-4000-8000-000000099892';
  v_ticket uuid; v_thread uuid; v_link uuid; v_request uuid; v_state jsonb;
begin
  insert into auth.users (id) values (v_admin), (v_member);
  insert into public.user_profile (id, role, is_active) values (v_admin, 'admin', true), (v_member, 'user', true);
  insert into public.support_ticket (id, ticket_number, subject, description, status)
    values (gen_random_uuid(), 'TKT-09989', 'Synthetic edit request', 'Synthetic fixture', 'open') returning id into v_ticket;
  insert into public.ai_developer_thread (ticket_id, created_by, title, source, engineering_status, protected_review)
    values (v_ticket, v_owner, 'Synthetic engineering thread', 'ticket_auto', 'assessed', true) returning id into v_thread;
  insert into public.ai_developer_github_link (thread_id, seq, kind, status, issue_number, body_sha256, created_by)
    values (v_thread, 1, 'assess', 'assessed', 999891, repeat('a',64), v_owner) returning id into v_link;
  insert into public.ai_developer_assessment
    (thread_id, ticket_id, link_id, intent, classification, recommendation, protected_area, confidence, summary)
    values (v_thread, v_ticket, v_link, 'Synthetic fixture', 'missing_feature', 'code_change', true, 'high', 'Owner-only evidence');

  if has_function_privilege('anon', 'public.ai_developer_ticket_reassessment_get(uuid)', 'EXECUTE') then
    raise exception 'FAIL anonymous reassessment metadata grant';
  end if;
  perform set_config('request.jwt.claim.sub', v_member::text, true);
  begin
    perform public.ai_developer_ticket_reassessment_get(v_ticket);
    raise exception 'FAIL ordinary user saw reassessment metadata' using errcode='XX000';
  exception when insufficient_privilege then null; end;
  begin
    perform public.ai_developer_request_reassessment(v_thread, 1, 'Review the synthetic comment edit', true);
    raise exception 'FAIL ordinary user requested reassessment' using errcode='XX000';
  exception when insufficient_privilege then null; end;

  perform set_config('request.jwt.claim.sub', v_admin::text, true);
  v_state := public.ai_developer_ticket_reassessment_get(v_ticket);
  if v_state is distinct from jsonb_build_object('thread_id', v_thread, 'revision', 1, 'reassessment_pending', false)
     or public.ai_developer_assessment_get(v_thread) is not null then
    raise exception 'FAIL another administrator did not receive exactly the narrow state';
  end if;
  v_request := public.ai_developer_request_reassessment(v_thread, 1, 'Review the synthetic comment edit', true);
  if (public.ai_developer_ticket_reassessment_get(v_ticket)->>'reassessment_pending') is distinct from 'true'
     or not exists (select 1 from public.ai_developer_reassessment where id=v_request and requested_by=v_admin)
     or not exists (select 1 from public.ai_developer_thread where id=v_thread and created_by=v_owner and protected_review) then
    raise exception 'FAIL cross-owner request did not preserve ownership and protection';
  end if;
  raise notice 'PASS active platform admin queued reassessment without access to private evidence or a change in ownership';
end;
$proof$;
rollback;
