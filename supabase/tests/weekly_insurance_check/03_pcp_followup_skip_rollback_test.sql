-- No PCP follow-up for Medicare - No PCP required / Bypass residents —
-- rollback proof for migration 20261028235638_pcp_followup_not_needed.sql.
-- Runs against LIVE inside a transaction that ends in ROLLBACK, so nothing
-- persists. Not part of the CI suite (real seats, real residents).
--
-- How to run (Supabase MCP execute_sql, or psql as postgres):
--   begin;
--   set local lock_timeout = '10s';
--   \i supabase/migrations/20261028235638_pcp_followup_not_needed.sql
--   \i supabase/tests/weekly_insurance_check/03_pcp_followup_skip_rollback_test.sql
--   rollback;
-- (With execute_sql, paste the migration text and this file between "begin;"
-- and "rollback;" in one call; the last SELECT is the result.) The migration
-- removes no function, so no RENAME substitution is needed; the temp tables
-- below go away with the rollback.
--
-- Run once on live 2026-10-28 17:04–17:07 PT (PR result in the PR description).
--
-- Seats (looked up 2026-10-28): Sophia Castro (active primary RSC: recorder and
-- task assignee), Troy (app_manager), the two compliance_manager logins (chase
-- recipients). Residents: in-scope residents with a home and no counting check
-- this week, in uuid order. Inside the transaction each is given the PCP
-- status its case needs:
--   M  medicare_no_pcp  + not_verified      → no task
--   O  override         + not_verified      → no task
--   MD medicare_no_pcp  + does_not_match    → pcp_crm_correction (kept, decision 1)
--   OD override         + does_not_match    → pcp_crm_correction
--   U  unknown          + not_verified      → pcp_followup (control)
--   X  existing + name  + does_not_match    → pcp_crm_correction (control)
--   S  unknown          + not_verified, then switched to medicare_no_pcp
--   SB unknown          + not_verified, then switched to override
--   K  unknown          + not_verified, stays unknown (control for closing rules)

create temp table zz_r(seq serial, test text, expected text, actual text);
create temp table zz_f(k text primary key, v text);
grant all on zz_r, zz_f to authenticated, anon;
grant usage on sequence zz_r_seq_seq to authenticated, anon;
create function pg_temp.t(p_test text, p_expect text, p_sql text) returns void language plpgsql as $f$
declare v text;
begin
  begin
    execute p_sql into v;
    insert into zz_r(test, expected, actual) values (p_test, p_expect, 'OK ' || coalesce(v, ''));
  exception when others then
    insert into zz_r(test, expected, actual) values (p_test, p_expect, sqlstate || ' ' || sqlerrm);
  end;
end $f$;
create function pg_temp.f(p_k text) returns text language sql as $f$ select v from zz_f where k = p_k $f$;
create function pg_temp.as_user(p_uid text) returns void language sql as $f$ select set_config('request.jwt.claims', json_build_object('sub', p_uid, 'role', 'authenticated')::text, true) $f$;
create function pg_temp.boxes() returns text language sql as $f$ select 'p_box_active_coverage => true, p_box_payer_anthem => true, p_box_name_dob_match => true, p_box_transaction_line => true, p_box_coverage_dates_match => true' $f$;
-- Counts of PCP rows for one resident, as one line.
create function pg_temp.pcp_rows(p_res text) returns text language sql as $f$
  select format('followup=%s correction=%s chase=%s gap=%s task_alerts=%s',
    (select count(*) from public.task where resident_id = p_res::uuid and task_type = 'pcp_followup'),
    (select count(*) from public.task where resident_id = p_res::uuid and task_type = 'pcp_crm_correction'),
    (select count(*) from public.task where resident_id = p_res::uuid and task_type = 'pcp_chase_home'),
    (select count(*) from public.pcp_home_gap where resident_id = p_res::uuid),
    (select count(*) from public.system_alert a join public.task t on t.id = a.task_id
      where t.resident_id = p_res::uuid and t.task_type like 'pcp_%' and a.alert_type = 'task_assigned'))
$f$;

insert into zz_f values
 ('today', ((now() at time zone 'America/Los_Angeles')::date)::text),
 ('week', public.weekly_insurance_week_start((now() at time zone 'America/Los_Angeles')::date)::text),
 ('sophia', '2d118e7e-a3c5-43d1-930e-699a13c570e0'),
 ('troy', '41e48971-5109-4b7f-b81c-02177f6cf06a');

-- Totals before anything in this file writes (inside the transaction).
insert into zz_f select 'pre_' || x.tt, (select count(*) from public.task t where t.task_type = x.tt)::text
  from (values ('pcp_followup'), ('pcp_crm_correction'), ('pcp_chase_home')) x(tt);
insert into zz_f select 'pre_gaps', count(*)::text from public.pcp_home_gap;

with s as (
  select sc.resident_id
  from public.weekly_insurance_check_scope() sc
  where public.weekly_insurance_resident_home(sc.resident_id) is not null
    and not exists (
      select 1 from public.weekly_insurance_check c
      where c.resident_id = sc.resident_id and c.week_start = pg_temp.f('week')::date
        and c.review_status <> 'wrong' and c.outcome <> 'unable_to_verify')
    and not exists (
      select 1 from public.task t where t.resident_id = sc.resident_id
        and t.task_type in ('pcp_followup', 'pcp_crm_correction', 'pcp_chase_home'))
), o as (select resident_id, row_number() over (order by resident_id) n from s)
insert into zz_f select (array['M','O','MD','OD','U','X','S','SB','K'])[n], resident_id::text from o where n <= 9;

insert into zz_f select 'p' || k, pg_temp.f('week') || '/' || v || '/' || gen_random_uuid() || '.png'
  from zz_f where k in ('M','O','MD','OD','U','X','S','SB','K');
insert into storage.objects (bucket_id, name, owner, owner_id)
select 'insurance-check-proofs', v, pg_temp.f('sophia')::uuid, pg_temp.f('sophia') from zz_f where k ~ '^p[A-Z]+$';

update public.resident set pcp_status = 'medicare_no_pcp', current_pcp_name = 'Dr Chosen' where id::text in (pg_temp.f('M'), pg_temp.f('MD'));
update public.resident set pcp_status = 'override', current_pcp_name = null where id::text in (pg_temp.f('O'), pg_temp.f('OD'));
update public.resident set pcp_status = 'unknown', current_pcp_name = null where id::text in (pg_temp.f('U'), pg_temp.f('S'), pg_temp.f('SB'), pg_temp.f('K'));
update public.resident set pcp_status = 'existing', current_pcp_name = 'Dr Test' where id::text = pg_temp.f('X');

-- ═══ The helper ═══
select pg_temp.t('T01 pcp_followup_not_needed by status', 'OK M=t O=t U=f X=f nobody=f',
  format('select format(''M=%%s O=%%s U=%%s X=%%s nobody=%%s'', public.pcp_followup_not_needed(%L), public.pcp_followup_not_needed(%L), public.pcp_followup_not_needed(%L), public.pcp_followup_not_needed(%L), public.pcp_followup_not_needed(gen_random_uuid()))',
    pg_temp.f('M'), pg_temp.f('O'), pg_temp.f('U'), pg_temp.f('X')));
select pg_temp.t('T02 resident_has_crm_pcp unchanged for Medicare / Bypass', 'OK M=f O=f X=t',
  format('select format(''M=%%s O=%%s X=%%s'', public.resident_has_crm_pcp(%L), public.resident_has_crm_pcp(%L), public.resident_has_crm_pcp(%L))', pg_temp.f('M'), pg_temp.f('O'), pg_temp.f('X')));

-- ═══ Checklist refusals still hold (Sophia) ═══
select pg_temp.as_user(pg_temp.f('sophia'));
set local role authenticated;
select pg_temp.t('T03 refusal: active with no boxes', '22023 Missing',
  format('select public.record_weekly_insurance_check(%L, ''active'', %L)::text', pg_temp.f('M'), pg_temp.f('pM')));
select pg_temp.t('T04 refusal: all boxes, no PCP answer (Medicare resident)', '22023 needs one PCP answer',
  format('select public.record_weekly_insurance_check(%L, ''active'', %L, %s)::text', pg_temp.f('M'), pg_temp.f('pM'), pg_temp.boxes()));
select pg_temp.t('T05 refusal: not_verified with no note (Medicare resident)', '22023 needs a short note',
  format('select public.record_weekly_insurance_check(%L, ''active'', %L, %s, p_pcp_answer => ''not_verified'')::text', pg_temp.f('M'), pg_temp.f('pM'), pg_temp.boxes()));

-- ═══ Saves ═══
select pg_temp.t('T06 M (Medicare) not_verified saves', 'OK <id>',
  format('select public.record_weekly_insurance_check(%L, ''active'', %L, %s, p_pcp_answer => ''not_verified'', p_pcp_note => ''No PCP on Availity'')::text', pg_temp.f('M'), pg_temp.f('pM'), pg_temp.boxes()));
select pg_temp.t('T07 O (Bypass) not_verified saves', 'OK <id>',
  format('select public.record_weekly_insurance_check(%L, ''active'', %L, %s, p_pcp_answer => ''not_verified'', p_pcp_note => ''No PCP on Availity'')::text', pg_temp.f('O'), pg_temp.f('pO'), pg_temp.boxes()));
select pg_temp.t('T08 MD (Medicare) does_not_match saves', 'OK <id>',
  format('select public.record_weekly_insurance_check(%L, ''active'', %L, %s, p_pcp_answer => ''does_not_match'', p_pcp_note => ''Availity shows Dr Lee'')::text', pg_temp.f('MD'), pg_temp.f('pMD'), pg_temp.boxes()));
select pg_temp.t('T09 OD (Bypass) does_not_match saves', 'OK <id>',
  format('select public.record_weekly_insurance_check(%L, ''active'', %L, %s, p_pcp_answer => ''does_not_match'', p_pcp_note => ''Availity shows Dr Lee'')::text', pg_temp.f('OD'), pg_temp.f('pOD'), pg_temp.boxes()));
select pg_temp.t('T10 U (unknown) not_verified saves', 'OK <id>',
  format('select public.record_weekly_insurance_check(%L, ''active'', %L, %s, p_pcp_answer => ''not_verified'', p_pcp_note => ''No PCP on Availity'')::text', pg_temp.f('U'), pg_temp.f('pU'), pg_temp.boxes()));
select pg_temp.t('T11 X (existing + name) does_not_match saves', 'OK <id>',
  format('select public.record_weekly_insurance_check(%L, ''active'', %L, %s, p_pcp_answer => ''does_not_match'', p_pcp_note => ''Availity shows Dr Lee'')::text', pg_temp.f('X'), pg_temp.f('pX'), pg_temp.boxes()));
select pg_temp.t('T12 S, SB, K (unknown) not_verified save', 'OK 3 ids',
  format('select (case when public.record_weekly_insurance_check(%L, ''active'', %L, %s, p_pcp_answer => ''not_verified'', p_pcp_note => ''n'') is not null then 1 else 0 end
              + case when public.record_weekly_insurance_check(%L, ''active'', %L, %s, p_pcp_answer => ''not_verified'', p_pcp_note => ''n'') is not null then 1 else 0 end
              + case when public.record_weekly_insurance_check(%L, ''active'', %L, %s, p_pcp_answer => ''not_verified'', p_pcp_note => ''n'') is not null then 1 else 0 end) || '' ids''',
    pg_temp.f('S'), pg_temp.f('pS'), pg_temp.boxes(), pg_temp.f('SB'), pg_temp.f('pSB'), pg_temp.boxes(), pg_temp.f('K'), pg_temp.f('pK'), pg_temp.boxes()));
reset role;

-- ═══ What each save raised (read as postgres) ═══
select pg_temp.t('T13 M check row stored with its answer and note', 'OK active not_verified No PCP on Availity',
  format('select outcome || '' '' || pcp_answer || '' '' || pcp_note from public.weekly_insurance_check where resident_id = %L and week_start = %L', pg_temp.f('M'), pg_temp.f('week')));
select pg_temp.t('T14 M (Medicare, not_verified): nothing raised', 'OK followup=0 correction=0 chase=0 gap=0 task_alerts=0', format('select pg_temp.pcp_rows(%L)', pg_temp.f('M')));
select pg_temp.t('T15 O (Bypass, not_verified): nothing raised', 'OK followup=0 correction=0 chase=0 gap=0 task_alerts=0', format('select pg_temp.pcp_rows(%L)', pg_temp.f('O')));
select pg_temp.t('T16 MD (Medicare, does_not_match): correction only', 'OK followup=0 correction=1 chase=0 gap=0 task_alerts=1', format('select pg_temp.pcp_rows(%L)', pg_temp.f('MD')));
select pg_temp.t('T17 OD (Bypass, does_not_match): correction only', 'OK followup=0 correction=1 chase=0 gap=0 task_alerts=1', format('select pg_temp.pcp_rows(%L)', pg_temp.f('OD')));
select pg_temp.t('T18 U (unknown, not_verified): follow-up, as before', 'OK followup=1 correction=0 chase=0 gap=0 task_alerts=1', format('select pg_temp.pcp_rows(%L)', pg_temp.f('U')));
select pg_temp.t('T19 X (existing, does_not_match): correction, as before', 'OK followup=0 correction=1 chase=0 gap=0 task_alerts=1', format('select pg_temp.pcp_rows(%L)', pg_temp.f('X')));
select pg_temp.t('T20 S, SB, K: one follow-up each', 'OK 3',
  format('select count(*)::text from public.task where task_type = ''pcp_followup'' and resident_id in (%L, %L, %L)', pg_temp.f('S'), pg_temp.f('SB'), pg_temp.f('K')));

insert into zz_f select 'fuS', id::text from public.task where resident_id = pg_temp.f('S')::uuid and task_type = 'pcp_followup';
insert into zz_f select 'fuSB', id::text from public.task where resident_id = pg_temp.f('SB')::uuid and task_type = 'pcp_followup';
insert into zz_f select 'fuK', id::text from public.task where resident_id = pg_temp.f('K')::uuid and task_type = 'pcp_followup';

-- S becomes Medicare and SB becomes Bypass after their follow-ups exist; all three are made due today.
update public.resident set pcp_status = 'medicare_no_pcp' where id = pg_temp.f('S')::uuid;
update public.resident set pcp_status = 'override' where id = pg_temp.f('SB')::uuid;
update public.task set due_date = pg_temp.f('today')::date where id::text in (pg_temp.f('fuS'), pg_temp.f('fuSB'), pg_temp.f('fuK'));

-- ═══ Chase: never for S / SB, still for K ═══
select set_config('request.jwt.claims', '', true);
select pg_temp.t('T21 sweep dry run at today + 14: S and SB skipped, K would be chased', 'OK K:would create (one row per recipient) · S:skipped: no PCP follow-up needed · SB:skipped: no PCP follow-up needed',
  format('select string_agg(who || '':'' || action, '' · '' order by who, action) from (select case s.followup_task_id::text when %L then ''S'' when %L then ''SB'' when %L then ''K'' end who, s.action from public.pcp_followup_chase_sweep(true, %L::date + 14) s where s.followup_task_id::text in (%L, %L, %L)) x',
    pg_temp.f('fuS'), pg_temp.f('fuSB'), pg_temp.f('fuK'), pg_temp.f('today'), pg_temp.f('fuS'), pg_temp.f('fuSB'), pg_temp.f('fuK')));
select pg_temp.t('T22 pcp_raise_chase called directly for S (not a dry run)', 'OK skipped: no PCP follow-up needed',
  format('select string_agg(action, '','') from public.pcp_raise_chase(%L, %L::date, false, ''direct test'')', pg_temp.f('fuS'), pg_temp.f('today')));
select pg_temp.t('T23 pcp_raise_chase called directly for SB (not a dry run)', 'OK skipped: no PCP follow-up needed',
  format('select string_agg(action, '','') from public.pcp_raise_chase(%L, %L::date, false, ''direct test'')', pg_temp.f('fuSB'), pg_temp.f('today')));

-- ═══ Closing: S / SB by Mark done, never as a home gap; K unchanged ═══
select pg_temp.as_user(pg_temp.f('sophia'));
set local role authenticated;
select pg_temp.t('T24 home-gap close refused for S (Medicare)', '22023 No PCP follow-up is needed',
  format('select public.close_pcp_followup_home_gap(%L, ''Home never sent it'')::text', pg_temp.f('fuS')));
select pg_temp.t('T25 home-gap close refused for SB (Bypass)', '22023 No PCP follow-up is needed',
  format('select public.close_pcp_followup_home_gap(%L, ''Home never sent it'')::text', pg_temp.f('fuSB')));
select pg_temp.t('T26 Mark done on S follow-up (reviewer = assignee, so it closes straight to approved)', 'OK approved',
  format('update public.task set status = ''submitted'' where id = %L returning status', pg_temp.f('fuS')));
select pg_temp.t('T27 Mark done on SB follow-up (reviewer = assignee, so it closes straight to approved)', 'OK approved',
  format('update public.task set status = ''submitted'' where id = %L returning status', pg_temp.f('fuSB')));
select pg_temp.t('T28 Mark done on K follow-up (no PCP, not skipped) still refused', '23514 closes when a PCP is entered',
  format('update public.task set status = ''submitted'' where id = %L returning status', pg_temp.f('fuK')));
select pg_temp.t('T29 home-gap close for K still works', 'OK',
  format('select public.close_pcp_followup_home_gap(%L, ''Home never sent it'')::text', pg_temp.f('fuK')));
reset role;

select pg_temp.t('T30 S after: no chase, no gap', 'OK followup=1 correction=0 chase=0 gap=0', format('select split_part(pg_temp.pcp_rows(%L), '' task_alerts'', 1)', pg_temp.f('S')));
select pg_temp.t('T31 SB after: no chase, no gap', 'OK followup=1 correction=0 chase=0 gap=0', format('select split_part(pg_temp.pcp_rows(%L), '' task_alerts'', 1)', pg_temp.f('SB')));
select pg_temp.t('T32 K after: chase raised (one per recipient), one gap', 'OK followup=1 correction=0 chase=<recipients> gap=1', format('select split_part(pg_temp.pcp_rows(%L), '' task_alerts'', 1)', pg_temp.f('K')));
select pg_temp.t('T33 S / SB follow-up status now', 'OK S=approved SB=approved K=approved',
  format('select format(''S=%%s SB=%%s K=%%s'', (select status from public.task where id = %L), (select status from public.task where id = %L), (select status from public.task where id = %L))', pg_temp.f('fuS'), pg_temp.f('fuSB'), pg_temp.f('fuK')));

-- ═══ Grants as live, the new function closed to clients ═══
select pg_temp.t('T34 grants after the migration', 'OK see expected list',
  $q$select string_agg(p.proname || '=' || coalesce((select string_agg(rp.grantee, '+' order by rp.grantee) from information_schema.routine_privileges rp where rp.specific_name = p.proname || '_' || p.oid and rp.privilege_type = 'EXECUTE'), '-'), ' ' order by p.proname)
     from pg_proc p join pg_namespace s on s.oid = p.pronamespace
    where s.nspname = 'public' and p.proname in ('pcp_followup_not_needed','record_weekly_insurance_check','pcp_raise_chase','task_pcp_followup_guard','close_pcp_followup_home_gap','pcp_followup_chase_sweep')$q$);
set local role authenticated;
select pg_temp.t('T35 authenticated cannot call pcp_followup_not_needed', '42501',
  format('select public.pcp_followup_not_needed(%L)::text', pg_temp.f('M')));
reset role;

-- ═══ Totals inside the transaction ═══
select pg_temp.t('T36 PCP tasks created in this run, by type', 'OK followup=4 correction=3 chase=<recipients of K''s home>',
  format('select format(''followup=%%s correction=%%s chase=%%s'', (select count(*) from public.task where task_type = ''pcp_followup'') - %s, (select count(*) from public.task where task_type = ''pcp_crm_correction'') - %s, (select count(*) from public.task where task_type = ''pcp_chase_home'') - %s)',
    pg_temp.f('pre_pcp_followup'), pg_temp.f('pre_pcp_crm_correction'), pg_temp.f('pre_pcp_chase_home')));
select pg_temp.t('T37 new pcp_home_gap rows in this run', 'OK 1',
  format('select (count(*) - %s)::text from public.pcp_home_gap', pg_temp.f('pre_gaps')));

-- The function bodies now in place equal the committed migration (first 8 hex of md5(prosrc)).
select pg_temp.t('T38 bodies applied = committed migration', 'OK close_pcp_followup_home_gap=6c3e5917 pcp_followup_chase_sweep=c8194843 pcp_followup_not_needed=4addb5bd pcp_raise_chase=d2672d87 record_weekly_insurance_check=d1c8e899 task_pcp_followup_guard=b9d7d831',
  $q$select string_agg(p.proname || '=' || left(md5(p.prosrc), 8), ' ' order by p.proname)
     from pg_proc p join pg_namespace s on s.oid = p.pronamespace
    where s.nspname = 'public' and p.proname in ('pcp_followup_not_needed','record_weekly_insurance_check','pcp_raise_chase','task_pcp_followup_guard','close_pcp_followup_home_gap','pcp_followup_chase_sweep')$q$);

select seq, test, expected, actual from zz_r order by seq;
