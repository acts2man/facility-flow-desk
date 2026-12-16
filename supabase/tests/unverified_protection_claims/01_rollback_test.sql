-- Proof for 20261202060000_unverified_protection_claims.sql
--
-- Run this AFTER the migration's text, in ONE batch, on live. The batch always
-- ends in RAISE EXCEPTION, so everything here -- including the migration's
-- `create or replace function` -- rolls back. Nothing persists.
--
-- Measured 2026-12-02 against the real stuck thread for TKT-01060: 11 passed,
-- 0 failed; live still had the old function body afterwards.

do $proof$
declare
  v_thread uuid; r jsonb; out text[] := '{}'; pass int := 0; fail int := 0;
  v_link uuid;
  v_reason text := 'Live rolled-back proof of the unverified plan-time protection claim rule.';
begin
  select t.id into v_thread from public.ai_developer_thread t
   where t.ticket_id = (select id from public.support_ticket where ticket_number = 'TKT-01060');

  if (select protected_review from public.ai_developer_thread where id = v_thread) then
    pass := pass + 1; out := array_append(out, 'PASS precondition: thread flagged protected_review');
  else fail := fail + 1; out := array_append(out, 'FAIL precondition: thread not flagged'); end if;

  if exists (select 1 from public.ai_developer_github_link
             where thread_id = v_thread and protected_review_required
               and policy_state = 'none' and pr_number is null) then
    pass := pass + 1; out := array_append(out, 'PASS precondition: an unverified plan-time claim exists');
  else fail := fail + 1; out := array_append(out, 'FAIL precondition: no unverified claim'); end if;

  if not exists (select 1 from public.ai_developer_github_link
                 where thread_id = v_thread
                   and (policy_state = 'protected' or (protected_review_required and pr_number is not null))) then
    pass := pass + 1; out := array_append(out, 'PASS precondition: NO computed finding on this thread');
  else fail := fail + 1; out := array_append(out, 'FAIL precondition: a computed finding exists'); end if;

  begin
    r := public.ai_dev_clear_stale_protection(v_thread, 'too short');
    fail := fail + 1; out := array_append(out, 'FAIL case1: short reason accepted');
  exception when sqlstate '22023' then
    pass := pass + 1; out := array_append(out, 'PASS case1: short reason refused 22023');
  end;

  r := public.ai_dev_clear_stale_protection(v_thread, v_reason);
  if (r->>'cleared') = 'true' then
    pass := pass + 1; out := array_append(out, 'PASS case2: cleared=true, unverified_claims_cleared=' || (r->>'unverified_claims_cleared'));
  else fail := fail + 1; out := array_append(out, 'FAIL case2: ' || r::text); end if;

  if not (select protected_review from public.ai_developer_thread where id = v_thread) then
    pass := pass + 1; out := array_append(out, 'PASS case3: thread protected_review is now false');
  else fail := fail + 1; out := array_append(out, 'FAIL case3: thread still flagged'); end if;

  if not exists (select 1 from public.ai_developer_github_link
                 where thread_id = v_thread and protected_review_required) then
    pass := pass + 1; out := array_append(out, 'PASS case4: no link still carries the claim');
  else fail := fail + 1; out := array_append(out, 'FAIL case4: a link still carries the claim'); end if;

  r := public.ai_dev_clear_stale_protection(v_thread, v_reason);
  if (r->>'cleared') = 'false' then
    pass := pass + 1; out := array_append(out, 'PASS case5: second call is a no-op');
  else fail := fail + 1; out := array_append(out, 'FAIL case5: ' || r::text); end if;

  -- A COMPUTED finding must still refuse. Re-flag and plant one.
  perform set_config('app.ai_dev_protection_recheck', 'on', true);
  update public.ai_developer_thread set protected_review = true where id = v_thread;
  perform set_config('app.ai_dev_protection_recheck', '', true);
  select id into v_link from public.ai_developer_github_link where thread_id = v_thread order by issue_number desc limit 1;
  update public.ai_developer_github_link set policy_state = 'protected' where id = v_link;
  begin
    r := public.ai_dev_clear_stale_protection(v_thread, v_reason);
    fail := fail + 1; out := array_append(out, 'FAIL case6: computed finding was cleared anyway');
  exception when sqlstate 'P0001' then
    pass := pass + 1; out := array_append(out, 'PASS case6: computed policy_state=protected still refuses');
  end;
  update public.ai_developer_github_link set policy_state = 'none' where id = v_link;

  -- A claim attached to a real pull request must still refuse.
  update public.ai_developer_github_link set protected_review_required = true, pr_number = 999999 where id = v_link;
  begin
    r := public.ai_dev_clear_stale_protection(v_thread, v_reason);
    fail := fail + 1; out := array_append(out, 'FAIL case7: PR-backed finding was cleared anyway');
  exception when sqlstate 'P0001' then
    pass := pass + 1; out := array_append(out, 'PASS case7: PR-backed finding still refuses');
  end;
  update public.ai_developer_github_link set pr_number = null where id = v_link;

  -- An assessment that itself records protected_area must still refuse.
  update public.ai_developer_assessment set protected_area = true
   where thread_id = v_thread
     and revision = (select max(revision) from public.ai_developer_assessment where thread_id = v_thread);
  begin
    r := public.ai_dev_clear_stale_protection(v_thread, v_reason);
    fail := fail + 1; out := array_append(out, 'FAIL case8: protected_area assessment was cleared anyway');
  exception when sqlstate 'P0001' then
    pass := pass + 1; out := array_append(out, 'PASS case8: assessment protected_area still refuses');
  end;

  raise exception E'ROLLED BACK PROOF\n%\n\npassed=% failed=%',
    array_to_string(out, E'\n'), pass, fail;
end $proof$;
