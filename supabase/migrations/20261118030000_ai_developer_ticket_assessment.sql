-- AI Developer: autonomous ticket assessment (Stage B of the autonomous engineering work).
--
-- WHAT CHANGES. Until now a support ticket became engineering work only when an administrator opened a thread, read the ticket,
-- and wrote the assignment themselves. The legacy AI triage (support_ticket.ai_diagnosis) guessed a classification from the
-- ticket's wording alone and routinely dismissed real gaps as how-to questions: TKT-01067 ("How to add new lead when they was
-- once a resident") was recorded as "a how-to/process question ... no specific case to diagnose", when the actual behaviour is
-- that guard_duplicate_person REFUSES the insert for a returning resident unless duplicate_override_reason is set. A ticket must
-- not be dismissed because its author lacks technical vocabulary.
--
-- So: an eligible ticket now becomes an ASSESSMENT ASSIGNMENT on its own. The Claude Code run reads the ticket, investigates the
-- actual implementation with the knowledge system (docs/agent/KNOWLEDGE_SYSTEM.md) and answers with a structured assessment:
-- what the user is trying to achieve, which of bug / missing feature / data problem / configuration problem / training request /
-- workflow conflict / incomplete requirements it is, which modules and tables are involved, the cross-module regression risks,
-- and the engineering requirements plus acceptance criteria. That assessment - not the earlier triage - is the engineering
-- evidence for the ticket.
--
-- WHAT DOES NOT CHANGE.
--   * No implementation is dispatched from here. An assessment is a READ: Stage C decides what, if anything, is built, and
--     protected work (billing, payroll, access control, resident data, database, CI, agent config) still ends at a human.
--   * support_ticket, ticket_message and the user-facing support chat are untouched; the legacy ai_diagnosis is kept as history
--     and is simply no longer treated as engineering evidence.
--   * Nothing here merges, deploys, or widens anyone's access. Every new function is service-role only except two
--     administrator controls, and the assessment table is read-only to the thread's owner.
--   * The switch (assess_enabled) is OFF by default and the daily cap is small: nothing starts until an administrator says so.
--
-- VERSION. The live ledger already holds 20261118020000 (PR #1054), which is ahead of the wall clock, so this file is stamped
-- after it as CLAUDE.md section 0A rule 3 requires (a pending file older than the newest applied version is refused).

-- 1. Switches and limits -------------------------------------------------------------------------------------------------
alter table public.ai_developer_github_config
  add column if not exists assess_enabled boolean not null default false,
  add column if not exists assess_max_per_day integer not null default 6,
  add column if not exists assess_min_age_minutes integer not null default 10,
  add column if not exists assess_lookback_days integer not null default 45;

do $$ begin
  if not exists (select 1 from pg_constraint where conname = 'ai_developer_github_config_assess_limits_check') then
    alter table public.ai_developer_github_config add constraint ai_developer_github_config_assess_limits_check
      check (assess_max_per_day between 0 and 50 and assess_min_age_minutes between 0 and 10080 and assess_lookback_days between 1 and 365);
  end if;
end $$;

-- 2. A thread may be created by the system, may be in an "assessed" state, and there is at most one per ticket -------------
alter table public.ai_developer_thread drop constraint if exists ai_developer_thread_source_check;
alter table public.ai_developer_thread add constraint ai_developer_thread_source_check check (source in ('ticket', 'direct', 'ticket_auto'));

-- When a ticket's own text cannot be sent to GitHub (the fail-closed content scan found something that still looks personal or
-- financial after redaction), the dispatcher records that here rather than retrying every run. An administrator clears it.
alter table public.ai_developer_thread
  add column if not exists assess_blocked_at timestamptz,
  add column if not exists assess_blocked_reason text;

alter table public.ai_developer_thread drop constraint if exists ai_developer_thread_engineering_status_check;
alter table public.ai_developer_thread add constraint ai_developer_thread_engineering_status_check check (engineering_status in
  ('discussing', 'needs_clarification', 'assessed', 'plan_proposed', 'plan_approved', 'in_progress', 'pr_open', 'closed'));

-- Dedupe, structurally: two threads for one ticket would mean two assessments and two assignments for the same problem.
-- (Checked first: the live table has no duplicates today, so this cannot fail on existing rows.)
create unique index if not exists ai_developer_thread_one_per_ticket on public.ai_developer_thread (ticket_id) where ticket_id is not null;

-- A system-opened ticket thread must carry its ticket. The 'ticket' and 'direct' halves are left exactly as they were, so no
-- existing row can be invalidated by this (a 'ticket' thread whose ticket was deleted keeps its ON DELETE SET NULL null).
alter table public.ai_developer_thread drop constraint if exists ai_developer_thread_source_consistent;
alter table public.ai_developer_thread add constraint ai_developer_thread_source_consistent
  check ((source = 'ticket') or (source = 'ticket_auto' and ticket_id is not null) or (ticket_id is null and request_text is not null));

-- 3. An assignment can be an assessment, and a message can be one -------------------------------------------------------
alter table public.ai_developer_github_link drop constraint if exists ai_developer_github_link_kind_check;
alter table public.ai_developer_github_link add constraint ai_developer_github_link_kind_check check (kind in ('initial', 'followup', 'implement', 'assess'));

alter table public.ai_developer_github_link drop constraint if exists ai_developer_github_link_status_check;
alter table public.ai_developer_github_link add constraint ai_developer_github_link_status_check check (status in
  ('reserved', 'sent', 'accepted', 'investigating', 'needs_info', 'assessed', 'plan_proposed', 'in_progress', 'pr_ready', 'closed', 'failed', 'superseded'));

alter table public.ai_developer_message drop constraint if exists ai_developer_message_kind_check;
alter table public.ai_developer_message add constraint ai_developer_message_kind_check check (kind in ('message', 'question', 'plan', 'finding', 'result', 'status', 'assessment'));

-- 'assessed' ranks with 'plan_proposed': the run has reported back, but no plan has been approved and nothing is underway.
create or replace function public.ai_dev_gh_rank(p_status text) returns integer language sql immutable as $$
  select case p_status when 'sent' then 0 when 'accepted' then 1 when 'investigating' then 2 when 'needs_info' then 3
                       when 'assessed' then 3 when 'plan_proposed' then 3 when 'in_progress' then 4 when 'pr_ready' then 5 else -1 end
$$;
revoke all on function public.ai_dev_gh_rank(text) from public, anon, authenticated;

-- 4. The assessment itself ----------------------------------------------------------------------------------------------
create table if not exists public.ai_developer_assessment (
  id uuid primary key default gen_random_uuid(),
  thread_id uuid not null unique references public.ai_developer_thread(id) on delete cascade,
  ticket_id uuid references public.support_ticket(id) on delete set null,
  link_id uuid references public.ai_developer_github_link(id) on delete set null,
  message_id bigint,
  -- What the person who filed the ticket is trying to achieve, in their terms. Not a restatement of the subject.
  intent text not null check (length(btrim(intent)) between 10 and 600),
  -- Deliberately wider than the legacy triage taxonomy: a training request, a workflow conflict and an incomplete requirement
  -- are different things and must not be collapsed into "user_question".
  classification text not null check (classification in
    ('bug', 'missing_feature', 'data_problem', 'configuration_problem', 'training_request', 'workflow_conflict', 'incomplete_requirements', 'needs_info')),
  recommendation text not null check (recommendation in ('code_change', 'data_change', 'config_change', 'training_reply', 'needs_info', 'no_action')),
  protected_area boolean not null default false,
  confidence text not null default 'low' check (confidence in ('high', 'medium', 'low')),
  modules text[] not null default '{}' check (cardinality(modules) <= 10),
  tables text[] not null default '{}' check (cardinality(tables) <= 20),
  requirements text[] not null default '{}' check (cardinality(requirements) <= 12),
  acceptance_criteria text[] not null default '{}' check (cardinality(acceptance_criteria) <= 12),
  cross_module_risks text[] not null default '{}' check (cardinality(cross_module_risks) <= 12),
  regression_tests text[] not null default '{}' check (cardinality(regression_tests) <= 12),
  questions text[] not null default '{}' check (cardinality(questions) <= 6),
  evidence text[] not null default '{}' check (cardinality(evidence) <= 20),
  summary text check (summary is null or length(summary) <= 2000),
  revision integer not null default 1,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);
create index if not exists ai_developer_assessment_ticket on public.ai_developer_assessment (ticket_id);
alter table public.ai_developer_assessment enable row level security;
drop policy if exists ai_developer_assessment_owner_select on public.ai_developer_assessment;
create policy ai_developer_assessment_owner_select on public.ai_developer_assessment for select to authenticated
  using (exists (select 1 from public.ai_developer_thread t where t.id = thread_id and t.created_by = auth.uid()));
revoke all on public.ai_developer_assessment from public, anon, authenticated;
grant select on public.ai_developer_assessment to authenticated;

-- 5. Reading the structured block, strictly ------------------------------------------------------------------------------
-- Why a separate function: the reducer must be able to REFUSE an assessment it cannot read, and the refusal reason has to be
-- specific enough for a person to act on. Returns null when the block is acceptable, otherwise the reason it is not.
create or replace function public.ai_dev_assess_problem(p_json jsonb) returns text language plpgsql immutable as $$
declare v_arrays text[] := array['modules', 'tables', 'requirements', 'acceptance_criteria', 'cross_module_risks', 'regression_tests', 'questions', 'evidence']; a text;
begin
  if p_json is null or jsonb_typeof(p_json) <> 'object' then return 'no JSON object found'; end if;
  if coalesce(length(btrim(p_json->>'intent')), 0) < 10 then return 'intent is missing or too short'; end if;
  if length(p_json->>'intent') > 600 then return 'intent is longer than 600 characters'; end if;
  if coalesce(p_json->>'classification', '') not in ('bug', 'missing_feature', 'data_problem', 'configuration_problem', 'training_request', 'workflow_conflict', 'incomplete_requirements', 'needs_info')
    then return 'classification is not one of the eight allowed values'; end if;
  if coalesce(p_json->>'recommendation', '') not in ('code_change', 'data_change', 'config_change', 'training_reply', 'needs_info', 'no_action')
    then return 'recommendation is not one of the six allowed values'; end if;
  if coalesce(p_json->>'confidence', 'low') not in ('high', 'medium', 'low') then return 'confidence must be high, medium or low'; end if;
  if (p_json->>'protected_area') is not null and (p_json->>'protected_area') not in ('true', 'false') then return 'protected_area must be true or false'; end if;
  foreach a in array v_arrays loop
    if p_json ? a and jsonb_typeof(p_json->a) <> 'array' then return a || ' must be an array of strings'; end if;
    if p_json ? a and exists (select 1 from jsonb_array_elements(p_json->a) e where jsonb_typeof(e) <> 'string') then return a || ' must contain strings only'; end if;
  end loop;
  -- A code change with no acceptance criteria is not actionable, which is the whole point of the assessment.
  if coalesce(p_json->>'recommendation', '') = 'code_change' and coalesce(jsonb_array_length(p_json->'acceptance_criteria'), 0) = 0
    then return 'a code_change recommendation needs at least one acceptance criterion'; end if;
  if coalesce(p_json->>'recommendation', '') = 'needs_info' and coalesce(jsonb_array_length(p_json->'questions'), 0) = 0
    then return 'a needs_info recommendation needs at least one question'; end if;
  return null;
end $$;

create or replace function public.ai_dev_assess_strings(p_arr jsonb, p_max_items integer, p_max_len integer) returns text[] language sql immutable as $$
  select coalesce(array_agg(left(public.ai_developer_redact(btrim(e)), p_max_len)) filter (where btrim(e) <> ''), '{}')
    from (select e from jsonb_array_elements_text(case when jsonb_typeof(p_arr) = 'array' then p_arr else '[]'::jsonb end) e limit p_max_items) s
$$;
-- Who owns a thread nobody opened by hand. The same predicate ai_developer_is_admin() uses, so the owner of an autonomous
-- thread is always someone who can actually see and act on it; the oldest active administrator, so the choice is stable.
create or replace function public.ai_dev_assess_owner() returns uuid language sql stable security definer set search_path = public, pg_temp as $$
  select up.id from public.user_profile up where up.role = 'admin' and coalesce(up.is_active, false) order by up.id limit 1
$$;

revoke all on function public.ai_dev_assess_problem(jsonb), public.ai_dev_assess_strings(jsonb, integer, integer), public.ai_dev_assess_owner() from public, anon, authenticated;
create or replace function public.ai_dev_gh_apply_event(p_delivery text, p_event text, p_action text, p_summary jsonb) returns jsonb
language plpgsql security definer set search_path = public, pg_temp as $$
declare
  c public.ai_developer_github_config%rowtype; l public.ai_developer_github_link%rowtype; t public.ai_developer_thread%rowtype;
  k text := p_summary->>'kind'; v_sender text := lower(coalesce(p_summary->>'sender', ''));
  v_cid bigint; v_agent boolean; v_issuer boolean; v_issue integer; v_pr integer; v_new text; v_text text; v_rows integer; v_msg text; v_body text; v_kind text;
  v_json jsonb; v_bad text; v_mid bigint;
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
      if v_new = 'in_progress' and t.engineering_status in ('plan_approved', 'discussing', 'needs_clarification') then update public.ai_developer_thread set engineering_status = 'in_progress', updated_at = now() where id = l.thread_id; end if;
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
    if v_kind not in ('plan', 'question', 'finding', 'result', 'assessment') or p_summary->>'comment_text' is null then update public.ai_developer_github_event set reason = 'comment not tracked' where delivery_id = p_delivery; return jsonb_build_object('applied', false, 'reason', 'comment not tracked'); end if;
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
      on conflict (github_comment_id) where github_comment_id is not null do nothing
      returning id into v_mid;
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
    elsif v_kind = 'assessment' then
      -- The structured block is the only part acted on. Its prose is already stored as the message above; this reads the facts the
      -- CRM will route on, and REFUSES anything it cannot read rather than guessing an intent for a ticket.
      begin v_json := (substring(v_text from '```json care-hub-assessment\s*([\s\S]*?)```'))::jsonb; exception when others then v_json := null; end;
      v_bad := public.ai_dev_assess_problem(v_json);
      if v_bad is not null then
        insert into public.ai_developer_message (thread_id, author_kind, kind, body) values (l.thread_id, 'system', 'status',
          'GitHub: an assessment comment arrived on issue #' || l.issue_number || ' but its structured block could not be read (' || v_bad || '). The text above is stored as written; nothing was routed from it. A person should read it.');
      else
        insert into public.ai_developer_assessment as a
          (thread_id, ticket_id, link_id, message_id, intent, classification, recommendation, protected_area, confidence,
           modules, tables, requirements, acceptance_criteria, cross_module_risks, regression_tests, questions, evidence, summary)
        values (l.thread_id, t.ticket_id, l.id, v_mid,
          left(public.ai_developer_redact(v_json->>'intent'), 600),
          v_json->>'classification', v_json->>'recommendation',
          coalesce((v_json->>'protected_area')::boolean, false), coalesce(v_json->>'confidence', 'low'),
          public.ai_dev_assess_strings(v_json->'modules', 10, 60), public.ai_dev_assess_strings(v_json->'tables', 20, 63),
          public.ai_dev_assess_strings(v_json->'requirements', 12, 400), public.ai_dev_assess_strings(v_json->'acceptance_criteria', 12, 400),
          public.ai_dev_assess_strings(v_json->'cross_module_risks', 12, 400), public.ai_dev_assess_strings(v_json->'regression_tests', 12, 300),
          public.ai_dev_assess_strings(v_json->'questions', 6, 300), public.ai_dev_assess_strings(v_json->'evidence', 20, 200),
          left(public.ai_developer_redact(v_json->>'summary'), 2000))
        on conflict (thread_id) do update set
          ticket_id = excluded.ticket_id, link_id = excluded.link_id, message_id = excluded.message_id, intent = excluded.intent,
          classification = excluded.classification, recommendation = excluded.recommendation, protected_area = excluded.protected_area,
          confidence = excluded.confidence, modules = excluded.modules, tables = excluded.tables, requirements = excluded.requirements,
          acceptance_criteria = excluded.acceptance_criteria, cross_module_risks = excluded.cross_module_risks,
          regression_tests = excluded.regression_tests, questions = excluded.questions, evidence = excluded.evidence,
          summary = excluded.summary, revision = a.revision + 1, updated_at = now();
        update public.ai_developer_github_link set status = case when public.ai_dev_gh_rank('plan_proposed') >= public.ai_dev_gh_rank(status) then 'assessed' else status end,
               status_source = 'claude_code_comment', last_event_at = now() where id = l.id;
        update public.ai_developer_thread set updated_at = now(),
               protected_review = protected_review or coalesce((v_json->>'protected_area')::boolean, false),
               engineering_status = case when engineering_status in ('discussing', 'needs_clarification', 'assessed') then
                 case when v_json->>'recommendation' = 'needs_info' then 'needs_clarification' else 'assessed' end else engineering_status end
         where id = l.thread_id;
        insert into public.ai_developer_message (thread_id, author_kind, kind, body) values (l.thread_id, 'system', 'status',
          'GitHub: assessment recorded from issue #' || l.issue_number || ' - ' || (v_json->>'classification') || ', recommended: ' || (v_json->>'recommendation')
          || case when coalesce((v_json->>'protected_area')::boolean, false) then ', PROTECTED area (a person decides what happens next)' else '' end
          || '. This assessment, not the earlier AI triage, is the engineering evidence for this ticket.');
      end if;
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
      if t.engineering_status in ('plan_approved', 'in_progress', 'discussing', 'needs_clarification') then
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

-- 6. The dispatcher's half: candidates, prepare, reserve (service role only) --------------------------------------------
-- A ticket is a candidate when: the switch is on, the handoff is on, the ticket is still live, it is old enough that the
-- reporter has had a chance to add detail, it has no assessment yet, and no assessment assignment is already in flight.
-- Deliberately NOT a filter: the ticket's wording. Guessing "this is just a how-to" from the subject is the failure this
-- replaces, so eligibility is about state, and the assessment itself decides what kind of request it is.
create or replace function public.ai_dev_assess_candidates(p_limit integer default 3) returns jsonb
language plpgsql stable security definer set search_path = public, pg_temp as $$
declare c public.ai_developer_github_config%rowtype; v_today_start timestamptz; v_used integer;
begin
  select * into c from public.ai_developer_github_config where id;
  if not c.enabled then return jsonb_build_object('candidates', '[]'::jsonb, 'reason', 'the GitHub handoff is switched off'); end if;
  if not c.assess_enabled then return jsonb_build_object('candidates', '[]'::jsonb, 'reason', 'automatic ticket assessment is switched off'); end if;
  v_today_start := ((now() at time zone 'America/Los_Angeles')::date)::timestamp at time zone 'America/Los_Angeles';
  select count(*) into v_used from public.ai_developer_github_link where kind = 'assess' and created_at >= v_today_start;
  if v_used >= c.assess_max_per_day then return jsonb_build_object('candidates', '[]'::jsonb, 'reason', format('the daily assessment limit (%s) is already used', c.assess_max_per_day)); end if;
  return jsonb_build_object('limit_left', c.assess_max_per_day - v_used, 'candidates', coalesce((
    select jsonb_agg(jsonb_build_object(
             'ticket_id', tk.id, 'ticket_number', tk.ticket_number, 'subject', public.ai_developer_redact(tk.subject),
             'category', tk.category, 'status', tk.status, 'created_at', tk.created_at,
             'legacy_module_id', tk.ai_diagnosis->'engineering'->>'module_id',
             'legacy_classification', tk.ai_diagnosis->'engineering'->>'classification',
             'thread_id', th.id) order by tk.created_at)
      from public.support_ticket tk
      left join public.ai_developer_thread th on th.ticket_id = tk.id
     where coalesce(tk.status, 'open') in ('open', 'in_progress')
       and tk.created_at > now() - make_interval(days => c.assess_lookback_days)
       and tk.created_at < now() - make_interval(mins => c.assess_min_age_minutes)
       and not exists (select 1 from public.ai_developer_assessment a where a.ticket_id = tk.id)
       -- A thread that already has a plan, an implementation or a pull request has engineering evidence: assessing it again
       -- would duplicate work a person is already acting on. Only an untouched thread (or none at all) is a candidate.
       and (th.id is null or (th.engineering_status in ('discussing', 'needs_clarification') and th.assess_blocked_at is null
             and not exists (select 1 from public.ai_developer_assessment a where a.thread_id = th.id)
             and not exists (select 1 from public.ai_developer_github_link l where l.thread_id = th.id
                               and l.status in ('reserved', 'sent', 'accepted', 'investigating', 'needs_info', 'assessed', 'plan_proposed', 'in_progress', 'pr_ready'))))
     limit greatest(0, least(coalesce(p_limit, 3), c.assess_max_per_day - v_used))), '[]'::jsonb));
end $$;

-- Create (or find) the system-owned thread for a ticket and return the same shape ai_developer_github_prepare returns, so the
-- bridge assembles an assessment issue with exactly the same redaction and scanning code path as an administrator's assignment.
create or replace function public.ai_dev_assess_prepare(p_ticket_id uuid) returns jsonb
language plpgsql security definer set search_path = public, pg_temp as $$
declare c public.ai_developer_github_config%rowtype; tk public.support_ticket%rowtype; t public.ai_developer_thread%rowtype; v_owner uuid; v_seq integer;
begin
  select * into c from public.ai_developer_github_config where id;
  if not c.enabled or not c.assess_enabled then raise exception 'automatic ticket assessment is switched off' using errcode = 'P0001'; end if;
  select * into tk from public.support_ticket where id = p_ticket_id;
  if not found then raise exception 'unknown ticket' using errcode = 'P0002'; end if;
  if coalesce(tk.status, 'open') not in ('open', 'in_progress') then raise exception 'ticket % is %, so it is not assessed', tk.ticket_number, tk.status using errcode = 'P0001'; end if;
  if not pg_try_advisory_xact_lock(hashtextextended(p_ticket_id::text, 20261118)) then raise exception 'another assessment of this ticket is being prepared' using errcode = 'P0001'; end if;

  select * into t from public.ai_developer_thread where ticket_id = p_ticket_id;
  if not found then
    -- An autonomous thread belongs to the platform owner: they are the one person who must see it in /ai-developer, and the
    -- overview is scoped by created_by. The dispatcher has no session of its own.
    v_owner := public.ai_dev_assess_owner();
    if v_owner is null then raise exception 'no active platform administrator to own the assessment' using errcode = 'P0001'; end if;
    insert into public.ai_developer_thread (ticket_id, title, module_id, source, engineering_status, created_by)
    values (p_ticket_id, left(coalesce(tk.ticket_number, 'Ticket') || ': ' || coalesce(nullif(btrim(tk.subject), ''), 'support ticket'), 200),
            case when (tk.ai_diagnosis->'engineering'->>'module_id') ~ '^[a-z][a-z0-9_]{1,40}$' then tk.ai_diagnosis->'engineering'->>'module_id' end,
            'ticket_auto', 'discussing', v_owner)
    returning * into t;
    insert into public.ai_developer_message (thread_id, author_kind, kind, body) values (t.id, 'system', 'status',
      'Opened automatically for ' || coalesce(tk.ticket_number, 'a support ticket') || '. The AI Developer will read the ticket, investigate the code behind it and post an assessment: what the reporter is trying to achieve, what kind of request it is, which modules and tables are involved, the regression risks, and the requirements with acceptance criteria. The earlier AI triage is history, not evidence.');
  end if;
  if exists (select 1 from public.ai_developer_assessment a where a.thread_id = t.id) then raise exception 'this ticket already has an assessment' using errcode = 'P0001'; end if;
  if t.engineering_status not in ('discussing', 'needs_clarification') then
    raise exception 'thread % is %, so a person is already acting on it', t.id, t.engineering_status using errcode = 'P0001'; end if;
  select coalesce(max(seq), 0) + 1 into v_seq from public.ai_developer_github_link where thread_id = t.id;
  if v_seq > 50 then raise exception 'this thread has too many assignments' using errcode = 'P0001'; end if;
  return jsonb_build_object(
    'seq', v_seq, 'kind', 'assess', 'thread_id', t.id,
    'thread', jsonb_build_object('id', t.id, 'title', public.ai_developer_redact(t.title), 'classification', t.classification,
                                 'module_id', t.module_id, 'protected_review', t.protected_review),
    'prior_issue', null,
    'context', public.ai_developer_thread_context_raw(t.id, true),
    'answers', '');
end $$;

-- Reserve the assessment assignment. Single-flight per thread, and the daily cap is enforced here too, so a dispatcher that
-- ignores the candidate list still cannot exceed it.
create or replace function public.ai_dev_assess_reserve(p_thread_id uuid, p_body_sha256 text) returns jsonb
language plpgsql security definer set search_path = public, pg_temp as $$
declare c public.ai_developer_github_config%rowtype; t public.ai_developer_thread%rowtype; l public.ai_developer_github_link%rowtype; v_seq integer; v_today_start timestamptz; v_used integer;
begin
  if p_body_sha256 !~ '^[0-9a-f]{64}$' then raise exception 'bad body hash' using errcode = '22023'; end if;
  select * into c from public.ai_developer_github_config where id;
  if not c.enabled or not c.assess_enabled then raise exception 'automatic ticket assessment is switched off' using errcode = 'P0001'; end if;
  select * into t from public.ai_developer_thread where id = p_thread_id for update;
  if not found then raise exception 'unknown thread' using errcode = 'P0002'; end if;
  if t.ticket_id is null then raise exception 'only a ticket thread is assessed automatically' using errcode = 'P0001'; end if;
  if t.engineering_status not in ('discussing', 'needs_clarification') then
    raise exception 'thread % is %, so a person is already acting on it', t.id, t.engineering_status using errcode = 'P0001'; end if;
  if exists (select 1 from public.ai_developer_assessment a where a.thread_id = t.id) then raise exception 'this thread already has an assessment' using errcode = 'P0001'; end if;
  select * into l from public.ai_developer_github_link where thread_id = p_thread_id
     and status in ('reserved', 'sent', 'accepted', 'investigating', 'needs_info', 'assessed', 'plan_proposed', 'in_progress', 'pr_ready') order by seq desc limit 1;
  if found then return jsonb_build_object('reused', true, 'link_id', l.id, 'ref', l.ref, 'seq', l.seq, 'status', l.status, 'issue_number', l.issue_number); end if;
  v_today_start := ((now() at time zone 'America/Los_Angeles')::date)::timestamp at time zone 'America/Los_Angeles';
  select count(*) into v_used from public.ai_developer_github_link where kind = 'assess' and created_at >= v_today_start;
  if v_used >= c.assess_max_per_day then raise exception 'the daily assessment limit (%) is already used', c.assess_max_per_day using errcode = 'P0001'; end if;
  select coalesce(max(seq), 0) + 1 into v_seq from public.ai_developer_github_link where thread_id = p_thread_id;
  insert into public.ai_developer_github_link (thread_id, seq, kind, body_sha256, created_by, protected_review_required)
  values (p_thread_id, v_seq, 'assess', p_body_sha256, t.created_by, t.protected_review)
  returning * into l;
  return jsonb_build_object('reused', false, 'link_id', l.id, 'ref', l.ref, 'seq', l.seq, 'status', l.status);
end $$;

-- The dispatcher could not send this ticket. Counts only: the reason never carries the text that tripped the scan.
create or replace function public.ai_dev_assess_block(p_thread_id uuid, p_reason text) returns void
language plpgsql security definer set search_path = public, pg_temp as $$
declare t public.ai_developer_thread%rowtype;
begin
  select * into t from public.ai_developer_thread where id = p_thread_id for update;
  if not found then raise exception 'unknown thread' using errcode = 'P0002'; end if;
  if t.assess_blocked_at is not null then return; end if;
  update public.ai_developer_thread set assess_blocked_at = now(), assess_blocked_reason = left(coalesce(p_reason, 'blocked'), 300), updated_at = now() where id = p_thread_id;
  insert into public.ai_developer_message (thread_id, author_kind, kind, body) values (p_thread_id, 'system', 'status',
    'The automatic assessment was NOT sent to GitHub: ' || left(coalesce(p_reason, 'blocked'), 300)
    || '. Nothing left the CRM. Edit the ticket text (or send the assignment by hand after reviewing it) and clear the block in /ai-developer.');
end $$;

-- 7. Administrator controls and reads ------------------------------------------------------------------------------------
create or replace function public.ai_developer_assess_unblock(p_thread_id uuid) returns void
language plpgsql security definer set search_path = public, pg_temp as $$
begin
  if not public.ai_developer_is_admin() then raise exception 'only an active platform administrator' using errcode = '42501'; end if;
  update public.ai_developer_thread set assess_blocked_at = null, assess_blocked_reason = null, updated_at = now()
   where id = p_thread_id and created_by = auth.uid();
  if not found then raise exception 'unknown thread' using errcode = 'P0002'; end if;
  insert into public.ai_developer_message (thread_id, author_kind, kind, body) values (p_thread_id, 'system', 'status',
    'An administrator cleared the assessment block; this ticket can be assessed again.');
end $$;
create or replace function public.ai_developer_assess_get_config() returns jsonb
language plpgsql stable security definer set search_path = public, pg_temp as $$
declare c public.ai_developer_github_config%rowtype; v_today_start timestamptz;
begin
  if not public.ai_developer_is_admin() then raise exception 'only an active platform administrator' using errcode = '42501'; end if;
  select * into c from public.ai_developer_github_config where id;
  v_today_start := ((now() at time zone 'America/Los_Angeles')::date)::timestamp at time zone 'America/Los_Angeles';
  return jsonb_build_object('handoff_enabled', c.enabled, 'assess_enabled', c.assess_enabled, 'assess_max_per_day', c.assess_max_per_day,
    'assess_min_age_minutes', c.assess_min_age_minutes, 'assess_lookback_days', c.assess_lookback_days,
    'used_today', (select count(*) from public.ai_developer_github_link where kind = 'assess' and created_at >= v_today_start),
    'waiting', (select count(*) from public.support_ticket tk left join public.ai_developer_thread th on th.ticket_id = tk.id
                 where coalesce(tk.status, 'open') in ('open', 'in_progress')
                   and not exists (select 1 from public.ai_developer_assessment a where a.ticket_id = tk.id)
                   and (th.id is null or th.engineering_status <> 'closed')));
end $$;

create or replace function public.ai_developer_assess_set_config(p_enabled boolean, p_max_per_day integer default null, p_min_age_minutes integer default null) returns jsonb
language plpgsql security definer set search_path = public, pg_temp as $$
begin
  if not public.ai_developer_is_admin() then raise exception 'only an active platform administrator' using errcode = '42501'; end if;
  update public.ai_developer_github_config set
    assess_enabled = coalesce(p_enabled, false),
    assess_max_per_day = coalesce(p_max_per_day, assess_max_per_day),
    assess_min_age_minutes = coalesce(p_min_age_minutes, assess_min_age_minutes),
    updated_by = auth.uid(), updated_at = now() where id;
  return public.ai_developer_assess_get_config();
end $$;

-- The assessment for one thread, for the engineering thread panel. Read-only; the table's RLS already scopes it, and this
-- function exists so the UI gets the same shape whether it reads one thread or the overview.
create or replace function public.ai_developer_assessment_get(p_thread_id uuid) returns jsonb
language plpgsql stable security definer set search_path = public, pg_temp as $$
declare a public.ai_developer_assessment%rowtype;
begin
  if not public.ai_developer_is_admin() then raise exception 'only an active platform administrator' using errcode = '42501'; end if;
  select * into a from public.ai_developer_assessment where thread_id = p_thread_id
    and exists (select 1 from public.ai_developer_thread t where t.id = p_thread_id and t.created_by = auth.uid());
  if not found then return null; end if;
  return jsonb_build_object('intent', a.intent, 'classification', a.classification, 'recommendation', a.recommendation,
    'protected_area', a.protected_area, 'confidence', a.confidence, 'modules', a.modules, 'tables', a.tables,
    'requirements', a.requirements, 'acceptance_criteria', a.acceptance_criteria, 'cross_module_risks', a.cross_module_risks,
    'regression_tests', a.regression_tests, 'questions', a.questions, 'evidence', a.evidence, 'summary', a.summary,
    'revision', a.revision, 'created_at', a.created_at, 'updated_at', a.updated_at, 'message_id', a.message_id);
end $$;

-- 8. Grants --------------------------------------------------------------------------------------------------------------
revoke all on function public.ai_dev_assess_candidates(integer), public.ai_dev_assess_prepare(uuid), public.ai_dev_assess_reserve(uuid, text),
  public.ai_dev_assess_block(uuid, text), public.ai_developer_assess_get_config(), public.ai_developer_assess_set_config(boolean, integer, integer),
  public.ai_developer_assessment_get(uuid), public.ai_developer_assess_unblock(uuid) from public, anon, authenticated;
grant execute on function public.ai_developer_assess_get_config(), public.ai_developer_assess_set_config(boolean, integer, integer),
  public.ai_developer_assessment_get(uuid), public.ai_developer_assess_unblock(uuid) to authenticated;
do $$ begin
  if exists (select 1 from pg_roles where rolname = 'service_role') then
    grant execute on function public.ai_dev_assess_candidates(integer), public.ai_dev_assess_prepare(uuid), public.ai_dev_assess_reserve(uuid, text), public.ai_dev_assess_block(uuid, text) to service_role;
  end if;
end $$;

-- 10. The dispatcher's schedule, registered INACTIVE ---------------------------------------------------------------------
-- Weekdays at 16:23 UTC (08:23 Pacific): outside the 14:50-16:00 UTC window where the daily jobs pile up, and on a minute
-- nothing else uses. It posts only the scheduler token from Vault - the token is never written into this file or the job body.
-- It stays INACTIVE until the owner turns it on:
--   select cron.alter_job((select jobid from cron.job where jobname = 'ai-dev-assess-tickets'), active := true);
do $$
declare v_jobid bigint;
begin
  if not exists (select 1 from pg_extension where extname = 'pg_cron') then
    raise notice 'pg_cron is not installed here - ai-dev-assess-tickets not scheduled';
    return;
  end if;
  if exists (select 1 from cron.job where jobname = 'ai-dev-assess-tickets') then
    perform cron.unschedule('ai-dev-assess-tickets');
  end if;
  v_jobid := cron.schedule('ai-dev-assess-tickets', '23 16 * * 1-5', $q$select net.http_post(
      url := 'https://ntkmjjfjlipdqxkykrtw.supabase.co/functions/v1/ai-dev-assess',
      headers := '{"Content-Type": "application/json"}'::jsonb,
      body := jsonb_build_object('cron_token', trim(both '<>' from (select decrypted_secret from vault.decrypted_secrets where name = 'timesheet_cron_token')), 'limit', 2),
      timeout_milliseconds := 120000)$q$);
  perform cron.alter_job(v_jobid, active := false);
end $$;

-- 9. The overview shows the assessment, so an administrator sees what was decided without opening the thread -------------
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
      'assessment', (select jsonb_build_object('classification', a.classification, 'recommendation', a.recommendation, 'protected_area', a.protected_area,
                                               'confidence', a.confidence, 'intent', a.intent, 'requirements', cardinality(a.requirements),
                                               'acceptance_criteria', cardinality(a.acceptance_criteria), 'questions', a.questions,
                                               'risks', cardinality(a.cross_module_risks), 'revision', a.revision, 'updated_at', a.updated_at)
                       from public.ai_developer_assessment a where a.thread_id = t.id),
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
revoke all on function public.ai_developer_engineering_overview() from public, anon, authenticated;
grant execute on function public.ai_developer_engineering_overview() to authenticated;
