-- Recover a truncated or previously rejected assessment from the full GitHub
-- comment, fetched by the trusted GitHub App. Never alter resident records.
-- Only the service role may invoke this function; the edge function must first
-- authenticate a CRM admin and verify the comment's GitHub author.
create or replace function public.ai_dev_recover_assessment(
  p_issue_number integer, p_comment_id bigint, p_comment_text text)
returns jsonb
language plpgsql security definer
set search_path = public, pg_temp
as $fn$
declare
  l public.ai_developer_github_link%rowtype;
  t public.ai_developer_thread%rowtype;
  v_message_id bigint;
  v_json jsonb;
  v_bad text;
begin
  if p_issue_number is null or p_issue_number < 1
     or p_comment_id is null or p_comment_id < 1
     or p_comment_text is null or length(p_comment_text) > 20000 then
    raise exception 'invalid assessment recovery payload' using errcode = '22023';
  end if;
  select * into l from public.ai_developer_github_link
    where issue_number = p_issue_number and kind = 'assess'
    for update;
  if l.id is null or l.status in ('failed', 'superseded', 'closed') then
    return jsonb_build_object('recovered', false, 'reason', 'no active assessment link');
  end if;
  select * into t from public.ai_developer_thread where id = l.thread_id;
  if t.id is null then return jsonb_build_object('recovered', false, 'reason', 'thread missing'); end if;
  if exists (select 1 from public.ai_developer_assessment where thread_id = t.id) then
    return jsonb_build_object('recovered', false, 'reason', 'assessment already recorded');
  end if;
  -- We only repair a comment that the existing webhook already authenticated,
  -- deduplicated and stored, not an arbitrary new block supplied by a browser.
  select id into v_message_id from public.ai_developer_message
    where thread_id = t.id and github_comment_id = p_comment_id
      and kind = 'assessment' and author_kind = 'claude_code';
  if v_message_id is null then
    return jsonb_build_object('recovered', false, 'reason', 'original authenticated comment missing');
  end if;
  if split_part(p_comment_text, E'\n', 1) <>
      '<!-- care-hub:assessment v1 ref=' || l.ref::text || ' -->' then
    return jsonb_build_object('recovered', false, 'reason', 'reference mismatch');
  end if;
  begin
    v_json := (substring(p_comment_text from ' ```json care-hub-assessment\s*([\s\S]*?)```'))::jsonb;
  exception when others then v_json := null;
  end;
  -- SQL regex must start exactly at the fenced block (no leading space).
  if v_json is null then
    begin
      v_json := (substring(p_comment_text from '```json care-hub-assessment\s*([\s\S]*?)```'))::jsonb;
    exception when others then v_json := null;
    end;
  end if;
  v_bad := public.ai_dev_assess_problem(v_json);
  if v_bad is not null then
    return jsonb_build_object('recovered', false, 'reason', v_bad);
  end if;
  insert into public.ai_developer_assessment
      (thread_id, ticket_id, link_id, message_id, intent, classification, recommendation,
       protected_area, confidence, modules, tables, requirements, acceptance_criteria,
       cross_module_risks, regression_tests, questions, evidence, summary)
  values (t.id, t.ticket_id, l.id, v_message_id,
      left(public.ai_developer_redact(v_json->>'intent'), 600),
      v_json->>'classification', v_json->>'recommendation',
      coalesce((v_json->>'protected_area')::boolean, false),
      coalesce(v_json->>'confidence', 'low'),
      public.ai_dev_assess_strings(v_json->'modules', 10, 60),
      public.ai_dev_assess_strings(v_json->'tables', 20, 63),
      public.ai_dev_assess_strings(v_json->'requirements', 12, 400),
      public.ai_dev_assess_strings(v_json->'acceptance_criteria', 12, 400),
      public.ai_dev_assess_strings(v_json->'cross_module_risks', 12, 400),
      public.ai_dev_assess_strings(v_json->'regression_tests', 12, 300),
      public.ai_dev_assess_strings(v_json->'questions', 6, 300),
      public.ai_dev_assess_strings(v_json->'evidence', 20, 200),
      left(public.ai_developer_redact(v_json->>'summary'), 2000))
  on conflict (thread_id) do nothing;
  update public.ai_developer_github_link
    set status = 'assessed', status_source = 'claude_code_comment', last_event_at = now()
    where id = l.id and status in ('reserved', 'sent', 'accepted', 'investigating', 'assessed');
  update public.ai_developer_thread
    set updated_at = now(),
        protected_review = protected_review or coalesce((v_json->>'protected_area')::boolean, false),
        engineering_status = case
          when engineering_status in ('discussing', 'needs_clarification', 'assessed')
          then case when v_json->>'recommendation' = 'needs_info'
              then 'needs_clarification' else 'assessed' end
          else engineering_status end
    where id = t.id;
  insert into public.ai_developer_message(thread_id, author_kind, kind, body)
    values(t.id, 'system', 'status',
      'GitHub: recovered the complete structured assessment from issue #' ||
      p_issue_number || ' (' || (v_json->>'classification') || ', recommended: ' ||
      (v_json->>'recommendation') || '). No code or resident data changed.');
  return jsonb_build_object('recovered', true, 'ticket_id', t.ticket_id,
                            'classification', v_json->>'classification',
                            'protected_area', coalesce((v_json->>'protected_area')::boolean, false));
end;
$fn$;
revoke all on function public.ai_dev_recover_assessment(integer,bigint,text)
  from public, anon, authenticated;
grant execute on function public.ai_dev_recover_assessment(integer,bigint,text)
  to service_role;
