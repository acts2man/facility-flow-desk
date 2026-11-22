-- The refs fix and the grant hardening, proven against records that existed BEFORE the migration applied - the same
-- shape as the live merge, which is the only way the enriching UPDATE is exercised at all.
\set ON_ERROR_STOP 1
create or replace function pg_temp.ck(p_ok boolean, p_label text) returns void language plpgsql as $$
begin if p_ok then raise notice 'PASS %', p_label; else raise exception 'FAIL %', p_label; end if; end $$;
create or replace function pg_temp.expect_error(p_sql text, p_like text, p_label text) returns void language plpgsql as $$
begin
  begin execute p_sql; exception when others then
    if sqlerrm ilike p_like or sqlstate ilike p_like then raise notice 'PASS %', p_label; return; end if;
    raise exception 'FAIL %: wrong error % / %', p_label, sqlstate, sqlerrm;
  end;
  raise exception 'FAIL %: statement was allowed', p_label;
end $$;
grant execute on function pg_temp.expect_error(text, text, text) to anon, authenticated, service_role;
grant execute on function pg_temp.ck(boolean, text) to anon, authenticated, service_role;
-- `set local` only holds inside an explicit transaction, so every flag test below runs in a function body or a
-- BEGIN/COMMIT block. A bare `set local` in psql is silently discarded and would prove nothing.
create or replace function pg_temp.try_flagged_update(p_sql text) returns text language plpgsql as $$
begin
  set local app.ai_dev_activity_refs_fill = 'on';
  execute p_sql;
  return 'allowed';
exception when others then return sqlerrm;
end $$;
\set th3 44444444-4444-4444-4444-444444444444

-- 1. Every pre-existing entry now carries a link -----------------------------------------------------------------------
select pg_temp.ck((select count(*) from public.ai_developer_activity where thread_id = :'th3') = 6,
                  'the six backfilled entries are still six: enriching refs added and removed nothing');
select pg_temp.ck((select count(*) from public.ai_developer_activity
                    where thread_id = :'th3' and not (refs ?| array['issue_url','pr_url','comment_url','commit_url'])) = 0,
                  'every entry of the thread now resolves to an authoritative source');
select pg_temp.ck((select refs->>'comment_url' from public.ai_developer_activity
                    where thread_id = :'th3' and kind = 'finding_posted')
                  = 'https://github.com/acts2man/facility-flow-desk/issues/4242#issuecomment-900001',
                  'a message links to the agent''s own comment on the right issue');
select pg_temp.ck((select refs->>'issue_url' from public.ai_developer_activity
                    where thread_id = :'th3' and kind = 'assessment_recorded')
                  = 'https://github.com/acts2man/facility-flow-desk/issues/4242',
                  'the structured assessment links to its assignment');
select pg_temp.ck((select refs->>'pr_url' from public.ai_developer_activity
                    where thread_id = :'th3' and kind = 'pr_merged')
                  = 'https://github.com/acts2man/facility-flow-desk/pull/777',
                  'the merge links to the pull request');
select pg_temp.ck((select refs->>'commit_url' from public.ai_developer_activity
                    where thread_id = :'th3' and kind = 'pr_merged') like '%/commit/cccccccc%',
                  'and to the commit it merged as');
-- Nothing but refs moved.
select pg_temp.ck((select count(*) from public.ai_developer_activity
                    where thread_id = :'th3' and event_key like 'link:%' ) = 3,
                  'the event keys are untouched, so a replay still collapses onto these rows');

-- 2. Idempotent: applying the enrichment again changes nothing ---------------------------------------------------------
select md5(string_agg(id::text || refs::text, ',' order by id)) as before_again
  from public.ai_developer_activity \gset
begin;
set local app.ai_dev_activity_refs_fill = 'on';
with computed as (
  select a.id, public.ai_dev_activity_refs_resolve(a.source, a.event_key, a.thread_id, a.link_id,
                                                   a.assessment_id, a.followup_id) || a.refs as refs
  from public.ai_developer_activity a)
update public.ai_developer_activity a set refs = c.refs from computed c where c.id = a.id and c.refs <> a.refs;
commit;
select pg_temp.ck((select md5(string_agg(id::text || refs::text, ',' order by id)) from public.ai_developer_activity)
                  = :'before_again', 'running the enrichment a second time is a no-op');

-- 3. The append-only rule is NARROWED, not loosened --------------------------------------------------------------------
select pg_temp.expect_error(
  'update public.ai_developer_activity set summary = ''rewritten'' where thread_id = ''' || :'th3' || '''',
  '%append-only%', 'the summary still cannot be rewritten, flag or no flag');
select pg_temp.ck(pg_temp.try_flagged_update(
    'update public.ai_developer_activity set verified = true where thread_id = ''' || :'th3' || '''') ilike '%append-only%',
  'the flag does not permit flipping `verified`: only refs may move');
select pg_temp.ck(pg_temp.try_flagged_update(
    'update public.ai_developer_activity set refs = refs || ''{"note":"ok"}''::jsonb where thread_id = ''' || :'th3' || '''') = 'allowed',
  'with the flag, a refs-only update IS allowed - which is what the backfill needs');
select pg_temp.expect_error(
  'update public.ai_developer_activity set refs = ''{"issue_url":"https://example.com"}''::jsonb where thread_id = ''' || :'th3' || '''',
  '%append-only%', 'even a refs-only update is refused without the flag');
select pg_temp.expect_error(
  'delete from public.ai_developer_activity where thread_id = ''' || :'th3' || '''',
  '%append-only%', 'entries still cannot be deleted');

-- 4. An administrator-recorded fact is never dressed in pipeline links -------------------------------------------------
select pg_temp.ck(public.ai_dev_activity_refs_resolve('manual_admin', 'manual:x', :'th3', null, null, null) = '{}'::jsonb,
                  'a manual_admin entry gets no computed links: its evidence is the URL the administrator gave');

-- 5. No link is invented where the issue is ambiguous ------------------------------------------------------------------
-- A second assignment on the same thread makes "which issue is this comment on?" unanswerable, so no comment URL is
-- produced rather than a plausible wrong one. The second link is `closed`, which is what a real thread looks like once
-- an earlier assignment has been superseded (the one-active-assignment index permits exactly that).
insert into public.ai_developer_github_link (thread_id, seq, kind, body_sha256, status, created_by, issue_number, issue_url, sent_at)
values (:'th3', 2, 'followup', repeat('d', 64), 'closed', '00000000-0000-0000-0000-00000000000a', 4243,
        'https://github.com/acts2man/facility-flow-desk/issues/4243', now());
select pg_temp.ck(public.ai_dev_activity_refs_resolve('message', 'message:900001', :'th3', null, null, null) = '{}'::jsonb,
                  'with two issues on the thread no comment URL is guessed');
select pg_temp.ck((public.ai_dev_activity_refs_resolve('message', 'message:900001', :'th3', (select id from public.ai_developer_github_link where issue_number = 4243), null, null))->>'comment_url'
                  = 'https://github.com/acts2man/facility-flow-desk/issues/4243#issuecomment-900001',
                  'but a message that names its assignment still resolves exactly');
select pg_temp.ck(public.ai_dev_activity_refs_resolve('message', 'message:local:7', :'th3',
                    (select id from public.ai_developer_github_link where issue_number = 4243), null, null) ? 'comment_url' = false,
                  'a local message with no GitHub comment id gets no comment URL');

-- 6. The grants ---------------------------------------------------------------------------------------------------------
select pg_temp.ck((select count(*) from pg_proc p join pg_namespace n on n.oid = p.pronamespace
                    where n.nspname = 'public'
                      and p.proname in ('ai_developer_activity_feed','ai_developer_activity_summary',
                        'ai_developer_activity_record_historical','ai_developer_followup_list',
                        'ai_developer_followup_create','ai_developer_followup_resolve','ai_developer_followup_reopen',
                        'ai_developer_followup_cancel','ai_developer_followup_wont_do','ai_developer_followup_block',
                        'ai_developer_followup_handoff')
                      and has_function_privilege('anon', p.oid, 'EXECUTE')) = 0,
                  'anon can no longer execute any of the eleven browser-callable functions');
select pg_temp.ck((select count(*) from pg_proc p join pg_namespace n on n.oid = p.pronamespace
                    where n.nspname = 'public'
                      and p.proname in ('ai_developer_activity_feed','ai_developer_activity_summary',
                        'ai_developer_activity_record_historical','ai_developer_followup_list',
                        'ai_developer_followup_create','ai_developer_followup_resolve','ai_developer_followup_reopen',
                        'ai_developer_followup_cancel','ai_developer_followup_wont_do','ai_developer_followup_block',
                        'ai_developer_followup_handoff')
                      and not has_function_privilege('authenticated', p.oid, 'EXECUTE')) = 0,
                  'and the administrator path is intact: authenticated keeps EXECUTE on all eleven');
select pg_temp.ck((select count(*) from pg_proc p join pg_namespace n on n.oid = p.pronamespace
                    where n.nspname = 'public' and p.proname in ('ai_dev_activity_record','ai_dev_activity_refs_resolve')
                      and (has_function_privilege('anon', p.oid, 'EXECUTE')
                           or has_function_privilege('authenticated', p.oid, 'EXECUTE'))) = 0,
                  'the internal recorder and refs helper are callable by neither anon nor authenticated');

-- 7. A signed-in non-administrator still gets nothing -------------------------------------------------------------------
set role authenticated; set request.jwt.claim.sub = '00000000-0000-0000-0000-00000000000c';
select pg_temp.expect_error('select public.ai_developer_activity_feed(null, null, null, null, 50)', '42501',
                            'a signed-in non-administrator is refused the feed');
select pg_temp.expect_error('select public.ai_developer_followup_list(null, 50)', '42501',
                            'and the follow-up list');
select pg_temp.expect_error('select * from public.ai_developer_activity', '%permission denied%',
                            'and cannot read the table directly');
reset role;
