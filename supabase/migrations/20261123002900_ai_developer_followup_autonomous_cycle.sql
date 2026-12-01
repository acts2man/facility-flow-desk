-- AI Developer: an open follow-up is carried through the EXISTING autonomous cycle, and the cycle writes its own history.
--
-- What was already there (and is reused unchanged):
--   ai_dev_implement_candidates / _prepare / _reserve  the one dispatch path, already serving assessments AND follow-ups
--   ai_developer_github_link / _message / _release_event   the authoritative records a run produces
--   ai_developer_activity                               the one activity log, derived from those records by trigger
--   ai_developer_followup_progress / _criterion         the progress history and the acceptance criteria (20261122232135)
--
-- Four things were missing, and each is a reason a cycle could not finish work it had started:
--
--  1. DISCOVERY. ai_dev_followup_next() reads `where f.thread_id = p_thread`, and candidates / _prepare / _reserve all
--     join ai_developer_thread. The previous migration made thread_id nullable precisely so the developer could track its
--     OWN engineering work (the #1081 workflow defect had no support ticket), but such a follow-up is invisible to every
--     one of those three functions - it could be recorded and never picked up. Fixed by giving a thread-less follow-up an
--     engineering thread of its own, the same kind a direct assignment already uses (source 'direct', no ticket).
--
--  2. RESUME. The dispatched issue carried the follow-up's title, problem, criteria and evidence - and nothing about what
--     had already been done. A second cycle would redo the first one's work. Now the assignment carries the progress
--     history, what is left of the acceptance criteria, and the next action, under wording that says not to redo it.
--
--  3. AUTOMATIC RECORDING. Status changes, findings, blockers, test results, pull requests and release phases were
--     recorded against the LINK, not the follow-up, so the follow-up's own history stayed empty unless a person typed it
--     in. Now it is DERIVED from the same authoritative rows by trigger, exactly as the activity log is, with a
--     deterministic event_key so a webhook redelivery or a "Refresh from GitHub" replay records nothing new.
--
--  4. A FAILED RUN STRANDED THE WORK. ai_dev_followup_next required `dispatch_link_id is null`, so once a follow-up had
--     been dispatched it could never be dispatched again - including when that run FAILED. Now a failed or superseded
--     dispatch frees it, and the history (point 3) is what stops the next run repeating the work.
--
-- What this migration deliberately does NOT do:
--   * It changes no switch. followup_dispatch_enabled, implement_enabled, implement_release_auto and report_to_reporter
--     keep their values; on live all of them are off, so nothing starts dispatching because this merged.
--   * It never widens what may be built automatically: protected work is still excluded from dispatch, and a run that
--     reports protected review now ESCALATES the follow-up (protected_area, blocked) instead of being retried.
--   * It cannot close a follow-up. Resolution still requires every acceptance criterion verified in production with
--     evidence (20261122232135), so "deployed" never becomes "done" on its own.
--   * It needs no change to the deployed ai-dev-assess edge function: the same three functions, the same payload shape.
--   * It touches no resident, lead, billing or payroll object.

-- 1. Idempotency for a DERIVED progress entry ----------------------------------------------------------------------------
-- A progress entry a person records has no key (they may say the same thing twice on purpose). An entry derived from a
-- GitHub fact has one, so the same fact arriving twice collapses onto the same row.
alter table public.ai_developer_followup_progress add column if not exists event_key text;
create unique index if not exists ai_developer_followup_progress_event_key_uniq
  on public.ai_developer_followup_progress (event_key) where event_key is not null;

-- The append-only trigger must keep refusing every UPDATE, including one that only sets event_key.
-- (ai_dev_followup_progress_immutable is unchanged; this comment records that it was considered.)

-- 2. The one writer, with no gate of its own ------------------------------------------------------------------------------
-- Extracted from ai_developer_followup_progress_record so the triggers below write through exactly the same code: the
-- same redaction, the same blocker/dependency/next-action effects, and the same single mirror into the activity log.
-- It has NO permission check, which is why it is granted to nobody but service_role and is called only from a definer
-- function that has already decided who may act.
create or replace function public.ai_dev_followup_progress_write(
  p_followup uuid, p_kind text, p_summary text, p_detail text, p_refs jsonb,
  p_work_state text, p_next_action text, p_actor uuid, p_event_key text default null
) returns bigint
language plpgsql security definer set search_path = public, pg_temp as $$
declare f public.ai_developer_followup%rowtype; v_seq integer; v_id bigint; v_ticket uuid;
begin
  select * into f from public.ai_developer_followup where id = p_followup for update;
  if not found then return null; end if;

  -- Closed history is not written to. A person gets an error (see the caller); a trigger must never break the webhook
  -- that is applying a GitHub event, so here it is simply skipped.
  if f.status in ('resolved', 'cancelled', 'wont_do') then return null; end if;

  if p_kind not in ('action', 'finding', 'blocker', 'dependency', 'test_result', 'deployment', 'verification', 'note') then
    raise exception 'unknown progress kind: %', p_kind using errcode = '22023';
  end if;
  if p_work_state not in ('n_a', 'completed', 'verified_in_production') then
    raise exception 'unknown work state: %', p_work_state using errcode = '22023';
  end if;
  -- "Verified in production" is a claim about the world, not about a branch, so it must point at something.
  if p_work_state = 'verified_in_production' and coalesce(p_refs, '{}'::jsonb) = '{}'::jsonb then
    raise exception 'verified work must carry evidence in refs (what was looked at, and where)' using errcode = '22023';
  end if;

  -- Already recorded? Then this is a redelivery, and nothing happens at all - not the entry, not the status change,
  -- not the activity row.
  if p_event_key is not null and exists (
       select 1 from public.ai_developer_followup_progress where event_key = p_event_key) then
    return null;
  end if;

  perform public.ai_dev_followup_seed_criteria(p_followup);
  select coalesce(max(seq), 0) + 1 into v_seq from public.ai_developer_followup_progress where followup_id = p_followup;

  -- The pre-check above handles the ordinary redelivery. This also survives two transactions racing on the same fact:
  -- the partial unique index on event_key refuses the second one, and refusing is all that should happen. (ON CONFLICT
  -- cannot infer a PARTIAL index, so the violation is caught rather than declared.)
  begin
    insert into public.ai_developer_followup_progress
      (followup_id, seq, kind, work_state, summary, detail, refs, recorded_by, event_key)
    values (p_followup, v_seq, p_kind, p_work_state,
            left(btrim(public.ai_developer_redact(p_summary)), 400),
            case when p_detail is null then null else left(btrim(public.ai_developer_redact(p_detail)), 4000) end,
            coalesce(p_refs, '{}'::jsonb), p_actor, p_event_key)
    returning id into v_id;
  exception when unique_violation then
    return null;
  end;

  -- ai_developer_followup is written ONLY through these functions (trg_ai_dev_followup_guard).
  perform set_config('app.ai_dev_followup_rpc', 'on', true);
  if p_kind = 'blocker' then
    update public.ai_developer_followup
       set status = case when status in ('open', 'dispatched', 'in_progress') then 'blocked' else status end,
           blocked_reason = left(btrim(p_summary), 500), updated_at = now()
     where id = p_followup;
  elsif p_kind = 'dependency' then
    update public.ai_developer_followup
       set dependencies = case when left(btrim(p_summary), 300) = any(dependencies) then dependencies
                               else dependencies || left(btrim(p_summary), 300) end,
           updated_at = now()
     where id = p_followup;
  end if;
  if p_next_action is not null and length(btrim(p_next_action)) between 5 and 500 then
    update public.ai_developer_followup set next_action = btrim(p_next_action), updated_at = now() where id = p_followup;
  end if;
  perform set_config('app.ai_dev_followup_rpc', 'off', true);

  select th.ticket_id into v_ticket from public.ai_developer_thread th where th.id = f.thread_id;

  -- ONE entry in the authoritative log, keyed on this progress row.
  perform public.ai_dev_activity_record(
    'followup_progress',
    case p_kind when 'blocker' then 'blocked' when 'test_result' then 'info'
                when 'verification' then 'success' when 'deployment' then 'success' else 'info' end,
    case p_kind when 'verification' then 'Follow-up verified in production: ' when 'blocker' then 'Follow-up blocked: '
                when 'deployment' then 'Follow-up deployment recorded: ' when 'test_result' then 'Follow-up tests: '
                when 'finding' then 'Follow-up finding: ' when 'dependency' then 'Follow-up dependency: '
                else 'Follow-up progress: ' end || btrim(p_summary),
    'followup', 'followup_progress:' || v_id::text, now(),
    p_work_state = 'verified_in_production',
    f.thread_id, null, null, p_followup, v_ticket,
    coalesce(p_refs, '{}'::jsonb) || jsonb_build_object('progress_seq', v_seq, 'work_state', p_work_state));

  return v_id;
end $$;
revoke all on function public.ai_dev_followup_progress_write(uuid, text, text, text, jsonb, text, text, uuid, text)
  from public, anon, authenticated;

-- The administrator's entry point keeps its signature and its refusals, and now shares one implementation with the
-- derived entries, so a hand-recorded step and an observed step cannot drift apart.
create or replace function public.ai_developer_followup_progress_record(
  p_followup uuid, p_kind text, p_summary text, p_detail text default null, p_refs jsonb default '{}'::jsonb,
  p_work_state text default 'n_a', p_next_action text default null
) returns jsonb
language plpgsql security definer set search_path = public, pg_temp as $$
declare f public.ai_developer_followup%rowtype; v_id bigint;
begin
  if not public.ai_developer_is_admin() then
    raise exception 'only an active platform administrator' using errcode = '42501';
  end if;
  select * into f from public.ai_developer_followup where id = p_followup;
  if not found then raise exception 'follow-up not found' using errcode = 'no_data_found'; end if;
  if f.status in ('resolved', 'cancelled', 'wont_do') then
    raise exception 'this follow-up is % - reopen it before recording more progress', f.status using errcode = 'check_violation';
  end if;

  v_id := public.ai_dev_followup_progress_write(p_followup, p_kind, p_summary, p_detail, p_refs, p_work_state,
                                               p_next_action, public.effective_actor_uuid(), null);
  return jsonb_build_object('ok', true, 'progress_id', v_id,
                            'seq', (select max(seq) from public.ai_developer_followup_progress where followup_id = p_followup),
                            'followup_status', (select status from public.ai_developer_followup where id = p_followup));
end $$;

-- 3. A follow-up with no support ticket gets an engineering thread of its own ---------------------------------------------
-- Without this, the developer's own residue is undispatchable: every discovery and dispatch function joins
-- ai_developer_thread. The thread it gets is the same shape a direct assignment already creates (source 'direct', no
-- ticket, the problem text as the request), so /ai-developer shows it in the owner's queue like any other assignment.
create or replace function public.ai_dev_followup_ensure_thread(p_followup uuid) returns uuid
language plpgsql security definer set search_path = public, pg_temp as $$
declare f public.ai_developer_followup%rowtype; v_owner uuid; v_thread uuid;
begin
  select * into f from public.ai_developer_followup where id = p_followup for update;
  if not found then return null; end if;
  if f.thread_id is not null then return f.thread_id; end if;

  -- The thread must belong to someone: /ai-developer is scoped by created_by and the dispatcher has no session.
  v_owner := public.ai_dev_assess_owner();
  if v_owner is null then return null; end if;   -- fail soft: the follow-up stays thread-less rather than ownerless

  insert into public.ai_developer_thread (ticket_id, source, request_text, title, module_id, engineering_status, created_by)
  values (null, 'direct',
          left('Follow-up recorded by the AI Developer: ' || f.problem
               || E'\n\nExpected outcome: ' || f.expected_outcome, 4000),
          left(f.title, 200),
          (select m from unnest(f.modules) m where m ~ '^[a-z][a-z0-9_]{1,40}$' limit 1),
          'discussing', v_owner)
  returning id into v_thread;

  insert into public.ai_developer_message (thread_id, author_kind, kind, body) values (v_thread, 'system', 'status',
    'Opened for a follow-up the AI Developer recorded against its own work, so it can be picked up by a later development '
    || 'cycle instead of waiting for someone to retype it. Its progress history and acceptance criteria travel with it, and '
    || 'it stays open until every criterion is verified in production.');

  perform set_config('app.ai_dev_followup_rpc', 'on', true);
  update public.ai_developer_followup set thread_id = v_thread, updated_at = now() where id = p_followup;
  perform set_config('app.ai_dev_followup_rpc', 'off', true);
  return v_thread;
end $$;
revoke all on function public.ai_dev_followup_ensure_thread(uuid) from public, anon, authenticated;

-- A thread-less follow-up that already exists (or one created while no administrator was active) is adopted on request.
create or replace function public.ai_developer_followup_adopt(p_id uuid) returns jsonb
language plpgsql security definer set search_path = public, pg_temp as $$
declare v_thread uuid;
begin
  if not public.ai_developer_is_admin() then
    raise exception 'only an active platform administrator' using errcode = '42501';
  end if;
  v_thread := public.ai_dev_followup_ensure_thread(p_id);
  if v_thread is null then
    return jsonb_build_object('ok', false, 'error', 'no active platform administrator to own the engineering thread');
  end if;
  return jsonb_build_object('ok', true, 'thread_id', v_thread);
end $$;

-- ai_dev_followup_write is replaced so a follow-up recorded with no thread gets one at once: without a thread it is
-- invisible to every discovery and dispatch function. It is the 20261122232135 body, UNCHANGED - same signature, same
-- defaults, same fingerprint de-duplication, same guard flag - plus the one ensure_thread call at the end.
create or replace function public.ai_dev_followup_write(
  p_thread uuid, p_title text, p_problem text, p_expected text, p_next_action text,
  p_priority text default 'medium', p_modules text[] default '{}', p_dependencies text[] default '{}',
  p_acceptance text[] default '{}', p_evidence text[] default '{}', p_protected boolean default false,
  p_protected_reason text default null, p_origin_link uuid default null, p_assessment uuid default null,
  p_actor uuid default null) returns uuid
language plpgsql security definer set search_path = public, pg_temp as $$
declare t public.ai_developer_thread%rowtype; v_fp text; v_id uuid;
begin
  if p_thread is not null then
    select * into t from public.ai_developer_thread where id = p_thread;
    if not found then raise exception 'unknown thread' using errcode = 'P0002'; end if;
  end if;

  v_fp := public.ai_dev_followup_fingerprint(p_title);
  if p_thread is not null then
    select id into v_id from public.ai_developer_followup
     where thread_id = p_thread and fingerprint = v_fp and status in ('open', 'dispatched', 'in_progress', 'blocked');
  else
    -- A thread-less follow-up is its own de-duplication scope. One that was adopted into a thread earlier is matched
    -- here too, so recording the same residue twice still returns the first one instead of opening a second.
    select f.id into v_id from public.ai_developer_followup f
     where f.fingerprint = v_fp and f.status in ('open', 'dispatched', 'in_progress', 'blocked')
       and (f.thread_id is null
            or exists (select 1 from public.ai_developer_thread th where th.id = f.thread_id and th.ticket_id is null
                         and th.title = left(p_title, 200)))
     limit 1;
  end if;
  if v_id is not null then
    if p_thread is null then perform public.ai_dev_followup_ensure_thread(v_id); end if;
    return v_id;
  end if;

  perform set_config('app.ai_dev_followup_rpc', 'on', true);
  insert into public.ai_developer_followup (thread_id, ticket_id, origin_link_id, assessment_id, title, problem,
    expected_outcome, priority, modules, dependencies, acceptance_criteria, evidence, protected_area, protected_reason,
    next_action, fingerprint, created_by)
  values (p_thread, t.ticket_id, p_origin_link, p_assessment, btrim(p_title), btrim(p_problem), btrim(p_expected),
          coalesce(p_priority, 'medium'), coalesce(p_modules, '{}'), coalesce(p_dependencies, '{}'),
          coalesce(p_acceptance, '{}'), coalesce(p_evidence, '{}'), coalesce(p_protected, false),
          p_protected_reason, btrim(p_next_action), v_fp, coalesce(p_actor, public.effective_actor_uuid()))
  returning id into v_id;
  perform set_config('app.ai_dev_followup_rpc', 'off', true);

  -- The only new line: a follow-up with no support ticket gets an engineering thread, so a later cycle can find it.
  if p_thread is null then perform public.ai_dev_followup_ensure_thread(v_id); end if;
  return v_id;
end $$;

-- 4. Discovery: a failed dispatch no longer strands the work ---------------------------------------------------------------
-- `dispatch_link_id is null` meant "never dispatched", which also meant a run that FAILED could never be retried. What
-- matters is whether a dispatch is LIVE. The progress history is what stops a retry repeating the first run's work.
create or replace function public.ai_dev_followup_next(p_thread uuid) returns setof public.ai_developer_followup
language sql stable security definer set search_path = public, pg_temp as $$
  select f.* from public.ai_developer_followup f
   where f.thread_id = p_thread
     and f.status = 'open'
     and not f.protected_area
     and cardinality(f.acceptance_criteria) > 0
     and not exists (select 1 from public.ai_developer_github_link l
                      where l.id = f.dispatch_link_id and l.status not in ('failed', 'superseded'))
   order by case f.priority when 'high' then 1 when 'medium' then 2 else 3 end, f.created_at
   limit 1
$$;

-- 5. Resume: the assignment carries what has already been done -------------------------------------------------------------
-- Same three functions, same payload shape, same deployed issue builder. The follow-up branch now states what was
-- completed, what is still unverified, and what the next step is - so a second cycle continues instead of restarting.
create or replace function public.ai_dev_followup_resume_context(p_followup uuid) returns jsonb
language plpgsql security definer set search_path = public, pg_temp as $$
declare v_done text[]; v_open text[]; v_blockers text[]; v_last text; v_total integer; v_remaining integer;
begin
  perform public.ai_dev_followup_seed_criteria(p_followup);
  select array_agg(('[' || p.seq || '] ' || p.kind || ': ' || p.summary) order by p.seq)
    into v_done
    from public.ai_developer_followup_progress p
   where p.followup_id = p_followup and p.work_state in ('completed', 'verified_in_production');
  select array_agg(('Criterion ' || c.idx || ': ' || c.criterion
                    || case c.state when 'met_unverified' then ' (believed done, NOT verified in production)' else '' end)
                   order by c.idx)
    into v_open
    from public.ai_developer_followup_criterion c
   where c.followup_id = p_followup and c.state <> 'verified_in_production';
  select array_agg(('Blocker: ' || p.summary) order by p.seq) into v_blockers
    from public.ai_developer_followup_progress p where p.followup_id = p_followup and p.kind = 'blocker';
  select p.kind || ': ' || p.summary into v_last from public.ai_developer_followup_progress p
   where p.followup_id = p_followup order by p.seq desc limit 1;
  select count(*), count(*) filter (where state <> 'verified_in_production') into v_total, v_remaining
    from public.ai_developer_followup_criterion where followup_id = p_followup;
  return jsonb_build_object(
    'completed', coalesce(v_done, '{}'::text[]), 'remaining_criteria', coalesce(v_open, '{}'::text[]),
    'blockers', coalesce(v_blockers, '{}'::text[]), 'last_step', v_last,
    -- Any history at all means this is a continuation, even when nothing was COMPLETED: a run that failed before it
    -- finished still leaves the next one something to read instead of starting from nothing.
    'entries', (select count(*) from public.ai_developer_followup_progress p where p.followup_id = p_followup),
    'criteria_total', v_total, 'criteria_remaining', v_remaining);
end $$;
revoke all on function public.ai_dev_followup_resume_context(uuid) from public, anon, authenticated;

create or replace function public.ai_dev_implement_prepare(p_thread_id uuid) returns jsonb
language plpgsql security definer set search_path = public, pg_temp as $$
declare c public.ai_developer_github_config%rowtype; t public.ai_developer_thread%rowtype; a public.ai_developer_assessment%rowtype;
        f public.ai_developer_followup%rowtype; v_seq integer; v_prior integer; v_tkt text; v_ctx jsonb; v_reqs text[];
begin
  select * into c from public.ai_developer_github_config where id;
  if not c.enabled or not c.implement_enabled then raise exception 'automatic implementation is switched off' using errcode = 'P0001'; end if;
  select * into t from public.ai_developer_thread where id = p_thread_id;
  if not found then raise exception 'unknown thread' using errcode = 'P0002'; end if;
  select coalesce(max(seq), 0) + 1 into v_seq from public.ai_developer_github_link where thread_id = p_thread_id;
  select issue_number into v_prior from public.ai_developer_github_link where thread_id = p_thread_id and issue_number is not null order by seq desc limit 1;
  select tk.ticket_number into v_tkt from public.support_ticket tk where tk.id = t.ticket_id;

  select * into a from public.ai_developer_assessment where thread_id = p_thread_id;
  if found and t.engineering_status = 'assessed' then
    -- Assessment path: unchanged, byte for byte.
    if a.protected_area or t.protected_review then raise exception 'protected work is never implemented automatically' using errcode = 'P0001'; end if;
    if a.recommendation <> 'code_change' then raise exception 'the assessment recommends %, not a code change', a.recommendation using errcode = 'P0001'; end if;
    if a.confidence = 'low' then raise exception 'a low-confidence assessment is not implemented automatically' using errcode = 'P0001'; end if;
    if cardinality(a.acceptance_criteria) = 0 or cardinality(a.evidence) = 0 then raise exception 'the assessment has no acceptance criteria or no evidence' using errcode = 'P0001'; end if;
    if cardinality(a.questions) > 0 then raise exception 'the assessment is waiting on an answer from the reporter' using errcode = 'P0001'; end if;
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
  end if;

  if not c.followup_dispatch_enabled then raise exception 'automatic follow-up dispatch is switched off' using errcode = 'P0001'; end if;
  select * into f from public.ai_dev_followup_next(p_thread_id);
  if not found then raise exception 'this thread has no assessment to build and no eligible follow-up' using errcode = 'P0001'; end if;
  if f.protected_area or t.protected_review then raise exception 'protected work is never implemented automatically' using errcode = 'P0001'; end if;

  v_ctx := public.ai_dev_followup_resume_context(f.id);
  v_reqs := array['Follow-up: ' || f.title, f.problem, 'Expected outcome: ' || f.expected_outcome];
  if jsonb_array_length(v_ctx->'completed') > 0 then
    v_reqs := v_reqs
      || 'ALREADY DONE in an earlier run - read it and do NOT repeat it:'::text
      || (select array_agg(value) from jsonb_array_elements_text(v_ctx->'completed') value);
  end if;
  if jsonb_array_length(v_ctx->'blockers') > 0 then
    v_reqs := v_reqs || 'What stopped the last run - deal with this before anything else:'::text
      || (select array_agg(value) from jsonb_array_elements_text(v_ctx->'blockers') value);
  end if;
  if f.next_action is not null then v_reqs := v_reqs || ('The step this work stopped at: ' || f.next_action)::text; end if;
  v_reqs := v_reqs || f.dependencies;

  return jsonb_build_object(
    'seq', v_seq, 'kind', 'implement', 'thread_id', t.id, 'prior_issue', v_prior,
    'thread', jsonb_build_object('id', t.id, 'title', public.ai_developer_redact(t.title), 'classification', 'followup',
                                 'module_id', coalesce((select m from unnest(f.modules) m limit 1), t.module_id), 'protected_review', t.protected_review),
    'context', public.ai_developer_thread_context_raw(t.id, true),
    'answers', '',
    'assessment', jsonb_build_object(
      'intent', 'TRACKED FOLLOW-UP' || coalesce(' from ' || v_tkt, '') || ' - ' || f.title
                || '. This is residue an earlier engineering run recorded, not a fresh assessment: implement exactly this.'
                || case when (v_ctx->>'entries')::integer > 0
                        then ' An earlier run already recorded work here: read the history below and continue from where it stopped rather than starting again.'
                        else '' end,
      'classification', 'followup', 'confidence', f.priority,
      'requirements', v_reqs,
      -- Only what is NOT yet verified in production. A criterion already verified is not re-opened by a later run.
      'acceptance_criteria', case when jsonb_array_length(v_ctx->'remaining_criteria') > 0
                                  then (select array_agg(value) from jsonb_array_elements_text(v_ctx->'remaining_criteria') value)
                                  else f.acceptance_criteria end,
      'cross_module_risks', f.dependencies
                            || (select coalesce(array_agg(value), '{}'::text[]) from jsonb_array_elements_text(v_ctx->'blockers') value),
      'regression_tests', '{}'::text[],
      'modules', f.modules, 'tables', '{}'::text[], 'evidence', f.evidence,
      'summary', 'Follow-up recorded on ' || to_char(f.created_at, 'Mon DD') || ': ' || f.expected_outcome
                 || coalesce(E'\nLast recorded step: ' || (v_ctx->>'last_step'), '')
                 || format(E'\n%s of %s acceptance criteria are still unverified in production; the follow-up stays open until every one of them is.',
                           v_ctx->>'criteria_remaining', v_ctx->>'criteria_total')));
end $$;

-- 6. Automatic recording: the follow-up's history is DERIVED from the run's own records --------------------------------------
-- Same approach as the activity log: a trigger on each authoritative row, one deterministic key per fact.

-- Which follow-up, if any, a link belongs to. Only a LIVE dispatch counts, and only one: an ambiguous thread gets no
-- entry rather than an entry on the wrong follow-up.
create or replace function public.ai_dev_followup_of_link(p_link uuid) returns uuid
language sql stable security definer set search_path = public, pg_temp as $$
  select f.id from public.ai_developer_followup f
   where f.dispatch_link_id = p_link
     and f.status in ('open', 'dispatched', 'in_progress', 'blocked')
   limit 1
$$;
revoke all on function public.ai_dev_followup_of_link(uuid) from public, anon, authenticated;

create or replace function public.ai_dev_followup_progress_from_link() returns trigger
language plpgsql security definer set search_path = public, pg_temp as $$
declare v_fu uuid; v_refs jsonb; v_key text := 'link:' || NEW.id::text || ':';
begin
  v_fu := public.ai_dev_followup_of_link(NEW.id);
  if v_fu is null then return NEW; end if;
  v_refs := public.ai_dev_activity_refs(NEW);

  -- A run that reports protected code is ESCALATED, not retried: the follow-up is marked protected, which takes it out
  -- of every dispatch query, and a person decides what happens next.
  if NEW.protected_review_required and (TG_OP = 'INSERT' or not OLD.protected_review_required) then
    -- One update, because the guard refuses a follow-up that is both DISPATCHED and protected - which is exactly the
    -- state this escalation is getting it out of. It becomes protected AND blocked in the same statement.
    perform set_config('app.ai_dev_followup_rpc', 'on', true);
    update public.ai_developer_followup
       set protected_area = true,
           protected_reason = coalesce(nullif(btrim(protected_reason), ''),
             'The Claude Code run reported that this work touches protected code (issue #' || coalesce(NEW.issue_number::text, '?')
             || '). Protected work is never implemented automatically; a person must review it.'),
           status = case when status in ('open', 'dispatched', 'in_progress') then 'blocked' else status end,
           blocked_reason = coalesce(nullif(btrim(blocked_reason), ''),
             'Escalated for protected-code review: the run reported that this work touches protected code.'),
           updated_at = now()
     where id = v_fu;
    perform set_config('app.ai_dev_followup_rpc', 'off', true);
    perform public.ai_dev_followup_progress_write(v_fu, 'blocker',
      'The run reported protected code, so this follow-up is escalated for review instead of being built automatically.',
      null, v_refs, 'n_a', 'An administrator reviews the protected change; automatic dispatch will not pick it up again.',
      null, v_key || 'protected');
    return NEW;
  end if;

  if TG_OP = 'UPDATE' and NEW.status is distinct from OLD.status then
    if NEW.status = 'needs_info' then
      perform public.ai_dev_followup_progress_write(v_fu, 'blocker',
        'The run is waiting for an answer before it can continue.', NEW.failure, v_refs, 'n_a', null, null, v_key || 'needs_info');
    elsif NEW.status = 'failed' then
      perform public.ai_dev_followup_progress_write(v_fu, 'blocker',
        'The assignment failed: ' || coalesce(NEW.failure, 'no reason recorded'), null, v_refs, 'n_a',
        'The failure freed this follow-up for another cycle; the history above is what that cycle continues from.',
        null, v_key || 'failed');
    else
      perform public.ai_dev_followup_progress_write(v_fu, 'action',
        'Assignment ' || NEW.status, null, v_refs, 'n_a', null, null, v_key || 'status:' || NEW.status);
    end if;
  end if;

  if TG_OP = 'UPDATE' and NEW.tests_state is distinct from OLD.tests_state and NEW.tests_state <> 'none' then
    perform public.ai_dev_followup_progress_write(v_fu, 'test_result',
      case NEW.tests_state when 'passed' then 'The repository test suite and build passed in CI'
                           else 'The repository test suite or build FAILED in CI' end,
      null, v_refs, case NEW.tests_state when 'passed' then 'completed' else 'n_a' end, null, null,
      v_key || 'tests:' || NEW.tests_state);
  end if;

  if TG_OP = 'UPDATE' and NEW.pr_number is distinct from OLD.pr_number and NEW.pr_number is not null then
    perform public.ai_dev_followup_progress_write(v_fu, 'action',
      'Pull request #' || NEW.pr_number || ' opened for this follow-up', null, v_refs, 'n_a',
      'Review the pull request; it is a draft until the gate and a person clear it.', null, v_key || 'pr:' || NEW.pr_number);
  end if;

  -- A merged pull request is work COMPLETED. It is deliberately not "verified": that word is reserved for the release
  -- gate's own deployed phase, below.
  if TG_OP = 'UPDATE' and NEW.pr_merged and not OLD.pr_merged then
    perform public.ai_dev_followup_progress_write(v_fu, 'deployment',
      'Pull request #' || coalesce(NEW.pr_number::text, '?') || ' was merged',
      'Merged is not verified: the acceptance criteria stay unverified until the change is seen working in production.',
      v_refs, 'completed', 'Verify each acceptance criterion against production, with evidence.', null, v_key || 'merged');
  end if;
  return NEW;
end $$;
revoke all on function public.ai_dev_followup_progress_from_link() from public, anon, authenticated;
drop trigger if exists trg_ai_dev_followup_progress_from_link on public.ai_developer_github_link;
create trigger trg_ai_dev_followup_progress_from_link after insert or update on public.ai_developer_github_link
  for each row execute function public.ai_dev_followup_progress_from_link();

-- The release gate's own phases. `deployed` is the ONLY fact in the system that may be written as verified work, and the
-- gate already refuses to record it unless the merge was recorded first.
create or replace function public.ai_dev_followup_progress_from_release() returns trigger
language plpgsql security definer set search_path = public, pg_temp as $$
declare v_fu uuid; l public.ai_developer_github_link%rowtype; v_refs jsonb;
begin
  v_fu := public.ai_dev_followup_of_link(NEW.link_id);
  if v_fu is null then return NEW; end if;
  select * into l from public.ai_developer_github_link where id = NEW.link_id;
  v_refs := public.ai_dev_activity_refs(l) || jsonb_strip_nulls(jsonb_build_object('commit', coalesce(NEW.merge_sha, NEW.head_sha)));

  if NEW.phase = 'deployed' then
    perform public.ai_dev_followup_progress_write(v_fu, 'verification',
      'The release gate recorded the change as DEPLOYED to production',
      'This records the deployment only. Each acceptance criterion is still marked separately, with its own evidence.',
      v_refs, 'verified_in_production',
      'Check each acceptance criterion against production and mark it with evidence; the follow-up stays open until all are.',
      null, 'release:' || NEW.link_id::text || ':deployed:' || coalesce(NEW.merge_sha, NEW.head_sha, 'none'));
  elsif NEW.phase in ('deploy_failed', 'health_failed', 'blocked') then
    perform public.ai_dev_followup_progress_write(v_fu, 'blocker',
      case NEW.phase when 'blocked' then 'The release gate blocked the release'
                     when 'deploy_failed' then 'The deployment failed' else 'The post-deployment health check failed' end,
      left(NEW.detail::text, 4000), v_refs, 'n_a', null, null,
      'release:' || NEW.link_id::text || ':' || NEW.phase || ':' || coalesce(NEW.merge_sha, NEW.head_sha, 'none'));
  elsif NEW.phase = 'merged' then
    perform public.ai_dev_followup_progress_write(v_fu, 'deployment', 'The release gate recorded the merge',
      'Merged is not verified.', v_refs, 'completed', null, null,
      'release:' || NEW.link_id::text || ':merged:' || coalesce(NEW.merge_sha, NEW.head_sha, 'none'));
  end if;
  return NEW;
end $$;
revoke all on function public.ai_dev_followup_progress_from_release() from public, anon, authenticated;
drop trigger if exists trg_ai_dev_followup_progress_from_release on public.ai_developer_release_event;
create trigger trg_ai_dev_followup_progress_from_release after insert on public.ai_developer_release_event
  for each row execute function public.ai_dev_followup_progress_from_release();

-- What the run itself said: a finding, a question it is waiting on, a plan it proposed. The message rows are the
-- authoritative record of the conversation, and each one already has its own id to key on.
create or replace function public.ai_dev_followup_progress_from_message() returns trigger
language plpgsql security definer set search_path = public, pg_temp as $$
declare v_fu uuid; v_n integer;
begin
  if NEW.author_kind <> 'claude_code' or NEW.kind not in ('finding', 'question', 'plan') then return NEW; end if;
  -- Attribute only when this thread has exactly one follow-up in flight.
  select count(*) into v_n from public.ai_developer_followup f
   where f.thread_id = NEW.thread_id and f.status in ('open', 'dispatched', 'in_progress', 'blocked')
     and f.dispatch_link_id is not null;
  if v_n <> 1 then return NEW; end if;
  select f.id into v_fu from public.ai_developer_followup f
   where f.thread_id = NEW.thread_id and f.status in ('open', 'dispatched', 'in_progress', 'blocked')
     and f.dispatch_link_id is not null;

  perform public.ai_dev_followup_progress_write(v_fu,
    case NEW.kind when 'question' then 'blocker' when 'plan' then 'note' else 'finding' end,
    left(btrim(NEW.body), 400), NEW.body, '{}'::jsonb, 'n_a', null, null, 'message:' || NEW.id::text);
  return NEW;
end $$;
revoke all on function public.ai_dev_followup_progress_from_message() from public, anon, authenticated;
drop trigger if exists trg_ai_dev_followup_progress_from_message on public.ai_developer_message;
create trigger trg_ai_dev_followup_progress_from_message after insert on public.ai_developer_message
  for each row execute function public.ai_dev_followup_progress_from_message();

-- 7. What the next cycle sees ------------------------------------------------------------------------------------------------
-- The same reader as before, plus whether the follow-up is dispatchable and what is holding it. Existing keys are
-- unchanged, so the dashboard keeps working.
create or replace function public.ai_developer_followup_open_work(p_limit integer default 50) returns jsonb
language plpgsql security definer stable set search_path = public, pg_temp as $$
declare v_out jsonb;
begin
  if not public.ai_developer_is_admin() then
    raise exception 'only an active platform administrator' using errcode = '42501';
  end if;
  select coalesce(jsonb_agg(x order by x->>'priority', x->>'created_at'), '[]'::jsonb) into v_out from (
    select jsonb_build_object(
      'id', f.id, 'title', f.title, 'status', f.status, 'priority', f.priority,
      'protected_area', f.protected_area, 'next_action', f.next_action, 'blocker', f.blocked_reason,
      'created_at', f.created_at,
      'thread_id', f.thread_id,
      'criteria_total', (select count(*) from public.ai_developer_followup_criterion c where c.followup_id = f.id),
      'criteria_remaining', (select count(*) from public.ai_developer_followup_criterion c
                               where c.followup_id = f.id and c.state <> 'verified_in_production'),
      'progress_entries', (select count(*) from public.ai_developer_followup_progress p where p.followup_id = f.id),
      'last_progress', (select jsonb_build_object('seq', p.seq, 'kind', p.kind, 'work_state', p.work_state,
                                                  'summary', p.summary, 'recorded_at', p.recorded_at)
                          from public.ai_developer_followup_progress p
                         where p.followup_id = f.id order by p.seq desc limit 1),
      -- Why the next cycle would, or would not, pick this up. Reported, never acted on: the switches still decide.
      'dispatchable', (f.thread_id is not null and f.status = 'open' and not f.protected_area
                       and cardinality(f.acceptance_criteria) > 0
                       and not exists (select 1 from public.ai_developer_github_link l
                                        where l.id = f.dispatch_link_id and l.status not in ('failed', 'superseded'))),
      'not_dispatchable_because', case
        when f.protected_area then 'protected work: a person reviews it, it is never built automatically'
        when f.thread_id is null then 'no engineering thread yet'
        when f.status <> 'open' then 'the follow-up is ' || f.status
        when cardinality(f.acceptance_criteria) = 0 then 'it has no acceptance criteria'
        when exists (select 1 from public.ai_developer_github_link l
                      where l.id = f.dispatch_link_id and l.status not in ('failed', 'superseded'))
          then 'a dispatch is already live for it'
        else null end) as x
      from public.ai_developer_followup f
     where f.status in ('open', 'dispatched', 'in_progress', 'blocked')
     order by f.created_at
     limit greatest(1, least(coalesce(p_limit, 50), 200))) s;
  return v_out;
end $$;

-- 8. Grants: the administrator path only, PUBLIC and anon revoked ------------------------------------------------------------
do $$
declare r record; v_names text[] := array[
  'ai_developer_followup_progress_record', 'ai_developer_followup_open_work', 'ai_developer_followup_adopt'];
begin
  for r in select p.oid::regprocedure::text as sig from pg_proc p join pg_namespace n on n.oid = p.pronamespace
            where n.nspname = 'public' and p.proname = any(v_names)
  loop
    execute format('revoke all on function %s from public', r.sig);
    execute format('revoke all on function %s from anon', r.sig);
    execute format('grant execute on function %s to authenticated', r.sig);
    execute format('grant execute on function %s to service_role', r.sig);
  end loop;
end $$;
