-- Reassess an existing, protected ticket without deleting any engineering evidence.
create table public.ai_developer_reassessment (
  id uuid primary key default gen_random_uuid(),
  thread_id uuid not null references public.ai_developer_thread(id),
  previous_link_id uuid not null references public.ai_developer_github_link(id),
  previous_revision integer not null,
  previous_assessment jsonb not null,
  requested_by uuid not null,
  requested_at timestamptz not null default now(),
  reason text not null,
  reconsider_assessment_protection boolean not null,
  assessment_link_id uuid references public.ai_developer_github_link(id),
  completed_at timestamptz,
  resulting_revision integer,
  legacy_protection_cleared boolean not null default false,
  unique (thread_id, previous_revision)
);
create unique index ai_developer_reassessment_pending
  on public.ai_developer_reassessment (thread_id) where completed_at is null;
alter table public.ai_developer_reassessment enable row level security;
revoke all on table public.ai_developer_reassessment from public, anon, authenticated;

create or replace function public.ai_developer_request_reassessment(
  p_thread_id uuid, p_expected_revision integer, p_reason text,
  p_reconsider_assessment_protection boolean default false
)
returns uuid language plpgsql security definer set search_path = public, pg_temp as $body$
declare
  v_actor uuid; v_request uuid;
  a public.ai_developer_assessment%rowtype;
  l public.ai_developer_github_link%rowtype;
  t public.ai_developer_thread%rowtype;
begin
  if public.ai_developer_is_admin() is not true then
    raise exception 'only an active platform administrator' using errcode = '42501';
  end if;
  v_actor := public.effective_actor_uuid();
  if v_actor is null then raise exception 'administrator identity missing' using errcode = '42501'; end if;
  if length(btrim(coalesce(p_reason, ''))) not between 20 and 500 then
    raise exception 'record a reason of 20 to 500 characters' using errcode = '22023';
  end if;

  -- Use the same link-before-thread lock order as the GitHub event reducer.
  select * into a from public.ai_developer_assessment where thread_id = p_thread_id;
  if not found then raise exception 'there is no prior assessment' using errcode = 'P0002'; end if;
  select * into l from public.ai_developer_github_link where id = a.link_id for update;
  select * into t from public.ai_developer_thread where id = p_thread_id for update;
  if not found or l.id is null then raise exception 'missing assessment assignment' using errcode = 'P0002'; end if;
  if t.created_by is distinct from v_actor then raise exception 'not the engineering thread owner' using errcode = '42501'; end if;
  select * into a from public.ai_developer_assessment where thread_id = p_thread_id;
  if a.revision is distinct from p_expected_revision or a.link_id is distinct from l.id then
    raise exception 'the assessment changed, refresh it first' using errcode = 'P0001';
  end if;
  select id into v_request from public.ai_developer_reassessment
    where thread_id = p_thread_id and completed_at is null;
  if found then return v_request; end if;
  if t.source is distinct from 'ticket_auto' or t.ticket_id is null or t.engineering_status is distinct from 'assessed'
     or not (t.protected_review or a.protected_area) or l.kind <> 'assess' or l.status <> 'assessed' or l.issue_number is null
     or not exists (select 1 from public.support_ticket s where s.id = t.ticket_id and s.status in ('open', 'in_progress'))
     or exists (select 1 from public.ai_developer_github_link x where x.thread_id = t.id and x.id <> l.id
         and x.status in ('reserved', 'sent', 'accepted', 'investigating', 'needs_info', 'assessed', 'plan_proposed', 'in_progress', 'pr_ready')) then
    raise exception 'only idle, protected assessments for open automatic tickets can be reassessed' using errcode = 'P0001';
  end if;
  if coalesce(p_reconsider_assessment_protection, false) and exists (
    select 1 from public.ai_developer_github_link x where x.thread_id = t.id
      and (x.protected_review_required or x.policy_state = 'protected')
  ) then
    raise exception 'this thread has a separate protected-code finding' using errcode = 'P0001';
  end if;

  insert into public.ai_developer_reassessment
    (thread_id, previous_link_id, previous_revision, previous_assessment, requested_by, reason, reconsider_assessment_protection)
  values (t.id, l.id, a.revision, to_jsonb(a), v_actor, public.ai_developer_redact(btrim(p_reason)),
          coalesce(p_reconsider_assessment_protection, false)) returning id into v_request;
  update public.ai_developer_github_link set status = 'superseded' where id = l.id;
  insert into public.ai_developer_message (thread_id, author_kind, kind, body)
  values (t.id, 'system', 'status', 'Reassessment requested for revision ' || a.revision || ' (issue #' ||
    l.issue_number || '). Previous evidence retained. Reason: ' || public.ai_developer_redact(btrim(p_reason)));
  return v_request;
end;
$body$;
revoke all on function public.ai_developer_request_reassessment(uuid, integer, text, boolean) from public, anon, authenticated;
grant execute on function public.ai_developer_request_reassessment(uuid, integer, text, boolean) to authenticated;

-- The existing sticky guard permits a change only during completion of the
-- exact pending assessment. The pending result is consumed in that transaction.
create or replace function public.ai_developer_thread_protected_sticky()
returns trigger language plpgsql set search_path = public, pg_temp as $body$
begin
  if old.protected_review and not new.protected_review and not exists (
    select 1 from public.ai_developer_reassessment r
    join public.ai_developer_assessment a on a.thread_id = r.thread_id and a.link_id = r.assessment_link_id
    where r.thread_id = old.id and r.completed_at is null and r.reconsider_assessment_protection
      and a.revision = r.previous_revision + 1 and not a.protected_area
      and a.recommendation = 'code_change' and a.confidence in ('medium', 'high')
      and cardinality(a.acceptance_criteria) > 0 and cardinality(a.evidence) > 0 and cardinality(a.questions) = 0
      and not exists (select 1 from public.ai_developer_github_link x where x.thread_id = old.id
                      and (x.protected_review_required or x.policy_state = 'protected'))
  ) then new.protected_review := true; end if;
  return new;
end;
$body$;

-- Called only after the existing GitHub reducers authenticate and store a fresh assessment.
create or replace function public.ai_dev_complete_reassessment()
returns trigger language plpgsql set search_path = public, pg_temp as $body$
declare r public.ai_developer_reassessment%rowtype; v_clear boolean := false;
begin
  select * into r from public.ai_developer_reassessment
    where thread_id = new.thread_id and completed_at is null for update;
  if not found then return new; end if;
  if new.link_id is distinct from r.assessment_link_id
     or old.revision is distinct from r.previous_revision
     or new.revision <> old.revision + 1 then
    raise exception 'assessment does not match the active reassessment assignment' using errcode = 'P0001';
  end if;

  if r.reconsider_assessment_protection then
    update public.ai_developer_thread set protected_review = false
      where id = new.thread_id and protected_review and engineering_status = 'assessed'
      returning not protected_review into v_clear;
  end if;
  update public.ai_developer_reassessment set completed_at = now(), resulting_revision = new.revision,
    legacy_protection_cleared = coalesce(v_clear, false) where id = r.id;
  insert into public.ai_developer_message (thread_id, author_kind, kind, body)
  values (new.thread_id, 'system', 'status', 'Reassessment revision ' || new.revision || ' recorded. ' ||
    case when v_clear then 'The previous assessment-only protection was cleared.' else 'Existing protection was retained.' end);
  return new;
end;
$body$;
revoke all on function public.ai_dev_complete_reassessment() from public, anon, authenticated;
create trigger ai_dev_complete_reassessment after update on public.ai_developer_assessment
  for each row execute function public.ai_dev_complete_reassessment();
CREATE OR REPLACE FUNCTION public.ai_dev_assess_candidates(p_limit integer DEFAULT 3)
 RETURNS jsonb
 LANGUAGE plpgsql
 STABLE SECURITY DEFINER
 SET search_path TO 'public', 'pg_temp'
AS $function$
declare c public.ai_developer_github_config%rowtype; v_today_start timestamptz; v_used integer;
begin
  select * into c from public.ai_developer_github_config where id;
  if not c.enabled then return jsonb_build_object('candidates', '[]'::jsonb, 'reason', 'the GitHub handoff is switched off'); end if;
  if not c.assess_enabled then return jsonb_build_object('candidates', '[]'::jsonb, 'reason', 'automatic ticket assessment is switched off'); end if;
  v_today_start := ((now() at time zone 'America/Los_Angeles')::date)::timestamp at time zone 'America/Los_Angeles';
  select count(*) into v_used from public.ai_developer_github_link where kind = 'assess' and created_at >= v_today_start;
  if v_used >= c.assess_max_per_day then return jsonb_build_object('candidates', '[]'::jsonb, 'reason', format('the daily assessment limit (%s) is already used', c.assess_max_per_day)); end if;
  return jsonb_build_object('limit_left', c.assess_max_per_day - v_used, 'candidates', coalesce((
    select jsonb_agg(candidate.item order by candidate.priority nulls last, candidate.ticket_created, candidate.ticket_id)
      from (select jsonb_build_object(
             'ticket_id', tk.id, 'ticket_number', tk.ticket_number, 'subject', public.ai_developer_redact(tk.subject),
             'category', tk.category, 'status', tk.status, 'created_at', tk.created_at,
             'legacy_module_id', tk.ai_diagnosis->'engineering'->>'module_id',
             'legacy_classification', tk.ai_diagnosis->'engineering'->>'classification',
             'thread_id', th.id) as item, rr.requested_at as priority, tk.created_at as ticket_created, tk.id as ticket_id
      from public.support_ticket tk
      left join public.ai_developer_thread th on th.ticket_id = tk.id
      left join public.ai_developer_reassessment rr on rr.thread_id = th.id and rr.completed_at is null
     where coalesce(tk.status, 'open') in ('open', 'in_progress')
       and (rr.id is not null or tk.created_at > now() - make_interval(days => c.assess_lookback_days))
       and tk.created_at < now() - make_interval(mins => c.assess_min_age_minutes)
       and (rr.id is not null or not exists (select 1 from public.ai_developer_assessment a where a.ticket_id = tk.id))
       -- A thread that already has a plan, an implementation or a pull request has engineering evidence: assessing it again
       -- would duplicate work a person is already acting on. Only an untouched thread (or none at all) is a candidate.
       and (th.id is null or ((th.engineering_status in ('discussing', 'needs_clarification') or (rr.id is not null and th.engineering_status = 'assessed'))
             and th.assess_blocked_at is null
             and (rr.id is not null or not exists (select 1 from public.ai_developer_assessment a where a.thread_id = th.id))
             and not exists (select 1 from public.ai_developer_github_link l where l.thread_id = th.id
                               and l.status in ('reserved', 'sent', 'accepted', 'investigating', 'needs_info', 'assessed', 'plan_proposed', 'in_progress', 'pr_ready'))))
     order by rr.requested_at nulls last, tk.created_at, tk.id
     limit greatest(0, least(coalesce(p_limit, 3), c.assess_max_per_day - v_used))) candidate), '[]'::jsonb));
end $function$;
CREATE OR REPLACE FUNCTION public.ai_dev_assess_prepare(p_ticket_id uuid)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public', 'pg_temp'
AS $function$
declare c public.ai_developer_github_config%rowtype; tk public.support_ticket%rowtype; t public.ai_developer_thread%rowtype; v_owner uuid; v_seq integer; r public.ai_developer_reassessment%rowtype;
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
  select * into r from public.ai_developer_reassessment where thread_id = t.id and completed_at is null;
  if r.id is null and exists (select 1 from public.ai_developer_assessment a where a.thread_id = t.id) then raise exception 'this ticket already has an assessment' using errcode = 'P0001'; end if;
  if t.engineering_status not in ('discussing', 'needs_clarification')
     and not (r.id is not null and t.engineering_status = 'assessed') then
    raise exception 'thread % is %, so a person is already acting on it', t.id, t.engineering_status using errcode = 'P0001'; end if;
  select coalesce(max(seq), 0) + 1 into v_seq from public.ai_developer_github_link where thread_id = t.id;
  if v_seq > 50 then raise exception 'this thread has too many assignments' using errcode = 'P0001'; end if;
  return jsonb_build_object(
    'seq', v_seq, 'kind', 'assess', 'thread_id', t.id,
    'thread', jsonb_build_object('id', t.id, 'title', public.ai_developer_redact(t.title), 'classification', t.classification,
                                 'module_id', t.module_id, 'protected_review', t.protected_review),
    'prior_issue', (select issue_number from public.ai_developer_github_link where id = r.previous_link_id),
    'context', public.ai_developer_thread_context_raw(t.id, true),
    'answers', '');
end $function$;
CREATE OR REPLACE FUNCTION public.ai_dev_assess_reserve(p_thread_id uuid, p_body_sha256 text)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public', 'pg_temp'
AS $function$
declare c public.ai_developer_github_config%rowtype; t public.ai_developer_thread%rowtype; l public.ai_developer_github_link%rowtype; v_seq integer; v_today_start timestamptz; v_used integer; r public.ai_developer_reassessment%rowtype;
begin
  if p_body_sha256 !~ '^[0-9a-f]{64}$' then raise exception 'bad body hash' using errcode = '22023'; end if;
  select * into c from public.ai_developer_github_config where id;
  if not c.enabled or not c.assess_enabled then raise exception 'automatic ticket assessment is switched off' using errcode = 'P0001'; end if;
  select * into t from public.ai_developer_thread where id = p_thread_id for update;
  if not found then raise exception 'unknown thread' using errcode = 'P0002'; end if;
  if t.ticket_id is null then raise exception 'only a ticket thread is assessed automatically' using errcode = 'P0001'; end if;
  select * into r from public.ai_developer_reassessment where thread_id = t.id and completed_at is null;
  if r.id is not null and not exists (select 1 from public.support_ticket where id = t.ticket_id and status in ('open','in_progress')) then
    raise exception 'only open tickets can be reassessed' using errcode = 'P0001'; end if;
  if t.engineering_status not in ('discussing', 'needs_clarification')
     and not (r.id is not null and t.engineering_status = 'assessed') then
    raise exception 'thread % is %, so a person is already acting on it', t.id, t.engineering_status using errcode = 'P0001'; end if;
  if r.id is null and exists (select 1 from public.ai_developer_assessment a where a.thread_id = t.id) then raise exception 'this thread already has an assessment' using errcode = 'P0001'; end if;
  select * into l from public.ai_developer_github_link where thread_id = p_thread_id
     and status in ('reserved', 'sent', 'accepted', 'investigating', 'needs_info', 'assessed', 'plan_proposed', 'in_progress', 'pr_ready') order by seq desc limit 1;
  if found then return jsonb_build_object('reused', true, 'link_id', l.id, 'ref', l.ref, 'seq', l.seq, 'status', l.status, 'issue_number', l.issue_number); end if;
  v_today_start := ((now() at time zone 'America/Los_Angeles')::date)::timestamp at time zone 'America/Los_Angeles';
  select count(*) into v_used from public.ai_developer_github_link where kind = 'assess' and created_at >= v_today_start;
  if v_used >= c.assess_max_per_day then raise exception 'the daily assessment limit (%) is already used', c.assess_max_per_day using errcode = 'P0001'; end if;
  select coalesce(max(seq), 0) + 1 into v_seq from public.ai_developer_github_link where thread_id = p_thread_id;
  if v_seq > 50 then raise exception 'this thread has too many assignments' using errcode = 'P0001'; end if;
  insert into public.ai_developer_github_link (thread_id, seq, kind, body_sha256, created_by, protected_review_required)
  values (p_thread_id, v_seq, 'assess', p_body_sha256, t.created_by, t.protected_review and not coalesce(r.reconsider_assessment_protection, false))
  returning * into l;
  if r.id is not null then
    update public.ai_developer_reassessment set assessment_link_id = l.id where id = r.id;
  end if;
  return jsonb_build_object('reused', false, 'link_id', l.id, 'ref', l.ref, 'seq', l.seq, 'status', l.status);
end $function$;
CREATE OR REPLACE FUNCTION public.ai_dev_recover_assessment(p_issue_number integer, p_comment_id bigint, p_comment_text text)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public', 'pg_temp'
AS $function$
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
  if exists (select 1 from public.ai_developer_assessment where thread_id = t.id)
     and not exists (select 1 from public.ai_developer_reassessment where thread_id = t.id
                       and assessment_link_id = l.id and completed_at is null) then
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
    v_json := public.ai_dev_extract_assessment_json(p_comment_text);
  exception when others then v_json := null;
  end;
  v_bad := public.ai_dev_assess_problem(v_json);
  if v_bad is not null then
    return jsonb_build_object('recovered', false, 'reason', v_bad);
  end if;
  insert into public.ai_developer_assessment as a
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
  on conflict (thread_id) do update set
          ticket_id = excluded.ticket_id, link_id = excluded.link_id, message_id = excluded.message_id, intent = excluded.intent,
          classification = excluded.classification, recommendation = excluded.recommendation, protected_area = excluded.protected_area,
          confidence = excluded.confidence, modules = excluded.modules, tables = excluded.tables, requirements = excluded.requirements,
          acceptance_criteria = excluded.acceptance_criteria, cross_module_risks = excluded.cross_module_risks,
          regression_tests = excluded.regression_tests, questions = excluded.questions, evidence = excluded.evidence,
          summary = excluded.summary, revision = a.revision + 1, updated_at = now()
  where exists (select 1 from public.ai_developer_reassessment where thread_id = t.id
                  and assessment_link_id = l.id and completed_at is null);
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
$function$;
CREATE OR REPLACE FUNCTION public.ai_developer_assessment_get(p_thread_id uuid)
 RETURNS jsonb
 LANGUAGE plpgsql
 STABLE SECURITY DEFINER
 SET search_path TO 'public', 'pg_temp'
AS $function$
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
    'revision', a.revision, 'created_at', a.created_at, 'updated_at', a.updated_at, 'message_id', a.message_id,
    'reassessment_pending', exists (select 1 from public.ai_developer_reassessment r
      where r.thread_id = a.thread_id and r.completed_at is null));
end $function$;

-- Reassert the existing role boundaries for every replaced SECURITY DEFINER RPC.
revoke all on function public.ai_dev_assess_candidates(integer) from public, anon, authenticated;
revoke all on function public.ai_dev_assess_prepare(uuid) from public, anon, authenticated;
revoke all on function public.ai_dev_assess_reserve(uuid, text) from public, anon, authenticated;
revoke all on function public.ai_dev_recover_assessment(integer, bigint, text) from public, anon, authenticated;
revoke all on function public.ai_developer_assessment_get(uuid) from public, anon;
grant execute on function public.ai_dev_assess_candidates(integer) to service_role;
grant execute on function public.ai_dev_assess_prepare(uuid) to service_role;
grant execute on function public.ai_dev_assess_reserve(uuid, text) to service_role;
grant execute on function public.ai_dev_recover_assessment(integer, bigint, text) to service_role;
grant execute on function public.ai_developer_assessment_get(uuid) to authenticated, service_role;
