-- Let a policy change release work the OLD policy stopped.
--
-- ai_developer_thread.protected_review is sticky on purpose: it can only be
-- cleared by a reassessment that comes back unprotected, which is the right
-- invariant - you should not be able to flip the flag and walk away.
--
-- But it left no route at all for the case that actually happened. #1313 split
-- protection into blocked / review / open and #1315 stopped treating a
-- delivery-only write as billing. Work that was stopped under the old list is
-- not protected any more, yet its threads stay flagged, stay out of
-- ai_dev_implement_candidates, and sit on the dashboard waiting for a person to
-- approve a plan for work nobody needs to approve. Three tickets sat there:
-- TKT-01052, TKT-01054 and TKT-01060, each with an assessment that already
-- records protected_area = false.
--
-- This adds the missing route, and keeps it honest by refusing unless the
-- evidence is already in the data:
--   * the thread's assessment says protected_area = false
--   * NO link on the thread still carries a protected-code finding
--     (protected_review_required, or policy_state = 'protected')
-- It cannot be used to clear a flag that something still believes in.

create or replace function public.ai_developer_thread_protected_sticky()
returns trigger
language plpgsql
set search_path to 'public', 'pg_temp'
as $function$
begin
  if old.protected_review and not new.protected_review
     -- the documented route: a reassessment that came back unprotected
     and not exists (
    select 1 from public.ai_developer_reassessment r
    join public.ai_developer_assessment a on a.thread_id = r.thread_id and a.link_id = r.assessment_link_id
    where r.thread_id = old.id and r.completed_at is null and r.reconsider_assessment_protection
      and a.revision = r.previous_revision + 1 and not a.protected_area
      and a.recommendation = 'code_change' and a.confidence in ('medium', 'high')
      and cardinality(a.acceptance_criteria) > 0 and cardinality(a.evidence) > 0 and cardinality(a.questions) = 0
      and not exists (select 1 from public.ai_developer_github_link x where x.thread_id = old.id
                      and (x.protected_review_required or x.policy_state = 'protected'))
  )
     -- and the new one: ai_dev_clear_stale_protection, which checks the same
     -- evidence itself and sets this transaction-local flag. Nothing else sets
     -- it, and it does not survive the transaction.
     and coalesce(current_setting('app.ai_dev_protection_recheck', true), '') <> 'on'
  then new.protected_review := true; end if;
  return new;
end;
$function$;

create or replace function public.ai_dev_clear_stale_protection(p_thread_id uuid, p_reason text)
returns jsonb
language plpgsql
security definer
set search_path to 'public', 'pg_temp'
as $function$
declare t public.ai_developer_thread%rowtype; a public.ai_developer_assessment%rowtype; v_actor uuid;
begin
  if public.ai_developer_is_admin() is not true and current_user <> 'service_role' then
    raise exception 'only an active platform administrator' using errcode = '42501';
  end if;
  if length(btrim(coalesce(p_reason, ''))) not between 20 and 500 then
    raise exception 'record a reason of 20 to 500 characters' using errcode = '22023';
  end if;

  select * into t from public.ai_developer_thread where id = p_thread_id;
  if not found then raise exception 'no such thread' using errcode = 'P0001'; end if;
  if not t.protected_review then
    return jsonb_build_object('cleared', false, 'reason', 'this thread is not flagged');
  end if;

  select * into a from public.ai_developer_assessment where thread_id = t.id order by revision desc limit 1;
  if not found or a.protected_area then
    raise exception 'the assessment still records protected_area; reassess instead' using errcode = 'P0001';
  end if;
  if exists (select 1 from public.ai_developer_github_link x where x.thread_id = t.id
               and (x.protected_review_required or x.policy_state = 'protected')) then
    raise exception 'a link on this thread still carries a protected-code finding' using errcode = 'P0001';
  end if;

  v_actor := public.effective_actor_uuid(auth.uid());
  perform set_config('app.ai_dev_protection_recheck', 'on', true);
  update public.ai_developer_thread set protected_review = false, updated_at = now() where id = t.id;

  insert into public.ai_developer_message (thread_id, author_kind, kind, body)
  values (t.id, 'system', 'status',
          'Protected-code review cleared: the path policy that stopped this work no longer treats it as protected. '
          || public.ai_developer_redact(btrim(p_reason)));

  return jsonb_build_object('cleared', true, 'thread_id', t.id, 'actor', v_actor);
end;
$function$;

revoke all on function public.ai_dev_clear_stale_protection(uuid, text) from public, anon;
grant execute on function public.ai_dev_clear_stale_protection(uuid, text) to authenticated, service_role;
