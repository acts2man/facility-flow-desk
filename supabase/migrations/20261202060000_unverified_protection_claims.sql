-- An unverified plan-time protection claim must not be permanent.
--
-- Two different things set protection on a link, and they are not equally good
-- evidence:
--
--   1. The `care-hub:protected-review` label, applied by the Claude Code run
--      itself (20261113210000, `issue_label` branch). It sets
--      `protected_review_required = true` and leaves `policy_state = 'none'`.
--      That is the run's own PREDICTION about files it has not changed yet.
--
--   2. The GitHub Actions check "care-hub protected-code review required",
--      which `scripts/agent/pr-policy-check.mjs` computes from the actual diff.
--      It sets `policy_state = 'protected'`, verified by GitHub.
--
-- `ai_dev_clear_stale_protection` treated the two as interchangeable, so a
-- WRONG prediction could never be appealed: the thread stayed flagged, the
-- clearing function refused ("a link on this thread still carries a
-- protected-code finding"), and the work stopped for good.
--
-- Measured case (TKT-01060, "CRM TEXT for Invoice Feature", thread
-- afcfdcfc-3826-4f1a-a45c-1061c2d24c06): its own assessment records
-- `protected_area = false`, `recommendation = 'code_change'`, 5 acceptance
-- criteria, 0 questions, 4 evidence paths. Link #1329 carries
-- `protected_review_required = true` with `policy_state = 'none'` and no pull
-- request -- a pure plan-time claim, never computed. The one file it named,
-- `supabase/functions/crm-send-messages/index.ts`, is `open` tier under
-- `infra/agent/lib/policy.mjs`. The prediction was simply wrong.
--
-- The resume path added by 20261130162657 already uses exactly this triple
-- (`protected_review_required and policy_state = 'none' and pr_number is
-- null`) to mean "an unverified claim", so the distinction below is reused,
-- not invented. That path does not rescue this thread because it also requires
-- no other `kind = 'implement'` link to exist, and this thread has a
-- superseded one (#1310).
--
-- What changes: ONLY the link test inside `ai_dev_clear_stale_protection`.
-- A computed finding (`policy_state = 'protected'`) and a finding attached to a
-- real pull-request diff still block, exactly as before. An unverified
-- plan-time claim no longer does, and is cleared on the links that carry it so
-- it cannot immediately re-block.
--
-- What does NOT change: the administrator / server-side gate, the 20-500
-- character reason, the rule that the thread's own latest assessment must not
-- record `protected_area`, the sticky thread trigger (still lowered for exactly
-- one statement), and every other caller of `protected_review_required`.
-- Nothing here weakens the protected-path policy itself: the release gate and
-- the GitHub Actions check are untouched, so protected code is still refused on
-- the evidence that is actually computed.

create or replace function public.ai_dev_clear_stale_protection(p_thread_id uuid, p_reason text)
returns jsonb
language plpgsql
security definer
set search_path = public
as $$
declare
  t public.ai_developer_thread%rowtype;
  a public.ai_developer_assessment%rowtype;
  v_actor uuid;
  v_blocking int;
  v_claims int;
begin
  if public.ai_developer_is_admin() is not true
     and coalesce(auth.role(), '') <> 'service_role'
     and session_user not in ('postgres', 'supabase_admin') then
    raise exception 'only an active platform administrator or a server-side caller' using errcode = '42501';
  end if;
  if length(btrim(coalesce(p_reason, ''))) not between 20 and 500 then
    raise exception 'record a reason of 20 to 500 characters' using errcode = '22023';
  end if;

  select * into t from public.ai_developer_thread where id = p_thread_id for update;
  if not found then raise exception 'no such thread' using errcode = 'P0001'; end if;
  if not t.protected_review then
    return jsonb_build_object('cleared', false, 'reason', 'this thread is not flagged');
  end if;

  select * into a from public.ai_developer_assessment where thread_id = t.id order by revision desc limit 1;
  if not found or a.protected_area then
    raise exception 'the assessment still records protected_area; reassess instead' using errcode = 'P0001';
  end if;

  -- Computed, or attached to a real pull-request diff: still authoritative.
  select count(*) into v_blocking
    from public.ai_developer_github_link x
   where x.thread_id = t.id
     and (x.policy_state = 'protected'
          or (x.protected_review_required and x.pr_number is not null));
  if v_blocking > 0 then
    raise exception 'a link on this thread carries a COMPUTED protected-code finding (the GitHub Actions policy check, or a finding on a pull request); that cannot be cleared here'
      using errcode = 'P0001';
  end if;

  -- Unverified plan-time claims: the run's own prediction, never computed.
  select count(*) into v_claims
    from public.ai_developer_github_link x
   where x.thread_id = t.id
     and x.protected_review_required
     and x.policy_state = 'none'
     and x.pr_number is null;

  v_actor := public.effective_actor_uuid(auth.uid());

  update public.ai_developer_github_link
     set protected_review_required = false, last_event_at = now()
   where thread_id = t.id
     and protected_review_required
     and policy_state = 'none'
     and pr_number is null;

  perform set_config('app.ai_dev_protection_recheck', 'on', true);
  update public.ai_developer_thread set protected_review = false, updated_at = now() where id = t.id;
  -- Down again immediately: the guard is lowered for ONE statement, not for
  -- the rest of the transaction.
  perform set_config('app.ai_dev_protection_recheck', '', true);

  insert into public.ai_developer_message (thread_id, author_kind, kind, body)
  values (t.id, 'system', 'status',
          'Protected-code review cleared: the only protection on this work was the run''s own plan-time claim ('
          || v_claims || ' unverified link claim(s)), not the computed policy check, and the path policy does not treat this work as protected. '
          || public.ai_developer_redact(btrim(p_reason)));

  return jsonb_build_object('cleared', true, 'thread_id', t.id, 'actor', v_actor,
                            'unverified_claims_cleared', v_claims);
end;
$$;

revoke all on function public.ai_dev_clear_stale_protection(uuid, text) from public, anon;
grant execute on function public.ai_dev_clear_stale_protection(uuid, text) to authenticated, service_role;
