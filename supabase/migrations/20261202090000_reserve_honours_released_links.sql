-- The SECOND copy of the brittle literal, which kept the queue blocked.
--
-- 20261202080000 added `public.ai_dev_link_is_released` and used it in
-- `ai_dev_implement_candidates`, so a recovered thread is OFFERED to the
-- dispatcher again. Measured on live immediately afterwards: it was offered,
-- and the dispatch still did nothing. From the dispatcher's own reply at
-- 20:20 PT on 2026-12-01:
--
--   "implement":{"dispatched":0,"considered":1,"results":[
--     {"thread":"TKT-01027","outcome":"skipped",
--      "reason":"an implementation assignment already exists for this thread"}]}
--
-- Because `ai_dev_implement_reserve` carries its OWN copy of the same test,
-- with the same inline string comparison:
--
--   not (status = 'superseded' and coalesce(failure = 'Report path review
--    cleared this stopped implementation under the automatic billing
--    policy.', false))
--
-- so the candidate list said yes and the reservation said no. Two copies of one
-- rule, and fixing one of them changed nothing a person could see. This is the
-- argument for the shared predicate, made by the bug itself.
--
-- This replaces that second copy with the same `ai_dev_link_is_released` call.
-- Nothing else in the function changes: the switch check, the protected tests,
-- the eligibility ladder, the follow-up branch, its daily cap, the in-flight
-- reuse, the sequence, the release decision, both status messages and the
-- return shape are live's body, character for character.

create or replace function public.ai_dev_implement_reserve(p_thread_id uuid, p_body_sha256 text)
returns jsonb
language plpgsql
security definer
set search_path = public
as $$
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
    -- THE ONE CHANGE: the inline literal is now the shared predicate, so a link
    -- released by ANY recorded reason stops blocking, instead of only one exact
    -- sentence.
    if exists (select 1 from public.ai_developer_github_link where thread_id = p_thread_id and kind = 'implement' and status <> 'failed' and not (status = 'superseded' and public.ai_dev_link_is_released(failure)))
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
end;
$$;

revoke all on function public.ai_dev_implement_reserve(uuid, text) from public, anon;
grant execute on function public.ai_dev_implement_reserve(uuid, text) to authenticated, service_role;
