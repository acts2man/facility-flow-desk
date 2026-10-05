-- Behaviour proofs for extend_timesheet_links / preview_extend_timesheet_links.
-- Proof 1 and 2 print EXPECTED errors (refusals). Everything else must succeed,
-- and the DO block at the end RAISEs if any outcome is wrong.
\set ON_ERROR_STOP 0
\pset footer off
-- ── Seed ────────────────────────────────────────────────────────────────────
insert into user_profile (id, email, first_name, last_name, role, department) values
  ('00000000-0000-0000-0000-00000000f001', 'esther@example.test', 'Finance', 'User', 'accounting_manager', 'accounting'),
  ('00000000-0000-0000-0000-00000000c001', 'cg@example.test',     'Not',     'Finance', 'caregiver', 'placement');
insert into llc values ('LLC-0001', 'Test LLC');
insert into facility (id, display_name, llc_id) values ('00000000-0000-0000-0000-0000000000f1', '#2 Test Home', 'LLC-0001'),
                                                       ('00000000-0000-0000-0000-0000000000f2', '#9 No-LLC Home', null);
insert into staff (id, first_name, last_name) values
  ('00000000-0000-0000-0000-0000000000a1', 'Alice', 'Advance'),
  ('00000000-0000-0000-0000-0000000000b1', 'Bob',   'Used'),
  ('00000000-0000-0000-0000-0000000000c1', 'Cara',  'NoLink'),
  ('00000000-0000-0000-0000-0000000000d1', 'Dee',   'Later'),
  ('00000000-0000-0000-0000-0000000000e1', 'Eve',   'WasOnShift'),
  ('00000000-0000-0000-0000-0000000000e2', 'Erin',  'NowOnShift');
-- The real periods: 9/19–10/2 locked at 10/4 06:59 PT; 10/3–10/16 open.
insert into pay_period (period_start, period_end, lock_at, status, pay_date) values
  ('2026-09-19', '2026-10-02', '2026-10-04 06:59-07', 'locked', '2026-10-09'),
  ('2026-10-03', '2026-10-16', '2026-10-18 06:59-07', 'open',   '2026-10-23');
insert into schedule_assignment (id, staff_id, facility_id, service_date, shift_start, shift_end, status) values
  ('00000000-0000-0000-0000-00000000000a', '00000000-0000-0000-0000-0000000000a1', '00000000-0000-0000-0000-0000000000f1', '2026-10-02', '2026-10-02 07:00-07', '2026-10-03 06:59-07', 'scheduled'),
  ('00000000-0000-0000-0000-00000000000b', '00000000-0000-0000-0000-0000000000b1', '00000000-0000-0000-0000-0000000000f1', '2026-10-02', '2026-10-02 07:00-07', '2026-10-03 06:59-07', 'scheduled'),
  ('00000000-0000-0000-0000-00000000000c', '00000000-0000-0000-0000-0000000000c1', '00000000-0000-0000-0000-0000000000f1', '2026-10-01', '2026-10-01 07:00-07', '2026-10-02 06:59-07', 'scheduled'),
  ('00000000-0000-0000-0000-00000000000d', '00000000-0000-0000-0000-0000000000d1', '00000000-0000-0000-0000-0000000000f1', '2026-10-04', '2026-10-04 07:00-07', '2026-10-05 06:59-07', 'scheduled'),
  ('00000000-0000-0000-0000-00000000000e', '00000000-0000-0000-0000-0000000000e1', '00000000-0000-0000-0000-0000000000f1', '2026-10-01', '2026-10-01 07:00-07', '2026-10-02 06:59-07', 'scheduled'),
  ('00000000-0000-0000-0000-00000000000f', '00000000-0000-0000-0000-0000000000a1', '00000000-0000-0000-0000-0000000000f1', '2026-09-30', '2026-09-30 07:00-07', '2026-10-01 06:59-07', 'cancelled');

-- Links go in through the LIVE triggers, exactly as "Resend link" inserts them.
insert into timesheet_link (token, schedule_assignment_id, staff_id, facility_id, llc_id, valid_from, valid_until, status, sent_at) values
  ('tokA', '00000000-0000-0000-0000-00000000000a', '00000000-0000-0000-0000-0000000000a1', '00000000-0000-0000-0000-0000000000f1', 'LLC-0001', now(), now(), 'issued', now()),
  ('tokB-used',   '00000000-0000-0000-0000-00000000000b', '00000000-0000-0000-0000-0000000000b1', '00000000-0000-0000-0000-0000000000f1', 'LLC-0001', now(), now(), 'used', now()),
  ('tokB-issued', '00000000-0000-0000-0000-00000000000b', '00000000-0000-0000-0000-0000000000b1', '00000000-0000-0000-0000-0000000000f1', 'LLC-0001', now(), now(), 'issued', now()),
  ('tokD', '00000000-0000-0000-0000-00000000000d', '00000000-0000-0000-0000-0000000000d1', '00000000-0000-0000-0000-0000000000f1', 'LLC-0001', now(), now(), 'issued', now()),
  ('tokE', '00000000-0000-0000-0000-00000000000e', '00000000-0000-0000-0000-0000000000e1', '00000000-0000-0000-0000-0000000000f1', 'LLC-0001', now(), now(), 'issued', now());
-- Shift E is then reassigned on the board: Eve's link is now someone else's.
update schedule_assignment set staff_id = '00000000-0000-0000-0000-0000000000e2' where id = '00000000-0000-0000-0000-00000000000e';

-- Alice was advance-paid for 9/19–10/2. Plus one row in each other money table.
insert into contractor_payment (staff_id, llc_id, period_start, period_end, pay_date, method, net_amount) values
  ('00000000-0000-0000-0000-0000000000a1', 'LLC-0001', '2026-09-19', '2026-10-02', '2026-10-01', 'check', 1500);
insert into timecard (staff_id, facility_id, work_date, status) values ('00000000-0000-0000-0000-0000000000b1', '00000000-0000-0000-0000-0000000000f1', '2026-10-02', 'approved');
insert into check_register (amount, payee) values (1500, 'Alice Advance');

\echo '== BEFORE: what the live triggers gave each link (A, B-issued were born dead) =='
select token, status, valid_until, valid_until < now() as dead from timesheet_link order by token;

create temp table money_before as
  select 'timecard' t, md5(string_agg(x::text, '|' order by x::text)) h from timecard x
  union all select 'contractor_payment', md5(string_agg(x::text, '|' order by x::text)) from contractor_payment x
  union all select 'check_register', md5(string_agg(x::text, '|' order by x::text)) from check_register x;
grant select on money_before to authenticated;

-- ── PROOF 1: a non-finance user is refused (both functions) ──────────────────
\echo '== PROOF 1: non-finance user =='
set role authenticated;
set request.jwt.claim.sub = '00000000-0000-0000-0000-00000000c001';
select * from extend_timesheet_links(array['00000000-0000-0000-0000-00000000000a']::uuid[], now() + interval '3 days', 'should fail');
select * from preview_extend_timesheet_links(array['00000000-0000-0000-0000-00000000000a']::uuid[]);
\echo '-- and the internal plan function is not callable at all:'
select * from _timesheet_link_extend_plan(array['00000000-0000-0000-0000-00000000000a']::uuid[]);

-- ── PROOF 2: past date / too far out / no reason are refused ────────────────
\echo '== PROOF 2: finance user, bad inputs =='
set request.jwt.claim.sub = '00000000-0000-0000-0000-00000000f001';
select * from extend_timesheet_links(array['00000000-0000-0000-0000-00000000000a']::uuid[], now() - interval '1 hour', 'past date');
select * from extend_timesheet_links(array['00000000-0000-0000-0000-00000000000a']::uuid[], now() + interval '15 days', 'too far');
select * from extend_timesheet_links(array['00000000-0000-0000-0000-00000000000a']::uuid[], now() + interval '3 days', '  ');
\echo '-- nothing changed by the refused calls:'
select count(*) as audit_rows from audit_log;

-- ── PREVIEW ─────────────────────────────────────────────────────────────────
\echo '== PREVIEW (read-only) =='
select caregiver_name, service_date, plan, old_valid_until, period_status, period_lock_at, paid_this_period, paid_total
  from preview_extend_timesheet_links(array[
    '00000000-0000-0000-0000-00000000000a','00000000-0000-0000-0000-00000000000b','00000000-0000-0000-0000-00000000000c',
    '00000000-0000-0000-0000-00000000000d','00000000-0000-0000-0000-00000000000e','00000000-0000-0000-0000-00000000000f',
    '00000000-0000-0000-0000-000000000999']::uuid[]);
select count(*) as audit_rows_after_preview from audit_log;

-- ── PROOFS 3-5: extend, skip used, create-for-no-link ───────────────────────
\echo '== EXTEND to now()+3 days =='
select caregiver_name, result, link_count, old_valid_until, new_valid_until, paid_this_period, message
  from extend_timesheet_links(array[
    '00000000-0000-0000-0000-00000000000a','00000000-0000-0000-0000-00000000000b','00000000-0000-0000-0000-00000000000c',
    '00000000-0000-0000-0000-00000000000d','00000000-0000-0000-0000-00000000000e','00000000-0000-0000-0000-00000000000f',
    '00000000-0000-0000-0000-000000000999']::uuid[],
    now() + interval '3 days', 'Resent 10/02 links were born expired');
reset role;

\echo '== PROOF 3: extending a link works (tokA now live) | PROOF 4: used links skipped (tokB-used and its sibling untouched) | E (someone else''s link) untouched =='
select token, status, valid_until, valid_until > now() as live, sent_at is null as never_sent from timesheet_link order by created_at, token;
\echo '== PROOF 5: shift C had no link -> got one, live, issued, staff/facility/llc from the board =='
select tl.status, tl.valid_until > now() as live, tl.staff_id = sa.staff_id as staff_ok, tl.facility_id = sa.facility_id as fac_ok,
       tl.llc_id, length(tl.token) as token_len, tl.sent_at
  from timesheet_link tl join schedule_assignment sa on sa.id = tl.schedule_assignment_id
 where sa.id = '00000000-0000-0000-0000-00000000000c';

\echo '== AUDIT: one row per link touched =='
select actor_email, actor_name, action, entity_type, field_changes->'valid_until' as valid_until, notes from audit_log order by action;

\echo '== PROOF 6: money tables unchanged =='
select b.t, b.h = a.h as unchanged from money_before b join (
  select 'timecard' t, md5(string_agg(x::text, '|' order by x::text)) h from timecard x
  union all select 'contractor_payment', md5(string_agg(x::text, '|' order by x::text)) from contractor_payment x
  union all select 'check_register', md5(string_agg(x::text, '|' order by x::text)) from check_register x) a on a.t = b.t;

\echo '== Never shortens: re-run with an EARLIER deadline =='
set role authenticated;
set request.jwt.claim.sub = '00000000-0000-0000-0000-00000000f001';
select caregiver_name, result, old_valid_until, new_valid_until
  from extend_timesheet_links(array['00000000-0000-0000-0000-00000000000a']::uuid[], now() + interval '1 day', 'try to shorten');
reset role;

-- ── Hard assertions ─────────────────────────────────────────────────────────
\set ON_ERROR_STOP 1
do $$
declare v int;
begin
  -- extended
  select count(*) into v from timesheet_link where token = 'tokA' and valid_until > now() + interval '2 days';
  if v <> 1 then raise exception 'FAIL: tokA was not extended'; end if;
  -- used shift skipped whole
  select count(*) into v from timesheet_link where token in ('tokB-used','tokB-issued') and valid_until > now();
  if v <> 0 then raise exception 'FAIL: a link on the used shift was touched'; end if;
  -- someone else's link not revived
  select count(*) into v from timesheet_link where token = 'tokE' and valid_until > now();
  if v <> 0 then raise exception 'FAIL: stale-identity link was revived'; end if;
  -- created for no-link shift, live, never sent
  select count(*) into v from timesheet_link
   where schedule_assignment_id = '00000000-0000-0000-0000-00000000000c'
     and status = 'issued' and valid_until > now() + interval '2 days' and sent_at is null;
  if v <> 1 then raise exception 'FAIL: no live link created for shift C'; end if;
  -- never shortened
  select count(*) into v from timesheet_link where token = 'tokD' and valid_until = '2026-10-18 06:59-07';
  if v <> 1 then raise exception 'FAIL: tokD changed'; end if;
  -- one audit row per link touched (A extended, C created; the shorten attempt wrote none)
  select count(*) into v from audit_log;
  if v <> 2 then raise exception 'FAIL: expected 2 audit rows, got %', v; end if;
  -- money tables unchanged
  if exists (select 1 from money_before b join (
      select 'timecard' t, md5(string_agg(x::text, '|' order by x::text)) h from timecard x
      union all select 'contractor_payment', md5(string_agg(x::text, '|' order by x::text)) from contractor_payment x
      union all select 'check_register', md5(string_agg(x::text, '|' order by x::text)) from check_register x) a
      on a.t = b.t where a.h is distinct from b.h) then
    raise exception 'FAIL: a money table changed';
  end if;
  raise notice 'ALL ASSERTIONS PASSED';
end $$;
