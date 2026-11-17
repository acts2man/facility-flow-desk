-- AI Developer: GitHub comment -> CRM thread synchronisation (finding / question / plan comments).
--
-- Why: the first live investigation (issue #1035) posted a finding and a plan comment, GitHub showed the plan label, but the CRM thread stayed
-- 'discussing' with no imported plan, so the administrator could not approve it. Cause: the webhook reducer (githubHandoff.ts summarizeEvent) rejected
-- every comment whose GitHub id was >= 1e9 (live ids are ~6.9e9), so the delivery was answered 202 "ignored" and never reached the database. That is
-- fixed in the edge-function code (needs a manual deploy) and "Refresh from GitHub" now also replays issue comments.
--
-- This migration makes the replay safe: the GitHub comment id is stored on the imported message under a unique index, so the same comment can arrive
-- through the webhook, a redelivery and a refresh and still produce exactly one message. Nothing else about authorisation changes: the sender must be
-- an allow-listed agent login, the marker's ref must equal the assignment's ref, the assignment must be active, and the text is redacted again.

alter table public.ai_developer_message add column if not exists github_comment_id bigint check (github_comment_id is null or github_comment_id > 0);
create unique index if not exists ai_developer_message_github_comment_uniq on public.ai_developer_message (github_comment_id) where github_comment_id is not null;

create or replace function public.ai_dev_gh_apply_event(p_delivery text, p_event text, p_action text, p_summary jsonb) returns jsonb
language plpgsql security definer set search_path = public, pg_temp as $$
declare
  c public.ai_developer_github_config%rowtype; l public.ai_developer_github_link%rowtype; t public.ai_developer_thread%rowtype;
  k text := p_summary->>'kind'; v_sender text := lower(coalesce(p_summary->>'sender', ''));
  v_cid bigint; v_agent boolean; v_issuer boolean; v_issue integer; v_pr integer; v_new text; v_text text; v_rows integer; v_msg text; v_body text; v_kind text;
begin
  if p_delivery is null or p_delivery !~ '^[A-Za-z0-9:_.-]{8,100}$' then raise exception 'bad delivery id' using errcode = '22023'; end if;
  insert into public.ai_developer_github_event (delivery_id, event, action) values (p_delivery, left(coalesce(p_event, ''), 40), left(p_action, 40)) on conflict do nothing;
  get diagnostics v_rows = row_count;
  if v_rows = 0 then return jsonb_build_object('applied', false, 'reason', 'duplicate'); end if;
  select * into c from public.ai_developer_github_config where id;
  v_agent := v_sender <> '' and exists (select 1 from unnest(c.agent_logins) a where lower(a) = v_sender);
  v_issuer := v_sender <> '' and lower(coalesce(c.issuer_login, '')) = v_sender;
  if not c.enabled then update public.ai_developer_github_event set reason = 'handoff switched off' where delivery_id = p_delivery; return jsonb_build_object('applied', false, 'reason', 'handoff switched off'); end if;

  -- locate the link from facts only
  if k in ('issue_label', 'issue_closed', 'issue_reopened', 'issue_edited', 'issue_comment') and (p_summary->>'issue_number') ~ '^[0-9]{1,9}$' then
    v_issue := (p_summary->>'issue_number')::integer;
    select * into l from public.ai_developer_github_link where issue_number = v_issue for update;
  elsif k = 'pr' then
    if (p_summary->>'pr_number') ~ '^[0-9]{1,7}$' then v_pr := (p_summary->>'pr_number')::integer; end if;
    if (p_summary->>'pr_ref') ~ '^[0-9a-f-]{36}$' then select * into l from public.ai_developer_github_link where ref = (p_summary->>'pr_ref')::uuid for update; end if;
    if l.id is null and v_pr is not null then select * into l from public.ai_developer_github_link where pr_number = v_pr for update; end if;
  elsif k = 'check' then
    if (p_summary->>'check_head_sha') ~ '^[0-9a-f]{40}$' then select * into l from public.ai_developer_github_link where pr_head_sha = p_summary->>'check_head_sha' for update; end if;
  end if;
  -- Not remembered: an event can arrive before the CRM has recorded the issue number, the pull request or its head commit (a webhook race).
  -- Forgetting the delivery lets a GitHub redelivery, or "Refresh from GitHub", apply it later; an event for something that is not ours is simply dropped again.
  if l.id is null then delete from public.ai_developer_github_event where delivery_id = p_delivery; return jsonb_build_object('applied', false, 'reason', 'no matching assignment'); end if;
  select * into t from public.ai_developer_thread where id = l.thread_id for update;
  update public.ai_developer_github_event set link_id = l.id where delivery_id = p_delivery;

  if k = 'issue_label' then
    if not v_agent then update public.ai_developer_github_event set reason = 'sender not authorised' where delivery_id = p_delivery; return jsonb_build_object('applied', false, 'reason', 'sender not authorised'); end if;
    v_new := case p_summary->>'label' when 'care-hub:accepted' then 'accepted' when 'care-hub:investigating' then 'investigating' when 'care-hub:needs-info' then 'needs_info'
               when 'care-hub:plan-proposed' then 'plan_proposed' when 'care-hub:in-progress' then 'in_progress' when 'care-hub:protected-review' then 'protected_review' else null end;
    if v_new is null then update public.ai_developer_github_event set reason = 'label not tracked' where delivery_id = p_delivery; return jsonb_build_object('applied', false, 'reason', 'label not tracked'); end if;
    if v_new = 'protected_review' then
      update public.ai_developer_github_link set protected_review_required = true, last_event_at = now() where id = l.id;
      update public.ai_developer_thread set protected_review = true, updated_at = now() where id = l.thread_id;
      insert into public.ai_developer_message (thread_id, author_kind, kind, body) values (l.thread_id, 'system', 'status', 'GitHub: Requires protected-code review (reported by the Claude Code run). A person must review any change; Claude Code does not edit protected billing, payroll or access code.');
    else
      if l.status = 'reserved' then delete from public.ai_developer_github_event where delivery_id = p_delivery; return jsonb_build_object('applied', false, 'reason', 'deferred: assignment still being created'); end if;
      if l.status in ('superseded', 'failed', 'closed') or public.ai_dev_gh_rank(v_new) < public.ai_dev_gh_rank(l.status) then
        update public.ai_developer_github_event set reason = 'out of order' where delivery_id = p_delivery; return jsonb_build_object('applied', false, 'reason', 'out of order'); end if;
      update public.ai_developer_github_link set status = v_new, status_source = 'claude_code_label', last_event_at = now() where id = l.id;
      if v_new = 'in_progress' and t.engineering_status = 'plan_approved' then update public.ai_developer_thread set engineering_status = 'in_progress', updated_at = now() where id = l.thread_id; end if;
      insert into public.ai_developer_message (thread_id, author_kind, kind, body)
      values (l.thread_id, 'system', 'status', 'GitHub: ' || case v_new when 'accepted' then 'Assignment accepted' when 'investigating' then 'Investigating' when 'needs_info' then 'Waiting for clarification'
                                                        when 'plan_proposed' then 'Plan proposed' else 'Development underway' end || ' (label set by the Claude Code run on issue #' || l.issue_number || ').');
    end if;

  elsif k = 'issue_closed' then
    if not (v_agent or v_issuer) then update public.ai_developer_github_event set reason = 'sender not authorised' where delivery_id = p_delivery; return jsonb_build_object('applied', false, 'reason', 'sender not authorised'); end if;
    update public.ai_developer_github_link set issue_state = 'closed', status = case when status = 'sent' then 'closed' else status end, status_source = case when status = 'sent' then 'github_issue' else status_source end, last_event_at = now() where id = l.id;
    insert into public.ai_developer_message (thread_id, author_kind, kind, body) values (l.thread_id, 'system', 'status', 'GitHub: issue #' || l.issue_number || ' was closed.');
  elsif k = 'issue_reopened' then
    if not (v_agent or v_issuer) then update public.ai_developer_github_event set reason = 'sender not authorised' where delivery_id = p_delivery; return jsonb_build_object('applied', false, 'reason', 'sender not authorised'); end if;
    update public.ai_developer_github_link set issue_state = 'open', last_event_at = now() where id = l.id;

  elsif k = 'issue_edited' then
    if coalesce((p_summary->>'edited_body')::boolean, false) and not v_issuer then
      update public.ai_developer_github_link set issue_modified = true, last_event_at = now() where id = l.id;
      insert into public.ai_developer_message (thread_id, author_kind, kind, body) values (l.thread_id, 'system', 'status',
        'GitHub: the text of issue #' || l.issue_number || ' was edited after the CRM created it. The scheduled task verifies the integrity hash and will refuse an edited assignment; review the issue before relying on anything it does.');
    else update public.ai_developer_github_event set reason = 'edit ignored' where delivery_id = p_delivery; return jsonb_build_object('applied', false, 'reason', 'edit ignored'); end if;

  elsif k = 'issue_comment' then
    v_kind := p_summary->>'comment_kind';
    if not v_agent then update public.ai_developer_github_event set reason = 'sender not authorised' where delivery_id = p_delivery; return jsonb_build_object('applied', false, 'reason', 'sender not authorised'); end if;
    if v_kind not in ('plan', 'question', 'finding') or p_summary->>'comment_text' is null then update public.ai_developer_github_event set reason = 'comment not tracked' where delivery_id = p_delivery; return jsonb_build_object('applied', false, 'reason', 'comment not tracked'); end if;
    v_text := p_summary->>'comment_text';
    if substring(split_part(v_text, E'\n', 1) from 'ref=([0-9a-f-]{36})') is distinct from l.ref::text then
      update public.ai_developer_github_event set reason = 'reference mismatch' where delivery_id = p_delivery; return jsonb_build_object('applied', false, 'reason', 'reference mismatch'); end if;
    if l.status = 'reserved' then delete from public.ai_developer_github_event where delivery_id = p_delivery; return jsonb_build_object('applied', false, 'reason', 'deferred: assignment still being created'); end if;
    if l.status in ('superseded', 'failed', 'closed') then update public.ai_developer_github_event set reason = 'assignment not active' where delivery_id = p_delivery; return jsonb_build_object('applied', false, 'reason', 'assignment not active'); end if;
    -- hidden HTML comments and invisible / bidi characters are removed before the text is stored or shown
    v_body := left(public.ai_developer_redact(btrim(regexp_replace(regexp_replace(substring(v_text from position(E'\n' in v_text) + 1), '<!--.*?-->', '', 'g'), '[\u200b-\u200f\u202a-\u202e\u2060-\u206f\ufeff]', '', 'g'))), 7800);
    if length(btrim(v_body)) = 0 then update public.ai_developer_github_event set reason = 'empty comment' where delivery_id = p_delivery; return jsonb_build_object('applied', false, 'reason', 'empty comment'); end if;
    -- One GitHub comment becomes at most ONE message, whichever path delivers it (webhook, redelivery, replay, or "Refresh from GitHub"):
    -- the comment id is the idempotency key. Its text is never updated afterwards (edits are not imported), so an approved plan stays exactly as approved.
    v_cid := case when (p_summary->>'comment_id') ~ '^[0-9]{1,15}$' then (p_summary->>'comment_id')::bigint else null end;
    if v_cid is null then update public.ai_developer_github_event set reason = 'no comment id' where delivery_id = p_delivery; return jsonb_build_object('applied', false, 'reason', 'no comment id'); end if;
    insert into public.ai_developer_message (thread_id, author_kind, kind, body, github_comment_id) values (l.thread_id, 'claude_code', v_kind, v_body, v_cid)
      on conflict (github_comment_id) where github_comment_id is not null do nothing;
    get diagnostics v_rows = row_count;
    if v_rows = 0 then update public.ai_developer_github_event set reason = 'comment already imported' where delivery_id = p_delivery; return jsonb_build_object('applied', false, 'reason', 'comment already imported'); end if;
    if v_kind = 'plan' then
      update public.ai_developer_github_link set status = 'plan_proposed', status_source = 'claude_code_comment', last_event_at = now() where id = l.id and public.ai_dev_gh_rank('plan_proposed') >= public.ai_dev_gh_rank(status);
      update public.ai_developer_thread set updated_at = now(),
        engineering_status = case when engineering_status in ('discussing', 'needs_clarification', 'plan_proposed', 'plan_approved') then 'plan_proposed' else engineering_status end,
        approved_plan_message_id = case when engineering_status = 'plan_approved' then null else approved_plan_message_id end,
        approved_plan_sha256 = case when engineering_status = 'plan_approved' then null else approved_plan_sha256 end,
        plan_approved_at = case when engineering_status = 'plan_approved' then null else plan_approved_at end where id = l.thread_id;
    elsif v_kind = 'question' then
      update public.ai_developer_github_link set status = 'needs_info', status_source = 'claude_code_comment', last_event_at = now() where id = l.id and public.ai_dev_gh_rank('needs_info') >= public.ai_dev_gh_rank(status);
      update public.ai_developer_thread set updated_at = now(), engineering_status = case when engineering_status in ('discussing', 'plan_proposed') then 'needs_clarification' else engineering_status end where id = l.thread_id;
    end if;

  elsif k = 'pr' then
    if not v_agent then update public.ai_developer_github_event set reason = 'sender not authorised' where delivery_id = p_delivery; return jsonb_build_object('applied', false, 'reason', 'sender not authorised'); end if;
    if l.status = 'reserved' then delete from public.ai_developer_github_event where delivery_id = p_delivery; return jsonb_build_object('applied', false, 'reason', 'deferred: assignment still being created'); end if;
    if l.status in ('superseded', 'failed') then update public.ai_developer_github_event set reason = 'assignment not active' where delivery_id = p_delivery; return jsonb_build_object('applied', false, 'reason', 'assignment not active'); end if;
    if l.pr_number is not null and l.pr_number <> v_pr then update public.ai_developer_github_event set reason = 'different pull request' where delivery_id = p_delivery; return jsonb_build_object('applied', false, 'reason', 'different pull request'); end if;
    if (p_summary->>'pr_url') !~ '^https://github\.com/acts2man/facility-flow-desk/pull/[0-9]{1,7}$' then update public.ai_developer_github_event set reason = 'bad pull request url' where delivery_id = p_delivery; return jsonb_build_object('applied', false, 'reason', 'bad pull request url'); end if;
    update public.ai_developer_github_link set pr_number = v_pr, pr_url = p_summary->>'pr_url', pr_draft = coalesce((p_summary->>'pr_draft')::boolean, false),
           pr_merged = coalesce((p_summary->>'pr_merged')::boolean, false),
           tests_state = case when pr_head_sha is distinct from nullif(p_summary->>'pr_head_sha', '') then 'none' else tests_state end,
           policy_state = case when pr_head_sha is distinct from nullif(p_summary->>'pr_head_sha', '') then 'none' else policy_state end,
           pr_head_sha = nullif(p_summary->>'pr_head_sha', ''),
           status = case when coalesce(p_summary->>'pr_state', '') = 'open' then 'pr_ready'
                         when coalesce(p_summary->>'pr_state', '') = 'closed' then 'closed' else status end,
           status_source = case when coalesce(p_summary->>'pr_state', '') in ('open', 'closed') then 'github_pull_request' else status_source end, last_event_at = now()
     where id = l.id;
    if l.pr_number is null and coalesce(p_summary->>'pr_state', '') = 'open' then
      insert into public.ai_developer_message (thread_id, author_kind, kind, body) values (l.thread_id, 'system', 'status',
        'GitHub: Draft PR ready - ' || (p_summary->>'pr_url') || case when coalesce((p_summary->>'pr_draft')::boolean, false) then '' else ' (NOTE: it is not marked as a draft)' end || '. Verified by GitHub. Review it there; the CRM never merges or deploys.');
      if t.engineering_status in ('plan_approved', 'in_progress') then
        update public.ai_developer_thread set draft_pr_url = p_summary->>'pr_url', engineering_status = 'pr_open', updated_at = now() where id = l.thread_id;
      end if;
    end if;
    if coalesce(p_summary->>'pr_state', '') = 'closed' and not coalesce((p_summary->>'pr_merged')::boolean, false) and l.status <> 'closed' then
      insert into public.ai_developer_message (thread_id, author_kind, kind, body) values (l.thread_id, 'system', 'status', 'GitHub: the pull request was closed WITHOUT being merged. No change from it is on main. Send a follow-up if the work should continue.');
    end if;
    if coalesce((p_summary->>'pr_merged')::boolean, false) and not l.pr_merged then
      insert into public.ai_developer_message (thread_id, author_kind, kind, body) values (l.thread_id, 'system', 'status', 'GitHub: the pull request was merged on GitHub (by a person with access). Nothing here deploys it; check Netlify and Supabase.');
    end if;

  elsif k = 'check' then
    if coalesce(p_summary->>'check_app', '') <> 'github-actions' then update public.ai_developer_github_event set reason = 'check not from GitHub Actions' where delivery_id = p_delivery; return jsonb_build_object('applied', false, 'reason', 'check not from GitHub Actions'); end if;
    if p_summary->>'check_name' = 'care-hub tests (vitest and build)' then
      v_new := case p_summary->>'check_conclusion' when 'success' then 'passed' when 'failure' then 'failed' when 'timed_out' then 'failed' else null end;
      if v_new is null then update public.ai_developer_github_event set reason = 'check inconclusive' where delivery_id = p_delivery; return jsonb_build_object('applied', false, 'reason', 'check inconclusive'); end if;
      update public.ai_developer_github_link set tests_state = v_new, last_event_at = now() where id = l.id;
      insert into public.ai_developer_message (thread_id, author_kind, kind, body) values (l.thread_id, 'system', 'status', 'GitHub: tests ' || case v_new when 'passed' then 'passed' else 'FAILED' end || ' on the pull request (GitHub Actions check "care-hub tests", verified by GitHub).');
    elsif p_summary->>'check_name' = 'care-hub protected-code review required (fails when protected files change)' then
      v_new := case p_summary->>'check_conclusion' when 'success' then 'clean' when 'failure' then 'protected' else null end;
      if v_new is null then update public.ai_developer_github_event set reason = 'check inconclusive' where delivery_id = p_delivery; return jsonb_build_object('applied', false, 'reason', 'check inconclusive'); end if;
      -- sticky: once the policy check reported 'protected' for this head commit, a later 'clean' (e.g. from a look-alike job in the pull request) cannot undo it
      update public.ai_developer_github_link set policy_state = case when policy_state = 'protected' then 'protected' else v_new end, protected_review_required = protected_review_required or v_new = 'protected', last_event_at = now() where id = l.id;
      if v_new = 'protected' then
        update public.ai_developer_thread set protected_review = true, updated_at = now() where id = l.thread_id;
        insert into public.ai_developer_message (thread_id, author_kind, kind, body) values (l.thread_id, 'system', 'status', 'GitHub: Requires protected-code review - the pull request changes protected files (GitHub Actions check, verified by GitHub). A person must review every line before any merge.');
      end if;
    else update public.ai_developer_github_event set reason = 'check not tracked' where delivery_id = p_delivery; return jsonb_build_object('applied', false, 'reason', 'check not tracked'); end if;
  else
    update public.ai_developer_github_event set reason = 'event not tracked' where delivery_id = p_delivery; return jsonb_build_object('applied', false, 'reason', 'event not tracked');
  end if;
  update public.ai_developer_github_event set applied = true where delivery_id = p_delivery;
  return jsonb_build_object('applied', true, 'link_id', l.id);
end $$;


revoke all on function public.ai_dev_gh_apply_event(text, text, text, jsonb) from public, anon, authenticated;
do $$ begin
  if exists (select 1 from pg_roles where rolname = 'service_role') then
    grant execute on function public.ai_dev_gh_apply_event(text, text, text, jsonb) to service_role;
  end if;
end $$;
