-- Synthetic cases for recovering only the old implementation protocol rejection.
begin;
do $fixture$
declare
  v_owner uuid := '00000000-0000-0000-0000-00000000000a';
  v_ticket uuid; v_thread uuid; v_issue integer;
  v_body text := 'I changed no files and created no branch. The body hash matches the marker, '
    || 'the author is the CRM app, and no earlier branch or pull request carries this ref. '
    || 'There is no `## ... plan` section with a sha256 in its heading. '
    || 'Send a new assignment, or `mode=autonomous` (protected=0) if the assessment itself is the approval.';
begin
  for v_issue in 99860..99863 loop
    insert into public.support_ticket (id, ticket_number, subject, description, status)
      values (gen_random_uuid(), 'TKT-' || v_issue, 'Synthetic handoff', 'Synthetic fixture', 'open') returning id into v_ticket;
    insert into public.ai_developer_thread (ticket_id, created_by, title, source, engineering_status, protected_review)
      values (v_ticket, v_owner, 'Synthetic handoff', 'ticket_auto', 'in_progress', v_issue = 99862) returning id into v_thread;
    insert into public.ai_developer_github_link (thread_id, seq, kind, status, status_source, issue_number,
      body_sha256, created_by, sent_at, pr_number)
      values (v_thread, 1, 'implement', 'needs_info', 'claude_code_label', v_issue,
        repeat('a',64), v_owner, now()-interval '1 minute', case when v_issue = 99863 then 99863 end);
    insert into public.ai_developer_assessment (thread_id, ticket_id, intent, classification,
      recommendation, protected_area, confidence, acceptance_criteria, evidence, summary, updated_at)
      values (v_thread, v_ticket, 'Synthetic fixture', 'missing_feature', 'code_change', false,
        'high', array['Criterion'], array['Evidence'], 'Synthetic assessment', now()-interval '2 minutes');
    insert into public.ai_developer_message (thread_id, author_kind, kind, body, github_comment_id)
      values (v_thread, 'claude_code', 'question', case when v_issue = 99861 then 'Which label should appear?' else v_body end, 42000000 + v_issue);
  end loop;
  update public.ai_developer_github_config set enabled = true, implement_enabled = true, implement_max_per_day = 20 where id;
end;
$fixture$;

\ir ../../migrations/20261125202451_recover_assessment_dispatch_protocol.sql
\ir ../../migrations/20261125202451_recover_assessment_dispatch_protocol.sql

do $proof$
begin
  if (select count(*) from public.ai_developer_github_link where issue_number between 99860 and 99863 and status='failed') <> 1
     or not exists (select 1 from public.ai_developer_github_link l join public.ai_developer_thread t on t.id=l.thread_id
                    where l.issue_number=99860 and l.status='failed' and t.engineering_status='assessed')
     or (select count(*) from public.ai_developer_message where kind='status' and body like 'Returned to the implementation queue%Original issue #99860%') <> 1 then
    raise exception 'FAIL only the known protocol refusal should be recovered once';
  end if;
  if not exists (select 1 from jsonb_array_elements(public.ai_dev_implement_candidates(20)->'candidates') c
                 where c->>'ticket_number'='TKT-99860') then
    raise exception 'FAIL recovered case is not eligible for dispatch';
  end if;
  raise notice 'PASS recovered obsolete protocol refusal without changing real questions, protected assignments or work with a PR';
end;
$proof$;
rollback;
