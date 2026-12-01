-- Proof for 20261201201800_ai_developer_pickup_recovery.sql.
-- Read-write against the throwaway fixture; ends in ROLLBACK.
begin;
\set ON_ERROR_STOP on
set client_min_messages to notice;

create or replace function pg_temp.ck(p_label text, p_got boolean) returns void
language plpgsql as $$
begin
  if p_got then raise notice 'PASS %', p_label;
  else raise notice 'FAIL %', p_label; end if;
end $$;

-- Recovery is OFF by default, so an un-migrated production stays untouched.
select pg_temp.ck('recovery is switched off by default',
  (select pickup_recovery_enabled = false from public.ai_developer_github_config));
select pg_temp.ck('switched off, the candidate list is empty and says why',
  (select (public.ai_dev_pickup_recovery_candidates(5)->>'reason') = 'automatic pickup recovery is switched off'
      and (public.ai_dev_pickup_recovery_candidates(5)->'candidates') = '[]'::jsonb));

update public.ai_developer_github_config set pickup_recovery_enabled = true;

-- The seven real production shapes, reproduced: five assess at seq 2-3 and two
-- implement at seq 3, all 'sent' for ~20 hours with no run started. Every one
-- was refused by the old assess-only, seq-1-only retry.
do $$
declare t uuid; i integer := 1272;
begin
  foreach i in array array[1272,1276,1277,1278,1280,1282,1283] loop
    insert into public.ai_developer_thread (id) values (gen_random_uuid()) returning id into t;
    insert into public.ai_developer_github_link (thread_id, seq, kind, status, issue_number, sent_at, created_at)
    values (t, case when i >= 1282 then 3 when i = 1280 then 3 else 2 end,
            case when i >= 1282 then 'implement' else 'assess' end,
            'sent', i, now() - interval '20 hours', now() - interval '20 hours');
  end loop;
end $$;

select pg_temp.ck('all seven stuck assignments are recovery candidates, implement included',
  (select count(*) = 7 from jsonb_array_elements(public.ai_dev_pickup_recovery_candidates(10)->'candidates')));
select pg_temp.ck('both implement links qualify (the old path refused them on kind)',
  (select count(*) = 2 from jsonb_array_elements(public.ai_dev_pickup_recovery_candidates(10)->'candidates') e
    where e->>'kind' = 'implement'));
select pg_temp.ck('seq 2 and 3 links qualify (the old path required seq = 1)',
  (select count(*) = 7 from jsonb_array_elements(public.ai_dev_pickup_recovery_candidates(10)->'candidates') e
    where (e->>'seq')::int >= 2));
select pg_temp.ck('each is reported as a missed pickup, not a stalled run',
  (select bool_and(e->>'failure_mode' = 'missed_pickup')
     from jsonb_array_elements(public.ai_dev_pickup_recovery_candidates(10)->'candidates') e));

-- Timing: a fresh assignment must NOT be swept, and the grace is minutes.
do $$
declare t uuid;
begin
  insert into public.ai_developer_thread (id) values (gen_random_uuid()) returning id into t;
  insert into public.ai_developer_github_link (thread_id, seq, kind, status, issue_number, sent_at)
  values (t, 1, 'assess', 'sent', 9001, now() - interval '1 minute');
end $$;
select pg_temp.ck('an assignment sent one minute ago is left alone',
  (select count(*) = 0 from jsonb_array_elements(public.ai_dev_pickup_recovery_candidates(20)->'candidates') e
    where (e->>'issue_number')::int = 9001));
update public.ai_developer_github_link set sent_at = now() - interval '7 minutes' where issue_number = 9001;
select pg_temp.ck('after the 6-minute grace it is detected (minutes, not hours)',
  (select count(*) = 1 from jsonb_array_elements(public.ai_dev_pickup_recovery_candidates(20)->'candidates') e
    where (e->>'issue_number')::int = 9001));

-- A run that STARTED is a different failure: it gets the longer stall window.
update public.ai_developer_github_link
   set run_started_at = now() - interval '3 minutes' where issue_number = 9001;
select pg_temp.ck('once a run has started, the short grace no longer applies',
  (select count(*) = 0 from jsonb_array_elements(public.ai_dev_pickup_recovery_candidates(20)->'candidates') e
    where (e->>'issue_number')::int = 9001));
update public.ai_developer_github_link
   set run_started_at = now() - interval '31 minutes' where issue_number = 9001;
select pg_temp.ck('after the stall window it is reported as a stalled run',
  (select e->>'failure_mode' = 'stalled_run'
     from jsonb_array_elements(public.ai_dev_pickup_recovery_candidates(20)->'candidates') e
    where (e->>'issue_number')::int = 9001));

-- run_started_at is the third state, and it is agent-only and write-once.
select pg_temp.ck('a stranger cannot claim that a run started',
  (public.ai_dev_gh_mark_run_started(1272, 'somebody-else')->>'reason') = 'sender not authorised');
select pg_temp.ck('the agent identity can, and it is recorded',
  (public.ai_dev_gh_mark_run_started(1272, 'acts2man')->>'applied')::boolean);
select pg_temp.ck('a second sighting does not move the timestamp',
  (public.ai_dev_gh_mark_run_started(1272, 'acts2man')->>'reason') = 'already recorded');
select pg_temp.ck('the three states are now distinguishable on one row',
  (select run_started_at is not null and status = 'sent' from public.ai_developer_github_link where issue_number = 1272));

-- Retiring sets 'failed', not 'closed', so the dispatcher can offer the ticket
-- again (ai_dev_implement_candidates excludes a thread while any implement
-- link is not 'failed').
-- NB: a function call and a sibling subquery in ONE statement share a snapshot,
-- so the read must be a separate statement to see the function's own UPDATE.
select pg_temp.ck('a retry reports that it acted',
  (public.ai_dev_pickup_recovery_record((select id from public.ai_developer_github_link where issue_number = 1282), 'retried')->>'applied')::boolean);
select pg_temp.ck('and it retired the link as failed, with the reason on the row',
  (select status = 'failed' and status_source = 'crm' and failure like 'Not picked up%'
     from public.ai_developer_github_link where issue_number = 1282));
select pg_temp.ck('the retired link is no longer a candidate',
  (select count(*) = 0 from jsonb_array_elements(public.ai_dev_pickup_recovery_candidates(20)->'candidates') e
    where (e->>'issue_number')::int = 1282));

-- A live attempt on issue #1283 showed that retiring the link is not enough:
-- the implement dispatch had moved the thread to 'in_progress', and
-- ai_dev_implement_candidates requires 'assessed', so the ticket was never
-- offered again. A retry must hand the ticket back.
do $$
declare t uuid; v_id uuid;
begin
  insert into public.ai_developer_thread (id, engineering_status) values (gen_random_uuid(), 'in_progress') returning id into t;
  insert into public.ai_developer_github_link (thread_id, seq, kind, status, issue_number, sent_at)
  values (t, 2, 'implement', 'sent', 9300, now() - interval '20 hours') returning id into v_id;
  perform public.ai_dev_pickup_recovery_record(v_id, 'retried');
  perform pg_temp.ck('an implement retry returns the thread to assessed, so it is offered again',
    (select engineering_status = 'assessed' from public.ai_developer_thread where id = t));
end $$;

-- ...but never while another assignment for that ticket is still live.
do $$
declare t uuid; v_id uuid;
begin
  insert into public.ai_developer_thread (id, engineering_status) values (gen_random_uuid(), 'in_progress') returning id into t;
  insert into public.ai_developer_github_link (thread_id, seq, kind, status, issue_number, sent_at)
  values (t, 1, 'implement', 'sent', 9310, now() - interval '20 hours') returning id into v_id;
  insert into public.ai_developer_github_link (thread_id, seq, kind, status, issue_number, sent_at)
  values (t, 2, 'implement', 'in_progress', 9311, now());
  perform public.ai_dev_pickup_recovery_record(v_id, 'retried');
  perform pg_temp.ck('a live sibling assignment keeps the thread as it is',
    (select engineering_status = 'in_progress' from public.ai_developer_thread where id = t));
end $$;

-- The bound is per TICKET: the replacement link inherits the count, which is
-- what makes pickup_max_attempts reachable at all.
do $$
declare t uuid; n integer;
begin
  select thread_id into t from public.ai_developer_github_link where issue_number = 1282;
  insert into public.ai_developer_github_link (thread_id, seq, kind, status, issue_number, sent_at)
  values (t, 4, 'implement', 'sent', 1284, now() - interval '20 hours');
  select pickup_attempts into n from public.ai_developer_github_link where issue_number = 1284;
  perform pg_temp.ck(format('the replacement link inherits the attempt count (%s, not 0)', n), n = 1);
end $$;

-- Exhaustion after the maximum, with a concrete reason AND an action.
do $$
declare v_id uuid; v_reason text; i integer;
begin
  select id into v_id from public.ai_developer_github_link where issue_number = 1284;
  for i in 1..2 loop
    update public.ai_developer_github_link set status = 'sent' where id = v_id;
    perform public.ai_dev_pickup_recovery_record(v_id, 'retried');
  end loop;
  perform pg_temp.ck('after three attempts the ticket is no longer offered',
    (select count(*) = 0 from jsonb_array_elements(public.ai_dev_pickup_recovery_candidates(20)->'candidates') e
      where (e->>'issue_number')::int = 1284));
  update public.ai_developer_github_link set status = 'sent' where id = v_id;
  perform public.ai_dev_pickup_recovery_record(v_id, 'exhausted');
  select pickup_exhausted_reason into v_reason from public.ai_developer_github_link where id = v_id;
  perform pg_temp.ck('the exhausted reason names the cause', v_reason like '%No Claude Code run ever started%');
  perform pg_temp.ck('and the recovery action, including where to look',
    v_reason like '%What to do:%' and v_reason like '%claude.ai/code/routines%' and v_reason like '%gh api%');
  perform pg_temp.ck('an exhausted row is never offered again',
    (select count(*) = 0 from jsonb_array_elements(public.ai_dev_pickup_recovery_candidates(20)->'candidates') e
      where (e->>'issue_number')::int = 1284));
end $$;

-- A stalled run gets a DIFFERENT reason, because retrying it is pointless.
do $$
declare v_id uuid; v_reason text;
begin
  select id into v_id from public.ai_developer_github_link where issue_number = 9001;
  perform public.ai_dev_pickup_recovery_record(v_id, 'exhausted');
  select pickup_exhausted_reason into v_reason from public.ai_developer_github_link where id = v_id;
  perform pg_temp.ck('a stalled run is reported as started-but-never-accepted',
    v_reason like '%started on issue%' and v_reason like '%never accepted%' and v_reason like '%read where it stopped%');
end $$;

-- One active assignment per ticket.
do $$
declare t uuid;
begin
  insert into public.ai_developer_thread (id) values (gen_random_uuid()) returning id into t;
  insert into public.ai_developer_github_link (thread_id, seq, kind, status, issue_number, sent_at)
  values (t, 1, 'assess', 'sent', 9100, now() - interval '20 hours'),
         (t, 2, 'assess', 'sent', 9101, now() - interval '20 hours');
  perform pg_temp.ck('only the newest assignment for a ticket is ever recovered',
    (select count(*) = 1 from jsonb_array_elements(public.ai_dev_pickup_recovery_candidates(20)->'candidates') e
      where (e->>'issue_number')::int in (9100, 9101))
    and (select count(*) = 1 from jsonb_array_elements(public.ai_dev_pickup_recovery_candidates(20)->'candidates') e
      where (e->>'issue_number')::int = 9101));
end $$;

-- Guards: a pull request, or an already-moved status, stops recovery.
do $$
declare t uuid;
begin
  insert into public.ai_developer_thread (id) values (gen_random_uuid()) returning id into t;
  insert into public.ai_developer_github_link (thread_id, seq, kind, status, issue_number, pr_number, sent_at)
  values (t, 1, 'autonomous', 'sent', 9200, 77, now() - interval '20 hours');
  perform pg_temp.ck('an assignment with a pull request is never recovered',
    (select count(*) = 0 from jsonb_array_elements(public.ai_dev_pickup_recovery_candidates(20)->'candidates') e
      where (e->>'issue_number')::int = 9200));
end $$;
-- Even passed a stale candidate, the bookkeeping refuses a link that has since
-- gained a pull request - the sweep and the call are not atomic.
select pg_temp.ck('bookkeeping refuses a link that gained a pull request',
  (public.ai_dev_pickup_recovery_record(
     (select id from public.ai_developer_github_link where issue_number = 9200), 'retried')->>'reason')
   = 'the assignment is no longer waiting for pickup');
do $$
declare v_sqlstate text := '';
begin
  begin
    perform public.ai_dev_pickup_recovery_record(
      (select id from public.ai_developer_github_link where issue_number = 1277), 'whatever');
  exception when others then v_sqlstate := sqlstate;
  end;
  perform pg_temp.ck(format('an unknown outcome raises 22023 (got %s)', coalesce(nullif(v_sqlstate,''),'no error')),
                     v_sqlstate = '22023');
end $$;
select pg_temp.ck('and that refusal changed nothing',
  (select status = 'sent' and pickup_attempts = 0 from public.ai_developer_github_link where issue_number = 1277));

-- Neither function is reachable by a browser.
select pg_temp.ck('neither recovery function is callable by anon or authenticated',
  (select count(*) = 0 from pg_proc p join pg_namespace n on n.oid = p.pronamespace
    where n.nspname = 'public'
      and p.proname in ('ai_dev_pickup_recovery_candidates','ai_dev_pickup_recovery_record','ai_dev_gh_mark_run_started')
      and (has_function_privilege('anon', p.oid, 'execute')
        or has_function_privilege('authenticated', p.oid, 'execute'))));

rollback;
