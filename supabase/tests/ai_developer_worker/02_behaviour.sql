-- Behaviour of the worker integration. Every check prints PASS or raises (ON_ERROR_STOP makes the script fail).
\set ON_ERROR_STOP 1
create or replace function pg_temp.expect_error(p_sql text, p_like text, p_label text) returns void language plpgsql as $$
begin
  begin execute p_sql; exception when others then
    if sqlerrm ilike p_like or sqlstate ilike p_like then raise notice 'PASS %', p_label; return; end if;
    raise exception 'FAIL %: wrong error % / %', p_label, sqlstate, sqlerrm;
  end;
  raise exception 'FAIL %: statement was allowed', p_label;
end $$;
grant execute on function pg_temp.expect_error(text, text, text) to anon, authenticated;
-- 64 hex chars, the hash of the worker token below
\set tok '''ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopq0123456789_-'''
\set badtok '''ZZZZEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopq0123456789_-'''

-- owner creates a job; a direct status write is refused
set role authenticated; set request.jwt.claim.sub = '00000000-0000-0000-0000-00000000000a';
insert into public.ai_developer_job (kind, area, title, description, acceptance)
  values ('feature', 'task_ui', 'Show due badge', 'Show a due-soon badge on task cards in the list.', '');
select pg_temp.expect_error($$update public.ai_developer_job set status = 'approved'$$, '%permission denied%', 'browser cannot write status directly');
select pg_temp.expect_error($$update public.ai_developer_job set cost_usd = 0$$, '%permission denied%', 'browser cannot write cost');
-- worker not connected yet
reset role; set role anon;
select pg_temp.expect_error(format('select public.ai_dev_worker_claim(%s, null)', :'tok'), '42501', 'unregistered token refused');
-- only an active admin can register a worker
reset role; set role authenticated; set request.jwt.claim.sub = '00000000-0000-0000-0000-00000000000c';
select pg_temp.expect_error($$select public.ai_developer_register_worker(repeat('a', 64))$$, '42501', 'staff cannot register a worker');
set request.jwt.claim.sub = '00000000-0000-0000-0000-00000000000d';
select pg_temp.expect_error($$select public.ai_developer_register_worker(repeat('a', 64))$$, '42501', 'inactive admin cannot register a worker');
set request.jwt.claim.sub = '00000000-0000-0000-0000-00000000000a';
select pg_temp.expect_error($$select public.ai_developer_register_worker('nothex')$$, '22023', 'bad hash refused');
select public.ai_developer_register_worker(encode(sha256(convert_to(:tok, 'UTF8')), 'hex'), 'test');
do $$ begin if not (select connected from public.ai_developer_worker_connection()) then raise exception 'FAIL connection'; end if; raise notice 'PASS worker connection reported'; end $$;
-- browsers cannot read the credential table
select pg_temp.expect_error('select * from public.ai_developer_worker_credential', '%permission denied%', 'credential table unreadable by browsers');

-- worker: claim -> investigating
reset role; set role anon;
select pg_temp.expect_error(format('select public.ai_dev_worker_claim(%s, null)', :'badtok'), '42501', 'wrong token refused');
select pg_temp.expect_error('select * from public.ai_developer_job', '%permission denied%', 'anon cannot read jobs');
reset role; create temp table claimed (j jsonb); grant all on claimed to anon, authenticated; set role anon;
insert into claimed select public.ai_dev_worker_claim(:tok, repeat('1', 40));
do $$ begin if (select j->>'status' from claimed) <> 'investigating' then raise exception 'FAIL claim status'; end if; raise notice 'PASS claim moves queued -> investigating'; end $$;
select pg_temp.expect_error(format($f$select public.ai_dev_worker_transition(%s, (select (j->>'id')::uuid from claimed), 'investigating', 'approved', '{}')$f$, :'tok'), '22023', 'worker cannot approve');
select pg_temp.expect_error(format($f$select public.ai_dev_worker_transition(%s, (select (j->>'id')::uuid from claimed), 'investigating', 'plan_ready', '{}')$f$, :'tok'), '22023', 'plan_ready needs its fields');
select public.ai_dev_worker_transition(:tok, (select (j->>'id')::uuid from claimed), 'investigating', 'plan_ready',
  jsonb_build_object('scoped_task', '{"id":"crm-x"}'::jsonb, 'scoped_task_sha256', repeat('b', 64), 'investigation', '{"status":"ready"}'::jsonb,
                     'investigation_source_sha', repeat('1', 40), 'plan_summary', 'Add a badge.'));
select public.ai_dev_worker_add_cost(:tok, (select (j->>'id')::uuid from claimed), 0.4321, 'investigate', '');
select pg_temp.expect_error(format($f$select public.ai_dev_worker_add_cost(%s, (select (j->>'id')::uuid from claimed), 26, 'x', '')$f$, :'tok'), '22023', 'cost cap per stage');
select pg_temp.expect_error(format($f$select public.ai_dev_worker_add_cost(%s, (select (j->>'id')::uuid from claimed), -1, 'x', '')$f$, :'tok'), '22023', 'negative cost refused');

-- owner approves the plan: only with the exact hash, only the requester, only an active admin
reset role; set role authenticated; set request.jwt.claim.sub = '00000000-0000-0000-0000-00000000000b';
select pg_temp.expect_error(format($f$select public.ai_developer_approve_plan('%s', repeat('b', 64))$f$, (select j->>'id' from claimed)), 'P0001', 'another admin cannot approve someone else''s plan');
set request.jwt.claim.sub = '00000000-0000-0000-0000-00000000000c';
select pg_temp.expect_error(format($f$select public.ai_developer_approve_plan('%s', repeat('b', 64))$f$, (select j->>'id' from claimed)), '42501', 'staff cannot approve');
set request.jwt.claim.sub = '00000000-0000-0000-0000-00000000000a';
select pg_temp.expect_error(format($f$select public.ai_developer_approve_plan('%s', repeat('c', 64))$f$, (select j->>'id' from claimed)), 'P0001', 'approval bound to the task hash');
select public.ai_developer_approve_plan((select (j->>'id')::uuid from claimed), repeat('b', 64));
do $$ begin if (select status from public.ai_developer_job) <> 'approved' then raise exception 'FAIL approve'; end if;
  if (select cost_usd from public.ai_developer_job) <> 0.4321 then raise exception 'FAIL cost'; end if;
  raise notice 'PASS plan approved; cost recorded'; end $$;

-- worker: implementing -> verifying -> review_ready
reset role; set role anon;
truncate claimed; insert into claimed select public.ai_dev_worker_claim(:tok, repeat('1', 40));
do $$ begin if (select j->>'status' from claimed) <> 'implementing' or (select j->>'approved_task_sha256' from claimed) <> repeat('b', 64) then raise exception 'FAIL claim implementing'; end if; raise notice 'PASS claim moves approved -> implementing with the approved hash'; end $$;
select pg_temp.expect_error(format($f$select public.ai_dev_worker_transition(%s, (select (j->>'id')::uuid from claimed), 'implementing', 'review_ready', '{}')$f$, :'tok'), '22023', 'cannot skip verification');
select public.ai_dev_worker_transition(:tok, (select (j->>'id')::uuid from claimed), 'implementing', 'verifying', '{}');
select public.ai_dev_worker_transition(:tok, (select (j->>'id')::uuid from claimed), 'verifying', 'review_ready',
  jsonb_build_object('verified_tree_sha', repeat('d', 40), 'verification', '{"totals":{"files":2}}'::jsonb));
select pg_temp.expect_error(format($f$select public.ai_dev_worker_transition(%s, (select (j->>'id')::uuid from claimed), 'publishing', 'pr_open', '{"draft_pr_url":"https://github.com/acts2man/facility-flow-desk/pull/1","pr_branch":"agent/crm-x"}')$f$, :'tok'), 'P0001', 'cannot open a PR before publish approval');

-- owner approves publishing: bound to the verified tree
reset role; set role authenticated; set request.jwt.claim.sub = '00000000-0000-0000-0000-00000000000a';
select pg_temp.expect_error(format($f$select public.ai_developer_approve_publish('%s', repeat('e', 40))$f$, (select j->>'id' from claimed)), 'P0001', 'publish approval bound to the verified tree');
select public.ai_developer_approve_publish((select (j->>'id')::uuid from claimed), repeat('d', 40));

-- worker: publishing -> pr_open (only a PR URL in this repository)
reset role; set role anon;
truncate claimed; insert into claimed select public.ai_dev_worker_claim(:tok, repeat('1', 40));
do $$ begin if (select j->>'status' from claimed) <> 'publishing' or (select j->>'publish_approved_tree_sha' from claimed) <> repeat('d', 40) then raise exception 'FAIL claim publishing'; end if; raise notice 'PASS claim moves publish_approved -> publishing with the approved tree'; end $$;
select pg_temp.expect_error(format($f$select public.ai_dev_worker_transition(%s, (select (j->>'id')::uuid from claimed), 'publishing', 'pr_open', '{"draft_pr_url":"https://evil.example/pull/1","pr_branch":"agent/crm-x"}')$f$, :'tok'), '22023', 'only PR links in this repository');
select public.ai_dev_worker_transition(:tok, (select (j->>'id')::uuid from claimed), 'publishing', 'pr_open',
  '{"draft_pr_url":"https://github.com/acts2man/facility-flow-desk/pull/1234","pr_branch":"agent/crm-abc"}');
select pg_temp.expect_error(format($f$select public.ai_dev_worker_transition(%s, (select (j->>'id')::uuid from claimed), 'publishing', 'failed', '{}')$f$, :'tok'), 'P0001', 'finished job cannot be changed');
reset role; set role authenticated; set request.jwt.claim.sub = '00000000-0000-0000-0000-00000000000a';
select pg_temp.expect_error(format($f$select public.ai_developer_retry('%s')$f$, (select j->>'id' from claimed)), 'P0001', 'a published job is never retried');
select pg_temp.expect_error(format($f$select public.ai_developer_cancel('%s')$f$, (select j->>'id' from claimed)), 'P0001', 'a published job cannot be cancelled');
do $$ declare n int; begin select count(*) into n from public.ai_developer_event; if n < 6 then raise exception 'FAIL events %', n; end if; raise notice 'PASS activity log written (% events) and readable by the owner', n; end $$;

-- cancel during a stage: the worker sees it, cannot complete the stage, but can still record spend; retry re-queues
insert into public.ai_developer_job (kind, area, title, description) values ('bugfix', 'dashboard_ui', 'Fix tile count', 'The open tasks tile counts closed tasks too.');
reset role; set role anon;
truncate claimed; insert into claimed select public.ai_dev_worker_claim(:tok, repeat('1', 40));
reset role; set role authenticated; set request.jwt.claim.sub = '00000000-0000-0000-0000-00000000000a';
select public.ai_developer_cancel((select (j->>'id')::uuid from claimed));
reset role; set role anon;
do $$ begin if public.ai_dev_worker_poll('ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopq0123456789_-', (select (j->>'id')::uuid from claimed), 'investigating') <> 'cancelled' then raise exception 'FAIL poll'; end if; raise notice 'PASS poll reports the cancel'; end $$;
select pg_temp.expect_error(format($f$select public.ai_dev_worker_transition(%s, (select (j->>'id')::uuid from claimed), 'investigating', 'failed', '{}')$f$, :'tok'), 'P0001', 'cancelled job cannot be moved by the worker');
select public.ai_dev_worker_add_cost(:tok, (select (j->>'id')::uuid from claimed), 0.1, 'investigate', 'after cancel');
reset role; set role authenticated; set request.jwt.claim.sub = '00000000-0000-0000-0000-00000000000a';
select public.ai_developer_retry((select (j->>'id')::uuid from claimed));
do $$ begin if (select status from public.ai_developer_job where kind = 'bugfix') <> 'queued' or (select cost_usd from public.ai_developer_job where kind = 'bugfix') <> 0.1 then raise exception 'FAIL retry'; end if; raise notice 'PASS retry re-queues and keeps spend'; end $$;

-- a stage whose lease expired is failed on the next claim
reset role; set role anon;
truncate claimed; insert into claimed select public.ai_dev_worker_claim(:tok, repeat('1', 40));
reset role; update public.ai_developer_job set lease_until = now() - interval '1 minute' where kind = 'bugfix';
set role anon;
select public.ai_dev_worker_claim(:tok, repeat('1', 40));
reset role;
do $$ begin if (select status from public.ai_developer_job where kind = 'bugfix') <> 'failed' then raise exception 'FAIL stale lease'; end if; raise notice 'PASS expired lease fails the job'; end $$;

-- jobs of a requester who is no longer an active admin are not handed out
update public.ai_developer_job set status = 'queued', lease_until = null where kind = 'bugfix';
update public.user_profile set is_active = false where id = '00000000-0000-0000-0000-00000000000a';
set role anon;
do $$ begin if public.ai_dev_worker_claim('ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopq0123456789_-', null) is not null then raise exception 'FAIL inactive requester'; end if; raise notice 'PASS inactive requester''s jobs are not run'; end $$;
reset role; update public.user_profile set is_active = true where id = '00000000-0000-0000-0000-00000000000a';

-- heartbeat; staff cannot see worker state; revoking the worker stops the token
set role anon;
select public.ai_dev_worker_heartbeat(:tok, 'idle', repeat('1', 40), 'Waiting', null);
reset role; set role authenticated; set request.jwt.claim.sub = '00000000-0000-0000-0000-00000000000c';
do $$ begin if exists (select 1 from public.ai_developer_worker_state) then raise exception 'FAIL staff sees state'; end if; raise notice 'PASS staff cannot see worker state'; end $$;
do $$ begin if exists (select 1 from public.ai_developer_job) then raise exception 'FAIL staff sees jobs'; end if; raise notice 'PASS staff cannot see jobs'; end $$;
set request.jwt.claim.sub = '00000000-0000-0000-0000-00000000000a';
do $$ begin if (select state from public.ai_developer_worker_state) <> 'idle' then raise exception 'FAIL state'; end if; raise notice 'PASS owner sees worker heartbeat'; end $$;
select public.ai_developer_revoke_worker();
reset role; set role anon;
select pg_temp.expect_error(format('select public.ai_dev_worker_claim(%s, null)', :'tok'), '42501', 'revoked token refused');
select pg_temp.expect_error($$select public.ai_developer_is_admin()$$, '%permission denied%', 'internal helper not callable');
select pg_temp.expect_error($$select public.ai_developer_worker_check('x')$$, '%permission denied%', 'credential check not callable');
reset role;
