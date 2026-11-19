-- The backfill, proven over records that existed before the migration ran. Read as the owner through the RPC, and as
-- postgres straight off the table, because the table itself is unreadable to any browser role.
\set ON_ERROR_STOP 1
create or replace function pg_temp.ck(p_ok boolean, p_label text) returns void language plpgsql as $$
begin if p_ok then raise notice 'PASS %', p_label; else raise exception 'FAIL %', p_label; end if; end $$;
\set th3 44444444-4444-4444-4444-444444444444

-- The migration applied at all. Before the loop variable carried the link's composite type it aborted here, leaving the
-- activity table created and the follow-up table missing - a half-applied migration on a production merge.
select pg_temp.ck(to_regclass('public.ai_developer_activity') is not null, 'the activity table exists after a backfill over real rows');
select pg_temp.ck(to_regclass('public.ai_developer_followup') is not null, 'the migration ran to completion: the follow-up table exists too');

-- Six facts: the link carries three of them (sent, its current status, the pull request it opened).
select pg_temp.ck((select count(*) from public.ai_developer_activity where thread_id = :'th3') = 6,
                  'all six pre-existing facts were recorded');
select pg_temp.ck((select count(distinct kind) from public.ai_developer_activity where thread_id = :'th3') = 6,
                  'each fact was recorded under its own kind');
select pg_temp.ck((select array_agg(kind order by kind) from public.ai_developer_activity where thread_id = :'th3')
                  = array['assessment_recorded', 'assignment_sent', 'finding_posted', 'pr_merged', 'pr_opened', 'status_changed'],
                  'the backfill recorded the assignment, its status, the finding, the assessment, the pull request and the merge');
-- A merge is not a deployment. The release gate records phase 'deployed' separately and only after the merge, so a
-- backfilled merge must never present itself as a verified deployment.
select pg_temp.ck((select count(*) from public.ai_developer_activity where thread_id = :'th3' and kind = 'deploy_verified') = 0,
                  'a backfilled merge does not claim a verified deployment');
-- `source` names the authoritative table each fact was read from. 'manual_admin' is reserved for the one labelled
-- exception - a fact an administrator recorded by hand - and nothing the backfill projects may wear it.
select pg_temp.ck((select bool_and(source in ('link', 'message', 'assessment', 'release'))
                     from public.ai_developer_activity where thread_id = :'th3'),
                  'every backfilled fact names the authoritative table it came from');
select pg_temp.ck((select count(*) from public.ai_developer_activity where thread_id = :'th3' and source = 'manual_admin') = 0,
                  'nothing the backfill projects is labelled administrator-recorded');
-- `verified` means the fact was observed on GitHub, so the merge is verified while the assignment, recorded when it was
-- reserved rather than when GitHub answered, is not. The distinction is the point of the column.
select pg_temp.ck((select verified from public.ai_developer_activity where thread_id = :'th3' and kind = 'pr_merged'),
                  'the merge is recorded as observed');
select pg_temp.ck((select not verified from public.ai_developer_activity where thread_id = :'th3' and kind = 'assignment_sent'),
                  'the assignment being sent is not presented as GitHub-confirmed');
select pg_temp.ck((select bool_and(coalesce(btrim(summary), '') <> '') from public.ai_developer_activity where thread_id = :'th3'),
                  'every backfilled entry carries a summary');
select pg_temp.ck((select count(*) from public.ai_developer_activity a where a.thread_id = :'th3'
                     and a.refs ? 'issue_url') >= 1, 'the assignment entry carries its evidence link');

-- Idempotency: the triggers use the same event_keys, so touching the records again records nothing new.
update public.ai_developer_github_link set last_event_at = now() where id = '55555555-5555-5555-5555-555555555555';
select pg_temp.ck((select count(*) from public.ai_developer_activity where thread_id = :'th3') = 6,
                  'a later trigger firing over backfilled rows adds nothing');
