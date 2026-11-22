-- An open follow-up carried through the EXISTING autonomous cycle: discovered, dispatched with its own history, its
-- progress recorded from the run's own records, protected work escalated, a failed run resumed - and still not closed
-- until every acceptance criterion is verified in production. Run on a throwaway cluster; no live data is touched.
\set ON_ERROR_STOP 1
create or replace function pg_temp.ck3(p_ok boolean, p_label text) returns void language plpgsql as $$
begin if p_ok then raise notice 'PASS %', p_label; else raise exception 'FAIL %', p_label; end if; end $$;
create or replace function pg_temp.err3(p_sql text, p_like text, p_label text) returns void language plpgsql as $$
begin
  begin execute p_sql; exception when others then
    if sqlerrm ilike p_like or sqlstate ilike p_like then raise notice 'PASS %', p_label; return; end if;
    raise exception 'FAIL %: wrong error % / %', p_label, sqlstate, sqlerrm;
  end;
  raise exception 'FAIL %: statement was allowed', p_label;
end $$;
grant execute on function pg_temp.ck3(boolean, text) to anon, authenticated, service_role;
grant execute on function pg_temp.err3(text, text, text) to anon, authenticated, service_role;

reset role;
-- A snapshot of the CRM tables this must never touch, compared again at the end of the file.
do $$
declare r record; v_n bigint;
begin
  create temp table crm_snapshot (relname text, n bigint);
  for r in select unnest(array['resident','lead','accounting_invoice','contractor_payment','check_register','timecard','staff']) as t loop
    if to_regclass('public.' || r.t) is not null then
      execute format('select count(*) from public.%I', r.t) into v_n;
      insert into crm_snapshot values (r.t, v_n);
    end if;
  end loop;
end $$;

update public.ai_developer_github_config set enabled = true, implement_enabled = true, implement_max_per_day = 20,
       followup_dispatch_enabled = true, followup_max_per_day = 10, release_enabled = true, implement_release_auto = false where id;

-- 1. DISCOVERY: a follow-up with no support ticket is no longer invisible ------------------------------------------------
-- Before this migration ai_dev_followup_next and all three dispatch functions joined ai_developer_thread, so the
-- developer's own residue could be recorded and never picked up.
set role authenticated; set request.jwt.claim.sub = '00000000-0000-0000-0000-00000000000a';
select public.ai_developer_followup_create(
  null, 'Resume cycle: unprotected engineering residue',
  'An earlier run left work unfinished and there was no way for the next cycle to find it.',
  'The next authorized cycle picks it up with its history intact.',
  'Dispatch it and continue from the recorded step',
  'high', array['ai_developer'], array[]::text[],
  array['The follow-up is discovered by the dispatcher', 'Its history travels with the assignment'],
  array['supabase/migrations/20261123002900_ai_developer_followup_autonomous_cycle.sql'], false, null) as fu \gset
reset role;
select pg_temp.ck3((select thread_id is not null from public.ai_developer_followup where id = :'fu'::uuid),
  'a follow-up recorded with no support ticket is given an engineering thread at once, so a cycle can find it');
select pg_temp.ck3((select t.source = 'direct' and t.ticket_id is null and t.created_by = '00000000-0000-0000-0000-00000000000a'::uuid
                      from public.ai_developer_thread t
                      join public.ai_developer_followup f on f.thread_id = t.id where f.id = :'fu'::uuid),
  'and that thread is an ordinary direct assignment owned by the platform administrator, not a new kind of record');
select thread_id as th from public.ai_developer_followup where id = :'fu'::uuid \gset
select set_config('app.fu', :'fu', false), set_config('app.th', :'th', false);

-- A pre-existing thread-less follow-up (recorded by the previous proof, before this migration) is adopted on request.
select id as old_fu from public.ai_developer_followup where thread_id is null limit 1 \gset
set role authenticated; set request.jwt.claim.sub = '00000000-0000-0000-0000-00000000000a';
select public.ai_developer_followup_adopt(:'old_fu'::uuid) as adopted \gset
select pg_temp.ck3((:'adopted'::jsonb->>'ok')::boolean, 'a follow-up recorded BEFORE this change is adopted into a thread on request');
reset role;
select pg_temp.ck3((select thread_id is not null from public.ai_developer_followup where id = :'old_fu'::uuid),
  'so nothing recorded earlier is stranded');

-- 2. RESUME: the assignment carries what was already done ----------------------------------------------------------------
set role authenticated; set request.jwt.claim.sub = '00000000-0000-0000-0000-00000000000a';
select public.ai_developer_followup_progress_record(:'fu'::uuid, 'action',
  'Read the three dispatch functions and the webhook reducer before designing', null,
  jsonb_build_object('issue_url', 'https://github.com/acts2man/facility-flow-desk/issues/1081'), 'completed',
  'Write the migration');
select public.ai_developer_followup_criterion_set(:'fu'::uuid, 1, 'met_unverified', null, 'believed done, not seen in production');
reset role;
select pg_temp.ck3((select count(*) from public.ai_developer_followup_criterion where followup_id = :'fu'::uuid) = 2,
  'its two acceptance criteria exist as rows with their own state');

do $$
declare v jsonb; v_reqs text; v_crit text;
begin
  v := public.ai_dev_implement_prepare(current_setting('app.th')::uuid);
  perform pg_temp.ck3(v->>'kind' = 'implement', 'the follow-up is prepared as an ordinary implementation assignment');
  v_reqs := (v->'assessment'->'requirements')::text;
  perform pg_temp.ck3((v->'assessment'->'requirements')::text ilike '%ALREADY DONE%',
    'the assignment states what an earlier run already did, and says not to repeat it');
  perform pg_temp.ck3((v->'assessment'->'requirements')::text ilike '%Read the three dispatch functions%',
    'naming the completed step itself, so the next run continues instead of restarting');
  perform pg_temp.ck3((v->'assessment'->'requirements')::text ilike '%stopped at: Write the migration%',
    'and the step the work stopped at');
  v_crit := (v->'assessment'->'acceptance_criteria')::text;
  perform pg_temp.ck3(v_crit ilike '%NOT verified in production%',
    'a criterion believed done but unverified is sent back as still outstanding, flagged as unverified');
  perform pg_temp.ck3(v->'assessment'->>'summary' ilike '%2 of 2 acceptance criteria are still unverified%',
    'and the assignment says how many criteria remain and that the follow-up stays open until all are verified');
end $$;

do $$
declare v jsonb; v_cands jsonb;
begin
  v_cands := public.ai_dev_implement_candidates(10);
  perform pg_temp.ck3(exists (select 1 from jsonb_array_elements(v_cands->'candidates') c
                               where c->>'followup_id' = current_setting('app.fu') and c->>'work' = 'followup'),
    'the dispatcher offers it as follow-up work in the next cycle');
  v := public.ai_dev_implement_reserve(current_setting('app.th')::uuid, repeat('a', 64));
  perform pg_temp.ck3((v->>'work') = 'followup' and not (v->>'reused')::boolean, 'reserving it creates the assignment');
  perform pg_temp.ck3((select status = 'dispatched' and dispatch_link_id is not null
                         from public.ai_developer_followup where id = current_setting('app.fu')::uuid),
    'and the follow-up records which assignment is doing the work');
end $$;

-- 3. AUTOMATIC RECORDING: the history is derived from the run's own records -------------------------------------------------
do $$
declare v_l uuid; v_before integer; v_ref uuid; v jsonb;
begin
  select dispatch_link_id into v_l from public.ai_developer_followup where id = current_setting('app.fu')::uuid;
  select ref into v_ref from public.ai_developer_github_link where id = v_l;

  update public.ai_developer_github_link set status = 'in_progress', last_event_at = now() where id = v_l;
  perform pg_temp.ck3(exists (select 1 from public.ai_developer_followup_progress
                               where followup_id = current_setting('app.fu')::uuid and kind = 'action' and summary = 'Assignment in_progress'),
    'a status change on the assignment becomes a progress entry on the follow-up, with nobody typing it');

  update public.ai_developer_github_link set tests_state = 'passed', last_event_at = now() where id = v_l;
  perform pg_temp.ck3(exists (select 1 from public.ai_developer_followup_progress
                               where followup_id = current_setting('app.fu')::uuid and kind = 'test_result' and work_state = 'completed'),
    'a green suite is recorded as a test result, and as work COMPLETED');

  update public.ai_developer_github_link set pr_number = 7777, pr_url = 'https://github.com/acts2man/facility-flow-desk/pull/7777', pr_draft = true, status = 'pr_ready' where id = v_l;
  perform pg_temp.ck3(exists (select 1 from public.ai_developer_followup_progress
                               where followup_id = current_setting('app.fu')::uuid and kind = 'action' and summary ilike '%#7777 opened%'
                                 and refs->>'pr_url' = 'https://github.com/acts2man/facility-flow-desk/pull/7777'),
    'the pull request is recorded with its link');

  update public.ai_developer_github_link set pr_merged = true, pr_head_sha = repeat('b', 40) where id = v_l;
  perform pg_temp.ck3(exists (select 1 from public.ai_developer_followup_progress
                               where followup_id = current_setting('app.fu')::uuid and kind = 'deployment' and work_state = 'completed'),
    'a merged pull request is work COMPLETED');
  perform pg_temp.ck3(not exists (select 1 from public.ai_developer_followup_progress
                                   where followup_id = current_setting('app.fu')::uuid and work_state = 'verified_in_production'),
    'and NOT verified: merging is not seeing it work in production');

  select count(*) into v_before from public.ai_developer_followup_progress where followup_id = current_setting('app.fu')::uuid;
  update public.ai_developer_github_link set tests_state = 'passed', last_event_at = now() where id = v_l;
  update public.ai_developer_github_link set last_event_at = now() where id = v_l;
  perform pg_temp.ck3((select count(*) from public.ai_developer_followup_progress where followup_id = current_setting('app.fu')::uuid) = v_before,
    'the same fact arriving again records nothing new - a webhook redelivery cannot inflate the history');
  perform pg_temp.ck3((select count(*) from public.ai_developer_activity a
                        where a.followup_id = current_setting('app.fu')::uuid and a.kind = 'followup_progress')
                      = (select count(*) from public.ai_developer_followup_progress where followup_id = current_setting('app.fu')::uuid),
    'and every progress entry, hand-recorded or derived, has exactly one entry in the ONE activity log');

  -- The release gate's own phases, through its own function (which refuses `deployed` unless the merge was recorded).
  v := public.ai_dev_gh_release_record(v_ref, 'merged', repeat('b', 40), repeat('c', 40), '{}'::jsonb);
  perform pg_temp.ck3((v->>'recorded')::boolean, 'the release gate records the merge');
  v := public.ai_dev_gh_release_record(v_ref, 'deployed', repeat('b', 40), repeat('c', 40), '{}'::jsonb);
  perform pg_temp.ck3((v->>'recorded')::boolean, 'and then the deployment');
  perform pg_temp.ck3(exists (select 1 from public.ai_developer_followup_progress
                               where followup_id = current_setting('app.fu')::uuid and kind = 'verification'
                                 and work_state = 'verified_in_production' and refs->>'commit' is not null),
    'the gate''s DEPLOYED phase is the only fact recorded as verified work, and it carries the commit');
  v := public.ai_dev_gh_release_record(v_ref, 'deployed', repeat('b', 40), repeat('c', 40), '{}'::jsonb);
  perform pg_temp.ck3((select count(*) from public.ai_developer_followup_progress
                        where followup_id = current_setting('app.fu')::uuid and kind = 'verification') = 1,
    'replaying the deployment records nothing new');
end $$;

-- 4. It is STILL not done: deployment does not satisfy the acceptance criteria ----------------------------------------------
set role authenticated; set request.jwt.claim.sub = '00000000-0000-0000-0000-00000000000a';
select pg_temp.err3('select public.ai_developer_followup_resolve(''' || :'fu' || ''', ''deployed to production, so it must be finished'')',
  '%acceptance criteria are not verified%',
  'a recorded DEPLOYMENT does not resolve the follow-up: the criteria are still unverified');
select public.ai_developer_followup_criterion_set(:'fu'::uuid, 1, 'verified_in_production',
  'https://github.com/acts2man/facility-flow-desk/commit/759c15667846995da94ac36918dafb767ab1922d', 'checked in production');
select public.ai_developer_followup_criterion_set(:'fu'::uuid, 2, 'verified_in_production',
  'https://github.com/acts2man/facility-flow-desk/commit/759c15667846995da94ac36918dafb767ab1922d', 'checked in production');
select public.ai_developer_followup_resolve(:'fu'::uuid, 'Both criteria were checked against production with the commit as evidence.') as done \gset
select pg_temp.ck3((:'done'::jsonb->>'status') = 'resolved',
  'only once every criterion is verified in production, with evidence, does it close');
reset role;
select pg_temp.ck3((select count(*) from jsonb_array_elements(public.ai_developer_followup_open_work(50)) x
                     where x->>'id' = :'fu') = 0, 'and it leaves the outstanding-work list');

-- 5. A closed follow-up is not written to by the triggers either -------------------------------------------------------------
do $$
declare v_l uuid; v_before integer;
begin
  select dispatch_link_id into v_l from public.ai_developer_followup where id = current_setting('app.fu')::uuid;
  select count(*) into v_before from public.ai_developer_followup_progress where followup_id = current_setting('app.fu')::uuid;
  update public.ai_developer_github_link set status = 'closed', last_event_at = now() where id = v_l;
  perform pg_temp.ck3((select count(*) from public.ai_developer_followup_progress where followup_id = current_setting('app.fu')::uuid) = v_before,
    'a later GitHub event on a resolved follow-up adds nothing, and does not raise - the webhook is never broken by this');
end $$;

-- 6. PROTECTED WORK IS ESCALATED, never built -------------------------------------------------------------------------------
set role authenticated; set request.jwt.claim.sub = '00000000-0000-0000-0000-00000000000a';
select public.ai_developer_followup_create(
  null, 'Escalation case: a run meets protected code',
  'The work looked ordinary when it was recorded, and the run found it touches protected code.',
  'It is escalated for a person to review, not built automatically.',
  'Dispatch it so the run can report what it finds',
  'medium', array['ai_developer'], array[]::text[],
  array['Protected work is never implemented automatically'],
  array['infra/agent/lib/policy.mjs'], false, null) as pfu \gset
reset role;
select thread_id as pth from public.ai_developer_followup where id = :'pfu'::uuid \gset
select set_config('app.pfu', :'pfu', false), set_config('app.pth', :'pth', false);
do $$
declare v jsonb; v_l uuid;
begin
  v := public.ai_dev_implement_reserve(current_setting('app.pth')::uuid, repeat('d', 64));
  select dispatch_link_id into v_l from public.ai_developer_followup where id = current_setting('app.pfu')::uuid;
  -- What the webhook does when the run sets the care-hub:protected-review label.
  update public.ai_developer_github_link set protected_review_required = true, issue_number = 9091, last_event_at = now() where id = v_l;
  perform pg_temp.ck3((select protected_area and status = 'blocked' from public.ai_developer_followup where id = current_setting('app.pfu')::uuid),
    'a run that reports protected code escalates the follow-up: marked protected and blocked');
  perform pg_temp.ck3((select length(btrim(protected_reason)) > 20 from public.ai_developer_followup where id = current_setting('app.pfu')::uuid),
    'with a reason recorded, so the person reviewing knows why');
  perform pg_temp.ck3(exists (select 1 from public.ai_developer_followup_progress
                               where followup_id = current_setting('app.pfu')::uuid and kind = 'blocker' and summary ilike '%protected code%'),
    'and the escalation is in its history');
  perform pg_temp.ck3((select count(*) from public.ai_dev_followup_next(current_setting('app.pth')::uuid) n) = 0,
    'an escalated follow-up is never offered for automatic dispatch again');
  perform pg_temp.ck3(not exists (select 1 from jsonb_array_elements(public.ai_dev_implement_candidates(10)->'candidates') c
                                   where c->>'followup_id' = current_setting('app.pfu')),
    'nor is it a candidate');
end $$;
set role authenticated; set request.jwt.claim.sub = '00000000-0000-0000-0000-00000000000a';
select pg_temp.ck3((public.ai_developer_followup_handoff(:'pfu'::uuid)->>'protected_area')::boolean,
  'the prepared handoff for a person is what the escalation produces instead');
reset role;

-- 7. A FAILED RUN NO LONGER STRANDS THE WORK ---------------------------------------------------------------------------------
set role authenticated; set request.jwt.claim.sub = '00000000-0000-0000-0000-00000000000a';
select public.ai_developer_followup_create(
  null, 'Retry case: the first run failed',
  'The first assignment failed before it opened a pull request.',
  'The next cycle continues from what the first run recorded.',
  'Re-dispatch and continue',
  'medium', array['ai_developer'], array[]::text[],
  array['A failed run does not strand the work'],
  array['supabase/functions/ai-dev-assess/index.ts'], false, null) as rfu \gset
reset role;
select thread_id as rth from public.ai_developer_followup where id = :'rfu'::uuid \gset
select set_config('app.rfu', :'rfu', false), set_config('app.rth', :'rth', false);
do $$
declare v_l uuid; v jsonb;
begin
  v := public.ai_dev_implement_reserve(current_setting('app.rth')::uuid, repeat('e', 64));
  select dispatch_link_id into v_l from public.ai_developer_followup where id = current_setting('app.rfu')::uuid;
  perform pg_temp.ck3((select count(*) from public.ai_dev_followup_next(current_setting('app.rth')::uuid) n) = 0,
    'while a dispatch is live the follow-up is not offered again');

  update public.ai_developer_github_link set status = 'failed', failure = 'the sandbox ran out of disk', last_event_at = now() where id = v_l;
  perform pg_temp.ck3(exists (select 1 from public.ai_developer_followup_progress
                               where followup_id = current_setting('app.rfu')::uuid and kind = 'blocker' and summary ilike '%failed%'),
    'the failure is recorded on the follow-up, with the reason the run gave');
  -- The blocker set the status; a person or the dashboard reopens it, and then it is dispatchable again.
  perform pg_temp.ck3((select status from public.ai_developer_followup where id = current_setting('app.rfu')::uuid) = 'blocked',
    'a failed run leaves the follow-up blocked, so a person sees it rather than it silently retrying');
end $$;
set role authenticated; set request.jwt.claim.sub = '00000000-0000-0000-0000-00000000000a';
select public.ai_developer_followup_reopen(:'rfu'::uuid, 'The sandbox problem is fixed; let the next cycle continue.');
reset role;
do $$
declare v jsonb;
begin
  perform pg_temp.ck3((select count(*) from public.ai_dev_followup_next(current_setting('app.rth')::uuid) n) = 1,
    'reopened, it is offered again even though it was dispatched once - a failed dispatch no longer strands it');
  v := public.ai_dev_implement_prepare(current_setting('app.rth')::uuid);
  perform pg_temp.ck3(v->'assessment'->>'intent' ilike '%continue from where it stopped%',
    'and the new assignment tells the run to continue from where the last one stopped');
  perform pg_temp.ck3((v->'assessment'->'requirements')::text ilike '%What stopped the last run%'
                      and (v->'assessment'->'requirements')::text ilike '%ran out of disk%',
    'carrying the reason the first run failed, so the retry deals with that first');
end $$;

-- 7b. What the run SAYS is recorded too -----------------------------------------------------------------------------------
do $$
declare v_before integer;
begin
  insert into public.ai_developer_message (thread_id, author_kind, kind, body)
  values (current_setting('app.rth')::uuid, 'claude_code', 'finding',
          'payout_rate_at_home is the only place a rate is resolved, so the warning panel needs no second lookup.');
  perform pg_temp.ck3(exists (select 1 from public.ai_developer_followup_progress
                               where followup_id = current_setting('app.rfu')::uuid and kind = 'finding'
                                 and summary ilike '%payout_rate_at_home%'),
    'a finding the run posts becomes a finding on the follow-up, automatically');

  insert into public.ai_developer_message (thread_id, author_kind, kind, body)
  values (current_setting('app.rth')::uuid, 'claude_code', 'question',
          'Should an override equal to the default be stored as NULL? The owner has not said.');
  perform pg_temp.ck3(exists (select 1 from public.ai_developer_followup_progress
                               where followup_id = current_setting('app.rfu')::uuid and kind = 'blocker'
                                 and summary ilike '%owner has not said%'),
    'and a question it is waiting on becomes a blocker, so the follow-up stops looking healthy');

  select count(*) into v_before from public.ai_developer_followup_progress where followup_id = current_setting('app.rfu')::uuid;
  insert into public.ai_developer_message (thread_id, author_kind, kind, body)
  values (current_setting('app.rth')::uuid, 'owner', 'message', 'Yes, store it as NULL.');
  insert into public.ai_developer_message (thread_id, author_kind, kind, body)
  values (current_setting('app.rth')::uuid, 'system', 'status', 'Status noted.');
  perform pg_temp.ck3((select count(*) from public.ai_developer_followup_progress where followup_id = current_setting('app.rfu')::uuid) = v_before,
    'but an ordinary message, and anything a person or the CRM writes, is not turned into engineering progress');
end $$;
set role authenticated; set request.jwt.claim.sub = '00000000-0000-0000-0000-00000000000a';
select public.ai_developer_followup_reopen(:'rfu'::uuid, 'The owner answered; the work can continue.');
reset role;

-- 8. What the next cycle sees, and why ---------------------------------------------------------------------------------------
set role authenticated; set request.jwt.claim.sub = '00000000-0000-0000-0000-00000000000a';
do $$
declare v jsonb; v_row jsonb;
begin
  v := public.ai_developer_followup_open_work(50);
  select x into v_row from jsonb_array_elements(v) x where x->>'id' = current_setting('app.pfu');
  perform pg_temp.ck3((v_row->>'dispatchable')::boolean = false
                      and v_row->>'not_dispatchable_because' ilike '%protected%',
    'the outstanding-work list says plainly why protected work will not be picked up automatically');
  select x into v_row from jsonb_array_elements(v) x where x->>'id' = current_setting('app.rfu');
  perform pg_temp.ck3((v_row->>'dispatchable')::boolean, 'and that the reopened one will be');
  perform pg_temp.ck3(v_row->'last_progress'->>'summary' is not null, 'each row carries the last thing that happened');
end $$;
reset role;

-- 9. Nothing here is reachable from a browser ---------------------------------------------------------------------------------
set role authenticated; set request.jwt.claim.sub = '00000000-0000-0000-0000-00000000000a';
select pg_temp.err3('select public.ai_dev_followup_progress_write(''00000000-0000-0000-0000-000000000000''::uuid, ''note'', ''x'', null, ''{}''::jsonb, ''n_a'', null, null, null)',
  '%permission denied%', 'the internal writer is not callable by a signed-in user');
select pg_temp.err3('select public.ai_dev_followup_ensure_thread(''00000000-0000-0000-0000-000000000000''::uuid)',
  '%permission denied%', 'nor is the thread adoption helper');
select pg_temp.err3('select public.ai_dev_followup_resume_context(''00000000-0000-0000-0000-000000000000''::uuid)',
  '%permission denied%', 'nor the resume context builder');
set role anon;
select pg_temp.err3('select public.ai_developer_followup_adopt(''00000000-0000-0000-0000-000000000000''::uuid)',
  '%permission denied%', 'anon cannot adopt a follow-up');
select pg_temp.err3('select public.ai_developer_followup_open_work(5)',
  '%permission denied%', 'anon cannot read the outstanding-work list');
reset role;

-- 10. Nothing in the CRM was touched -------------------------------------------------------------------------------------------
do $$
declare r record; v_n bigint; v_bad text := '';
begin
  for r in select relname, n from crm_snapshot loop
    execute format('select count(*) from public.%I', r.relname) into v_n;
    if v_n <> r.n then v_bad := v_bad || r.relname || ' '; end if;
  end loop;
  perform pg_temp.ck3(v_bad = '', 'no resident, lead, billing or payroll row count changed: ' || coalesce(nullif(v_bad, ''), 'none did'));
end $$;
