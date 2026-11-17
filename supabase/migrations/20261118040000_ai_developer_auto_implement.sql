-- AI Developer Stage C: an actionable assessment becomes an engineering assignment by itself, and the ticket hears about it.
--
-- WHAT CHANGES. Stage B gave a ticket a structured assessment with requirements and acceptance criteria. Until now a person
-- still had to read that assessment and send the implementation assignment. For work that is eligible - a code change, in no
-- protected area, with acceptance criteria and evidence, and not low confidence - the CRM now dispatches that assignment
-- itself, carrying the assessment's own requirements and acceptance criteria into the issue so nothing is re-typed or
-- re-interpreted. Everything the ticket's thread records is mirrored into the support ticket as an internal note, so the
-- ticket - not a GitHub tab - is where the trail lives.
--
-- WHAT DOES NOT CHANGE.
--   * Protected work. protected_area or protected_review on the thread means no implementation is dispatched, ever. The
--     assessment is still produced (investigation is allowed); the change is not.
--   * The independent release gate. Nothing here merges or deploys. An auto-dispatched assignment may carry the release tick
--     ONLY when the owner has turned on BOTH the release switch and implement_release_auto, and the gate still verifies
--     eligibility, the checks and the exact commit for itself (scripts/agent/lib/releasePolicy.mjs).
--   * The protected-path policy, the guard hook, and human review of every pull request.
--   * The reporter sees nothing automatically unless the owner turns report_to_reporter on; the default is internal notes only.
--
-- VERSION. After 20261118030000 (Stage B) and the live ledger max, per CLAUDE.md section 0A rule 3.

-- 1. Switches and limits -------------------------------------------------------------------------------------------------
alter table public.ai_developer_github_config
  add column if not exists implement_enabled boolean not null default false,
  add column if not exists implement_max_per_day integer not null default 2,
  add column if not exists implement_release_auto boolean not null default false,
  add column if not exists report_to_reporter boolean not null default false;

do $$ begin
  if not exists (select 1 from pg_constraint where conname = 'ai_developer_github_config_implement_limits_check') then
    alter table public.ai_developer_github_config add constraint ai_developer_github_config_implement_limits_check
      check (implement_max_per_day between 0 and 20);
  end if;
end $$;

-- 2. An assessment that recommends code must show its work ---------------------------------------------------------------
-- Evidence is now required for a recommendation that leads to a change. This is the one mechanical check that an assessment
-- was produced by reading something: a run that skipped the knowledge system and the code has nothing to cite.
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
  if coalesce(p_json->>'recommendation', '') in ('code_change', 'data_change') and coalesce(jsonb_array_length(p_json->'evidence'), 0) = 0
    then return 'a recommendation that leads to a change needs at least one evidence path (what was actually read)'; end if;
  return null;
end $$;
revoke all on function public.ai_dev_assess_problem(jsonb) from public, anon, authenticated;

-- 3. Which assessments may be implemented without a person -------------------------------------------------------------
-- Fail closed on every axis: the switch, the recommendation, the protected flags, confidence, acceptance criteria, evidence,
-- an open question, the ticket's own state, a live assignment, and the daily cap.
create or replace function public.ai_dev_implement_candidates(p_limit integer default 2) returns jsonb
language plpgsql stable security definer set search_path = public, pg_temp as $$
declare c public.ai_developer_github_config%rowtype; v_today_start timestamptz; v_used integer;
begin
  select * into c from public.ai_developer_github_config where id;
  if not c.enabled then return jsonb_build_object('candidates', '[]'::jsonb, 'reason', 'the GitHub handoff is switched off'); end if;
  if not c.implement_enabled then return jsonb_build_object('candidates', '[]'::jsonb, 'reason', 'automatic implementation is switched off'); end if;
  v_today_start := ((now() at time zone 'America/Los_Angeles')::date)::timestamp at time zone 'America/Los_Angeles';
  select count(*) into v_used from public.ai_developer_github_link where kind = 'implement' and created_at >= v_today_start;
  if v_used >= c.implement_max_per_day then return jsonb_build_object('candidates', '[]'::jsonb, 'reason', format('the daily implementation limit (%s) is already used', c.implement_max_per_day)); end if;
  return jsonb_build_object('limit_left', c.implement_max_per_day - v_used, 'candidates', coalesce((
    select jsonb_agg(jsonb_build_object('thread_id', t.id, 'ticket_id', t.ticket_id, 'ticket_number', tk.ticket_number,
                                        'classification', a.classification, 'confidence', a.confidence,
                                        'acceptance_criteria', cardinality(a.acceptance_criteria)) order by a.updated_at)
      from public.ai_developer_assessment a
      join public.ai_developer_thread t on t.id = a.thread_id
      left join public.support_ticket tk on tk.id = t.ticket_id
     where a.recommendation = 'code_change'
       and not a.protected_area
       and a.confidence in ('high', 'medium')
       and cardinality(a.acceptance_criteria) > 0
       and cardinality(a.evidence) > 0
       and cardinality(a.questions) = 0
       and not t.protected_review
       and t.assess_blocked_at is null
       and t.engineering_status = 'assessed'
       and (t.ticket_id is null or exists (select 1 from public.support_ticket s where s.id = t.ticket_id and coalesce(s.status, 'open') in ('open', 'in_progress')))
       -- nothing else in flight for this thread, and no implementation ever dispatched for it
       and not exists (select 1 from public.ai_developer_github_link l where l.thread_id = t.id and l.kind = 'implement' and l.status <> 'failed')
       and not exists (select 1 from public.ai_developer_github_link l where l.thread_id = t.id
                         and l.status in ('reserved', 'sent', 'accepted', 'investigating', 'needs_info', 'in_progress', 'pr_ready'))
     limit greatest(0, least(coalesce(p_limit, 2), c.implement_max_per_day - v_used))), '[]'::jsonb));
end $$;

-- The context for an implementation assignment: the thread, the ticket, and the ASSESSMENT verbatim. The requirements and
-- acceptance criteria travel as they were recorded - no administrator re-types them, and nothing re-interprets them.
create or replace function public.ai_dev_implement_prepare(p_thread_id uuid) returns jsonb
language plpgsql security definer set search_path = public, pg_temp as $$
declare c public.ai_developer_github_config%rowtype; t public.ai_developer_thread%rowtype; a public.ai_developer_assessment%rowtype; v_seq integer; v_prior integer;
begin
  select * into c from public.ai_developer_github_config where id;
  if not c.enabled or not c.implement_enabled then raise exception 'automatic implementation is switched off' using errcode = 'P0001'; end if;
  select * into t from public.ai_developer_thread where id = p_thread_id;
  if not found then raise exception 'unknown thread' using errcode = 'P0002'; end if;
  select * into a from public.ai_developer_assessment where thread_id = p_thread_id;
  if not found then raise exception 'this thread has no assessment' using errcode = 'P0001'; end if;
  if a.protected_area or t.protected_review then raise exception 'protected work is never implemented automatically' using errcode = 'P0001'; end if;
  if a.recommendation <> 'code_change' then raise exception 'the assessment recommends %, not a code change', a.recommendation using errcode = 'P0001'; end if;
  if a.confidence = 'low' then raise exception 'a low-confidence assessment is not implemented automatically' using errcode = 'P0001'; end if;
  if cardinality(a.acceptance_criteria) = 0 or cardinality(a.evidence) = 0 then raise exception 'the assessment has no acceptance criteria or no evidence' using errcode = 'P0001'; end if;
  if cardinality(a.questions) > 0 then raise exception 'the assessment is waiting on an answer from the reporter' using errcode = 'P0001'; end if;
  if t.engineering_status <> 'assessed' then raise exception 'thread % is %, so a person is already acting on it', t.id, t.engineering_status using errcode = 'P0001'; end if;
  select coalesce(max(seq), 0) + 1 into v_seq from public.ai_developer_github_link where thread_id = p_thread_id;
  select issue_number into v_prior from public.ai_developer_github_link where thread_id = p_thread_id and kind = 'assess' and issue_number is not null order by seq desc limit 1;
  return jsonb_build_object(
    'seq', v_seq, 'kind', 'implement', 'thread_id', t.id, 'prior_issue', v_prior,
    'thread', jsonb_build_object('id', t.id, 'title', public.ai_developer_redact(t.title), 'classification', t.classification,
                                 'module_id', coalesce((select m from unnest(a.modules) m limit 1), t.module_id), 'protected_review', t.protected_review),
    'context', public.ai_developer_thread_context_raw(t.id, true),
    'answers', '',
    'assessment', jsonb_build_object('intent', a.intent, 'classification', a.classification, 'confidence', a.confidence,
                                     'requirements', a.requirements, 'acceptance_criteria', a.acceptance_criteria,
                                     'cross_module_risks', a.cross_module_risks, 'regression_tests', a.regression_tests,
                                     'modules', a.modules, 'tables', a.tables, 'evidence', a.evidence, 'summary', a.summary));
end $$;

create or replace function public.ai_dev_implement_reserve(p_thread_id uuid, p_body_sha256 text) returns jsonb
language plpgsql security definer set search_path = public, pg_temp as $$
declare c public.ai_developer_github_config%rowtype; t public.ai_developer_thread%rowtype; a public.ai_developer_assessment%rowtype;
        l public.ai_developer_github_link%rowtype; v_seq integer; v_today_start timestamptz; v_used integer; v_release boolean;
begin
  if p_body_sha256 !~ '^[0-9a-f]{64}$' then raise exception 'bad body hash' using errcode = '22023'; end if;
  select * into c from public.ai_developer_github_config where id;
  if not c.enabled or not c.implement_enabled then raise exception 'automatic implementation is switched off' using errcode = 'P0001'; end if;
  select * into t from public.ai_developer_thread where id = p_thread_id for update;
  if not found then raise exception 'unknown thread' using errcode = 'P0002'; end if;
  select * into a from public.ai_developer_assessment where thread_id = p_thread_id;
  if not found then raise exception 'this thread has no assessment' using errcode = 'P0001'; end if;
  if a.protected_area or t.protected_review then raise exception 'protected work is never implemented automatically' using errcode = 'P0001'; end if;
  if a.recommendation <> 'code_change' or a.confidence = 'low' or cardinality(a.acceptance_criteria) = 0 or cardinality(a.evidence) = 0 or cardinality(a.questions) > 0
    then raise exception 'this assessment is not eligible for automatic implementation' using errcode = 'P0001'; end if;
  if t.engineering_status <> 'assessed' then raise exception 'thread % is %', t.id, t.engineering_status using errcode = 'P0001'; end if;
  if exists (select 1 from public.ai_developer_github_link where thread_id = p_thread_id and kind = 'implement' and status <> 'failed')
    then raise exception 'an implementation assignment already exists for this thread' using errcode = 'P0001'; end if;
  select * into l from public.ai_developer_github_link where thread_id = p_thread_id
     and status in ('reserved', 'sent', 'accepted', 'investigating', 'needs_info', 'in_progress', 'pr_ready') order by seq desc limit 1;
  if found then return jsonb_build_object('reused', true, 'link_id', l.id, 'ref', l.ref, 'seq', l.seq, 'status', l.status, 'issue_number', l.issue_number); end if;
  v_today_start := ((now() at time zone 'America/Los_Angeles')::date)::timestamp at time zone 'America/Los_Angeles';
  select count(*) into v_used from public.ai_developer_github_link where kind = 'implement' and created_at >= v_today_start;
  if v_used >= c.implement_max_per_day then raise exception 'the daily implementation limit (%) is already used', c.implement_max_per_day using errcode = 'P0001'; end if;
  select coalesce(max(seq), 0) + 1 into v_seq from public.ai_developer_github_link where thread_id = p_thread_id;
  -- The release tick needs BOTH switches. The gate re-decides eligibility for itself whatever this says.
  v_release := c.release_enabled and c.implement_release_auto and not a.protected_area and not t.protected_review;
  insert into public.ai_developer_github_link (thread_id, seq, kind, body_sha256, created_by, protected_review_required, release_auto)
  values (p_thread_id, v_seq, 'implement', p_body_sha256, t.created_by, false, v_release)
  returning * into l;
  update public.ai_developer_thread set engineering_status = 'in_progress', updated_at = now() where id = p_thread_id;
  insert into public.ai_developer_message (thread_id, author_kind, kind, body) values (p_thread_id, 'system', 'status',
    'The assessment was actionable and unprotected, so the CRM sent the implementation assignment itself: '
    || cardinality(a.requirements) || ' requirement(s), ' || cardinality(a.acceptance_criteria) || ' acceptance criteri'
    || case when cardinality(a.acceptance_criteria) = 1 then 'on' else 'a' end
    || case when v_release then '. It may be released automatically if the independent gate finds the change eligible.' else '. A person reviews the pull request.' end);
  return jsonb_build_object('reused', false, 'link_id', l.id, 'ref', l.ref, 'seq', l.seq, 'status', l.status, 'release_auto', v_release);
end $$;

-- 4. The ticket hears everything -----------------------------------------------------------------------------------------
-- Every status, assessment and result line on the thread is mirrored into the support ticket as an INTERNAL note, so the
-- ticket is the record. is_internal = true keeps it out of first_response_at (support_ticket SLA counts only a reply the
-- reporter can see - stamp_first_response, 20260714053354) and out of the reporter's view.
-- One public reply is posted, and only one, when the work is merged or released AND the owner turned report_to_reporter on.
create or replace function public.ai_dev_mirror_to_ticket() returns trigger
language plpgsql security definer set search_path = public, pg_temp as $$
declare t public.ai_developer_thread%rowtype; c public.ai_developer_github_config%rowtype; v_done boolean; v_body text;
begin
  if NEW.kind not in ('status', 'assessment', 'result') then return NEW; end if;
  select * into t from public.ai_developer_thread where id = NEW.thread_id;
  if not found or t.ticket_id is null then return NEW; end if;

  insert into public.ticket_message (ticket_id, author_kind, author_name, kind, body, is_internal, metadata)
  values (t.ticket_id, 'ai', 'AI Developer', 'internal_note',
          'AI Developer: ' || left(coalesce(NEW.body, ''), 2000), true,
          jsonb_build_object('thread_id', t.id, 'thread_message_id', NEW.id, 'thread_message_kind', NEW.kind));

  select * into c from public.ai_developer_github_config where id;
  if not coalesce(c.report_to_reporter, false) then return NEW; end if;
  -- Terminal state read from the LINK, never from the wording of a message.
  select exists (select 1 from public.ai_developer_github_link l where l.thread_id = t.id and (l.pr_merged or l.release_state = 'deployed')) into v_done;
  if not v_done then return NEW; end if;
  if exists (select 1 from public.ticket_message m where m.ticket_id = t.ticket_id and not m.is_internal
               and m.author_kind = 'ai' and m.metadata ? 'ai_developer_outcome') then return NEW; end if;
  v_body := 'An update on this ticket: the change has been made, reviewed by the automated checks and released. '
         || 'If this is not what you needed, reply here and we will look again.';
  insert into public.ticket_message (ticket_id, author_kind, author_name, kind, body, is_internal, metadata)
  values (t.ticket_id, 'ai', 'AI Developer', 'message', v_body, false, jsonb_build_object('ai_developer_outcome', true, 'thread_id', t.id));
  return NEW;
end $$;

drop trigger if exists trg_ai_dev_mirror_to_ticket on public.ai_developer_message;
create trigger trg_ai_dev_mirror_to_ticket after insert on public.ai_developer_message
  for each row execute function public.ai_dev_mirror_to_ticket();

-- 5. Administrator controls ----------------------------------------------------------------------------------------------
create or replace function public.ai_developer_implement_get_config() returns jsonb
language plpgsql stable security definer set search_path = public, pg_temp as $$
declare c public.ai_developer_github_config%rowtype; v_today_start timestamptz;
begin
  if not public.ai_developer_is_admin() then raise exception 'only an active platform administrator' using errcode = '42501'; end if;
  select * into c from public.ai_developer_github_config where id;
  v_today_start := ((now() at time zone 'America/Los_Angeles')::date)::timestamp at time zone 'America/Los_Angeles';
  return jsonb_build_object('handoff_enabled', c.enabled, 'implement_enabled', c.implement_enabled,
    'implement_max_per_day', c.implement_max_per_day, 'implement_release_auto', c.implement_release_auto,
    'release_enabled', c.release_enabled, 'report_to_reporter', c.report_to_reporter,
    'used_today', (select count(*) from public.ai_developer_github_link where kind = 'implement' and created_at >= v_today_start),
    'eligible_now', jsonb_array_length(public.ai_dev_implement_candidates(20)->'candidates'));
end $$;

create or replace function public.ai_developer_implement_set_config(p_enabled boolean, p_max_per_day integer default null,
                                                                    p_release_auto boolean default null, p_report_to_reporter boolean default null) returns jsonb
language plpgsql security definer set search_path = public, pg_temp as $$
begin
  if not public.ai_developer_is_admin() then raise exception 'only an active platform administrator' using errcode = '42501'; end if;
  update public.ai_developer_github_config set
    implement_enabled = coalesce(p_enabled, false),
    implement_max_per_day = coalesce(p_max_per_day, implement_max_per_day),
    implement_release_auto = coalesce(p_release_auto, implement_release_auto),
    report_to_reporter = coalesce(p_report_to_reporter, report_to_reporter),
    updated_by = auth.uid(), updated_at = now() where id;
  return public.ai_developer_implement_get_config();
end $$;

-- 6. Grants --------------------------------------------------------------------------------------------------------------
revoke all on function public.ai_dev_implement_candidates(integer), public.ai_dev_implement_prepare(uuid), public.ai_dev_implement_reserve(uuid, text),
  public.ai_dev_mirror_to_ticket(), public.ai_developer_implement_get_config(),
  public.ai_developer_implement_set_config(boolean, integer, boolean, boolean) from public, anon, authenticated;
grant execute on function public.ai_developer_implement_get_config(), public.ai_developer_implement_set_config(boolean, integer, boolean, boolean) to authenticated;
do $$ begin
  if exists (select 1 from pg_roles where rolname = 'service_role') then
    grant execute on function public.ai_dev_implement_candidates(integer), public.ai_dev_implement_prepare(uuid), public.ai_dev_implement_reserve(uuid, text) to service_role;
  end if;
end $$;
