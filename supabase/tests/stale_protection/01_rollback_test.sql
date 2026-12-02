-- Live proof for ai_dev_clear_stale_protection and the server-side caller path
-- on ai_developer_request_reassessment.
--
-- ONE statement on purpose: a single DO block is atomic, so the RAISE at the
-- end rolls the fixture back even if the client autocommits each statement.
-- It builds its own synthetic ticket, thread, link and assessment; no real
-- record is read or written. Results are collected and raised in the final
-- message because a NOTICE does not survive every client.
--
-- WHY THIS EXISTS. Both functions shipped without a test, and both shipped with
-- a bug this file would have caught:
--   1. the caller check read current_user, which inside a SECURITY DEFINER
--      function is the OWNER, never the caller - so no server-side caller could
--      ever pass it, and it failed on first use (case 1 below);
--   2. the recheck flag was set with set_config(..., is_local => true), which
--      is local to the TRANSACTION, not the statement - so after one clear, a
--      later plain UPDATE in the same transaction could lower the sticky guard
--      (case 7, which only fails when it runs after a successful clear).
do $$
declare v_thread uuid; v_link uuid; v_owner uuid; v_ticket uuid; n int; out jsonb; r text[] := '{}';
begin
  select public.ai_dev_assess_owner() into v_owner;
  if v_owner is null then raise exception 'no active platform admin to own the fixture'; end if;

  insert into public.support_ticket (subject, description, status, reporter_id)
    values ('PROOF stale protection', 'synthetic fixture', 'open', v_owner) returning id into v_ticket;
  insert into public.ai_developer_thread (ticket_id, title, request_text, source, engineering_status, protected_review, created_by)
    values (v_ticket, 'PROOF thread', 'synthetic fixture', 'ticket', 'assessed', true, v_owner) returning id into v_thread;
  insert into public.ai_developer_github_link (thread_id, ref, seq, kind, body_sha256, status, issue_number, protected_review_required, policy_state, created_by)
    values (v_thread, gen_random_uuid(), 1, 'assess', repeat('a',64), 'assessed', 999999, false, 'none', v_owner) returning id into v_link;
  insert into public.ai_developer_assessment
    (thread_id, link_id, revision, classification, recommendation, protected_area, confidence,
     requirements, acceptance_criteria, questions, evidence, intent, summary)
    values (v_thread, v_link, 1, 'missing_feature', 'code_change', true, 'medium',
            array['a requirement'], array['an acceptance criterion'], '{}'::text[], array['src/x.js:1'],
            'A synthetic assessment used only by this rolled-back proof.',
            'A synthetic assessment used only by this rolled-back proof.');

  -- 1. A server-side caller must REACH the function, and be judged on evidence.
  begin
    out := public.ai_dev_clear_stale_protection(v_thread, 'Synthetic proof: a server-side caller must be able to reach this function.');
    r := array_append(r, 'FAIL cleared despite protected_area');
  exception
    when sqlstate '42501' then r := array_append(r, 'FAIL server-side caller refused (the current_user bug is back)');
    when others then r := array_append(r, case when sqlerrm like '%still records protected_area%'
        then 'PASS a server-side caller reaches it, and is refused on the EVIDENCE'
        else 'FAIL unexpected: ' || sqlerrm end);
  end;

  -- 2. With the assessment saying not-protected, it clears.
  update public.ai_developer_assessment set protected_area = false where thread_id = v_thread;
  out := public.ai_dev_clear_stale_protection(v_thread, 'Synthetic proof: the path policy no longer treats this work as protected.');
  r := array_append(r, case when (out->>'cleared')::boolean and not (select protected_review from public.ai_developer_thread where id = v_thread)
       then 'PASS a thread with no protected evidence is cleared' else 'FAIL not cleared' end);

  -- 3. It records WHY, so the dashboard does not just show a flag changing.
  select count(*) into n from public.ai_developer_message
   where thread_id = v_thread and kind='status' and body like 'Protected-code review cleared:%';
  r := array_append(r, case when n = 1 then 'PASS the reason is recorded on the thread' else 'FAIL status messages: ' || n end);

  -- 4. Calling it twice is a no-op, not an error.
  out := public.ai_dev_clear_stale_protection(v_thread, 'Synthetic proof: calling it twice must not raise.');
  r := array_append(r, case when (out->>'cleared')::boolean is false then 'PASS clearing an unflagged thread is a no-op' else 'FAIL second call' end);

  -- 5. A live protected-code finding still refuses, whatever the assessment says.
  update public.ai_developer_thread set protected_review = true where id = v_thread;
  update public.ai_developer_github_link set protected_review_required = true where id = v_link;
  begin
    out := public.ai_dev_clear_stale_protection(v_thread, 'Synthetic proof: a live finding must still refuse this.');
    r := array_append(r, 'FAIL a live protected-code finding was overridden');
  exception when others then
    r := array_append(r, case when sqlerrm like '%protected-code finding%' then 'PASS a live protected-code finding still refuses'
                    else 'FAIL unexpected: ' || sqlerrm end);
  end;
  update public.ai_developer_github_link set protected_review_required = false where id = v_link;

  -- 6. A reason that explains nothing is refused.
  begin
    out := public.ai_dev_clear_stale_protection(v_thread, 'too short');
    r := array_append(r, 'FAIL a short reason was accepted');
  exception when sqlstate '22023' then r := array_append(r, 'PASS a reason under 20 characters is refused');
    when others then r := array_append(r, 'FAIL unexpected: ' || sqlerrm); end;

  -- 7. THE FLAG-SCOPE BUG. This runs AFTER a successful clear on purpose: the
  --    recheck flag must already be back down, or the sticky guard is off for
  --    the rest of the transaction and this plain UPDATE succeeds.
  update public.ai_developer_thread set protected_review = false where id = v_thread;
  r := array_append(r, case when (select protected_review from public.ai_developer_thread where id = v_thread)
       then 'PASS a plain UPDATE still cannot clear the flag, even after a clear'
       else 'FAIL the recheck flag outlived its statement' end);

  -- 8. The server-side caller can also request a reassessment. The thread must
  --    still be flagged for there to be anything to reassess.
  update public.ai_developer_thread set protected_review = true where id = v_thread;
  begin
    perform public.ai_developer_request_reassessment(v_thread, 1,
      'Synthetic proof: a server-side caller must be able to request a reassessment after a policy change.', true);
    r := array_append(r, 'PASS a server-side caller can request a reassessment');
  exception
    when sqlstate '42501' then r := array_append(r, 'FAIL refused by the reassessment gate');
    when others then r := array_append(r, 'FAIL unexpected: ' || sqlerrm);
  end;

  raise exception E'RESULTS\n%\n--- rolled back, nothing persisted', array_to_string(r, E'\n');
end $$;
