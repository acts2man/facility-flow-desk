-- Weekly Insurance Check — PR 3b rollback proof (checklist, PCP answer, PCP
-- correction / follow-up / chase tasks, routing by role with and without a home
-- assignment, no duplicates, the pre-PR row still valid, cron inactive). Runs against LIVE inside a transaction that ends in
-- ROLLBACK, so nothing persists. Not part of the CI suite (real seats, real
-- residents).
--
-- How to run (Supabase MCP execute_sql, or psql as postgres):
--   begin;
--   set local lock_timeout = '10s';   -- fail fast instead of waiting on a busy table
--   \i supabase/migrations/20261023160843_weekly_insurance_check_checklist_pcp.sql
--   \i supabase/tests/weekly_insurance_check/02_pr3b_checklist_pcp_rollback_test.sql
--   rollback;
-- (With execute_sql, paste the migration text and this file between "begin;"
-- and "rollback;" in one call; the last SELECT is the result.)
--
-- NOTE for execute_sql: the Supabase MCP holds any statement containing DROP
-- for a confirmation prompt and times out after 60 s when nobody answers. The
-- migration has exactly two: DROP FUNCTION record_weekly_insurance_check(5
-- args) and DROP FUNCTION get_weekly_insurance_worklist(date) (signature /
-- return type change). For an unattended run, replace those two lines with
--   alter function public.record_weekly_insurance_check(uuid, text, text, text, uuid) rename to zz_pre_pr3b_record;
--   alter function public.get_weekly_insurance_worklist(date) rename to zz_pre_pr3b_worklist;
-- which, inside this rolled-back transaction, has the same effect (the old
-- versions stop answering to their names). psql runs the file unchanged.
--
-- Seats (looked up 2026-10-23): Sophia Castro (only active primary RSC —
-- recorder and expected task assignee), Nina Johnson (executive_director, spot
-- checker), the two compliance_manager logins (CM1 jvunimatana, CM2
-- vunimatanaratu; both have an empty care_home_id today), an active
-- home_director (refused), Troy (app_manager, platform owner), Alyssa Kerswell
-- (inactive; still the Resident Services default seat in app_config).
-- Residents A–G: in-scope residents with a home, Daryl Alston excluded (he
-- already has this week's check), E at a different home from D. Inside the
-- transaction C–I get "no PCP" (pcp_status 'unknown'), CM1 is given D's home
-- and CM2 H's home as care_home_id, and Alyssa is given a primary RSC role.
-- H and I (homes other than D's and E's, and different from each other) test
-- the chase raised AT the "Home did not provide PCP" close: H's home has CM2
-- assigned, I's home has nobody (fallback to both compliance managers).

create temp table zz_r(seq serial, test text, expected text, actual text, at timestamptz default clock_timestamp()) on commit drop;
create temp table zz_f(k text primary key, v text) on commit drop;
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
-- All five boxes ticked, as named arguments.
create function pg_temp.boxes() returns text language sql as $f$ select 'p_box_active_coverage => true, p_box_payer_anthem => true, p_box_name_dob_match => true, p_box_transaction_line => true, p_box_coverage_dates_match => true' $f$;

insert into zz_f values
 ('today', ((now() at time zone 'America/Los_Angeles')::date)::text),
 ('week', public.weekly_insurance_week_start((now() at time zone 'America/Los_Angeles')::date)::text),
 ('daryl', '9ed17829-c287-4ec0-9f58-4b3add70c02a'),
 ('sophia', '2d118e7e-a3c5-43d1-930e-699a13c570e0'),
 ('nina', '7c46209b-2489-4f63-a2eb-8dacb8e0f1a0'),
 ('cm1', '89ee67c1-c54a-499b-856b-17b54e37dea9'),
 ('cm2', '00e331ef-95d2-4d7a-bed9-96900b569ccf'),
 ('hd', '56e8c703-491b-4d22-98b5-cb982d92dd1a'),
 ('troy', '41e48971-5109-4b7f-b81c-02177f6cf06a');

-- A, B, C, D, F, G: first six in-scope residents with a home (uuid order),
-- not Daryl. E: the first other one whose home differs from D's.
with s as (
  select sc.resident_id, public.weekly_insurance_resident_home(sc.resident_id) home
  from public.weekly_insurance_check_scope() sc
  where sc.resident_id <> pg_temp.f('daryl')::uuid
    and public.weekly_insurance_resident_home(sc.resident_id) is not null
), o as (select s.*, row_number() over (order by resident_id) n from s)
insert into zz_f select (array['A','B','C','D','F','G'])[n], resident_id::text from o where n <= 6;
insert into zz_f select 'E', s.resident_id::text from public.weekly_insurance_check_scope() s
 where s.resident_id::text not in (select v from zz_f where k in ('A','B','C','D','F','G','daryl'))
   and public.weekly_insurance_resident_home(s.resident_id) is not null
   and public.weekly_insurance_resident_home(s.resident_id) <> public.weekly_insurance_resident_home(pg_temp.f('D')::uuid)
 order by s.resident_id limit 1;
insert into zz_f select 'home' || k, public.weekly_insurance_resident_home(v::uuid)::text from zz_f where k in ('D','E');
insert into zz_f select 'H', s.resident_id::text from public.weekly_insurance_check_scope() s
 where s.resident_id::text not in (select v from zz_f where k in ('A','B','C','D','E','F','G','daryl'))
   and public.weekly_insurance_resident_home(s.resident_id)::text not in (pg_temp.f('homeD'), pg_temp.f('homeE'))
 order by s.resident_id limit 1;
insert into zz_f values ('homeH', public.weekly_insurance_resident_home(pg_temp.f('H')::uuid)::text);
insert into zz_f select 'I', s.resident_id::text from public.weekly_insurance_check_scope() s
 where s.resident_id::text not in (select v from zz_f where k in ('A','B','C','D','E','F','G','H','daryl'))
   and public.weekly_insurance_resident_home(s.resident_id)::text not in (pg_temp.f('homeD'), pg_temp.f('homeE'), pg_temp.f('homeH'))
 order by s.resident_id limit 1;
insert into zz_f values ('homeI', public.weekly_insurance_resident_home(pg_temp.f('I')::uuid)::text);
insert into zz_f select 'homeC', public.weekly_insurance_resident_home(pg_temp.f('C')::uuid)::text;

-- Screenshots (owned by Sophia unless named otherwise).
insert into zz_f select 'p' || x.r || x.n, pg_temp.f('week') || '/' || pg_temp.f(x.r) || '/' || gen_random_uuid() || '.png'
  from (values ('A','1'),('A','2'),('B','1'),('C','1'),('C','2'),('D','1'),('E','1'),('F','1'),('G','1'),('G','2'),('H','1'),('I','1')) x(r, n);
insert into storage.objects (bucket_id, name, owner, owner_id)
select 'insurance-check-proofs', v, pg_temp.f('sophia')::uuid, pg_temp.f('sophia') from zz_f where k ~ '^p[A-I][0-9]$';

-- No PCP in the CRM for C–G; CM1 covers D's home.
update public.resident set pcp_status = 'unknown', current_pcp_name = null
 where id::text in (select v from zz_f where k in ('C','D','E','F','G','H','I'));
update public.functional_assignment set care_home_id = pg_temp.f('homeD')
 where lower(user_email) = 'jvunimatana@gmail.com';
update public.functional_assignment set care_home_id = pg_temp.f('homeH')
 where lower(user_email) = 'vunimatanaratu@gmail.com';
-- RSC routing trap: Alyssa Kerswell is the Resident Services default seat
-- (app_config task_department_default_resident_services, left as it is) and an
-- INACTIVE login older than Sophia's. For this run she also gets a primary
-- resident_services_coordinator role, so an "oldest RSC" pick that forgot the
-- is_active filter would choose her. (Inserted as Troy: the role guard admits
-- administrators only.)
insert into zz_f values ('alyssa_email', 'sacramentoseniorcare1@gmail.com');
select pg_temp.as_user(pg_temp.f('troy'));
insert into public.functional_assignment (user_email, assigned_role)
values (pg_temp.f('alyssa_email'), 'resident_services_coordinator');
select set_config('request.jwt.claims', '', true);

-- ═══ Checklist refusals (Sophia) ═══
select pg_temp.as_user(pg_temp.f('sophia'));
set local role authenticated;
select pg_temp.t('T01 active with no boxes', '22023 Missing: all five',
  format('select public.record_weekly_insurance_check(%L, ''active'', %L)::text', pg_temp.f('A'), pg_temp.f('pA1')));
select pg_temp.t('T02 active, Transaction line box unticked', '22023 Missing: Transaction ID / Time line shown',
  format('select public.record_weekly_insurance_check(%L, ''active'', %L, p_box_active_coverage => true, p_box_payer_anthem => true, p_box_name_dob_match => true, p_box_transaction_line => false, p_box_coverage_dates_match => true, p_pcp_answer => ''matches'')::text', pg_temp.f('A'), pg_temp.f('pA1')));
select pg_temp.t('T03 active, coverage-dates box missing (NULL)', '22023 Missing: coverage dates match the CRM',
  format('select public.record_weekly_insurance_check(%L, ''active'', %L, p_box_active_coverage => true, p_box_payer_anthem => true, p_box_name_dob_match => true, p_box_transaction_line => true, p_pcp_answer => ''matches'')::text', pg_temp.f('A'), pg_temp.f('pA1')));
select pg_temp.t('T04 active, all boxes, no PCP answer', '22023 needs one PCP answer',
  format('select public.record_weekly_insurance_check(%L, ''active'', %L, %s)::text', pg_temp.f('A'), pg_temp.f('pA1'), pg_temp.boxes()));
select pg_temp.t('T05 active, PCP answer ''maybe''', '22023 needs one PCP answer',
  format('select public.record_weekly_insurance_check(%L, ''active'', %L, %s, p_pcp_answer => ''maybe'')::text', pg_temp.f('A'), pg_temp.f('pA1'), pg_temp.boxes()));
select pg_temp.t('T06 does_not_match with blank note', '22023 needs a short note',
  format('select public.record_weekly_insurance_check(%L, ''active'', %L, %s, p_pcp_answer => ''does_not_match'', p_pcp_note => ''   '')::text', pg_temp.f('A'), pg_temp.f('pA1'), pg_temp.boxes()));
select pg_temp.t('T07 not_verified with no note', '22023 needs a short note',
  format('select public.record_weekly_insurance_check(%L, ''active'', %L, %s, p_pcp_answer => ''not_verified'')::text', pg_temp.f('A'), pg_temp.f('pA1'), pg_temp.boxes()));
select pg_temp.t('T08 unable_to_verify with a box ticked', '22023 only with Verified active',
  format('select public.record_weekly_insurance_check(%L, ''unable_to_verify'', %L, ''portal down'', p_box_active_coverage => true)::text', pg_temp.f('A'), pg_temp.f('pA1')));
select pg_temp.t('T09 nothing was written by T01–T08', 'OK 0',
  format('select count(*)::text from public.weekly_insurance_check where resident_id = %L', pg_temp.f('A')));
reset role;
select pg_temp.t('T10 table backstop: direct INSERT active v1 without boxes (as postgres)', '23514 weekly_insurance_check_active_checklist',
  format('insert into public.weekly_insurance_check (resident_id, week_start, checked_by, outcome, screenshot_path, checklist_version) values (%L, %L, %L, ''active'', ''x/y'', 1) returning id::text', pg_temp.f('A'), pg_temp.f('week'), pg_temp.f('sophia')));
select pg_temp.t('T11 table backstop: does_not_match with no note (as postgres)', '23514 weekly_insurance_check_pcp_note_check',
  format('insert into public.weekly_insurance_check (resident_id, week_start, checked_by, outcome, screenshot_path, checklist_version, box_active_coverage, box_payer_anthem, box_name_dob_match, box_transaction_line, box_coverage_dates_match, pcp_answer) values (%L, %L, %L, ''active'', ''x/z'', 1, true, true, true, true, true, ''does_not_match'') returning id::text', pg_temp.f('A'), pg_temp.f('week'), pg_temp.f('sophia')));

-- ═══ Valid saves ═══
select pg_temp.as_user(pg_temp.f('sophia'));
set local role authenticated;
select pg_temp.t('T12 A active, all boxes, PCP matches', 'OK <id>',
  format('select public.record_weekly_insurance_check(%L, ''active'', %L, %s, p_pcp_answer => ''matches'', p_pcp_note => ''ignored'')::text', pg_temp.f('A'), pg_temp.f('pA1'), pg_temp.boxes()));
select pg_temp.t('T13 A row answers as stored', 'OK v1 t t t t t matches note=NULL',
  format('select format(''v%%s %%s %%s %%s %%s %%s %%s note=%%s'', checklist_version, box_active_coverage, box_payer_anthem, box_name_dob_match, box_transaction_line, box_coverage_dates_match, pcp_answer, coalesce(pcp_note, ''NULL'')) from public.weekly_insurance_check where resident_id = %L', pg_temp.f('A')));
select pg_temp.t('T14 A matches: no PCP task', 'OK 0',
  format('select count(*)::text from public.task where resident_id = %L and task_type like ''pcp_%%''', pg_temp.f('A')));
select pg_temp.t('T15 B active, PCP does_not_match + note', 'OK <id>',
  format('select public.record_weekly_insurance_check(%L, ''active'', %L, %s, p_pcp_answer => ''does_not_match'', p_pcp_note => ''Availity shows Dr Lee'')::text', pg_temp.f('B'), pg_temp.f('pB1'), pg_temp.boxes()));
select pg_temp.t('T16 C active, PCP not_verified + note', 'OK <id>',
  format('select public.record_weekly_insurance_check(%L, ''active'', %L, %s, p_pcp_answer => ''not_verified'', p_pcp_note => ''No PCP on Availity'')::text', pg_temp.f('C'), pg_temp.f('pC1'), pg_temp.boxes()));
select pg_temp.t('T17 C check still counts (worklist week_status)', 'OK done',
  format('select week_status from public.get_weekly_insurance_worklist() where resident_id = %L', pg_temp.f('C')));
select pg_temp.t('T18 G unable_to_verify + note, no checklist', 'OK <id>',
  format('select public.record_weekly_insurance_check(%L, ''unable_to_verify'', %L, ''Availity down'')::text', pg_temp.f('G'), pg_temp.f('pG1')));
select pg_temp.t('T19 G row: v1, no answers', 'OK v1 boxes/pcp all NULL',
  format('select format(''v%%s boxes/pcp all %%s'', checklist_version, case when num_nonnulls(box_active_coverage, box_payer_anthem, box_name_dob_match, box_transaction_line, box_coverage_dates_match, pcp_answer, pcp_note) = 0 then ''NULL'' else ''SET'' end) from public.weekly_insurance_check where resident_id = %L', pg_temp.f('G')));
reset role;

-- ═══ Tasks raised (read as postgres) ═══
select pg_temp.t('T20 B correction task', 'OK pcp_crm_correction · Sophia · reviewer Sophia · by Troy · due +3 business days · pending',
  format('select format(''%%s · %%s · reviewer %%s · by %%s · due %%s (expected %%s) · %%s'', t.task_type, a.email, r.email, b.email, t.due_date, public.add_business_days(%L::date, 3), t.status) from public.task t join public.user_profile a on a.id = t.assigned_to join public.user_profile r on r.id = t.reviewer_id join public.user_profile b on b.id = t.assigned_by where t.resident_id = %L and t.task_type like ''pcp_%%''', pg_temp.f('today'), pg_temp.f('B')));
select pg_temp.t('T21 C follow-up task', 'OK pcp_followup · Sophia · due today+14 · source = the check',
  format('select format(''%%s · %%s · due %%s (expected %%s) · source %%s=%%s'', t.task_type, a.email, t.due_date, %L::date + 14, t.source_entity_type, (t.source_entity_id = c.id)) from public.task t join public.user_profile a on a.id = t.assigned_to join public.weekly_insurance_check c on c.resident_id = t.resident_id where t.resident_id = %L and t.task_type like ''pcp_%%''', pg_temp.f('today'), pg_temp.f('C')));
select pg_temp.t('T22 alert + created event for B and C tasks', 'OK 2 alerts, 2 created events, 0 routing warnings',
  format('select format(''%%s alerts, %%s created events, %%s routing warnings'', (select count(*) from public.system_alert a join public.task t on t.id = a.task_id where t.resident_id in (%L, %L) and t.task_type like ''pcp_%%'' and a.alert_type = ''task_assigned'' and a.assigned_to_user_id = %L), (select count(*) from public.task_event e join public.task t on t.id = e.task_id where t.resident_id in (%L, %L) and t.task_type like ''pcp_%%'' and e.event = ''created''), (select count(*) from public.task_event e join public.task t on t.id = e.task_id where t.resident_id in (%L, %L) and t.task_type like ''pcp_%%'' and e.event = ''routing_warning''))', pg_temp.f('B'), pg_temp.f('C'), pg_temp.f('sophia'), pg_temp.f('B'), pg_temp.f('C'), pg_temp.f('B'), pg_temp.f('C')));

-- ═══ RSC routing: an ACTIVE login with the RSC role, never the inactive seat ═══
select pg_temp.t('T22a the Resident Services seat names an inactive login (left unchanged)', 'OK sacramentoseniorcare1@gmail.com · active=false',
  'select c.value || '' · active='' || up.is_active from public.app_config c join public.user_profile up on lower(up.email) = lower(c.value) where c.key = ''task_department_default_resident_services''');
select pg_temp.t('T22b Alyssa holds primary RSC in this run and is older than Sophia', 'OK resident_services_coordinator · older=true',
  format('select fa.assigned_role || '' · older='' || (a.created_at < s.created_at) from public.functional_assignment fa join public.user_profile a on lower(a.email) = lower(fa.user_email) join public.user_profile s on s.id = %L where lower(fa.user_email) = %L', pg_temp.f('sophia'), pg_temp.f('alyssa_email')));
select pg_temp.t('T22c RSC resolver picks the active RSC', 'OK sophi.3c09@gmail.com fallback=false',
  'select email || '' fallback='' || is_fallback from public.weekly_insurance_rsc_assignee()');
select pg_temp.t('T22d B correction + C follow-up both went to Sophia, none to Alyssa', 'OK sophia=2 · alyssa=0',
  format('select ''sophia='' || count(*) filter (where up.id = %L) || '' · alyssa='' || count(*) filter (where lower(up.email) = %L) from public.task t join public.user_profile up on up.id = t.assigned_to where t.task_type in (''pcp_crm_correction'', ''pcp_followup'') and t.resident_id in (%L, %L)', pg_temp.f('sophia'), pg_temp.f('alyssa_email'), pg_temp.f('B'), pg_temp.f('C')));

insert into zz_f select 'fuC', id::text from public.task where resident_id = pg_temp.f('C')::uuid and task_type = 'pcp_followup';

-- ═══ No duplicate follow-up on a repeat answer ═══
-- Nina marks C's check wrong (frees the week's slot), Sophia re-checks C with not_verified again.
select pg_temp.as_user(pg_temp.f('nina'));
set local role authenticated;
select pg_temp.t('T23 Nina marks C wrong', 'OK',
  format('select public.mark_spot_check(id, ''wrong'', ''wrong screenshot'')::text from public.weekly_insurance_check where resident_id = %L', pg_temp.f('C')));
reset role;
select pg_temp.as_user(pg_temp.f('sophia'));
set local role authenticated;
select pg_temp.t('T24 C re-checked, not_verified again', 'OK <id>',
  format('select public.record_weekly_insurance_check(%L, ''active'', %L, %s, p_pcp_answer => ''not_verified'', p_pcp_note => ''Still none'')::text', pg_temp.f('C'), pg_temp.f('pC2'), pg_temp.boxes()));
reset role;
select pg_temp.t('T25 C still has ONE follow-up, with the repeat logged on it', 'OK 1 follow-up, 1 verification_recorded event',
  format('select format(''%%s follow-up, %%s verification_recorded event'', count(distinct t.id), count(e.id)) from public.task t left join public.task_event e on e.task_id = t.id and e.event = ''verification_recorded'' where t.resident_id = %L and t.task_type = ''pcp_followup''', pg_temp.f('C')));
select pg_temp.t('T26 unique index backstop: second open follow-up for C (as postgres)', '23505 uq_task_pcp_followup_open',
  format('insert into public.task (task_type, title, acceptance_criteria, due_date, resident_id, status) values (''pcp_followup'', ''x'', ''x'', %L, %L, ''pending'') returning id::text', pg_temp.f('today'), pg_temp.f('C')));

-- ═══ Follow-up closing rules (C) ═══
select pg_temp.as_user(pg_temp.f('sophia'));
set local role authenticated;
select pg_temp.t('T27 Sophia Mark done on C follow-up with no PCP', '23514 closes when a PCP is entered',
  format('update public.task set status = ''submitted'' where id = %L returning status', pg_temp.f('fuC')));
select pg_temp.t('T28 Home did not provide PCP before due date', '22023 Not due yet',
  format('select public.close_pcp_followup_home_gap(%L, ''Home never sent it'')::text', pg_temp.f('fuC')));
reset role;
update public.task set due_date = pg_temp.f('today')::date where resident_id = pg_temp.f('C')::uuid and task_type = 'pcp_followup';
select pg_temp.as_user(pg_temp.f('sophia'));
set local role authenticated;
select pg_temp.t('T29 Home did not provide PCP, blank note (now due)', '22023 needs a note',
  format('select public.close_pcp_followup_home_gap(%L, ''  '')::text', pg_temp.f('fuC')));
reset role;
select pg_temp.as_user(pg_temp.f('hd'));
set local role authenticated;
select pg_temp.t('T30 home_director closes it (not assignee, not RS role)', '42501',
  format('select public.close_pcp_followup_home_gap(%L, ''x'')::text', pg_temp.f('fuC')));
select pg_temp.t('T31 home_director lists PCP gaps', '42501', 'select count(*)::text from public.list_pcp_home_gaps()');
select pg_temp.t('T31b home_director opens worklist', '42501', 'select count(*)::text from public.get_weekly_insurance_worklist()');
reset role;
select pg_temp.as_user(pg_temp.f('sophia'));
set local role authenticated;
select pg_temp.t('T32 Sophia closes C as Home did not provide PCP', 'OK',
  format('select public.close_pcp_followup_home_gap(%L, ''Home never sent it'')::text', pg_temp.f('fuC')));
select pg_temp.t('T33 C follow-up now', 'OK approved · Home did not provide PCP: Home never sent it',
  format('select status || '' · '' || review_note from public.task where resident_id = %L and task_type = ''pcp_followup''', pg_temp.f('C')));
select pg_temp.t('T34 gap listed (home''s gap, closed by Sophia)', 'OK 1 · Home never sent it · Sophia Castro',
  format('select count(*) || '' · '' || max(note) || '' · '' || max(closed_by_name) from public.list_pcp_home_gaps() where resident_id = %L', pg_temp.f('C')));
select pg_temp.t('T35 close it again', '23505 already closed',
  format('select public.close_pcp_followup_home_gap(%L, ''again'')::text', pg_temp.f('fuC')));
select pg_temp.t('T36 Sophia cannot write pcp_home_gap directly', '42501',
  format('insert into public.pcp_home_gap (resident_id, followup_task_id, note, closed_by) values (%L, %L, ''x'', %L) returning id::text', pg_temp.f('C'), pg_temp.f('fuC'), pg_temp.f('sophia')));
reset role;
select pg_temp.t('T36a C''s close raised the chase at once (no cron): one copy per recipient of C''s home', 'OK same=true · copies ≥ 1',
  format('select ''same='' || (array(select up.email from public.task t join public.user_profile up on up.id = t.assigned_to where t.task_type = ''pcp_chase_home'' and t.source_entity_id = %L order by 1) = array(select email from public.pcp_chase_recipients(%L::uuid) order by 1)) || '' · copies '' || (select count(*) from public.task where task_type = ''pcp_chase_home'' and source_entity_id = %L)', pg_temp.f('fuC'), pg_temp.f('homeC'), pg_temp.f('fuC')));
select pg_temp.t('T36b C chase text counts the days since the follow-up was raised (today)', 'OK PCP today (follow-up raised …)',
  format('select substring(description from ''PCP today \(follow-up raised [^)]*\)'') from public.task where task_type = ''pcp_chase_home'' and source_entity_id = %L limit 1', pg_temp.f('fuC')));
select pg_temp.t('T36c C chase created event names the close as the reason', 'OK closed as Home did not provide PCP',
  format('select substring(e.detail from ''closed as Home did not provide PCP'') from public.task_event e join public.task t on t.id = e.task_id where t.task_type = ''pcp_chase_home'' and t.source_entity_id = %L and e.event = ''created'' limit 1', pg_temp.f('fuC')));
select pg_temp.t('T36d sweep after the close adds nothing for C (as postgres, today + 30)', 'OK 0 rows for C · chase copies unchanged',
  format('select (select count(*) from public.pcp_followup_chase_sweep(false, %L::date + 30) s where s.followup_task_id = %L) || '' rows for C · chase copies '' || case when (select count(*) from public.task where task_type = ''pcp_chase_home'' and source_entity_id = %L) = (select count(*) from public.pcp_chase_recipients(%L::uuid)) then ''unchanged'' else ''CHANGED'' end', pg_temp.f('today'), pg_temp.f('fuC'), pg_temp.f('fuC'), pg_temp.f('homeC')));
select pg_temp.as_user(pg_temp.f('sophia'));
set local role authenticated;

-- ═══ Follow-ups for D (CM1 covers D's home), E (no CM at E's home), F (PCP added later) ═══
select pg_temp.t('T37 D not_verified', 'OK <id>',
  format('select public.record_weekly_insurance_check(%L, ''active'', %L, %s, p_pcp_answer => ''not_verified'', p_pcp_note => ''Home unsure'')::text', pg_temp.f('D'), pg_temp.f('pD1'), pg_temp.boxes()));
select pg_temp.t('T38 E not_verified', 'OK <id>',
  format('select public.record_weekly_insurance_check(%L, ''active'', %L, %s, p_pcp_answer => ''not_verified'', p_pcp_note => ''Home unsure'')::text', pg_temp.f('E'), pg_temp.f('pE1'), pg_temp.boxes()));
select pg_temp.t('T39 F not_verified', 'OK <id>',
  format('select public.record_weekly_insurance_check(%L, ''active'', %L, %s, p_pcp_answer => ''not_verified'', p_pcp_note => ''Home unsure'')::text', pg_temp.f('F'), pg_temp.f('pF1'), pg_temp.boxes()));
select pg_temp.t('T40 open follow-ups on the page list (D, E, F)', 'OK 3 · none due yet',
  format('select count(*) || '' · '' || case when bool_or(is_due) then ''some due'' else ''none due yet'' end from public.get_open_pcp_followups() where resident_id in (%L, %L, %L)', pg_temp.f('D'), pg_temp.f('E'), pg_temp.f('F')));
select pg_temp.t('T41 authenticated calls the sweep', '42501', 'select count(*)::text from public.pcp_followup_chase_sweep(true)');
reset role;
set local role anon;
select pg_temp.t('T42 anon calls the sweep', '42501', 'select count(*)::text from public.pcp_followup_chase_sweep(true)');
reset role;

-- F gets a PCP before the follow-up is due.
update public.resident set pcp_status = 'existing', current_pcp_name = 'Dr Test' where id = pg_temp.f('F')::uuid;

-- ═══ Sweep (as postgres with no signed-in user, like the cron) at today + 14 ═══
select set_config('request.jwt.claims', '', true);
select pg_temp.t('T43 sweep before due date', 'OK 0 rows for D/E/F',
  format('select count(*)::text from public.pcp_followup_chase_sweep(true, %L::date + 13) where resident_name in (select btrim(coalesce(first_name, '''') || '' '' || coalesce(last_name, '''')) from public.resident where id in (%L, %L, %L))', pg_temp.f('today'), pg_temp.f('D'), pg_temp.f('E'), pg_temp.f('F')));
select pg_temp.t('T44 sweep dry run at due date', 'OK D→CM1 (home); E→CM1+CM2 (all); F skipped PCP on file',
  format('select string_agg(action || '':'' || coalesce(assignee_email, ''-'') || '':'' || coalesce(routed_by, ''-''), '' | '' order by followup_task_id, assignee_email) from public.pcp_followup_chase_sweep(true, %L::date + 14) s join public.task t on t.id = s.followup_task_id where t.resident_id in (%L, %L, %L)', pg_temp.f('today'), pg_temp.f('D'), pg_temp.f('E'), pg_temp.f('F')));
select pg_temp.t('T45 dry run wrote nothing (D/E/F)', 'OK 0 chase tasks',
  format('select count(*) || '' chase tasks'' from public.task where task_type = ''pcp_chase_home'' and resident_id in (%L, %L, %L)', pg_temp.f('D'), pg_temp.f('E'), pg_temp.f('F')));
select pg_temp.t('T46 sweep for real', 'OK created ×3 (D:1, E:2), F skipped',
  format('select string_agg(action || '':'' || coalesce(assignee_email, ''-''), '' | '' order by followup_task_id, assignee_email) from public.pcp_followup_chase_sweep(false, %L::date + 14) s join public.task t on t.id = s.followup_task_id where t.resident_id in (%L, %L, %L)', pg_temp.f('today'), pg_temp.f('D'), pg_temp.f('E'), pg_temp.f('F')));
select pg_temp.t('T47 chase tasks per resident / assignee', 'OK D: jvunimatana | E: jvunimatana, vunimatanaratu',
  format('select string_agg(r || '': '' || who, '' | '' order by r) from (select case t.resident_id when %L then ''D'' when %L then ''E'' else ''?'' end r, string_agg(split_part(up.email, ''@'', 1), '', '' order by up.email) who from public.task t join public.user_profile up on up.id = t.assigned_to where t.task_type = ''pcp_chase_home'' and t.resident_id in (%L, %L) group by t.resident_id) x', pg_temp.f('D'), pg_temp.f('E'), pg_temp.f('D'), pg_temp.f('E')));
select pg_temp.t('T48 chase alerts (one per copy) + reviewer = assignee (D/E/F)', 'OK 3 alerts · 3 self-reviewed',
  format('select (select count(*) from public.system_alert a join public.task t on t.id = a.task_id where t.task_type = ''pcp_chase_home'' and t.resident_id in (%L, %L, %L) and a.assigned_to_user_id = t.assigned_to::text) || '' alerts · '' || (select count(*) from public.task where task_type = ''pcp_chase_home'' and resident_id in (%L, %L, %L) and reviewer_id = assigned_to) || '' self-reviewed''', pg_temp.f('D'), pg_temp.f('E'), pg_temp.f('F'), pg_temp.f('D'), pg_temp.f('E'), pg_temp.f('F')));
select pg_temp.t('T48a sweep chase text counts the days since raised (14 at the due date)', 'OK PCP 14 days ago (follow-up raised …)',
  format('select substring(description from ''PCP 14 days ago \(follow-up raised [^)]*\)'') from public.task where task_type = ''pcp_chase_home'' and resident_id = %L limit 1', pg_temp.f('D')));
select pg_temp.t('T49 sweep again (repeat run)', 'OK skipped: chase already raised ×2, skipped: PCP now on file ×1, created ×0',
  format('select string_agg(action, '' | '' order by action) from public.pcp_followup_chase_sweep(false, %L::date + 14) s join public.task t on t.id = s.followup_task_id where t.resident_id in (%L, %L, %L)', pg_temp.f('today'), pg_temp.f('D'), pg_temp.f('E'), pg_temp.f('F')));
select pg_temp.t('T50 still 3 chase tasks (D/E/F)', 'OK 3',
  format('select count(*)::text from public.task where task_type = ''pcp_chase_home'' and resident_id in (%L, %L, %L)', pg_temp.f('D'), pg_temp.f('E'), pg_temp.f('F')));
select pg_temp.t('T51 unique backstop: second chase copy for same person', '23505 uq_task_pcp_chase_home_once',
  'insert into public.task (task_type, title, acceptance_criteria, due_date, source_entity_id, assigned_to, status) select ''pcp_chase_home'', ''x'', ''x'', due_date, source_entity_id, assigned_to, ''pending'' from public.task where task_type = ''pcp_chase_home'' limit 1 returning id::text');

-- ═══ Routing with no CM at the home but CM1 moved elsewhere: both CMs (already E). Routing when
--     a CM IS assigned to the home: only that one (already D). Both shown in T47. ═══
select pg_temp.t('T52 recipients for D''s home', 'OK jvunimatana@gmail.com:home_compliance_manager',
  format('select string_agg(email || '':'' || routed_by, '', '') from public.pcp_chase_recipients(%L)', pg_temp.f('homeD')));
select pg_temp.t('T53 recipients for E''s home', 'OK both CMs:all_compliance_managers',
  format('select string_agg(email || '':'' || routed_by, '', '' order by email) from public.pcp_chase_recipients(%L)', pg_temp.f('homeE')));
select pg_temp.t('T54 recipients for no home', 'OK both CMs:all_compliance_managers',
  'select string_agg(email || '':'' || routed_by, '', '' order by email) from public.pcp_chase_recipients(null)');

insert into zz_f select 'fuF', id::text from public.task where resident_id = pg_temp.f('F')::uuid and task_type = 'pcp_followup';
insert into zz_f select 'chE2', id::text from public.task where resident_id = pg_temp.f('E')::uuid and task_type = 'pcp_chase_home' and assigned_to = pg_temp.f('cm2')::uuid;

-- ═══ F: PCP entered → Mark done allowed ═══
select pg_temp.as_user(pg_temp.f('sophia'));
set local role authenticated;
select pg_temp.t('T55 Sophia Mark done on F follow-up (PCP now on file)', 'OK approved (Rule 1 self-review collapse)',
  format('update public.task set status = ''submitted'' where id = %L returning status', pg_temp.f('fuF')));
reset role;

-- ═══ Chase: one Mark done closes the other copy (E) ═══
select pg_temp.as_user(pg_temp.f('cm2'));
set local role authenticated;
select pg_temp.t('T56 CM2 marks her E chase done', 'OK approved',
  format('update public.task set status = ''submitted'' where id = %L returning status', pg_temp.f('chE2')));
reset role;
select pg_temp.t('T57 CM1''s E copy closed automatically', 'OK approved · Closed automatically - done by …',
  format('select status || '' · '' || review_note from public.task where resident_id = %L and task_type = ''pcp_chase_home'' and assigned_to = %L', pg_temp.f('E'), pg_temp.f('cm1')));
select pg_temp.t('T58 E chase alerts all resolved', 'OK 0 open',
  format('select count(*) || '' open'' from public.system_alert a join public.task t on t.id = a.task_id where t.resident_id = %L and t.task_type = ''pcp_chase_home'' and a.resolved_at is null', pg_temp.f('E')));

-- ═══ RSC fallback: no active primary RSC → platform owner + routing_warning ═══
select pg_temp.t('T58a F (closed because a PCP was entered) has no chase, even after another sweep', 'OK 0 chase · sweep rows for F 0',
  format('select (select count(*) from public.task where task_type = ''pcp_chase_home'' and source_entity_id = %L) || '' chase · sweep rows for F '' || (select count(*) from public.pcp_followup_chase_sweep(false, %L::date + 30) s where s.followup_task_id = %L)', pg_temp.f('fuF'), pg_temp.f('today'), pg_temp.f('fuF')));

-- ═══ Chase raised at the "Home did not provide PCP" close: H (CM2's home), I (no CM) ═══
select pg_temp.as_user(pg_temp.f('sophia'));
set local role authenticated;
select pg_temp.t('T58b H not_verified', 'OK <id>',
  format('select public.record_weekly_insurance_check(%L, ''active'', %L, %s, p_pcp_answer => ''not_verified'', p_pcp_note => ''Home unsure'')::text', pg_temp.f('H'), pg_temp.f('pH1'), pg_temp.boxes()));
select pg_temp.t('T58c I not_verified', 'OK <id>',
  format('select public.record_weekly_insurance_check(%L, ''active'', %L, %s, p_pcp_answer => ''not_verified'', p_pcp_note => ''Home unsure'')::text', pg_temp.f('I'), pg_temp.f('pI1'), pg_temp.boxes()));
reset role;
insert into zz_f select 'fuH', id::text from public.task where resident_id = pg_temp.f('H')::uuid and task_type = 'pcp_followup';
insert into zz_f select 'fuI', id::text from public.task where resident_id = pg_temp.f('I')::uuid and task_type = 'pcp_followup';
-- H's follow-up was raised 16 days ago and is 2 days overdue; I's is due today.
update public.task set created_at = now() - interval '16 days', due_date = pg_temp.f('today')::date - 2 where id = pg_temp.f('fuH')::uuid;
update public.task set due_date = pg_temp.f('today')::date where id = pg_temp.f('fuI')::uuid;
select pg_temp.as_user(pg_temp.f('sophia'));
set local role authenticated;
select pg_temp.t('T58d Sophia closes H as Home did not provide PCP', 'OK',
  format('select public.close_pcp_followup_home_gap(%L, ''Home never sent it'')::text', pg_temp.f('fuH')));
select pg_temp.t('T58e Sophia closes I as Home did not provide PCP', 'OK',
  format('select public.close_pcp_followup_home_gap(%L, ''Home never sent it'')::text', pg_temp.f('fuI')));
select pg_temp.t('T58f close H again', '23505 already closed',
  format('select public.close_pcp_followup_home_gap(%L, ''again'')::text', pg_temp.f('fuH')));
reset role;
select pg_temp.t('T58g H chase → only the CM assigned to H''s home', 'OK vunimatanaratu@gmail.com',
  format('select string_agg(up.email, '', '' order by up.email) from public.task t join public.user_profile up on up.id = t.assigned_to where t.task_type = ''pcp_chase_home'' and t.source_entity_id = %L', pg_temp.f('fuH')));
select pg_temp.t('T58h H routed as home_compliance_manager', 'OK home_compliance_manager',
  format('select substring(e.detail from ''routed: ([a-z_]+)'') from public.task_event e join public.task t on t.id = e.task_id where t.task_type = ''pcp_chase_home'' and t.source_entity_id = %L and e.event = ''created''', pg_temp.f('fuH')));
select pg_temp.t('T58i H chase text: 16 days since the follow-up was raised', 'OK PCP 16 days ago (follow-up raised …)',
  format('select substring(description from ''PCP 16 days ago \(follow-up raised [^)]*\)'') from public.task where task_type = ''pcp_chase_home'' and source_entity_id = %L', pg_temp.f('fuH')));
select pg_temp.t('T58j I chase → both compliance managers (nobody assigned to I''s home)', 'OK jvunimatana@gmail.com:all_compliance_managers, vunimatanaratu@gmail.com:all_compliance_managers',
  format('select string_agg(up.email || '':'' || substring(e.detail from ''routed: ([a-z_]+)''), '', '' order by up.email) from public.task t join public.user_profile up on up.id = t.assigned_to join public.task_event e on e.task_id = t.id and e.event = ''created'' where t.task_type = ''pcp_chase_home'' and t.source_entity_id = %L', pg_temp.f('fuI')));
select pg_temp.t('T58k after closing H twice and running the sweep: H 1 copy, I 2 copies, sweep rows for H/I 0', 'OK H 1 · I 2 · sweep 0',
  format('select ''H '' || (select count(*) from public.task where task_type = ''pcp_chase_home'' and source_entity_id = %L) || '' · I '' || (select count(*) from public.task where task_type = ''pcp_chase_home'' and source_entity_id = %L) || '' · sweep '' || (select count(*) from public.pcp_followup_chase_sweep(false, %L::date + 30) s where s.followup_task_id in (%L, %L))', pg_temp.f('fuH'), pg_temp.f('fuI'), pg_temp.f('today'), pg_temp.f('fuH'), pg_temp.f('fuI')));
select pg_temp.t('T58l calling the shared chase function again for H adds nothing (once-ever guard)', 'OK skipped: chase already raised · H 1',
  format('select (select string_agg(action, '','') from public.pcp_raise_chase(%L, %L::date, false, ''test'')) || '' · H '' || (select count(*) from public.task where task_type = ''pcp_chase_home'' and source_entity_id = %L)', pg_temp.f('fuH'), pg_temp.f('today'), pg_temp.f('fuH')));
select pg_temp.t('T58m two gaps recorded for H and I', 'OK 2',
  format('select count(*)::text from public.pcp_home_gap where followup_task_id in (%L, %L)', pg_temp.f('fuH'), pg_temp.f('fuI')));
select pg_temp.as_user(pg_temp.f('sophia'));
set local role authenticated;
select pg_temp.t('T58n authenticated cannot call the shared chase function directly', '42501',
  format('select count(*)::text from public.pcp_raise_chase(%L, %L::date, false, ''x'')', pg_temp.f('fuH'), pg_temp.f('today')));
reset role;

select pg_temp.as_user(pg_temp.f('troy'));
update public.user_profile set exclude_from_task_assignment = true where id = pg_temp.f('sophia')::uuid;
select pg_temp.t('T59 RSC resolver with Sophia excluded', 'OK troy@reputationguardians.net fallback=true',
  'select email || '' fallback='' || is_fallback from public.weekly_insurance_rsc_assignee()');
select pg_temp.as_user(pg_temp.f('sophia'));
set local role authenticated;
select pg_temp.t('T60 G re-checked active, does_not_match (RSC excluded)', 'OK <id>',
  format('select public.record_weekly_insurance_check(%L, ''active'', %L, %s, p_pcp_answer => ''does_not_match'', p_pcp_note => ''Different PCP'')::text', pg_temp.f('G'), pg_temp.f('pG2'), pg_temp.boxes()));
reset role;
select pg_temp.t('T61 G correction went to the platform owner with a routing warning', 'OK troy@reputationguardians.net · 1 routing_warning',
  format('select up.email || '' · '' || (select count(*) from public.task_event e where e.task_id = t.id and e.event = ''routing_warning'') || '' routing_warning'' from public.task t join public.user_profile up on up.id = t.assigned_to where t.resident_id = %L and t.task_type = ''pcp_crm_correction''', pg_temp.f('G')));

select pg_temp.t('T61a no PCP task in this run went to Alyssa (seat or role)', 'OK 0',
  format('select count(*)::text from public.task t join public.user_profile up on up.id = t.assigned_to where t.task_type like ''pcp_%%'' and lower(up.email) = %L', pg_temp.f('alyssa_email')));
select pg_temp.t('T61b every RSC task (correction / follow-up) went to an active login', 'OK 0 inactive',
  'select count(*) || '' inactive'' from public.task t join public.user_profile up on up.id = t.assigned_to where t.task_type in (''pcp_crm_correction'', ''pcp_followup'') and not coalesce(up.is_active, false)');

-- ═══ Worklist columns (Sophia) ═══
select pg_temp.as_user(pg_temp.f('sophia'));
set local role authenticated;
select pg_temp.t('T62 worklist rows / DOB / Medi-Cal number', 'OK rows, rows with DOB, rows with no Medi-Cal number (NULL)',
  'select format(''%s rows · %s with DOB · %s with Medi-Cal no. · %s with NULL medi_cal_cin'', count(*), count(date_of_birth), count(medi_cal_cin), count(*) filter (where medi_cal_cin is null)) from public.get_weekly_insurance_worklist()');
select pg_temp.t('T63 worklist CRM PCP columns', 'OK counts by crm_pcp_status',
  'select string_agg(s || ''='' || n, '', '' order by s) from (select coalesce(crm_pcp_status, ''NULL'') s, count(*) n from public.get_weekly_insurance_worklist() group by 1) x');
reset role;

-- ═══ The pre-PR row (Daryl, 2026-10-19) ═══
select pg_temp.t('T64 Daryl''s row: version NULL, no answers, still done', 'OK version=NULL · answers=0 · active · unreviewed',
  format('select ''version='' || coalesce(checklist_version::text, ''NULL'') || '' · answers='' || num_nonnulls(box_active_coverage, box_payer_anthem, box_name_dob_match, box_transaction_line, box_coverage_dates_match, pcp_answer, pcp_note) || '' · '' || outcome || '' · '' || review_status from public.weekly_insurance_check where resident_id = %L', pg_temp.f('daryl')));
select pg_temp.t('T65 Daryl''s row survives an UPDATE (CHECKs re-evaluated)', 'OK ok',
  format('update public.weekly_insurance_check set review_status = ''ok'', reviewed_by = %L, reviewed_at = now() where resident_id = %L returning review_status', pg_temp.f('troy'), pg_temp.f('daryl')));
select pg_temp.t('T66 every constraint on the table is validated', 'OK 0 not valid',
  'select count(*) || '' not valid'' from pg_constraint where conrelid = ''public.weekly_insurance_check''::regclass and not convalidated');

-- ═══ Cron registered inactive ═══
select pg_temp.t('T67 cron pcp-followup-chase-daily', 'OK 25 15 * * * · active=false',
  'select schedule || '' · active='' || active from cron.job where jobname = ''pcp-followup-chase-daily''');

select seq, test, expected, actual, round(extract(epoch from at - lag(at) over (order by seq))::numeric, 3) secs from zz_r order by seq;
