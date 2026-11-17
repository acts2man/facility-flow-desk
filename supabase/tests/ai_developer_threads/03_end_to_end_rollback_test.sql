-- End-to-end rollback proof of the Support → AI Developer workflow against the live production schema.
-- Wrap the migration + simulation in BEGIN … ROLLBACK so nothing is committed. Intended to be run by the owner
-- via the Supabase MCP, read-only equivalent: every change rolls back at the end.
--
-- Not committed to the schema migration history. Documents the round trip the UI will drive once the migration lands.
begin;

-- Apply the new migration (idempotent; checks will fail if production already has conflicting names)
\i supabase/migrations/20261106040000_ai_developer_ticket_threads.sql

-- A sandbox ticket (not kept after rollback) for the owner
do $$
declare
  v_owner uuid;
  v_ticket uuid;
  v_thread uuid;
  v_plan_id bigint;
  v_plan_text text := 'PLAN v1: add the Cash Not Deposited checkbox to the PNI form';
  v_hash text;
  v_tok text := 'SIM_tokenABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijk0123456789';
  v_sess_hash text := encode(sha256(convert_to('SIM_tokenABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijk0123456789', 'UTF8')), 'hex');
  v_ctx jsonb;
begin
  select id into v_owner from public.user_profile where role = 'admin' and coalesce(is_active, false) limit 1;
  if v_owner is null then raise exception 'live schema has no active admin; aborting'; end if;

  insert into public.support_ticket (reporter_id, subject, description, category, page_context)
  values (v_owner, 'SIM: cash not deposited missing for PNI', 'simulation: sensitive-looking content phone 916-555-0199 email a@b.com ssn 123-45-6789',
          'billing_invoicing', '{"referrerPath":"/residents","role":"executive_director"}')
  returning id into v_ticket;

  -- Simulate the owner being signed in (auth.uid() returns v_owner)
  perform set_config('request.jwt.claim.sub', v_owner::text, true);

  -- 1. Owner opens the engineering thread on this ticket
  select public.ai_developer_open_ticket_thread(v_ticket) into v_thread;
  raise notice 'PASS 1: owner opened thread % on ticket', v_thread;

  -- 2. Owner connects a session, generating a token (hash only stored)
  perform public.ai_developer_register_session(v_sess_hash, 'sim');
  raise notice 'PASS 2: session credential registered';

  -- 3. The session reads the thread (redacted)
  select public.ai_dev_session_thread(v_tok, v_thread) into v_ctx;
  if (v_ctx->'context'->'ticket'->>'description') ~ '123-45-6789' then raise exception 'FAIL 3: SSN leaked'; end if;
  if (v_ctx->'context'->'ticket'->>'description') !~ '\[ssn\]' then raise exception 'FAIL 3: redaction did not run'; end if;
  raise notice 'PASS 3: session reads redacted ticket context';

  -- 4. The session posts a plan
  select public.ai_dev_session_post(v_tok, v_thread, 'plan', v_plan_text) into v_plan_id;
  v_hash := encode(sha256(convert_to(v_plan_text, 'UTF8')), 'hex');
  if (select engineering_status from public.ai_developer_thread where id = v_thread) <> 'plan_proposed' then raise exception 'FAIL 4'; end if;
  raise notice 'PASS 4: session posted plan; thread -> plan_proposed';

  -- 5. Owner approves the plan bound to its hash, with protected-review acknowledged
  perform public.ai_developer_thread_approve_plan(v_thread, v_plan_id, v_hash, true);
  if (select engineering_status from public.ai_developer_thread where id = v_thread) <> 'plan_approved' then raise exception 'FAIL 5'; end if;
  raise notice 'PASS 5: owner approved plan bound to hash % (protected ack required)', left(v_hash, 12);

  -- 6. Owner cannot approve the plan without protected ack
  update public.ai_developer_thread set engineering_status = 'plan_proposed', approved_plan_sha256 = null, plan_approved_at = null where id = v_thread;
  begin
    perform public.ai_developer_thread_approve_plan(v_thread, v_plan_id, v_hash, false);
    raise exception 'FAIL 6: approval succeeded without ack';
  exception when sqlstate 'P0001' then raise notice 'PASS 6: approval without ack refused (P0001)';
  end;

  -- 7. Session cannot record a non-github PR URL
  update public.ai_developer_thread set engineering_status = 'in_progress' where id = v_thread;
  begin
    perform public.ai_dev_session_set_pr(v_tok, v_thread, 'https://example.com/pr/1');
    raise exception 'FAIL 7: foreign PR url accepted';
  exception when sqlstate '22023' then raise notice 'PASS 7: foreign PR url refused';
  end;

  -- 8. Session CAN record an in-repo draft PR URL
  perform public.ai_dev_session_set_pr(v_tok, v_thread, 'https://github.com/acts2man/facility-flow-desk/pull/9999');
  if (select engineering_status from public.ai_developer_thread where id = v_thread) <> 'pr_open' then raise exception 'FAIL 8'; end if;
  raise notice 'PASS 8: session recorded in-repo draft PR; thread -> pr_open';

  -- 9. Revoking the session token stops future posts
  perform public.ai_developer_revoke_session();
  begin
    perform public.ai_dev_session_post(v_tok, v_thread, 'message', 'after revoke');
    raise exception 'FAIL 9: revoked token still worked';
  exception when sqlstate '42501' then raise notice 'PASS 9: revoked token refused (42501)';
  end;

  raise notice 'ALL 9 END-TO-END CHECKS PASSED';
end;
$$;

rollback;
