-- AI Developer: direct assignments from the administrator enter the SAME engineering queue (ai_developer_thread) as escalated support tickets, and one
-- read-only overview function feeds the dashboard. Nothing here widens access: both functions need an active platform administrator and only ever
-- touch the caller's own threads. No Anthropic credential, no network call, no write to any table other than the caller's own thread/message rows.

alter table public.ai_developer_thread add column if not exists request_text text check (request_text is null or length(request_text) <= 4000);
alter table public.ai_developer_thread add column if not exists source text not null default 'ticket' check (source in ('ticket', 'direct'));
alter table public.ai_developer_thread drop constraint if exists ai_developer_thread_source_consistent;
alter table public.ai_developer_thread add constraint ai_developer_thread_source_consistent check ((source = 'ticket') or (ticket_id is null and request_text is not null));

-- The ticket-or-direct context used by the GitHub bridge (replaces the 20261106040000 version; identical except for the direct-assignment branch).
create or replace function public.ai_developer_thread_context_raw(p_thread_id uuid, p_redact boolean) returns jsonb
language plpgsql stable security definer set search_path = public, pg_temp as $$
declare
  t public.ai_developer_thread%rowtype;
  tk public.support_ticket%rowtype;
  r boolean := p_redact;
  diag jsonb;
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
  diag := tk.ai_diagnosis;
  return jsonb_build_object(
    'thread_id', t.id,
    'redacted', r,
    'ticket', jsonb_build_object(
      'ticket_number', tk.ticket_number, 'category', tk.category, 'status', tk.status, 'priority', tk.priority, 'created_at', tk.created_at,
      'subject', case when r then public.ai_developer_redact(tk.subject) else tk.subject end,
      'description', case when r then public.ai_developer_redact(tk.description) else tk.description end,
      'reporter_role', tk.page_context->>'role', 'referrer_path', tk.page_context->>'referrerPath'),
    'prior_triage', case when diag is null then null else jsonb_build_object(
      'confidence', diag->>'confidence', 'fix_type', coalesce(diag->>'proposed_fix_type', diag->>'fix_type'),
      'classification', diag->'engineering'->>'classification',
      'root_cause', left(case when r then public.ai_developer_redact(diag->>'root_cause') else diag->>'root_cause' end, 2000),
      'proposed_fix', left(case when r then public.ai_developer_redact(diag->>'proposed_fix_description') else diag->>'proposed_fix_description' end, 2000),
      'evidence', left(case when r then public.ai_developer_redact(diag->>'evidence') else diag->>'evidence' end, 3000),
      'generated_at', diag->>'generated_at') end,
    'messages', coalesce((select jsonb_agg(m order by m.created_at) from (
        select tm.created_at, tm.author_kind, tm.kind, tm.is_internal,
               left(case when r then public.ai_developer_redact(tm.body) else tm.body end, 2000) as body
          from public.ticket_message tm where tm.ticket_id = tk.id and tm.kind in ('message', 'internal_note')
         order by tm.created_at desc limit 40) m), '[]'::jsonb));
end $$;
revoke all on function public.ai_developer_thread_context_raw(uuid, boolean) from public, anon, authenticated;

-- A direct assignment. The text is stored as typed (it is the administrator's own words); everything that leaves the CRM goes through the
-- redactor, the content scan and the human preview, exactly like a ticket.
create or replace function public.ai_developer_create_assignment(p_title text, p_request text, p_module_id text default null) returns uuid
language plpgsql security definer set search_path = public, pg_temp as $$
declare v_id uuid; v_title text := btrim(coalesce(p_title, '')); v_req text := btrim(coalesce(p_request, ''));
begin
  if not public.ai_developer_is_admin() then raise exception 'only an active platform administrator can create an engineering assignment' using errcode = '42501'; end if;
  if length(v_title) < 3 or length(v_title) > 200 then raise exception 'the title must be 3 to 200 characters' using errcode = '22023'; end if;
  if length(v_req) < 10 or length(v_req) > 4000 then raise exception 'describe the work in 10 to 4000 characters' using errcode = '22023'; end if;
  if p_module_id is not null and p_module_id !~ '^[a-z][a-z0-9_]{1,40}$' then raise exception 'unknown module' using errcode = '22023'; end if;
  insert into public.ai_developer_thread (ticket_id, source, request_text, title, module_id, engineering_status)
  values (null, 'direct', v_req, v_title, p_module_id, 'discussing') returning id into v_id;
  insert into public.ai_developer_message (thread_id, author_kind, kind, body)
  values (v_id, 'system', 'status', 'Assignment created by the administrator. Preview and approve the GitHub assignment to start the Claude Code investigation.');
  return v_id;
end $$;

-- Everything the dashboard queue needs in one read: every thread the caller owns (tickets AND direct assignments) with its newest GitHub link,
-- the question waiting for an answer, the plan waiting for approval, the newest finding, test / policy results and the draft pull request.
create or replace function public.ai_developer_engineering_overview() returns jsonb
language plpgsql stable security definer set search_path = public, pg_temp as $$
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
    order by t.updated_at desc limit 100) s), '[]'::jsonb);
end $$;

revoke all on function public.ai_developer_create_assignment(text, text, text), public.ai_developer_engineering_overview() from public, anon, authenticated;
grant execute on function public.ai_developer_create_assignment(text, text, text), public.ai_developer_engineering_overview() to authenticated;
