-- Live AI Developer progress must include tickets created by the automatic dispatcher,
-- not only threads whose created_by equals the viewing administrator.
-- A dedicated RPC avoids broadening the existing owner-scoped engineering overview.
create or replace function public.ai_developer_ticket_progress_overview()
returns jsonb
language plpgsql stable security definer
set search_path = public, pg_temp
as $body$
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
        'engineering_status', t.engineering_status,
        'protected_review', t.protected_review,
        'draft_pr_url', t.draft_pr_url,
        'created_at', t.created_at,
        'updated_at', t.updated_at,
        'last_sort', coalesce(l.last_event_at, t.updated_at),
        'assessment', (
          select jsonb_build_object('classification', a.classification,
             'recommendation', a.recommendation)
          from public.ai_developer_assessment a
          where a.thread_id = t.id order by a.updated_at desc limit 1
        ),
        'link', jsonb_build_object(
          'id', l.id, 'seq', l.seq, 'kind', l.kind, 'status', l.status,
          'issue_number', l.issue_number, 'issue_url', l.issue_url,
          'tests_state', l.tests_state, 'policy_state', l.policy_state,
          'pr_number', l.pr_number, 'pr_url', l.pr_url, 'pr_draft', l.pr_draft,
          'pr_merged', l.pr_merged, 'last_event_at', l.last_event_at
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
        where link.thread_id = t.id and link.status <> 'failed'
        order by link.seq desc limit 1
      ) l on true
      where t.ticket_id is not null
        and t.engineering_status <> 'closed'
        and (t.source = 'ticket_auto' or t.created_by = auth.uid())
      order by coalesce(l.last_event_at, t.updated_at) desc
      limit 100
    ) s
  ), '[]'::jsonb);
end;
$body$;

revoke all on function public.ai_developer_ticket_progress_overview() from public, anon;
grant execute on function public.ai_developer_ticket_progress_overview() to authenticated;
comment on function public.ai_developer_ticket_progress_overview() is
  'Active platform admin read-only progress for auto-dispatched tickets and own ticket engineering threads; does not change ownership or engineering permissions.';
