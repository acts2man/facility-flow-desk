-- Synthetic reassessment proof. Run only in the disposable GitHub handoff database.
begin;
set local request.jwt.claim.sub = '00000000-0000-0000-0000-00000000000a';

do $proof$
declare
  v_owner uuid := public.effective_actor_uuid();
  v_ticket uuid; v_thread uuid; v_old_link uuid; v_new_link uuid; v_request uuid;
  v_ref text; v_payload text; v_plan jsonb; v_reservation jsonb; v_result jsonb;
begin
  update public.ai_developer_github_config
    set enabled=true, assess_enabled=true, assess_max_per_day=25, implement_enabled=true, implement_max_per_day=20,
        assess_min_age_minutes=0, agent_logins=array['fixture-review-agent'] where id;
  insert into public.support_ticket (id, ticket_number, subject, description, status, created_at)
    values (gen_random_uuid(), 'TKT-09988', 'Synthetic discharge comment', 'Synthetic fixture', 'open', now()-interval '90 days')
    returning id into v_ticket;
  insert into public.ai_developer_thread (ticket_id, created_by, title, source, engineering_status, protected_review)
    values (v_ticket, v_owner, 'Synthetic reassessment', 'ticket_auto', 'assessed', true) returning id into v_thread;
  insert into public.ai_developer_github_link (thread_id, seq, kind, status, issue_number, body_sha256, created_by, created_at)
    values (v_thread, 1, 'assess', 'assessed', 999881, repeat('a',64), v_owner, now()-interval '90 days') returning id into v_old_link;
  insert into public.ai_developer_assessment
    (thread_id, ticket_id, link_id, intent, classification, recommendation, protected_area, confidence, summary)
    values (v_thread, v_ticket, v_old_link, 'Synthetic fixture', 'missing_feature', 'code_change', true, 'high', 'Prior evidence retained');

  if has_function_privilege('anon', 'public.ai_developer_request_reassessment(uuid,integer,text,boolean)', 'EXECUTE')
     or has_table_privilege('authenticated', 'public.ai_developer_reassessment', 'SELECT') then
    raise exception 'FAIL reassessment grants';
  end if;
  if not public.ai_developer_is_admin() then raise exception 'FAIL invalid administrator fixture'; end if;
  begin
    perform public.ai_developer_request_reassessment(v_thread, 2, 'Review the synthetic discharge note scope', true);
    raise exception 'FAIL stale revision accepted' using errcode = 'XX000';
  exception when raise_exception then null;
  end;

  update public.ai_developer_github_link set protected_review_required=true where id=v_old_link;
  begin
    perform public.ai_developer_request_reassessment(v_thread, 1, 'Review the synthetic discharge note scope', true);
    raise exception 'FAIL independent protection ignored' using errcode = 'XX000';
  exception when raise_exception then null;
  end;
  update public.ai_developer_github_link set protected_review_required=false where id=v_old_link;
  v_request := public.ai_developer_request_reassessment(v_thread, 1, 'Review the synthetic discharge note scope', true);
  if public.ai_developer_request_reassessment(v_thread, 1, 'Review the synthetic discharge note scope', true) is distinct from v_request
     or not (select protected_review from public.ai_developer_thread where id=v_thread) then
    raise exception 'FAIL request idempotency or premature protection clearing';
  end if;
  v_plan := public.ai_dev_assess_prepare(v_ticket);
  if v_plan->>'prior_issue' is distinct from '999881' then raise exception 'FAIL prior issue link missing'; end if;
  if (public.ai_dev_assess_candidates(1)->'candidates'->0->>'ticket_id') is distinct from v_ticket::text then
    raise exception 'FAIL explicitly requested old ticket is not a candidate';
  end if;
  v_reservation := public.ai_dev_assess_reserve(v_thread, repeat('b',64));
  v_new_link := (v_reservation->>'link_id')::uuid;
  v_ref := v_reservation->>'ref';
  if (public.ai_dev_assess_reserve(v_thread, repeat('b',64))->>'link_id') is distinct from v_new_link::text then
    raise exception 'FAIL reservation is not idempotent';
  end if;
  update public.ai_developer_github_link set status='sent', issue_number=999882 where id=v_new_link;
  v_payload := '<!-- care-hub:assessment v1 ref=' || v_ref || ' -->' || E'\n```json care-hub-assessment\n' ||
    '{"intent":"Edit the synthetic comment","classification":"missing_feature","recommendation":"code_change","protected_area":false,"confidence":"high","acceptance_criteria":["Change the comment only"],"evidence":["Synthetic edit module and authorized path"],"questions":[]}' || E'\n```';

  v_result := public.ai_dev_gh_apply_event('test-reassess-1','issue_comment','created',jsonb_build_object(
    'kind','issue_comment','sender','fixture-review-agent','issue_number',999882,'comment_kind','assessment',
    'comment_id',9998811,'comment_text',v_payload));
  if v_result->>'applied' is distinct from 'true' or not exists (
    select 1 from public.ai_developer_reassessment r join public.ai_developer_assessment a on a.thread_id=r.thread_id
    join public.ai_developer_thread t on t.id=r.thread_id
    where r.id=v_request and r.previous_assessment->>'summary'='Prior evidence retained'
      and r.resulting_revision=2 and r.legacy_protection_cleared and not t.protected_review
      and a.revision=2 and a.link_id=v_new_link
  ) then raise exception 'FAIL authenticated revision did not retain history and reconsider protection: %, %', v_result,
    (select jsonb_build_object('resulting_revision', r.resulting_revision, 'legacy_clear', r.legacy_protection_cleared,
      'prior_summary', r.previous_assessment->>'summary', 'now_protected', t.protected_review,
      'evidence', a.evidence, 'criteria', a.acceptance_criteria, 'questions', a.questions)
      from public.ai_developer_reassessment r join public.ai_developer_assessment a on a.thread_id=r.thread_id
      join public.ai_developer_thread t on t.id=r.thread_id where r.id=v_request); end if;
  if not exists (select 1 from jsonb_array_elements(public.ai_dev_implement_candidates(20)->'candidates') c
                  where c->>'ticket_number' = 'TKT-09988') then
    raise exception 'FAIL fresh assessment did not become eligible for implementation';
  end if;
  raise notice 'PASS audited reassessment preserves independent protection and records a fresh, authenticated revision';
end;
$proof$;
rollback;
