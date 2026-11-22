-- Activity Log + Follow-up Management. Runs on the throwaway cluster after the other proofs, so the records the other
-- suites created are already there.
--
-- What these proofs are about: an activity entry must be derived from an authoritative row and must not be recordable
-- twice or by hand; a deployment must never read as completed unless the gate said so; and a follow-up must not be able
-- to vanish because the assessment finished or the pull request merged.
\set ON_ERROR_STOP 1
set client_min_messages = notice;
reset role;

create or replace function pg_temp.ck(p_ok boolean, p_label text) returns void language plpgsql as $$
begin if p_ok then raise notice 'PASS %', p_label; else raise exception 'FAIL %', p_label; end if; end $$;
create or replace function pg_temp.err(p_sql text, p_like text, p_label text) returns void language plpgsql as $$
begin
  begin execute p_sql; exception when others then
    if sqlerrm ilike p_like or sqlstate ilike p_like then raise notice 'PASS %', p_label; return; end if;
    raise exception 'FAIL %: wrong error % / %', p_label, sqlstate, sqlerrm;
  end;
  raise exception 'FAIL %: statement was allowed', p_label;
end $$;
grant execute on function pg_temp.ck(boolean, text), pg_temp.err(text, text, text) to anon, authenticated, service_role;

-- ── Fixture: one ticket, one thread, one assignment ────────────────────────────────────────────────────────────────
do $$
declare v_t uuid; v_th uuid; v_owner uuid := public.ai_dev_assess_owner();
begin
  insert into public.support_ticket (id, ticket_number, subject, description, category, status)
  values (gen_random_uuid(), 'TKT-ACT-01', 'Activity log fixture ticket', 'x', 'pipeline', 'open') returning id into v_t;
  insert into public.ai_developer_thread (id, ticket_id, title, engineering_status, module_id, created_by)
  values (gen_random_uuid(), v_t, 'TKT-ACT-01: activity fixture', 'discussing', 'pipeline', v_owner) returning id into v_th;
  perform set_config('app.test_ticket', v_t::text, false);
  perform set_config('app.test_thread', v_th::text, false);
  -- The earlier suite leaves report_to_reporter ON (it proves the single public reply there). Switch it off here so the
  -- follow-up mirroring below is proven on its own: whatever that switch says, follow-ups write internal notes only.
  update public.ai_developer_github_config set report_to_reporter = false where id;
end $$;

-- ── A. The activity log ───────────────────────────────────────────────────────────────────────────────────────────
do $$
declare v_th uuid := current_setting('app.test_thread')::uuid; v_l uuid; v_n integer; v_n2 integer;
begin
  insert into public.ai_developer_github_link (thread_id, seq, kind, body_sha256, status, created_by)
  values (v_th, 1, 'implement', repeat('a', 64), 'reserved', public.ai_dev_assess_owner()) returning id into v_l;
  perform set_config('app.test_link', v_l::text, false);

  -- reserved is not activity: nothing has left the CRM yet
  select count(*) into v_n from public.ai_developer_activity where link_id = v_l;
  perform pg_temp.ck(v_n = 0, 'a reserved assignment records nothing: nothing has been sent yet');

  update public.ai_developer_github_link set status = 'sent', sent_at = now() where id = v_l;
  select count(*) into v_n from public.ai_developer_activity where link_id = v_l and kind = 'assignment_sent';
  perform pg_temp.ck(v_n = 1, 'an assignment reaching GitHub records exactly one entry');

  -- The same fact arriving again (a webhook redelivery, the manual refresh replay, a re-run of the backfill).
  update public.ai_developer_github_link set status = 'sent', last_event_at = now() where id = v_l;
  update public.ai_developer_github_link set sent_at = now() where id = v_l;
  select count(*) into v_n2 from public.ai_developer_activity where link_id = v_l and kind = 'assignment_sent';
  perform pg_temp.ck(v_n2 = 1, 'recording the same fact again changes nothing (idempotent through event_key)');

  update public.ai_developer_github_link set status = 'in_progress', last_event_at = now() where id = v_l;
  update public.ai_developer_github_link set status = 'in_progress', last_event_at = now() + interval '1 min' where id = v_l;
  select count(*) into v_n from public.ai_developer_activity where link_id = v_l and kind = 'status_changed';
  perform pg_temp.ck(v_n = 1, 'one entry per status, however many times the reducer writes it');

  -- Tests and the policy check are per commit, so a new commit is a new fact and the same commit is not.
  update public.ai_developer_github_link set pr_head_sha = repeat('c', 40), tests_state = 'failed', last_event_at = now() where id = v_l;
  update public.ai_developer_github_link set tests_state = 'failed', last_event_at = now() where id = v_l;
  select count(*) into v_n from public.ai_developer_activity where link_id = v_l and kind = 'tests_result';
  perform pg_temp.ck(v_n = 1, 'a failing test run is recorded once per commit');
  perform pg_temp.ck((select outcome from public.ai_developer_activity where link_id = v_l and kind = 'tests_result') = 'failure',
                     'a failing test run is recorded as a failure, not as progress');
  update public.ai_developer_github_link set tests_state = 'passed', last_event_at = now() where id = v_l;
  update public.ai_developer_github_link set pr_head_sha = repeat('d', 40), tests_state = 'failed', last_event_at = now() where id = v_l;
  select count(*) into v_n from public.ai_developer_activity where link_id = v_l and kind = 'tests_result';
  perform pg_temp.ck(v_n = 3, 'a later commit is a new fact: three test entries across two commits');

  update public.ai_developer_github_link set policy_state = 'protected', last_event_at = now() where id = v_l;
  perform pg_temp.ck((select outcome from public.ai_developer_activity where link_id = v_l and kind = 'policy_result') = 'blocked',
                     'a failing protected-code check is recorded as blocked');

  update public.ai_developer_github_link set pr_number = 4242, pr_url = 'https://github.com/acts2man/facility-flow-desk/pull/4242', pr_draft = true, last_event_at = now() where id = v_l;
  perform pg_temp.ck((select count(*) from public.ai_developer_activity where link_id = v_l and kind = 'pr_opened') = 1,
                     'opening the draft pull request records one entry with its number');
  perform pg_temp.ck((select refs->>'pr_number' from public.ai_developer_activity where link_id = v_l and kind = 'pr_opened') = '4242',
                     'the entry carries a direct reference to the pull request');
end $$;

-- A deployment is only ever "verified" when the gate recorded it.
do $$
declare v_l uuid := current_setting('app.test_link')::uuid; v_sha text := repeat('e', 40);
begin
  perform pg_temp.ck((select count(*) from public.ai_developer_activity where link_id = v_l and kind = 'deploy_verified') = 0,
                     'before the gate records anything there is no deployment entry at all');
  insert into public.ai_developer_release_event (link_id, phase, head_sha, merge_sha, detail)
  values (v_l, 'merged', repeat('d', 40), v_sha, '{}'::jsonb);
  perform pg_temp.ck((select count(*) from public.ai_developer_activity where link_id = v_l and kind = 'pr_merged') = 1,
                     'the gate recording the merge records a merge entry');
  perform pg_temp.ck((select count(*) from public.ai_developer_activity where link_id = v_l and kind = 'deploy_verified') = 0,
                     'a merge is NOT a deployment: nothing claims the change is live yet');
  insert into public.ai_developer_release_event (link_id, phase, head_sha, merge_sha, detail)
  values (v_l, 'deployed', repeat('d', 40), v_sha, '{}'::jsonb);
  perform pg_temp.ck((select outcome from public.ai_developer_activity where link_id = v_l and kind = 'deploy_verified') = 'success',
                     'only the gate''s own deployed phase produces a verified deployment entry');
  -- The same phase for the same commit cannot be recorded twice (the release ledger is unique per link/phase/commit).
  insert into public.ai_developer_release_event (link_id, phase, head_sha, merge_sha, detail)
  values (v_l, 'deployed', repeat('d', 40), v_sha, '{}'::jsonb) on conflict do nothing;
  perform pg_temp.ck((select count(*) from public.ai_developer_activity where link_id = v_l and kind = 'deploy_verified') = 1,
                     'a replayed deployment phase records nothing new');
  insert into public.ai_developer_release_event (link_id, phase, head_sha, merge_sha, detail)
  values (v_l, 'health_failed', repeat('d', 40), v_sha, '{}'::jsonb);
  perform pg_temp.ck((select outcome from public.ai_developer_activity where link_id = v_l and kind = 'health_failed') = 'failure',
                     'a failed health check is recorded as a failure');
end $$;

-- The log cannot be edited, re-written or deleted, and no browser role may insert into it.
select pg_temp.err('update public.ai_developer_activity set summary = ''something else'' where id = (select min(id) from public.ai_developer_activity)',
                   '42501', 'an activity entry cannot be edited');
select pg_temp.err('delete from public.ai_developer_activity where id = (select min(id) from public.ai_developer_activity)',
                   '42501', 'an activity entry cannot be deleted');
set role authenticated; set request.jwt.claim.sub = '00000000-0000-0000-0000-00000000000a';
select pg_temp.err('insert into public.ai_developer_activity (occurred_at, occurred_on, kind, outcome, summary, source, event_key) values (now(), current_date, ''pr_merged'', ''success'', ''made up'', ''link'', ''forged'')',
                   '%permission denied%', 'even an administrator''s browser cannot write an entry by hand');
reset role;

-- A comment imported by two paths (webhook, then the manual refresh replay) is one piece of activity.
do $$
declare v_th uuid := current_setting('app.test_thread')::uuid;
begin
  insert into public.ai_developer_message (thread_id, author_kind, kind, body, github_comment_id)
  values (v_th, 'claude_code', 'finding', 'what I found', 987654321);
  begin
    insert into public.ai_developer_message (thread_id, author_kind, kind, body, github_comment_id)
    values (v_th, 'claude_code', 'finding', 'what I found', 987654321);
  exception when others then null;   -- a unique index on the comment id may refuse it first; either way, one entry
  end;
  perform pg_temp.ck((select count(*) from public.ai_developer_activity where event_key = 'message:987654321') = 1,
                     'the same GitHub comment produces one activity entry, whichever path imported it');
  insert into public.ai_developer_message (thread_id, author_kind, kind, body) values (v_th, 'owner', 'message', 'an administrator note');
  perform pg_temp.ck((select count(*) from public.ai_developer_activity where thread_id = v_th and kind = 'finding_posted') = 1,
                     'a person''s own note is not engineering activity');
end $$;

-- ONE assessment is ONE assessment, however many records carry it. The agent posts a comment and the reducer parses a
-- structured row out of it, both stamped at the same instant; if both counted as an assessment the daily summary would
-- report two. The comment keeps its own kind so the fact survives even when the structured block is refused.
do $$
declare v_t uuid; v_th uuid; v_l uuid; v_a uuid; v_sum jsonb; v_today date := (now() at time zone 'America/Los_Angeles')::date;
begin
  insert into public.support_ticket (id, ticket_number, subject, description, category, status)
  values (gen_random_uuid(), 'TKT-ACT-03', 'One assessment, two records', 'x', 'pipeline', 'open') returning id into v_t;
  insert into public.ai_developer_thread (id, ticket_id, title, engineering_status, module_id, created_by)
  values (gen_random_uuid(), v_t, 'TKT-ACT-03: one assessment', 'assessed', 'pipeline', public.ai_dev_assess_owner()) returning id into v_th;
  insert into public.ai_developer_github_link (thread_id, seq, kind, body_sha256, status, created_by, issue_number)
  values (v_th, 1, 'assess', repeat('9', 64), 'sent', public.ai_dev_assess_owner(), 7777) returning id into v_l;

  -- the agent's comment, and the structured row parsed out of it: the same instant, as live records show
  insert into public.ai_developer_message (thread_id, author_kind, kind, body, github_comment_id, created_at)
  values (v_th, 'claude_code', 'assessment', 'prose plus the json block', 123123123, '2026-11-17 16:19:24.643555-08');
  insert into public.ai_developer_assessment (thread_id, ticket_id, link_id, intent, classification, recommendation,
    confidence, protected_area, summary, requirements, acceptance_criteria, cross_module_risks, regression_tests, evidence, questions, created_at)
  values (v_th, v_t, v_l, 'An employee needs something that already works.', 'training_request', 'training_reply', 'high',
    true, 'summary', array['r'], array['c'], array['risk'], array['t'], array['src/x.js'], '{}', '2026-11-17 16:19:24.643555-08')
  returning id into v_a;

  perform pg_temp.ck((select count(*) from public.ai_developer_activity where thread_id = v_th and kind = 'assessment_recorded') = 1,
                     'the structured assessment records exactly one assessment entry');
  perform pg_temp.ck((select count(*) from public.ai_developer_activity where thread_id = v_th and kind = 'assessment_posted') = 1,
                     'the agent''s comment is recorded separately, as a posted assessment');
  perform pg_temp.ck((select count(*) from public.ai_developer_activity where thread_id = v_th
                        and kind in ('assessment_recorded', 'assessment_posted')) = 2,
                     'two records of one event, each named for what it actually is');
  perform pg_temp.ck((select summary from public.ai_developer_activity where thread_id = v_th and kind = 'assessment_recorded')
                       ilike '%training_request / training_reply%',
                     'the assessment entry carries the classification and the recommendation, not just a word');
end $$;

-- And the daily summary counts that as ONE assessment.
set role authenticated; set request.jwt.claim.sub = '00000000-0000-0000-0000-00000000000a';
-- Other suites put their own assessments on this date, so the property is not "the count is 1": it is that the count
-- equals the number of STRUCTURED assessments and is not inflated by the comments that carried them. The summary is read
-- as the administrator; the table itself is unreadable to a browser role, so the comparison runs as the owner.
select (public.ai_developer_activity_summary('2026-11-17'::date)->>'assessments')::int as summary_assessments \gset
reset role;
select pg_temp.ck(:summary_assessments = (select count(*) from public.ai_developer_activity
                                           where occurred_on = '2026-11-17'::date and kind = 'assessment_recorded'),
                  'the daily summary counts structured assessments only');
select pg_temp.ck((select count(*) from public.ai_developer_activity
                    where occurred_on = '2026-11-17'::date and kind = 'assessment_posted') >= 1,
                  'the day did record at least one posted assessment comment');
select pg_temp.ck(:summary_assessments < (select count(*) from public.ai_developer_activity
                                           where occurred_on = '2026-11-17'::date
                                             and kind in ('assessment_recorded', 'assessment_posted')),
                  'and is NOT inflated by the comments that carried them');

-- Reading it: administrators only, grouped by Pacific day, searchable and date-filtered.
set role authenticated; set request.jwt.claim.sub = '00000000-0000-0000-0000-00000000000c';
select pg_temp.err('select public.ai_developer_activity_feed()', '42501', 'a staff login cannot read the activity feed');
select pg_temp.err('select public.ai_developer_activity_summary()', '42501', 'a staff login cannot read the daily summary');
select pg_temp.err('select public.ai_developer_followup_list()', '42501', 'a staff login cannot read the follow-up list');
set request.jwt.claim.sub = '00000000-0000-0000-0000-00000000000a';
do $$
declare v jsonb; v_today date := (now() at time zone 'America/Los_Angeles')::date;
begin
  v := public.ai_developer_activity_feed();
  perform pg_temp.ck(jsonb_array_length(v) >= 1, 'an administrator reads the feed');
  perform pg_temp.ck((v->0->>'day') = v_today::text, 'the feed is grouped by Pacific day, newest first');
  perform pg_temp.ck(jsonb_array_length(v->0->'items') >= 1 and (v->0->'items'->0) ? 'summary', 'each day carries its entries with summaries');
  perform pg_temp.ck(jsonb_array_length(public.ai_developer_activity_feed(v_today + 5, v_today + 9)) = 0, 'a date range with no activity returns nothing');
  perform pg_temp.ck(jsonb_array_length(public.ai_developer_activity_feed(null, null, 'zzzz-no-such-text')) = 0, 'search for text that does not occur returns nothing');
  perform pg_temp.ck(jsonb_array_length(public.ai_developer_activity_feed(null, null, 'pull request')) >= 1, 'search finds entries by their summary');
  perform pg_temp.ck(jsonb_array_length(public.ai_developer_activity_feed(null, null, null, array['deploy_verified'])) >= 1, 'the feed can be narrowed to one kind of event');
  v := public.ai_developer_activity_summary();
  perform pg_temp.ck((v->>'deployments_verified')::int >= 1 and (v->>'failures')::int >= 1, 'the daily summary counts verified deployments and failures');
end $$;

-- Administrator-recorded history is labelled as such and must carry checkable evidence.
select pg_temp.err('select public.ai_developer_activity_record_historical(''A thing that happened'', now() - interval ''1 day'', ''not-a-url'')',
                   '%evidence URL%', 'a historical entry without an evidence URL is refused');
select pg_temp.err('select public.ai_developer_activity_record_historical(''A thing that happened'', now() + interval ''1 day'', ''https://example.com/x'')',
                   '%past timestamp%', 'a historical entry cannot be in the future');
do $$
declare v_id bigint;
begin
  v_id := public.ai_developer_activity_record_historical('A change merged before this log existed', now() - interval '2 days', 'https://github.com/acts2man/facility-flow-desk/pull/1');
  perform set_config('app.test_hist_id', v_id::text, false);
end $$;
reset role;   -- the table itself is unreadable to a browser role, which is the point: check the row as the owner
select pg_temp.ck((select source = 'manual_admin' and verified = false and refs ? 'evidence_url'
                     from public.ai_developer_activity where id = current_setting('app.test_hist_id')::bigint),
                  'an administrator-recorded entry is marked unverified and carries its evidence');

-- ── B. Follow-ups ─────────────────────────────────────────────────────────────────────────────────────────────────
-- Dedupe, and the fact that writing the same residue twice is not an error but the same record.
do $$
declare v_th uuid := current_setting('app.test_thread')::uuid; v_a uuid; v_b uuid;
begin
  v_a := public.ai_dev_followup_write(v_th, 'Conversion still meets the duplicate guard',
    'Converting the lead hits guard_duplicate_person a second time because the discharged resident is still a strong match.',
    'Conversion either reactivates the resident or records the link once.',
    'Owner decision, then one migration.', 'medium', array['pipeline'], '{}',
    array['A returning resident can be converted without a second override'], array['supabase/migrations/20261029132630_duplicate_person_check.sql'],
    false, null, null, null, public.ai_dev_assess_owner());
  -- The same thing, worded with different punctuation and case: still the same problem.
  v_b := public.ai_dev_followup_write(v_th, '  conversion STILL meets the duplicate guard!! ',
    'Reported again by a later run.', 'Same outcome.', 'Same next action.', 'high', '{}', '{}', array['x'], '{}',
    false, null, null, null, public.ai_dev_assess_owner());
  perform pg_temp.ck(v_a = v_b, 'the same residue reported twice is the same follow-up, not a duplicate');
  perform pg_temp.ck((select count(*) from public.ai_developer_followup where thread_id = v_th) = 1, 'only one follow-up row exists');
  perform set_config('app.test_followup', v_a::text, false);
end $$;

-- Writes go through the functions; the table itself refuses a hand-made row, and nothing is ever deleted.
select pg_temp.err('insert into public.ai_developer_followup (thread_id, title, problem, expected_outcome, next_action, fingerprint) values ((select current_setting(''app.test_thread'')::uuid), ''a hand written follow up'', ''aaaaaaaaaaaaaaaaaaaaaaaaa'', ''bbbbbbbbbbbb'', ''ccccccc'', ''x'')',
                   '%only through the ai_developer_followup_%', 'a follow-up cannot be inserted directly');
select pg_temp.err('delete from public.ai_developer_followup where id = current_setting(''app.test_followup'')::uuid',
                   '%never deleted%', 'a follow-up is never deleted, only cancelled with a reason');
select pg_temp.err('update public.ai_developer_followup set status = ''resolved'' where id = current_setting(''app.test_followup'')::uuid',
                   '%only through the ai_developer_followup_%', 'a follow-up cannot be resolved by a direct write');

-- THE CENTRAL GUARANTEE: finishing the assessment and merging the pull request do not resolve the remaining work.
do $$
declare v_th uuid := current_setting('app.test_thread')::uuid; v_fu uuid := current_setting('app.test_followup')::uuid;
        v_l uuid := current_setting('app.test_link')::uuid;
begin
  update public.ai_developer_thread set engineering_status = 'closed', updated_at = now() where id = v_th;
  update public.ai_developer_github_link set status = 'closed', pr_merged = true, release_state = 'deployed', last_event_at = now() where id = v_l;
  perform pg_temp.ck((select status from public.ai_developer_followup where id = v_fu) = 'open',
                     'the follow-up is STILL open after the thread closed, the pull request merged and the deployment was verified');
  perform pg_temp.ck((select count(*) from public.ai_developer_followup where id = v_fu and verified_at is null) = 1,
                     'nothing stamped it as verified behind our back');
end $$;

-- Resolution is an explicit, verified act.
set role authenticated; set request.jwt.claim.sub = '00000000-0000-0000-0000-00000000000c';
select pg_temp.err('select public.ai_developer_followup_resolve(current_setting(''app.test_followup'')::uuid, ''I checked it all carefully'')',
                   '42501', 'a staff login cannot resolve a follow-up');
select pg_temp.err('select public.ai_developer_followup_cancel(current_setting(''app.test_followup'')::uuid, ''not needed'')',
                   '42501', 'a staff login cannot cancel a follow-up');
set request.jwt.claim.sub = '00000000-0000-0000-0000-00000000000a';
select pg_temp.err('select public.ai_developer_followup_resolve(current_setting(''app.test_followup'')::uuid, ''done'')',
                   '%at least 10 characters%', 'resolving without saying what was verified is refused');
select pg_temp.err('select public.ai_developer_followup_cancel(current_setting(''app.test_followup'')::uuid, ''no'')',
                   '%needs a reason%', 'cancelling without a reason is refused');
select pg_temp.err('select public.ai_developer_followup_wont_do(current_setting(''app.test_followup'')::uuid, ''no'')',
                   '%written down%', 'deciding not to proceed without recording the decision is refused');
select pg_temp.err('select public.ai_developer_followup_reopen(current_setting(''app.test_followup'')::uuid, ''x'')',
                   '%needs a reason%', 'reopening without a reason is refused');
reset role;

-- Protected work: escalated, never dispatched, with a prepared handoff.
do $$
declare v_th uuid := current_setting('app.test_thread')::uuid; v_p uuid; v jsonb;
begin
  v_p := public.ai_dev_followup_write(v_th, 'Invoice balance needs a reconciliation pass',
    'The balance column is reduced at write time in the payment path, which is protected billing code.',
    'Balance equals total minus payments, credits and write-offs for every invoice.',
    'Owner decision on the approach, then a reviewed migration.', 'high', array['billing_invoicing'], '{}',
    array['A part payment of 50 against a 200 invoice leaves 150'], array['src/lib/billing/applyPayment.js'],
    true, 'Touches billing and needs a database migration; both are protected paths.', null, null, public.ai_dev_assess_owner());
  perform set_config('app.test_protected_followup', v_p::text, false);
  perform pg_temp.ck((select protected_area from public.ai_developer_followup where id = v_p), 'the protected follow-up is recorded as protected');
  perform pg_temp.ck((select count(*) from public.ai_developer_activity where followup_id = v_p and kind = 'followup_escalated') = 1,
                     'recording protected work escalates it for human review, visibly in the activity log');
  perform pg_temp.ck((select count(*) from public.ai_dev_followup_next(v_th) n where n.id = v_p) = 0,
                     'protected work is never the next thing to dispatch');
end $$;
select pg_temp.err('update public.ai_developer_followup set status = ''dispatched'' where id = current_setting(''app.test_protected_followup'')::uuid',
                   '%only through the ai_developer_followup_%', 'even a direct write cannot dispatch protected work');
set role authenticated; set request.jwt.claim.sub = '00000000-0000-0000-0000-00000000000a';
do $$
declare v jsonb;
begin
  v := public.ai_developer_followup_handoff(current_setting('app.test_protected_followup')::uuid);
  perform pg_temp.ck((v->>'protected_area')::boolean, 'the handoff says plainly that this is protected');
  perform pg_temp.ck(v->>'handoff_text' ilike '%Problem%' and v->>'handoff_text' ilike '%Acceptance criteria%',
                     'the handoff carries the problem and the acceptance criteria a person needs');
  perform pg_temp.ck(v->>'why_a_person' ilike '%may not change it%', 'the handoff says why the agent may not do it itself');
end $$;
reset role;

-- Dispatch of UNPROTECTED follow-up work, through the pipeline that already exists.
do $$
declare v_th uuid := current_setting('app.test_thread')::uuid; v_fu uuid := current_setting('app.test_followup')::uuid; v jsonb; v_cands jsonb;
begin
  update public.ai_developer_github_config set enabled = true, implement_enabled = true, implement_max_per_day = 20,
         followup_dispatch_enabled = false, followup_max_per_day = 5, release_enabled = false, implement_release_auto = false where id;
  v_cands := public.ai_dev_implement_candidates(10);
  perform pg_temp.ck(not exists (select 1 from jsonb_array_elements(v_cands->'candidates') c where c->>'followup_id' = v_fu::text),
                     'with follow-up dispatch switched off, no follow-up is a candidate');
  perform pg_temp.err('select public.ai_dev_implement_prepare(''' || v_th || ''')', '%switched off%',
                      'and preparing one is refused while the switch is off');

  update public.ai_developer_github_config set followup_dispatch_enabled = true where id;
  v_cands := public.ai_dev_implement_candidates(10);
  perform pg_temp.ck(exists (select 1 from jsonb_array_elements(v_cands->'candidates') c where c->>'followup_id' = v_fu::text and c->>'work' = 'followup'),
                     'with the switch on, the unprotected follow-up IS a candidate and is labelled as follow-up work');
  perform pg_temp.ck(not exists (select 1 from jsonb_array_elements(v_cands->'candidates') c where c->>'followup_id' = current_setting('app.test_protected_followup')),
                     'the protected follow-up is still not a candidate');

  v := public.ai_dev_implement_prepare(v_th);
  perform pg_temp.ck(v->>'kind' = 'implement', 'the follow-up is prepared as an ordinary implementation assignment');
  perform pg_temp.ck(v->'assessment'->>'intent' ilike '%TRACKED FOLLOW-UP%', 'the assignment says plainly that this is tracked follow-up work, not a fresh assessment');
  perform pg_temp.ck(jsonb_array_length(v->'assessment'->'acceptance_criteria') >= 1, 'it carries the follow-up''s own acceptance criteria');

  v := public.ai_dev_implement_reserve(v_th, repeat('f', 64));
  perform pg_temp.ck((v->>'work') = 'followup' and (v->>'reused')::boolean = false, 'reserving it creates the assignment');
  perform pg_temp.ck((v->>'release_auto')::boolean = false, 'the release tick stays off while the switches are off');
  perform pg_temp.ck((select status from public.ai_developer_followup where id = v_fu) = 'dispatched', 'the follow-up is now dispatched');
  perform pg_temp.ck((select dispatch_link_id is not null and dispatched_at is not null from public.ai_developer_followup where id = v_fu),
                     'and it records which assignment is doing it');
  perform pg_temp.ck((select count(*) from public.ai_developer_activity where followup_id = v_fu and kind = 'followup_dispatched') = 1,
                     'the dispatch is one entry in the activity log');
  perform pg_temp.ck((select count(*) from public.ai_dev_followup_next(v_th) n) = 0, 'a dispatched follow-up is not offered again');
end $$;

-- Continuity across runs: the dispatched assignment finishing does NOT resolve the follow-up.
do $$
declare v_fu uuid := current_setting('app.test_followup')::uuid; v_l uuid;
begin
  select dispatch_link_id into v_l from public.ai_developer_followup where id = v_fu;
  update public.ai_developer_github_link set status = 'pr_ready', pr_number = 5151, pr_draft = true, last_event_at = now() where id = v_l;
  update public.ai_developer_github_link set status = 'closed', pr_merged = true, last_event_at = now() where id = v_l;
  insert into public.ai_developer_release_event (link_id, phase, head_sha, merge_sha, detail)
  values (v_l, 'merged', repeat('1', 40), repeat('2', 40), '{}'::jsonb);
  perform pg_temp.ck((select status from public.ai_developer_followup where id = v_fu) = 'dispatched',
                     'the follow-up survives its own pull request being merged: only a person closes it');
end $$;

-- Closing it properly, and the fact that reopening wipes the verification.
set role authenticated; set request.jwt.claim.sub = '00000000-0000-0000-0000-00000000000a';
select public.ai_developer_followup_resolve(current_setting('app.test_followup')::uuid,
  'Converted a returning resident end to end on the preview deployment and the second override is gone.') is not null as resolved \gset
reset role;   -- the follow-up table is unreadable to a browser role: check the stored row as the owner
select pg_temp.ck((select status = 'resolved' and verified_at is not null and verified_by is not null
                     from public.ai_developer_followup where id = current_setting('app.test_followup')::uuid),
                  'resolving records what was verified, when and by whom');
select pg_temp.ck((select count(*) from public.ai_developer_activity
                    where followup_id = current_setting('app.test_followup')::uuid and kind = 'followup_resolved') = 1,
                  'the resolution is one entry in the activity log');
set role authenticated; set request.jwt.claim.sub = '00000000-0000-0000-0000-00000000000a';
select public.ai_developer_followup_reopen(current_setting('app.test_followup')::uuid, 'It came back on a second resident.') is not null as reopened \gset
reset role;
select pg_temp.ck((select status = 'open' and verified_at is null and verified_by is null and resolution_note is null
                     from public.ai_developer_followup where id = current_setting('app.test_followup')::uuid),
                  'reopening clears the verification: a reopened follow-up can never read as verified');

-- An assessment still waiting to be built wins over follow-up work on the same thread.
do $$
declare v_t uuid; v_th uuid; v_l uuid; v_a uuid; v_cands jsonb;
begin
  insert into public.support_ticket (id, ticket_number, subject, description, category, status)
  values (gen_random_uuid(), 'TKT-ACT-02', 'Assessment wins over follow-up', 'x', 'pipeline', 'open') returning id into v_t;
  insert into public.ai_developer_thread (id, ticket_id, title, engineering_status, module_id, created_by)
  values (gen_random_uuid(), v_t, 'TKT-ACT-02: ordering', 'assessed', 'pipeline', public.ai_dev_assess_owner()) returning id into v_th;
  insert into public.ai_developer_assessment (thread_id, ticket_id, intent, classification, recommendation, confidence,
    protected_area, summary, requirements, acceptance_criteria, cross_module_risks, regression_tests, evidence, questions)
  values (v_th, v_t, 'Something actionable was found.', 'bug', 'code_change', 'high', false, 'summary',
    array['r'], array['c'], array['risk'], array['t'], array['src/x.js'], '{}') returning id into v_a;
  perform public.ai_dev_followup_write(v_th, 'Another thing to do later',
    'A second, lower-priority residue recorded on the same thread by the same run.', 'It gets done after the main change.',
    'Wait for the assessment to ship first.', 'low', '{}', '{}', array['later'], '{}', false, null, null, v_a, public.ai_dev_assess_owner());
  v_cands := public.ai_dev_implement_candidates(10);
  perform pg_temp.ck(exists (select 1 from jsonb_array_elements(v_cands->'candidates') c where c->>'thread_id' = v_th::text and c->>'work' = 'assessment'),
                     'the thread is offered as assessment work');
  perform pg_temp.ck(not exists (select 1 from jsonb_array_elements(v_cands->'candidates') c where c->>'thread_id' = v_th::text and c->>'work' = 'followup'),
                     'its follow-up waits: an assessment still to be built is dispatched first');
end $$;

-- The ticket learns that follow-up work exists, as an internal note only.
do $$
declare v_t uuid := current_setting('app.test_ticket')::uuid; v_int integer; v_pub integer;
begin
  select count(*) filter (where is_internal), count(*) filter (where not is_internal) into v_int, v_pub
    from public.ticket_message where ticket_id = v_t;
  perform pg_temp.ck(v_int >= 2, 'the ticket carries internal notes for the follow-up and its closure');
  perform pg_temp.ck(v_pub = 0, 'and nothing the reporter can see: follow-up mirroring never writes a public reply');
  -- Two follow-ups were recorded on this thread (one ordinary, one protected), so there is one note for each.
  perform pg_temp.ck((select count(*) from public.ticket_message where ticket_id = v_t and is_internal
                        and body ilike '%follow-up work recorded%') = 2,
                     'each follow-up tells the ticket that work exists, without the engineering detail');
  perform pg_temp.ck((select count(*) from public.ticket_message where ticket_id = v_t and is_internal
                        and body ilike '%needs human review%') = 1,
                     'the protected one says it needs human review');
  perform pg_temp.ck((select count(*) from public.ticket_message where ticket_id = v_t
                        and (body ilike '%guard_duplicate_person%' or body ilike '%migration%')) = 0,
                     'the ticket is never told which function or file is involved');
  perform pg_temp.ck((select first_response_at is null from public.support_ticket where id = v_t),
                     'internal notes never count as a first response to the reporter');
end $$;

-- The TKT-01067 acceptance case. On this throwaway cluster the migration ran BEFORE the Stage B suite created that
-- ticket, so the seeding correctly recorded nothing; what is proven here is the shape it produces, by making exactly the
-- calls the migration makes against the thread the Stage B suite built.
do $$
declare v_t uuid; v_th uuid; v_link uuid; v_owner uuid := public.ai_dev_assess_owner(); v_fu uuid;
begin
  select id into v_t from public.support_ticket where ticket_number = 'TKT-01067';
  select th.id into v_th from public.ai_developer_thread th where th.ticket_id = v_t;
  perform pg_temp.ck((select count(*) from public.ai_developer_activity a where a.ticket_id = v_t and a.source = 'manual_admin') = 0,
                     'the seeding is conditional: with no such ticket at migration time it recorded nothing at all');
  if v_th is null then raise notice 'PASS no TKT-01067 thread on this cluster, so there is nothing further to prove here'; return; end if;
  select l.id into v_link from public.ai_developer_github_link l where l.thread_id = v_th and l.kind = 'assess' order by l.seq desc limit 1;

  perform public.ai_dev_activity_record('historical_note', 'success',
    'Assessment of TKT-01067 completed and committed (recorded by an administrator from the committed artifact).',
    'manual_admin', 'manual:tkt-01067:assessment-committed', now() - interval '1 hour', false,
    v_th, v_link, null, null, v_t,
    jsonb_build_object('evidence_url', 'https://github.com/acts2man/facility-flow-desk/pull/1060',
                       'evidence_path', 'docs/agent/acceptance/tkt-01067-assessment.json',
                       'recorded_by_administrator', true), v_owner);
  perform public.ai_dev_activity_record('historical_note', 'success',
    'The lead-creation change from TKT-01067 was merged to main.',
    'manual_admin', 'manual:tkt-01067:lead-creation-merged', now() - interval '55 minutes', false,
    v_th, v_link, null, null, v_t,
    jsonb_build_object('evidence_url', 'https://github.com/acts2man/facility-flow-desk/pull/1060',
                       'recorded_by_administrator', true), v_owner);
  perform pg_temp.ck((select count(*) from public.ai_developer_activity a
                       where a.ticket_id = v_t and a.source = 'manual_admin' and a.refs ? 'evidence_url' and not a.verified) = 2,
                     'the two historical TKT-01067 facts carry evidence and are marked administrator-recorded, not gate-observed');

  v_fu := public.ai_dev_followup_write(v_th,
    'Converting a returning resident''s lead still meets the duplicate guard',
    'Converting the lead meets guard_duplicate_person a second time: the discharged resident is still a strong match and source_lead_id exempts only the lead.',
    'Conversion either reactivates the existing resident or records the link once, without a second override.',
    'Owner decision, then one reviewed migration.', 'medium', array['pipeline', 'residents'],
    array['supabase/migrations/* is protected', 'src/lib/permissions.js is protected'],
    array['A returning resident can be converted without asserting a second override'],
    array['supabase/migrations/20261029132630_duplicate_person_check.sql'],
    true, 'The fix needs a database migration and possibly a change to who may reactivate a resident.',
    v_link, null, v_owner);
  perform pg_temp.ck((select protected_area and status = 'open' from public.ai_developer_followup where id = v_fu),
                     'the remaining duplicate-resident risk is tracked, classified protected, and open');
  perform pg_temp.ck((select count(*) from public.ai_developer_activity where followup_id = v_fu and kind = 'followup_escalated') = 1,
                     'and it was escalated for human review rather than dispatched');
  perform pg_temp.ck((select count(*) from public.ai_dev_followup_next(v_th) n where n.id = v_fu) = 0,
                     'the acceptance-case follow-up is never offered to the dispatcher');
  -- The assessment for this thread IS complete in the Stage B fixture. That must not close the follow-up.
  perform pg_temp.ck((select count(*) from public.ai_developer_assessment where thread_id = v_th) >= 1,
                     'the thread does have a completed assessment');
  perform pg_temp.ck((select status from public.ai_developer_followup where id = v_fu) = 'open',
                     'and the follow-up is STILL open: a completed assessment never resolves the work it left behind');
end $$;
