-- Recover automatic implementation assignments rejected by the old runner
-- before work started. Preserve the original issue and authenticated comment.
do $retry$
declare candidate record;
begin
  for candidate in
    select l.id, l.thread_id, l.issue_number, q.github_comment_id
    from public.ai_developer_github_link l
    join public.ai_developer_thread t on t.id = l.thread_id
    join public.support_ticket s on s.id = t.ticket_id
    join public.ai_developer_assessment a on a.thread_id = t.id
    join lateral (
      select m.body, m.github_comment_id, m.id from public.ai_developer_message m
      where m.thread_id = t.id and m.author_kind = 'claude_code' and m.kind = 'question'
        and m.github_comment_id is not null and m.created_at >= l.sent_at
      order by m.id desc limit 1
    ) q on true
    where l.kind = 'implement' and l.status = 'needs_info'
      and l.status_source in ('claude_code_label', 'claude_code_comment')
      and l.issue_number is not null and not l.issue_modified and not l.protected_review_required
      and l.pr_number is null and l.pr_head_sha is null and l.release_state = 'none'
      and t.source = 'ticket_auto' and t.engineering_status = 'in_progress' and not t.protected_review
      and t.assess_blocked_at is null and t.plan_approved_at is null and t.draft_pr_url is null
      and s.status in ('open', 'in_progress') and a.recommendation = 'code_change' and not a.protected_area
      and a.confidence in ('high', 'medium') and a.updated_at <= l.created_at
      and cardinality(a.acceptance_criteria) > 0 and cardinality(a.evidence) > 0 and cardinality(a.questions) = 0
      and q.body like '%I changed no files and created no branch.%'
      and q.body like '%the author is the CRM app, and no earlier branch or pull request carries this ref.%'
      and q.body like '%no `## ... plan` section with a sha256 in its heading.%'
      and q.body like '%or `mode=autonomous` (protected=0) if the assessment itself is the approval.%'
      and not exists (select 1 from public.ai_developer_message newer where newer.thread_id = t.id and newer.id > q.id
                       and (newer.author_kind = 'owner' or newer.kind in ('plan', 'result')))
      and not exists (select 1 from public.ai_developer_github_link x where x.thread_id = t.id and x.id <> l.id
                       and (x.seq > l.seq or x.protected_review_required or x.policy_state = 'protected'
                         or (x.kind = 'implement' and x.status <> 'failed')))
    for update of l, t
  loop
    update public.ai_developer_github_link set status = 'failed',
      failure = 'Runner rejected the obsolete plan-hash format before starting work.' where id = candidate.id;
    update public.ai_developer_thread set engineering_status = 'assessed', updated_at = now()
      where id = candidate.thread_id;
    insert into public.ai_developer_message (thread_id, author_kind, kind, body)
    values (candidate.thread_id, 'system', 'status',
      'Returned to the implementation queue after the runner rejected the obsolete plan-hash format before starting work. '
      || 'Original issue #' || candidate.issue_number || ', authenticated comment ' || candidate.github_comment_id
      || '. Existing eligibility, daily cap, and release checks apply to the next assignment.');
  end loop;
end;
$retry$;
