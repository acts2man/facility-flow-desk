-- 20261207011500_overseer_task_delete_rule: the STAMP, proven the way the browser reaches it. Every INSERT here is a top-level statement
-- (not inside a proof function, which would add a call frame and fake the "function-issued" case). One transaction, always ROLLBACK.
-- Stamp rule under test: set ONLY by a direct insert from role 'authenticated' with a signed-in uid and assigned_by = that uid.
\set ON_ERROR_STOP on
\pset format unaligned
\pset tuples_only on
begin;
\o /dev/null

select id as ovs1 from proof.ids where label = 'ovs1' \gset
select id as ovs2 from proof.ids where label = 'ovs2' \gset
select id as nina from proof.ids where label = 'nina' \gset
select id as cg   from proof.ids where label = 'cg' \gset

create function proof.stamp(p_title text) returns text language sql stable as $$
  select coalesce((select created_by_user_id::text from public.task where title = p_title), 'NO-ROW') $$;
create function proof.cnt(p_title text) returns bigint language sql stable as $$ select count(*) from public.task where title = p_title $$;

-- stand-ins for the ways a system writes a task: an INVOKER function, a DEFINER function, a SQL function, a trigger, a DO block.
create function public.zz_ins_invoker(p_by uuid, p_title text) returns void language plpgsql as $f$
begin insert into public.task (title, due_date, assigned_by, assigned_to) values (p_title, current_date, p_by, p_by); end $f$;
create function public.zz_ins_definer(p_by uuid, p_title text) returns void language plpgsql security definer set search_path = public as $f$
begin insert into public.task (title, due_date, assigned_by, assigned_to) values (p_title, current_date, p_by, p_by); end $f$;
create function public.zz_ins_sql(p_by uuid, p_title text) returns void language sql as $f$
  insert into public.task (title, due_date, assigned_by, assigned_to) values (p_title, current_date, p_by, p_by) $f$;
create table public.zz_src (id int);
create function public.zz_src_trg() returns trigger language plpgsql as $f$
begin insert into public.task (title, due_date, assigned_by, assigned_to) values ('direct D8 trigger', current_date, auth.uid(), auth.uid()); return new; end $f$;
create trigger zz_src_ai after insert on public.zz_src for each row execute function public.zz_src_trg();
grant insert on public.zz_src to authenticated;
grant execute on function public.zz_ins_invoker(uuid, text), public.zz_ins_definer(uuid, text), public.zz_ins_sql(uuid, text) to authenticated;

-- ═══ D1..: a signed-in login's DIRECT insert (what the Tasks page does) ═══════════════════════════════════════════════════════
select set_config('request.jwt.claim.sub', :'ovs1', true);
set local role authenticated;
insert into public.task (title, due_date, assigned_by, assigned_to) values ('direct D1 self', current_date, :'ovs1', :'ovs1');
insert into public.task (title, due_date, assigned_by, assigned_to) values ('direct D1b other', current_date, :'ovs1', :'cg');
-- the client sends its own created_by_user_id (forging an executive): discarded
insert into public.task (title, due_date, assigned_by, assigned_to, created_by_user_id) values ('direct D2 forged stamp', current_date, :'ovs1', :'ovs1', :'nina');
insert into public.task (title, due_date, assigned_by, assigned_to, created_by_user_id) values ('direct D2b claims null', current_date, :'ovs1', :'ovs1', null);
-- assigned_by is somebody else (the insert policy does not forbid it): no stamp
insert into public.task (title, due_date, assigned_by, assigned_to) values ('direct D3 forged assigned_by', current_date, :'nina', :'ovs1');
-- assigned_by empty: no stamp
insert into public.task (title, due_date, assigned_by, assigned_to) values ('direct D4 no assigned_by', current_date, null, :'ovs1');
-- a direct insert that looks like a system task, as the browser really does for approval requests / timecard rejects
insert into public.task (title, due_date, assigned_by, assigned_to, task_type) values ('direct D9 approval_request', current_date, :'ovs1', :'ovs1', 'approval_request');
insert into public.task (title, due_date, assigned_by, assigned_to, source) values ('direct D9b unavailability', current_date, :'ovs1', :'ovs1', 'unavailability_decision');
-- end to end: create, then delete
insert into public.task (title, due_date, assigned_by, assigned_to) values ('direct E2E1 self', current_date, :'ovs1', :'ovs1');
insert into public.task (title, due_date, assigned_by, assigned_to) values ('direct E2E2 other', current_date, :'ovs1', :'cg');
insert into public.task (title, due_date, assigned_by, assigned_to) values ('direct E2E3 other touched', current_date, :'ovs1', :'cg');
-- through functions / triggers / DO, AS the same signed-in login
select public.zz_ins_invoker(:'ovs1', 'direct D5 invoker function');
select public.zz_ins_sql(:'ovs1', 'direct D5b sql function');
select public.zz_ins_definer(:'ovs1', 'direct D6 definer function');
insert into public.zz_src values (1);
do $$ begin insert into public.task (title, due_date, assigned_by, assigned_to) values ('direct D7 do block', current_date, auth.uid(), auth.uid()); end $$;
reset role;
select set_config('request.jwt.claim.sub', '', true);

-- no JWT at all (anon-style session on the authenticated role), and the service role / owner role (edge functions, cron, scripts)
select set_config('request.jwt.claim.sub', '', true);
set local role authenticated;
insert into public.task (title, due_date, assigned_by, assigned_to) values ('direct D10 no jwt', current_date, :'ovs1', :'ovs1');
reset role;
set local role service_role;
insert into public.task (title, due_date, assigned_by, assigned_to) values ('direct D11 service role', current_date, :'ovs1', :'ovs1');
reset role;
insert into public.task (title, due_date, assigned_by, assigned_to) values ('direct D12 owner role', current_date, :'ovs1', :'ovs1');
-- the service role / owner with a JWT sub still present in the session (an edge function forwarding a user token): still no stamp
select set_config('request.jwt.claim.sub', :'ovs1', true);
set local role service_role;
insert into public.task (title, due_date, assigned_by, assigned_to) values ('direct D13 service role with sub', current_date, :'ovs1', :'ovs1');
reset role;
select set_config('request.jwt.claim.sub', '', true);

select proof.rec('(D1) her direct insert (assigned_by = herself, to herself) is stamped with HER id', proof.stamp('direct D1 self') = :'ovs1');
select proof.rec('(D1b) ... and for someone else', proof.stamp('direct D1b other') = :'ovs1');
select proof.rec('(D2) a created_by_user_id sent by the client (naming an executive) is DISCARDED: stored value is hers, not the forged one', proof.stamp('direct D2 forged stamp') = :'ovs1');
select proof.rec('(D2b) a client sending NULL cannot opt out of the stamp either', proof.stamp('direct D2b claims null') = :'ovs1');
select proof.rec('(D3) assigned_by = somebody else (allowed by the unchanged insert policy): NO stamp', proof.stamp('direct D3 forged assigned_by') = 'NO-ROW' or proof.stamp('direct D3 forged assigned_by') is null);
select proof.rec('(D4) assigned_by empty: NO stamp', (select created_by_user_id is null from public.task where title = 'direct D4 no assigned_by'));
select proof.rec('(D5) an INVOKER function run by her that inserts a task with assigned_by = her (the shape of live confirm_possible_correction): NO stamp',
  (select created_by_user_id is null from public.task where title = 'direct D5 invoker function'));
select proof.rec('(D5b) the same through a SQL-language function: NO stamp', (select created_by_user_id is null from public.task where title = 'direct D5b sql function'));
select proof.rec('(D6) a SECURITY DEFINER function run by her (current_user = owner): NO stamp', (select created_by_user_id is null from public.task where title = 'direct D6 definer function'));
select proof.rec('(D7) a DO block: NO stamp', (select created_by_user_id is null from public.task where title = 'direct D7 do block'));
select proof.rec('(D8) a task inserted by an AFTER INSERT trigger on another table she wrote to: NO stamp', (select created_by_user_id is null from public.task where title = 'direct D8 trigger'));
select proof.rec('(D10) no signed-in uid (no JWT): NO stamp even though the insert policy let the row in', (select created_by_user_id is null from public.task where title = 'direct D10 no jwt'));
select proof.rec('(D11) the service role (edge functions): NO stamp', (select created_by_user_id is null from public.task where title = 'direct D11 service role'));
select proof.rec('(D12) the owner role (pg_cron, migrations, scripts): NO stamp', (select created_by_user_id is null from public.task where title = 'direct D12 owner role'));
select proof.rec('(D13) the service role even with a user sub in the session: NO stamp', (select created_by_user_id is null from public.task where title = 'direct D13 service role with sub'));
select proof.rec('(D9) a direct browser insert that LOOKS like a system task (approval_request / unavailability_decision) IS stamped (the stamp alone proves only who typed it) ...',
  proof.stamp('direct D9 approval_request') = :'ovs1' and proof.stamp('direct D9b unavailability') = :'ovs1');

-- end to end as the overseer, top-level DELETE statements
insert into public.task_comment (task_id, author_id, body) select id, :'cg', 'assignee reply' from public.task where title = 'direct E2E3 other touched';
select set_config('request.jwt.claim.sub', :'ovs1', true);
set local role authenticated;
delete from public.task where title = 'direct E2E1 self';
delete from public.task where title = 'direct E2E2 other';
delete from public.task where title = 'direct E2E3 other touched';
delete from public.task where title in ('direct D9 approval_request', 'direct D9b unavailability');
delete from public.task where title in ('direct D3 forged assigned_by', 'direct D4 no assigned_by', 'direct D5 invoker function', 'direct D6 definer function', 'direct D8 trigger', 'direct D12 owner role');
reset role;
select set_config('request.jwt.claim.sub', '', true);
select proof.rec('(E2E) she created a task for herself with a plain direct insert and then deleted it', proof.cnt('direct E2E1 self') = 0);
select proof.rec('(E2E) ... created one for the caregiver, untouched, and deleted it', proof.cnt('direct E2E2 other') = 0);
select proof.rec('(E2E) ... but once the caregiver replied she could not delete that one', proof.cnt('direct E2E3 other touched') = 1);
select proof.rec('(D9) ... and the allowlist still keeps those system-looking, stamped rows undeletable (two layers)', proof.cnt('direct D9 approval_request') = 1 and proof.cnt('direct D9b unavailability') = 1);
select proof.rec('(D3..D8) rows created by functions, triggers, someone else''s assigned_by or the owner role are not deletable by her even though they name her',
  proof.cnt('direct D3 forged assigned_by') = 1 and proof.cnt('direct D4 no assigned_by') = 1 and proof.cnt('direct D5 invoker function') = 1
  and proof.cnt('direct D6 definer function') = 1 and proof.cnt('direct D8 trigger') = 1 and proof.cnt('direct D12 owner role') = 1);

-- by direct API: editing the stamp is refused (top-level statements; the error is read back with psql's own variables)
\set ON_ERROR_STOP off
savepoint s1;
select set_config('request.jwt.claim.sub', :'ovs1', true);
set local role authenticated;
update public.task set created_by_user_id = null where title = 'direct D1 self';
\set e1 :ERROR
\set st1 :LAST_ERROR_SQLSTATE
rollback to savepoint s1;
savepoint s2;
select set_config('request.jwt.claim.sub', :'ovs1', true);
set local role authenticated;
update public.task set created_by_user_id = :'ovs1' where title = 'direct D5b sql function';
\set e2 :ERROR
\set st2 :LAST_ERROR_SQLSTATE
rollback to savepoint s2;
\set ON_ERROR_STOP on
reset role;
select proof.rec('(G, direct API) UPDATE of the stamp on her own stamped row is refused with 42501', :'e1' = 'true' and :'st1' = '42501');
select proof.rec('(G, direct API) UPDATE that tries to CLAIM an unstamped row she can see is refused with 42501, and the row is still unstamped',
  :'e2' = 'true' and :'st2' = '42501' and (select created_by_user_id is null from public.task where title = 'direct D5b sql function'));
select proof.rec('(G, direct API) after the refusals her stamped row is unchanged', proof.stamp('direct D1 self') = :'ovs1');

\o
select status || ': ' || name || coalesce(' [' || detail || ']', '') from proof.results order by seq;
select 'SUMMARY: ' || count(*) filter (where status = 'PASS') || ' pass, ' || count(*) filter (where status = 'FAIL') || ' fail' from proof.results;
rollback;
