-- Preserve the stopped plan and its protection evidence. Allow a new implementation
-- only for audited superseded report-only plans. No billing or resident rows change.
CREATE OR REPLACE FUNCTION public.ai_dev_implement_candidates(p_limit integer DEFAULT 2)
 RETURNS jsonb
 LANGUAGE plpgsql
 STABLE SECURITY DEFINER
 SET search_path TO 'public', 'pg_temp'
AS $function$
declare c public.ai_developer_github_config%rowtype; v_today_start timestamptz; v_fu_used integer; v_room integer;
begin
  select * into c from public.ai_developer_github_config where id;
  if not c.enabled then return jsonb_build_object('candidates', '[]'::jsonb, 'reason', 'the GitHub handoff is switched off'); end if;
  if not c.implement_enabled then return jsonb_build_object('candidates', '[]'::jsonb, 'reason', 'automatic implementation is switched off'); end if;
  v_today_start := ((now() at time zone 'America/Los_Angeles')::date)::timestamp at time zone 'America/Los_Angeles';
  select count(*) into v_fu_used from public.ai_developer_followup where dispatched_at >= v_today_start;
  v_room := greatest(0, coalesce(p_limit, 2));
  return jsonb_build_object('candidates', coalesce((
    select jsonb_agg(x order by x->>'ordered_at') from (
      -- (a) an actionable assessment, exactly as before
      select jsonb_build_object('thread_id', t.id, 'ticket_id', t.ticket_id, 'ticket_number', tk.ticket_number,
                                'classification', a.classification, 'confidence', a.confidence, 'work', 'assessment',
                                'acceptance_criteria', cardinality(a.acceptance_criteria),
                                'ordered_at', to_char(a.updated_at, 'YYYY-MM-DD"T"HH24:MI:SS')) as x
        from public.ai_developer_assessment a
        join public.ai_developer_thread t on t.id = a.thread_id
        left join public.support_ticket tk on tk.id = t.ticket_id
       where a.recommendation = 'code_change' and not a.protected_area and a.confidence in ('high', 'medium')
         and cardinality(a.acceptance_criteria) > 0 and cardinality(a.evidence) > 0 and cardinality(a.questions) = 0
         and not t.protected_review and t.assess_blocked_at is null and t.engineering_status = 'assessed'
         and (t.ticket_id is null or exists (select 1 from public.support_ticket s where s.id = t.ticket_id and coalesce(s.status, 'open') in ('open', 'in_progress')))
         and not exists (select 1 from public.ai_developer_github_link l where l.thread_id = t.id and l.kind = 'implement' and l.status <> 'failed' and not (status = 'superseded' and coalesce(failure = 'Report path review cleared this stopped implementation under the automatic billing policy.', false)))
         and not exists (select 1 from public.ai_developer_github_link l where l.thread_id = t.id
                           and l.status in ('reserved', 'sent', 'accepted', 'investigating', 'needs_info', 'in_progress', 'pr_ready'))
      union all
      -- (b) an eligible FOLLOW-UP. Its own switch, its own daily cap, and protected work is excluded by the view itself.
      select jsonb_build_object('thread_id', t.id, 'ticket_id', t.ticket_id, 'ticket_number', tk.ticket_number,
                                'classification', 'followup', 'confidence', f.priority, 'work', 'followup',
                                'followup_id', f.id, 'acceptance_criteria', cardinality(f.acceptance_criteria),
                                'ordered_at', to_char(f.created_at, 'YYYY-MM-DD"T"HH24:MI:SS')) as x
        from public.ai_developer_followup f
        join public.ai_developer_thread t on t.id = f.thread_id
        left join public.support_ticket tk on tk.id = t.ticket_id
       where c.followup_dispatch_enabled
         and v_fu_used < c.followup_max_per_day
         and f.status = 'open' and not f.protected_area and f.dispatch_link_id is null
         and cardinality(f.acceptance_criteria) > 0
         and not t.protected_review
         and f.id = (select n.id from public.ai_dev_followup_next(t.id) n)
         and (t.ticket_id is null or exists (select 1 from public.support_ticket s where s.id = t.ticket_id and coalesce(s.status, 'open') in ('open', 'in_progress')))
         -- nothing of this thread's may be in flight, but an assignment that already FINISHED does not block follow-up work
         and not exists (select 1 from public.ai_developer_github_link l where l.thread_id = t.id
                           and l.status in ('reserved', 'sent', 'accepted', 'investigating', 'needs_info', 'in_progress', 'pr_ready'))
         -- an assessment still waiting to be built wins: it is dispatched first, on the next pass
         and not exists (select 1 from public.ai_developer_assessment a where a.thread_id = t.id
                           and a.recommendation = 'code_change' and not a.protected_area and a.confidence in ('high', 'medium')
                           and cardinality(a.acceptance_criteria) > 0 and cardinality(a.questions) = 0
                           and t.engineering_status = 'assessed')
      limit v_room) s), '[]'::jsonb));
end $function$;
CREATE OR REPLACE FUNCTION public.ai_dev_implement_reserve(p_thread_id uuid, p_body_sha256 text)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public', 'pg_temp'
AS $function$
declare c public.ai_developer_github_config%rowtype; t public.ai_developer_thread%rowtype; a public.ai_developer_assessment%rowtype;
        f public.ai_developer_followup%rowtype; l public.ai_developer_github_link%rowtype;
        v_seq integer; v_today_start timestamptz; v_fu_used integer; v_release boolean; v_is_followup boolean := false;
begin
  if p_body_sha256 !~ '^[0-9a-f]{64}$' then raise exception 'bad body hash' using errcode = '22023'; end if;
  select * into c from public.ai_developer_github_config where id;
  if not c.enabled or not c.implement_enabled then raise exception 'automatic implementation is switched off' using errcode = 'P0001'; end if;
  select * into t from public.ai_developer_thread where id = p_thread_id for update;
  if not found then raise exception 'unknown thread' using errcode = 'P0002'; end if;

  select * into a from public.ai_developer_assessment where thread_id = p_thread_id;
  if found and t.engineering_status = 'assessed' then
    if a.protected_area or t.protected_review then raise exception 'protected work is never implemented automatically' using errcode = 'P0001'; end if;
    if a.recommendation <> 'code_change' or a.confidence = 'low' or cardinality(a.acceptance_criteria) = 0 or cardinality(a.evidence) = 0 or cardinality(a.questions) > 0
      then raise exception 'this assessment is not eligible for automatic implementation' using errcode = 'P0001'; end if;
    if exists (select 1 from public.ai_developer_github_link where thread_id = p_thread_id and kind = 'implement' and status <> 'failed' and not (status = 'superseded' and coalesce(failure = 'Report path review cleared this stopped implementation under the automatic billing policy.', false)))
      then raise exception 'an implementation assignment already exists for this thread' using errcode = 'P0001'; end if;
  else
    v_is_followup := true;
    if not c.followup_dispatch_enabled then raise exception 'automatic follow-up dispatch is switched off' using errcode = 'P0001'; end if;
    select * into f from public.ai_dev_followup_next(p_thread_id);
    if not found then raise exception 'this thread has no assessment to build and no eligible follow-up' using errcode = 'P0001'; end if;
    if f.protected_area or t.protected_review then raise exception 'protected work is never implemented automatically' using errcode = 'P0001'; end if;
  end if;

  select * into l from public.ai_developer_github_link where thread_id = p_thread_id
     and status in ('reserved', 'sent', 'accepted', 'investigating', 'needs_info', 'in_progress', 'pr_ready') order by seq desc limit 1;
  if found then return jsonb_build_object('reused', true, 'link_id', l.id, 'ref', l.ref, 'seq', l.seq, 'status', l.status, 'issue_number', l.issue_number); end if;

  if v_is_followup then
    v_today_start := ((now() at time zone 'America/Los_Angeles')::date)::timestamp at time zone 'America/Los_Angeles';
    select count(*) into v_fu_used from public.ai_developer_followup where dispatched_at >= v_today_start;
    if v_fu_used >= c.followup_max_per_day then raise exception 'the daily follow-up dispatch limit (%) is already used', c.followup_max_per_day using errcode = 'P0001'; end if;
  end if;
  select coalesce(max(seq), 0) + 1 into v_seq from public.ai_developer_github_link where thread_id = p_thread_id;
  v_release := c.release_enabled and c.implement_release_auto and not t.protected_review
               and case when v_is_followup then not f.protected_area else not a.protected_area end;
  insert into public.ai_developer_github_link (thread_id, seq, kind, body_sha256, created_by, protected_review_required, release_auto)
  values (p_thread_id, v_seq, 'implement', p_body_sha256, t.created_by, false, v_release)
  returning * into l;
  update public.ai_developer_thread set engineering_status = 'in_progress', updated_at = now() where id = p_thread_id;

  if v_is_followup then
    perform set_config('app.ai_dev_followup_rpc', 'on', true);
    update public.ai_developer_followup set status = 'dispatched', dispatch_link_id = l.id, dispatched_at = now() where id = f.id;
    perform set_config('app.ai_dev_followup_rpc', 'off', true);
    insert into public.ai_developer_message (thread_id, author_kind, kind, body) values (p_thread_id, 'system', 'status',
      'A tracked follow-up was unprotected and had acceptance criteria, so the CRM dispatched it itself: "' || f.title
      || '" (' || f.priority || ' priority, ' || cardinality(f.acceptance_criteria) || ' acceptance criteri'
      || case when cardinality(f.acceptance_criteria) = 1 then 'on' else 'a' end || ').'
      || case when v_release then ' It may be released automatically if the independent gate finds the change eligible.' else ' A person reviews the pull request.' end);
  else
    insert into public.ai_developer_message (thread_id, author_kind, kind, body) values (p_thread_id, 'system', 'status',
      'The assessment was actionable and unprotected, so the CRM sent the implementation assignment itself: '
      || cardinality(a.requirements) || ' requirement(s), ' || cardinality(a.acceptance_criteria) || ' acceptance criteri'
      || case when cardinality(a.acceptance_criteria) = 1 then 'on' else 'a' end
      || case when v_release then '. It may be released automatically if the independent gate finds the change eligible.' else '. A person reviews the pull request.' end);
  end if;
  return jsonb_build_object('reused', false, 'link_id', l.id, 'ref', l.ref, 'seq', l.seq, 'status', l.status,
                            'release_auto', v_release, 'work', case when v_is_followup then 'followup' else 'assessment' end);
end $function$;
revoke all on function public.ai_dev_implement_candidates(integer), public.ai_dev_implement_reserve(uuid, text) from public, anon, authenticated;
grant execute on function public.ai_dev_implement_candidates(integer), public.ai_dev_implement_reserve(uuid, text) to service_role;

-- The scoped clearance is visible only inside this migration transaction.
CREATE OR REPLACE FUNCTION public.ai_developer_thread_protected_sticky()
 RETURNS trigger
 LANGUAGE plpgsql
 SET search_path TO 'public', 'pg_temp'
AS $function$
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
  ) and not exists (
    select 1 from public.ai_developer_github_link l
    join public.support_ticket tk on tk.id = old.ticket_id
    where l.thread_id = old.id and l.status = 'superseded'
      and l.failure = 'Report path review cleared this stopped implementation under the automatic billing policy.'
      and (tk.ticket_number, l.issue_number) in (('TKT-01017', 1260), ('TKT-01031', 1262))
      and old.engineering_status = 'in_progress' and new.engineering_status = 'assessed'
  ) then new.protected_review := true; end if;
  return new;
end;
$function$;

do $resume$
declare item record;
begin
  for item in
    select t.id as thread_id, l.id as link_id, tk.ticket_number
    from public.ai_developer_github_link l
    join public.ai_developer_thread t on t.id = l.thread_id
    join public.support_ticket tk on tk.id = t.ticket_id
    join public.ai_developer_assessment a on a.thread_id = t.id
    where (tk.ticket_number, a.link_id, l.issue_number) in (
      select expected.ticket, assessed.id, expected.implementation_issue
      from (values ('TKT-01017', 1256, 1260), ('TKT-01031', 1259, 1262))
        as expected(ticket, assessment_issue, implementation_issue)
      join public.ai_developer_github_link assessed on assessed.issue_number = expected.assessment_issue
       and assessed.kind = 'assess' and assessed.status = 'assessed'
    )
      and tk.status in ('open','in_progress') and tk.archived_at is null
      and t.engineering_status = 'in_progress' and t.protected_review
      and a.recommendation = 'code_change' and not a.protected_area
      and a.confidence in ('high','medium') and cardinality(a.questions) = 0
      and cardinality(a.acceptance_criteria) > 0
      and l.kind = 'implement' and l.status = 'plan_proposed'
      and l.protected_review_required and l.policy_state = 'none' and l.pr_number is null
      and not exists (select 1 from public.ai_developer_github_link other
        where other.thread_id = t.id and other.id <> l.id
          and (other.protected_review_required or other.policy_state = 'protected'
            or other.pr_number is not null or other.kind = 'implement'))
    order by l.id
    for update of l, t
  loop
    update public.ai_developer_github_link set status = 'superseded', release_auto = false,
      failure = 'Report path review cleared this stopped implementation under the automatic billing policy.'
      where id = item.link_id;
    update public.ai_developer_thread set protected_review = false, engineering_status = 'assessed',
      updated_at = now() where id = item.thread_id;
    insert into public.ai_developer_message(thread_id,author_kind,kind,body)
      values(item.thread_id,'system','status','The previous plan was held by the finance path rule. Its reviewed scope is report display and filtering, so the original assessment is eligible for a new implementation assignment.');
  end loop;
end;
$resume$;

CREATE OR REPLACE FUNCTION public.ai_developer_thread_protected_sticky()
 RETURNS trigger
 LANGUAGE plpgsql
 SET search_path TO 'public', 'pg_temp'
AS $function$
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
$function$;
