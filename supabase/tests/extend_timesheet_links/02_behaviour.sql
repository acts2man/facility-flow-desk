-- Behaviour + permission proofs for 20261005200639_extend_timesheet_links.sql.
--
-- Every proof records a row in proof_result; the last statement RAISEs if any
-- proof failed and prints "N/N proofs passed" otherwise. Calls under test run
-- as a NON-SUPERUSER role (SET ROLE authenticated / anon / service_role), so a
-- missing or extra GRANT fails here instead of in production.
\set ON_ERROR_STOP on
set client_min_messages = warning;
\o /dev/null

create table proof_result (n serial, name text, ok boolean, detail text);
grant insert, select on proof_result to anon, authenticated, service_role;
grant usage on sequence proof_result_n_seq to anon, authenticated, service_role;

-- Run `sql` as the CURRENT role and report the SQLSTATE it raised ('00000' = none).
create function sqlstate_of(sql text) returns text language plpgsql as $$
begin
  execute sql;
  return '00000';
exception when others then
  return sqlstate;
end $$;
grant execute on function sqlstate_of(text) to anon, authenticated, service_role;

create function proof(name text, ok boolean, detail text default null) returns void language sql as $$
  insert into proof_result (name, ok, detail) values (name, coalesce(ok, false), detail);
$$;
grant execute on function proof(text, boolean, text) to anon, authenticated, service_role;

-- Seed dates are RELATIVE to today in Pacific time, so the proofs do not rot
-- with the calendar. The layout is the one the file was written against, with
-- 2026-10-14 as "today" (td(0)): 10/02 = td(-12), the open period's lock_at
-- 10/18 06:59 PT = td(4). What the proofs need: shifts A–T ended long ago, and
-- tokD's lock_at stays later than now() + 3 days at any time of day.
create function td(n int) returns date language sql stable as $$
  select (now() at time zone 'America/Los_Angeles')::date + n
$$;
-- Wall-clock time on day td(n), in Pacific time (DST-correct).
create function tts(n int, hhmi text) returns timestamptz language sql stable as $$
  select (td(n)::text || ' ' || hhmi)::timestamp at time zone 'America/Los_Angeles'
$$;

-- ── Seed ────────────────────────────────────────────────────────────────────
-- Users: one with STANDING finance access (accounting dept), one with a
-- TEMPORARY grant, one with none.
insert into user_profile (id, email, first_name, last_name, role, department) values
  ('00000000-0000-0000-0000-00000000f001', 'esther@example.test', 'Finance', 'User', 'accounting_manager', 'accounting'),
  ('00000000-0000-0000-0000-00000000f002', 'temp@example.test',   'Temp',    'Grant', 'home_director',    'resident_services'),
  ('00000000-0000-0000-0000-00000000c001', 'cg@example.test',     'Not',     'Finance', 'caregiver',      'placement');
insert into finance_access_grant (user_id, revoked_at, starts_on, expires_on) values
  ('00000000-0000-0000-0000-00000000f002', null,
   (now() at time zone 'America/Los_Angeles')::date - 1, (now() at time zone 'America/Los_Angeles')::date + 1);

insert into llc values ('LLC-0001', 'Test LLC');
insert into facility (id, display_name, llc_id) values
  ('00000000-0000-0000-0000-0000000000f1', '#2 Test Home', 'LLC-0001');
insert into staff (id, first_name, last_name) values
  ('00000000-0000-0000-0000-0000000000a1', 'Alice', 'Advance'),
  ('00000000-0000-0000-0000-0000000000b1', 'Bob',   'Used'),
  ('00000000-0000-0000-0000-0000000000c1', 'Cara',  'NoLink'),
  ('00000000-0000-0000-0000-0000000000d1', 'Dee',   'Later'),
  ('00000000-0000-0000-0000-0000000000e1', 'Eve',   'WasOnShift'),
  ('00000000-0000-0000-0000-0000000000e2', 'Erin',  'NowOnShift'),
  ('00000000-0000-0000-0000-0000000000a2', 'Tia',   'TimecardNoLink'),
  ('00000000-0000-0000-0000-0000000000a3', 'Tom',   'TimecardWithLink'),
  ('00000000-0000-0000-0000-0000000000a4', 'Rae',   'Rejected'),
  ('00000000-0000-0000-0000-0000000000a5', 'Fay',   'Future');
-- td(-25)–td(-12) locked at td(-10) 06:59 PT (as in live); td(-11)–td(2) open,
-- lock_at td(4) 06:59 PT. (Was 9/19–10/2 locked 10/4, 10/3–10/16 open 10/18.)
insert into pay_period (period_start, period_end, lock_at, status, pay_date) values
  (td(-25), td(-12), tts(-10, '06:59'), 'locked', td(-5)),
  (td(-11), td(2),   tts(4, '06:59'),   'open',   td(9));

-- Shifts. Suffix letter = scenario. Dates: td(-12) was 10/02, td(-13) 10/01,
-- td(-10) 10/04, td(-14) 9/30, td(16) 10/30.
insert into schedule_assignment (id, staff_id, facility_id, service_date, shift_start, shift_end, status) values
  ('00000000-0000-0000-0000-00000000000a', '00000000-0000-0000-0000-0000000000a1', '00000000-0000-0000-0000-0000000000f1', td(-12), tts(-12, '07:00'), tts(-11, '06:59'), 'scheduled'), -- A: born-dead issued link, advance-paid
  ('00000000-0000-0000-0000-00000000000b', '00000000-0000-0000-0000-0000000000b1', '00000000-0000-0000-0000-0000000000f1', td(-12), tts(-12, '07:00'), tts(-11, '06:59'), 'scheduled'), -- B: used + issued link
  ('00000000-0000-0000-0000-00000000000c', '00000000-0000-0000-0000-0000000000c1', '00000000-0000-0000-0000-0000000000f1', td(-13), tts(-13, '07:00'), tts(-12, '06:59'), 'scheduled'), -- C: no link
  ('00000000-0000-0000-0000-00000000000d', '00000000-0000-0000-0000-0000000000d1', '00000000-0000-0000-0000-0000000000f1', td(-10), tts(-10, '07:00'), tts(-9, '06:59'), 'scheduled'), -- D: link already valid later
  ('00000000-0000-0000-0000-00000000000e', '00000000-0000-0000-0000-0000000000e1', '00000000-0000-0000-0000-0000000000f1', td(-13), tts(-13, '07:00'), tts(-12, '06:59'), 'scheduled'), -- E: previous caregiver's link
  ('00000000-0000-0000-0000-00000000000f', '00000000-0000-0000-0000-0000000000a1', '00000000-0000-0000-0000-0000000000f1', td(-14), tts(-14, '07:00'), tts(-13, '06:59'), 'cancelled'), -- F: cancelled
  ('00000000-0000-0000-0000-000000000011', '00000000-0000-0000-0000-0000000000a2', '00000000-0000-0000-0000-0000000000f1', td(-13), tts(-13, '07:00'), tts(-12, '06:59'), 'scheduled'), -- T1: approved timecard, no link
  ('00000000-0000-0000-0000-000000000012', '00000000-0000-0000-0000-0000000000a3', '00000000-0000-0000-0000-0000000000f1', td(-13), tts(-13, '07:00'), tts(-12, '06:59'), 'scheduled'), -- T2: pending timecard + dead issued link
  ('00000000-0000-0000-0000-000000000013', '00000000-0000-0000-0000-0000000000a4', '00000000-0000-0000-0000-0000000000f1', td(-13), tts(-13, '07:00'), tts(-12, '06:59'), 'scheduled'), -- T3: rejected timecard at ANOTHER home, no link
  ('00000000-0000-0000-0000-000000000014', '00000000-0000-0000-0000-0000000000a5', '00000000-0000-0000-0000-0000000000f1', td(16), now() + interval '20 days', now() + interval '21 days', 'scheduled'); -- N: not ended

-- Links go in through the LIVE triggers, exactly as "Resend link" inserts them.
insert into timesheet_link (token, schedule_assignment_id, staff_id, facility_id, llc_id, valid_from, valid_until, status, sent_at) values
  ('tokA',        '00000000-0000-0000-0000-00000000000a', '00000000-0000-0000-0000-0000000000a1', '00000000-0000-0000-0000-0000000000f1', 'LLC-0001', now(), now(), 'issued', now()),
  ('tokB-used',   '00000000-0000-0000-0000-00000000000b', '00000000-0000-0000-0000-0000000000b1', '00000000-0000-0000-0000-0000000000f1', 'LLC-0001', now(), now(), 'used',   now()),
  ('tokB-issued', '00000000-0000-0000-0000-00000000000b', '00000000-0000-0000-0000-0000000000b1', '00000000-0000-0000-0000-0000000000f1', 'LLC-0001', now(), now(), 'issued', now()),
  ('tokD',        '00000000-0000-0000-0000-00000000000d', '00000000-0000-0000-0000-0000000000d1', '00000000-0000-0000-0000-0000000000f1', 'LLC-0001', now(), now(), 'issued', now()),
  ('tokE',        '00000000-0000-0000-0000-00000000000e', '00000000-0000-0000-0000-0000000000e1', '00000000-0000-0000-0000-0000000000f1', 'LLC-0001', now(), now(), 'issued', now()),
  ('tokT2',       '00000000-0000-0000-0000-000000000012', '00000000-0000-0000-0000-0000000000a3', '00000000-0000-0000-0000-0000000000f1', 'LLC-0001', now(), now(), 'issued', now());
-- E is then reassigned on the board: Eve's link now belongs to someone no longer on it.
update schedule_assignment set staff_id = '00000000-0000-0000-0000-0000000000e2' where id = '00000000-0000-0000-0000-00000000000e';

-- Timecards (T1 matched on staff+day, T2 matched on schedule_assignment_id,
-- T3 a rejected card for the same caregiver and day at a different home).
insert into timecard (staff_id, facility_id, work_date, status, schedule_assignment_id) values
  ('00000000-0000-0000-0000-0000000000a2', '00000000-0000-0000-0000-0000000000f1', td(-13), 'approved', null),
  ('00000000-0000-0000-0000-0000000000a3', '00000000-0000-0000-0000-0000000000f1', td(-13), 'pending',  '00000000-0000-0000-0000-000000000012'),
  ('00000000-0000-0000-0000-0000000000a4', gen_random_uuid(),                     td(-13), 'rejected', null),
  ('00000000-0000-0000-0000-0000000000b1', '00000000-0000-0000-0000-0000000000f1', td(-12), 'approved', null);
-- Alice was advance-paid for the locked period (was 9/19–10/2, paid 10/1).
insert into contractor_payment (staff_id, llc_id, period_start, period_end, pay_date, method, net_amount) values
  ('00000000-0000-0000-0000-0000000000a1', 'LLC-0001', td(-25), td(-12), td(-13), 'check', 1500);
insert into check_register (amount, payee) values (1500, 'Alice Advance');

create table money_before as
  select 'timecard' t, md5(string_agg(x::text, '|' order by x::text)) h from timecard x
  union all select 'contractor_payment', md5(string_agg(x::text, '|' order by x::text)) from contractor_payment x
  union all select 'check_register', md5(string_agg(x::text, '|' order by x::text)) from check_register x
  union all select 'pay_period', md5(string_agg(x::text, '|' order by x::text)) from pay_period x;
create table links_before as select * from timesheet_link;

select proof('setup: tokA and tokT2 were born dead through the live triggers',
             (select count(*) = 2 from timesheet_link where token in ('tokA','tokT2') and valid_until < now()));

-- ── P1  EXECUTE grants, as written by the migration ──────────────────────────
-- Expect exactly authenticated + service_role on the two public functions, and
-- NO grantee on the helper (owner only). PUBLIC must not appear.
create table acl as
select p.proname,
       coalesce(string_agg(case when a.grantee = 0 then 'PUBLIC' else pg_get_userbyid(a.grantee) end, ',' order by 1)
                filter (where a.grantee <> p.proowner and a.privilege_type = 'EXECUTE'), '') as grantees
  from pg_proc p
  left join lateral aclexplode(p.proacl) a on true
 where p.proname in ('extend_timesheet_links', 'preview_extend_timesheet_links', '_timesheet_link_extend_plan')
 group by p.proname, p.proowner;
select proof('P1 grants: extend_timesheet_links -> authenticated,service_role',
             (select grantees = 'authenticated,service_role' from acl where proname = 'extend_timesheet_links'),
             (select grantees from acl where proname = 'extend_timesheet_links'));
select proof('P1 grants: preview_extend_timesheet_links -> authenticated,service_role',
             (select grantees = 'authenticated,service_role' from acl where proname = 'preview_extend_timesheet_links'),
             (select grantees from acl where proname = 'preview_extend_timesheet_links'));
select proof('P1 grants: _timesheet_link_extend_plan -> nobody',
             (select grantees = '' from acl where proname = '_timesheet_link_extend_plan'),
             (select grantees from acl where proname = '_timesheet_link_extend_plan'));

-- ── P2  anon cannot call anything (42501 insufficient_privilege) ─────────────
set role anon;
select proof('P2 anon: extend refused 42501',
  sqlstate_of($q$select * from extend_timesheet_links(array['00000000-0000-0000-0000-00000000000a']::uuid[], now() + interval '3 days', 'anon try')$q$) = '42501');
select proof('P2 anon: preview refused 42501',
  sqlstate_of($q$select * from preview_extend_timesheet_links(array['00000000-0000-0000-0000-00000000000a']::uuid[])$q$) = '42501');
select proof('P2 anon: helper refused 42501',
  sqlstate_of($q$select * from _timesheet_link_extend_plan(array['00000000-0000-0000-0000-00000000000a']::uuid[])$q$) = '42501');
reset role;

-- ── P3  authenticated NON-finance user gets 42501 from both functions ────────
set role authenticated;
set request.jwt.claim.sub = '00000000-0000-0000-0000-00000000c001';
select proof('P3 non-finance: extend refused 42501',
  sqlstate_of($q$select * from extend_timesheet_links(array['00000000-0000-0000-0000-00000000000a']::uuid[], now() + interval '3 days', 'should fail')$q$) = '42501');
select proof('P3 non-finance: preview refused 42501',
  sqlstate_of($q$select * from preview_extend_timesheet_links(array['00000000-0000-0000-0000-00000000000a']::uuid[])$q$) = '42501');
select proof('P3 authenticated: helper not callable directly (42501)',
  sqlstate_of($q$select * from _timesheet_link_extend_plan(array['00000000-0000-0000-0000-00000000000a']::uuid[])$q$) = '42501');
reset role;
select proof('P3 refusals wrote nothing', (select count(*) = 0 from audit_log));

-- ── P4  bad inputs refused (finance user) ────────────────────────────────────
set role authenticated;
set request.jwt.claim.sub = '00000000-0000-0000-0000-00000000f001';
select proof('P4 past date refused',
  sqlstate_of($q$select * from extend_timesheet_links(array['00000000-0000-0000-0000-00000000000a']::uuid[], now() - interval '1 hour', 'past date')$q$) = '22023');
select proof('P4 more than 14 days refused',
  sqlstate_of($q$select * from extend_timesheet_links(array['00000000-0000-0000-0000-00000000000a']::uuid[], now() + interval '15 days', 'too far')$q$) = '22023');
select proof('P4 blank reason refused',
  sqlstate_of($q$select * from extend_timesheet_links(array['00000000-0000-0000-0000-00000000000a']::uuid[], now() + interval '3 days', '  ')$q$) = '22023');
reset role;
select proof('P4 refusals wrote nothing', (select count(*) = 0 from audit_log)
  and not exists (select 1 from timesheet_link t join links_before b using (id) where t.valid_until is distinct from b.valid_until));

-- ── P5  finance user CAN call preview (read-only) as authenticated ───────────
set role authenticated;
set request.jwt.claim.sub = '00000000-0000-0000-0000-00000000f001';
create temp table pv as
  select * from preview_extend_timesheet_links(array[
    '00000000-0000-0000-0000-00000000000a','00000000-0000-0000-0000-00000000000b','00000000-0000-0000-0000-00000000000c',
    '00000000-0000-0000-0000-00000000000d','00000000-0000-0000-0000-00000000000e','00000000-0000-0000-0000-00000000000f',
    '00000000-0000-0000-0000-000000000011','00000000-0000-0000-0000-000000000012','00000000-0000-0000-0000-000000000013',
    '00000000-0000-0000-0000-000000000014','00000000-0000-0000-0000-000000000999']::uuid[]);
reset role;
select proof('P5 finance preview: one row per shift (11)', (select count(*) = 11 from pv));
select proof('P5 preview plans', (select string_agg(coalesce(caregiver_name,'?') || '=' || plan, ' ' order by caregiver_name nulls last, service_date) from pv)
  = 'Alice Advance=skip_cancelled Alice Advance=extend Bob Used=skip_used Cara NoLink=create Dee Later=extend Erin NowOnShift=skip_no_issued_link Fay Future=skip_not_ended Rae Rejected=skip_has_timecard Tia TimecardNoLink=skip_has_timecard Tom TimecardWithLink=skip_has_timecard ?=skip_not_found',
  (select string_agg(coalesce(caregiver_name,'?') || '=' || plan, ' ' order by caregiver_name nulls last, service_date) from pv));
select proof('P5 preview flags the advance-paid caregiver', (select bool_and(paid_this_period) from pv where caregiver_name = 'Alice Advance')
  and (select not paid_this_period from pv where caregiver_name = 'Cara NoLink'));
select proof('P5 preview reports the locked period', (select period_status = 'locked' from pv where caregiver_name = 'Cara NoLink'));
select proof('P5 preview wrote nothing', (select count(*) = 0 from audit_log)
  and (select count(*) from timesheet_link) = (select count(*) from links_before));

-- A user with only a TEMPORARY finance_access_grant can preview too.
set role authenticated;
set request.jwt.claim.sub = '00000000-0000-0000-0000-00000000f002';
select proof('P5 temporary-grant user can preview',
  sqlstate_of($q$select * from preview_extend_timesheet_links(array['00000000-0000-0000-0000-00000000000a']::uuid[])$q$) = '00000');
reset role;

-- ── P6  finance user CAN extend, as authenticated ────────────────────────────
set role authenticated;
set request.jwt.claim.sub = '00000000-0000-0000-0000-00000000f001';
create temp table res as
  select * from extend_timesheet_links(array[
    '00000000-0000-0000-0000-00000000000a','00000000-0000-0000-0000-00000000000b','00000000-0000-0000-0000-00000000000c',
    '00000000-0000-0000-0000-00000000000d','00000000-0000-0000-0000-00000000000e','00000000-0000-0000-0000-00000000000f',
    '00000000-0000-0000-0000-000000000011','00000000-0000-0000-0000-000000000012','00000000-0000-0000-0000-000000000013',
    '00000000-0000-0000-0000-000000000014','00000000-0000-0000-0000-000000000999']::uuid[],
    now() + interval '3 days', 'Resent 10/02 links were born expired');
reset role;
select proof('P6 one result row per shift (11)', (select count(*) = 11 from res));
select proof('P6 results', (select string_agg(coalesce(caregiver_name,'?') || '=' || result, ' ' order by caregiver_name nulls last, service_date) from res)
  = 'Alice Advance=skipped_cancelled Alice Advance=extended Bob Used=skipped_used Cara NoLink=created Dee Later=skipped_already_later Erin NowOnShift=skipped_no_issued_link Fay Future=skipped_not_ended Rae Rejected=skipped_has_timecard Tia TimecardNoLink=skipped_has_timecard Tom TimecardWithLink=skipped_has_timecard ?=skipped_not_found',
  (select string_agg(coalesce(caregiver_name,'?') || '=' || result, ' ' order by caregiver_name nulls last, service_date) from res));

-- Extending works: tokA is live until the new deadline and was not re-sent.
select proof('P6 extend: tokA live, ~3 days out, sent_at untouched',
  (select valid_until > now() + interval '2 days' and sent_at = (select sent_at from links_before where token = 'tokA')
     from timesheet_link where token = 'tokA'));
-- Used links skipped: both links on the used shift untouched.
select proof('P6 used: both links on the used shift untouched',
  not exists (select 1 from timesheet_link t join links_before b using (id)
               where b.token in ('tokB-used','tokB-issued') and (t.valid_until, t.status) is distinct from (b.valid_until, b.status)));
-- No-link shift gets a link that is live.
select proof('P6 create: shift C has exactly one link, issued, live, never sent, identity from the board',
  (select count(*) = 1 and bool_and(tl.status = 'issued' and tl.valid_until > now() + interval '2 days' and tl.sent_at is null
                                    and tl.staff_id = sa.staff_id and tl.facility_id = sa.facility_id and tl.llc_id = 'LLC-0001'
                                    and length(tl.token) = 40)
     from timesheet_link tl join schedule_assignment sa on sa.id = tl.schedule_assignment_id
    where sa.id = '00000000-0000-0000-0000-00000000000c'));
-- Wrong link never revived; never shortened.
select proof('P6 previous caregiver''s link (tokE) not revived',
  (select valid_until < now() from timesheet_link where token = 'tokE'));
select proof('P6 tokD not shortened', (select t.valid_until = b.valid_until from timesheet_link t join links_before b using (id) where t.token = 'tokD'));

-- Timecard proofs: no link created, none extended, for any timecard status/home.
select proof('P7 timecard (approved, no link): NO link created',
  not exists (select 1 from timesheet_link where schedule_assignment_id = '00000000-0000-0000-0000-000000000011'));
select proof('P7 timecard (pending, has dead link): link NOT extended',
  (select t.valid_until = b.valid_until and t.valid_until < now() from timesheet_link t join links_before b using (id) where t.token = 'tokT2'));
select proof('P7 timecard (rejected, other home): NO link created',
  not exists (select 1 from timesheet_link where schedule_assignment_id = '00000000-0000-0000-0000-000000000013'));
select proof('P7 shift not ended: NO link created',
  not exists (select 1 from timesheet_link where schedule_assignment_id = '00000000-0000-0000-0000-000000000014'));
select proof('P7 no shift ends up with two live links',
  not exists (select schedule_assignment_id from timesheet_link where status = 'issued' and valid_until > now()
               group by 1 having count(*) > 1));

-- Audit: one row per link touched, with who / old / new / reason.
select proof('P8 audit: exactly 2 rows (A extended, C created)', (select count(*) = 2 from audit_log));
select proof('P8 audit rows carry actor, old/new expiry and reason',
  (select bool_and(actor_id = '00000000-0000-0000-0000-00000000f001' and actor_email = 'esther@example.test'
                   and field_changes ? 'valid_until' and (field_changes->'valid_until') ? 'new'
                   and notes = 'Resent 10/02 links were born expired')
     from audit_log));
select proof('P8 audit old expiry recorded for the extended link',
  (select count(*) = 1 and bool_and((field_changes->'valid_until'->>'old')::timestamptz = (select valid_until from links_before where token = 'tokA'))
     from audit_log where action = 'timesheet_link_extend'));

-- Money and payroll tables unchanged.
select proof('P9 money tables unchanged (timecard, contractor_payment, check_register, pay_period)',
  not exists (select 1 from money_before b join (
      select 'timecard' t, md5(string_agg(x::text, '|' order by x::text)) h from timecard x
      union all select 'contractor_payment', md5(string_agg(x::text, '|' order by x::text)) from contractor_payment x
      union all select 'check_register', md5(string_agg(x::text, '|' order by x::text)) from check_register x
      union all select 'pay_period', md5(string_agg(x::text, '|' order by x::text)) from pay_period x) a
    on a.t = b.t where a.h is distinct from b.h));

-- Re-running with an EARLIER deadline never shortens and writes no audit row.
set role authenticated;
set request.jwt.claim.sub = '00000000-0000-0000-0000-00000000f001';
create temp table res2 as
  select * from extend_timesheet_links(array['00000000-0000-0000-0000-00000000000a']::uuid[], now() + interval '1 day', 'try to shorten');
reset role;
select proof('P10 earlier deadline: skipped_already_later, no new audit row',
  (select bool_and(result = 'skipped_already_later') from res2) and (select count(*) = 2 from audit_log));

-- service_role holds EXECUTE but has no auth.uid(), so has_finance_access() is
-- false and it is refused like any non-finance caller.
set role service_role;
reset request.jwt.claim.sub;
select proof('P11 service_role (no user): refused 42501 by the finance check',
  sqlstate_of($q$select * from preview_extend_timesheet_links(array['00000000-0000-0000-0000-00000000000a']::uuid[])$q$) = '42501');
reset role;

-- ── Report ──────────────────────────────────────────────────────────────────
\o
select n, case when ok then 'PASS' else 'FAIL' end as result, name, detail from proof_result order by n;
do $$
declare v_total int; v_ok int;
begin
  select count(*), count(*) filter (where ok) into v_total, v_ok from proof_result;
  if v_ok <> v_total then
    raise exception 'extend_timesheet_links proofs: % of % FAILED', v_total - v_ok, v_total;
  end if;
  raise warning 'extend_timesheet_links proofs: %/% passed', v_ok, v_total;
end $$;
