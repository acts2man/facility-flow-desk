-- Synthetic proof for one-click refresh of an older manually opened ticket.
begin;
do $proof$
declare
  v_owner uuid := '00000000-0000-0000-0000-00000000000a';
  v_admin uuid := '00000000-0000-4000-8000-000000099893';
  v_member uuid := '00000000-0000-4000-8000-000000099894';
  v_ticket uuid; v_thread uuid; v_link uuid; v_request uuid; v_state jsonb;
begin
  insert into auth.users (id) values (v_admin), (v_member);
  insert into public.user_profile (id, role, is_active) values (v_admin, 'admin', true), (v_member, 'user', true);
  insert into public.support_ticket (id, ticket_number, subject, description, status)
    values (gen_random_uuid(), 'TKT-09990', 'Synthetic edit request', 'Synthetic fixture', 'open') returning id into v_ticket;
  insert into public.ai_developer_thread (ticket_id, created_by, title, source, engineering_status, protected_review)
    values (v_ticket, v_owner, 'Synthetic engineering thread', 'ticket', 'assessed', true) returning id into v_thread;
  insert into public.ai_developer_github_link (thread_id, seq, kind, status, issue_number, body_sha256, created_by)
    values (v_thread, 1, 'assess', 'assessed', 999893, repeat('a',64), v_owner) returning id into v_link;
  insert into public.ai_developer_assessment
    (thread_id, ticket_id, link_id, intent, classification, recommendation, protected_area, confidence, summary)
    values (v_thread, v_ticket, v_link, 'Synthetic fixture', 'missing_feature', 'code_change', true, 'high', 'Owner-only evidence');

  if has_function_privilege('anon', 'public.ai_developer_refresh_ticket_assessments(integer)', 'EXECUTE') then
    raise exception 'FAIL anonymous reassessment metadata grant';
  end if;
  perform set_config('request.jwt.claim.sub', v_member::text, true);
  begin
    perform public.ai_developer_refresh_ticket_assessments(3);
    raise exception 'FAIL ordinary user ran the refresh' using errcode='XX000';
  exception when insufficient_privilege then null; end;
  perform set_config('request.jwt.claim.sub', v_admin::text, true);
  update public.ai_developer_github_link set protected_review_required = true where id = v_link;
  v_state := public.ai_developer_refresh_ticket_assessments(3);
  if (v_state->>'queued')::integer <> 0 then raise exception 'FAIL independent finding was queued'; end if;
  update public.ai_developer_github_link set protected_review_required = false where id = v_link;
  v_state := public.ai_developer_refresh_ticket_assessments(1);
  if (v_state->>'queued')::integer <> 1
     or not exists (select 1 from public.ai_developer_reassessment where thread_id=v_thread and requested_by=v_admin
       and reconsider_assessment_protection and previous_link_id=v_link)
     or not exists (select 1 from public.ai_developer_thread where id=v_thread and created_by=v_owner and protected_review)
     or not exists (select 1 from public.ai_developer_github_link where id=v_link and status='superseded') then
    raise exception 'FAIL refresh lost prior evidence, ownership or protection';
  end if;
  v_state := public.ai_developer_refresh_ticket_assessments(3);
  if (v_state->>'queued')::integer <> 0 then raise exception 'FAIL duplicate refresh'; end if;
  raise notice 'PASS bulk refresh is admin-only, preserves independent findings, queues manual threads once and keeps audit evidence';
end;
$proof$;
rollback;
