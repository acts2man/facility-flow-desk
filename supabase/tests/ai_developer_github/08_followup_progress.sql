-- Recording progress on a follow-up that is still open: the gap that let two complete engineering cycles leave no trace
-- against the work they belonged to. Proven on top of the existing follow-up fixtures.
\set ON_ERROR_STOP 1
create or replace function pg_temp.ck2(p_ok boolean, p_label text) returns void language plpgsql as $$
begin if p_ok then raise notice 'PASS %', p_label; else raise exception 'FAIL %', p_label; end if; end $$;
create or replace function pg_temp.err2(p_sql text, p_like text, p_label text) returns void language plpgsql as $$
begin
  begin execute p_sql; exception when others then
    if sqlerrm ilike p_like or sqlstate ilike p_like then raise notice 'PASS %', p_label; return; end if;
    raise exception 'FAIL %: wrong error % / %', p_label, sqlstate, sqlerrm;
  end;
  raise exception 'FAIL %: statement was allowed', p_label;
end $$;
grant execute on function pg_temp.ck2(boolean, text) to anon, authenticated, service_role;
grant execute on function pg_temp.err2(text, text, text) to anon, authenticated, service_role;

reset role;
-- A follow-up with THREE acceptance criteria, carrying no thread: the AI Developer's own engineering work, which could
-- not be tracked at all before this change (thread_id was NOT NULL).
set role authenticated; set request.jwt.claim.sub = '00000000-0000-0000-0000-00000000000a';
select public.ai_developer_followup_create(
  null, 'Standalone engineering follow-up',
  'The protected-code gate was selected by branch name, so a protected pull request could skip review entirely.',
  'Protected-path review is decided by the diff for every pull request, whatever the branch is called.',
  'Verify on a throwaway pull request from a fix/ branch after merge',
  'high', array['security-access'], array['.github/** is a protected path'],
  array['A protected-path PR from a non-claude branch is held', 'An ordinary PR is not blocked', 'Agent PRs behave as before'],
  array['.github/workflows/care-hub-pr.yml'], true, 'Changing the workflow is protected engineering work') as fid \gset

select pg_temp.ck2(:'fid' ~ '^[0-9a-f-]{36}$', 'a follow-up can now be opened for work that has no support ticket');
reset role;
select pg_temp.ck2((select thread_id is null from public.ai_developer_followup where id = :'fid'::uuid),
                   'and it genuinely carries no thread');
set role authenticated; set request.jwt.claim.sub = '00000000-0000-0000-0000-00000000000a';

-- 1. Progress is recorded, and lands in the ONE authoritative log ------------------------------------------------------
select public.ai_developer_followup_progress_record(
  :'fid'::uuid, 'action', 'Read the workflow and both consumers before designing',
  'ai_dev_gh_apply_event matches a check to an assignment by head commit; the release gate requires the branch prefix separately.',
  jsonb_build_object('issue_url', 'https://github.com/acts2man/facility-flow-desk/issues/1081'),
  'completed', 'Open the pull request') as p1 \gset
select pg_temp.ck2((:'p1'::jsonb->>'seq') = '1', 'the first progress entry is seq 1');
select pg_temp.ck2((:'p1'::jsonb->>'ok')::boolean, 'and it reports success');
select public.ai_developer_followup_progress_record(
  :'fid'::uuid, 'test_result', '18 new tests pin the condition and the gate behaviour',
  null, jsonb_build_object('pr_url', 'https://github.com/acts2man/facility-flow-desk/pull/1082'), 'completed') as p2 \gset
select pg_temp.ck2((:'p2'::jsonb->>'seq') = '2', 'the history is chronological');

reset role;
select pg_temp.ck2((select count(*) from public.ai_developer_activity where kind = 'followup_progress') = 2,
                   'each entry records ONE activity entry in the authoritative log, not a parallel one');
select pg_temp.ck2((select count(distinct event_key) from public.ai_developer_activity where kind = 'followup_progress') = 2,
                   'with deterministic keys, so a replay cannot duplicate them');
select pg_temp.ck2((select refs->>'pr_url' from public.ai_developer_activity
                     where kind = 'followup_progress' and refs->>'progress_seq' = '2')
                   = 'https://github.com/acts2man/facility-flow-desk/pull/1082',
                   'the pull request, commit and test references reach the log');

-- 2. The history cannot be rewritten -----------------------------------------------------------------------------------
select pg_temp.err2('update public.ai_developer_followup_progress set summary = ''rewritten''',
                    '%append-only%', 'a progress entry cannot be edited');
select pg_temp.err2('delete from public.ai_developer_followup_progress',
                    '%append-only%', 'and cannot be deleted');

-- 3. A blocker and a dependency change what the next cycle sees ----------------------------------------------------------
set role authenticated; set request.jwt.claim.sub = '00000000-0000-0000-0000-00000000000a';
select public.ai_developer_followup_progress_record(
  :'fid'::uuid, 'blocker', 'Branch protection is not visible to this integration, so the required-check backstop cannot be set',
  null, '{}'::jsonb, 'n_a') as p3 \gset
reset role;
select pg_temp.ck2((select status from public.ai_developer_followup where id = :'fid'::uuid) = 'blocked',
                   'a recorded blocker moves the follow-up to blocked rather than leaving it looking healthy');
select pg_temp.ck2((select blocked_reason from public.ai_developer_followup where id = :'fid'::uuid) ilike '%Branch protection%',
                   'and the reason is on the follow-up, not only in the history');
set role authenticated; set request.jwt.claim.sub = '00000000-0000-0000-0000-00000000000a';
select public.ai_developer_followup_progress_record(
  :'fid'::uuid, 'dependency', 'Needs an owner action in GitHub settings', null, '{}'::jsonb, 'n_a');
reset role;
select pg_temp.ck2((select 'Needs an owner action in GitHub settings' = any(dependencies)
                      from public.ai_developer_followup where id = :'fid'::uuid),
                   'a new dependency is recorded on the follow-up');

-- 4. WORK DONE is not WORK VERIFIED ------------------------------------------------------------------------------------
set role authenticated; set request.jwt.claim.sub = '00000000-0000-0000-0000-00000000000a';
select pg_temp.err2('select public.ai_developer_followup_progress_record(' || quote_literal(:'fid') ||
  '::uuid, ''verification'', ''It works in production'', null, ''{}''::jsonb, ''verified_in_production'')',
  '%must carry evidence%', 'a claim that something works in production must point at evidence');

-- 5. An unresolved follow-up stays open until its criteria are VERIFIED --------------------------------------------------
select pg_temp.err2('select public.ai_developer_followup_resolve(' || quote_literal(:'fid') ||
  '::uuid, ''Merged the pull request and the whole suite passed'')',
  '%not verified in production yet%',
  'a merged pull request and a green suite do NOT resolve a follow-up - the criteria must be verified');

set role authenticated; set request.jwt.claim.sub = '00000000-0000-0000-0000-00000000000a';
select public.ai_developer_followup_criterion_set(:'fid'::uuid, 1, 'verified_in_production',
  'https://github.com/acts2man/facility-flow-desk/pull/1083', 'Throwaway PR from a fix/ branch reported failure');
select public.ai_developer_followup_criterion_set(:'fid'::uuid, 2, 'verified_in_production',
  'https://github.com/acts2man/facility-flow-desk/pull/1084', 'Ordinary PR passed');
select pg_temp.err2('select public.ai_developer_followup_resolve(' || quote_literal(:'fid') ||
  '::uuid, ''Two of three criteria confirmed on live pull requests'')',
  '%1 of 3 acceptance criteria%', 'one unverified criterion is enough to keep it open, and it says how many');
select pg_temp.err2('select public.ai_developer_followup_criterion_set(' || quote_literal(:'fid') ||
  '::uuid, 3, ''verified_in_production'', null)',
  '%https evidence URL%', 'and a criterion cannot be marked verified without evidence');

select public.ai_developer_followup_criterion_set(:'fid'::uuid, 3, 'verified_in_production',
  'https://github.com/acts2man/facility-flow-desk/pull/1082', 'Agent PR behaved as before');
select public.ai_developer_followup_resolve(:'fid'::uuid, 'All three criteria confirmed against live pull requests') as res \gset
select pg_temp.ck2((:'res'::jsonb->>'status') = 'resolved', 'with every criterion verified, it resolves');
select pg_temp.ck2((:'res'::jsonb->>'criteria_verified') = '3', 'and records how many criteria were verified');

-- 6. A closed follow-up is history ---------------------------------------------------------------------------------------
select pg_temp.err2('select public.ai_developer_followup_progress_record(' || quote_literal(:'fid') ||
  '::uuid, ''note'', ''One more thought'')',
  '%reopen it before recording%', 'progress cannot be appended to a resolved follow-up');

-- 7. Unfinished work survives the cycle ----------------------------------------------------------------------------------
select public.ai_developer_followup_open_work(50) as work \gset
select pg_temp.ck2(jsonb_typeof(:'work'::jsonb) = 'array', 'the open-work reader returns a list');
select pg_temp.ck2(not exists (select 1 from jsonb_array_elements(:'work'::jsonb) e where e->>'id' = :'fid'),
                   'a resolved follow-up is no longer outstanding work');
-- A second item, deliberately left unfinished, is what the next cycle must pick up.
select public.ai_developer_followup_create(
  null, 'Placement for a returning resident is not yet confirmed in production',
  'The returning-resident route is deployed but no real lead has used it, so placement has never been observed live.',
  'One real conversion observed: one active assignment, the bed occupied, facility and LLC in step.',
  'Run one conversion on a real returning resident and read back the assignment',
  'high', array['residents'], '{}',
  array['A real conversion creates exactly one active assignment', 'The bed shows occupied', 'Facility and LLC are in step'],
  array['supabase/migrations/20261122054617_returning_resident_conversion.sql'], false, null) as fid2 \gset
select public.ai_developer_followup_progress_record(
  :'fid2'::uuid, 'deployment', 'Migration 20261122054617 applied to production by the automated deploy',
  'Ledger row created_by is null; the function and lead.reactivated_existing_resident_at both exist in live.',
  jsonb_build_object('pr_url', 'https://github.com/acts2man/facility-flow-desk/pull/1085'),
  'completed', 'Observe one real conversion and read back the assignment, bed, facility and LLC');

select public.ai_developer_followup_open_work(50) as work2 \gset
select pg_temp.ck2(exists (select 1 from jsonb_array_elements(:'work2'::jsonb) e where e->>'id' = :'fid2'),
                   'an unfinished follow-up is carried forward as outstanding work');
select pg_temp.ck2((select (e->>'criteria_remaining')::int from jsonb_array_elements(:'work2'::jsonb) e
                     where e->>'id' = :'fid2') = 3,
                   'with every acceptance criterion still unverified');
select pg_temp.ck2((select e->'last_progress'->>'kind' from jsonb_array_elements(:'work2'::jsonb) e
                     where e->>'id' = :'fid2') = 'deployment',
                   'and the last thing that happened, so the next cycle starts where this one stopped');
select pg_temp.ck2((select e->>'next_action' from jsonb_array_elements(:'work2'::jsonb) e where e->>'id' = :'fid2')
                   ilike '%read back the assignment%',
                   'and the next action it left behind');
-- Deployed is not verified: the entry says `completed`, and the criteria stay unverified, so it cannot resolve.
select pg_temp.err2('select public.ai_developer_followup_resolve(' || quote_literal(:'fid2') ||
  '::uuid, ''The migration is applied to production and the function exists'')',
  '%3 of 3 acceptance criteria%',
  'DEPLOYED is not VERIFIED: applying a migration does not satisfy the criteria');
reset role;

-- 8. Nobody but an administrator ------------------------------------------------------------------------------------------
set role authenticated; set request.jwt.claim.sub = '00000000-0000-0000-0000-00000000000c';
select pg_temp.err2('select public.ai_developer_followup_progress_list(' || quote_literal(:'fid') || '::uuid)',
                    '42501', 'a signed-in non-administrator cannot read the progress history');
select pg_temp.err2('select public.ai_developer_followup_open_work(10)', '42501',
                    'nor the outstanding-work list');
select pg_temp.err2('select * from public.ai_developer_followup_progress', '%permission denied%',
                    'nor the table directly');
reset role;
select pg_temp.ck2((select count(*) from pg_proc p join pg_namespace n on n.oid = p.pronamespace
                     where n.nspname = 'public'
                       and p.proname in ('ai_developer_followup_progress_record','ai_developer_followup_criterion_set',
                                         'ai_developer_followup_progress_list','ai_developer_followup_open_work',
                                         'ai_developer_followup_resolve')
                       and has_function_privilege('anon', p.oid, 'EXECUTE')) = 0,
                   'anon can execute none of the five new or replaced functions');
