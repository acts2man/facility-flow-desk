-- Behaviour checks for 20261223050000_approval_regarding_and_holiday_pay.sql. Runs after 00_fixture.sql and the migration.
-- Every check writes one row to chk_out; the runner prints them and fails on any FAIL.
create table public.chk_out (ord serial, name text, pass boolean, detail text);
grant insert, select on public.chk_out to authenticated; grant usage on sequence public.chk_out_ord_seq to authenticated;
create or replace function public.chk(p_name text, p_pass boolean, p_detail text default null) returns void language sql as $$
  insert into public.chk_out (name, pass, detail) values (p_name, coalesce(p_pass, false), p_detail) $$;
grant execute on function public.chk(text, boolean, text) to authenticated;

-- People: E exec, HD home director, A accountant, B backup accountant (placement + accounting_manager), TL team lead
-- (requester), O placement agent, OM office manager (payroll tier).
insert into user_profile (id, email, display_name) values
 ('00000000-0000-0000-0000-0000000000e1','e@x','Exec One'),
 ('00000000-0000-0000-0000-0000000000d1','hd@x','Home Dir'),
 ('00000000-0000-0000-0000-0000000000a1','a@x','Acct'),
 ('00000000-0000-0000-0000-0000000000b1','b@x','Backup Acct'),
 ('00000000-0000-0000-0000-0000000000c1','tl@x','Team Lead'),
 ('00000000-0000-0000-0000-0000000000f1','o@x','Placement'),
 ('00000000-0000-0000-0000-0000000000f2','om@x','Office Mgr');
insert into user_profile (id, email, display_name, is_active) values ('00000000-0000-0000-0000-0000000000a2','a2@x','Old Acct', false);
insert into functional_assignment (user_email, assigned_role, additional_roles) values
 ('e@x','executive_director','[]'),('hd@x','home_director','[]'),('a@x','accounting_manager','[]'),
 ('b@x','placement_agent','["accounting_manager"]'),('tl@x','compliance_manager','[]'),('o@x','placement_agent','[]'),
 ('om@x','office_manager','[]'),('a2@x','accounting_manager','[]');
insert into facility values ('00000000-0000-0000-0000-00000000f001','#1 Home','LLC-1'), ('00000000-0000-0000-0000-00000000f002','#2 Home', null);
insert into staff values
 ('00000000-0000-0000-0000-000000005001','Cg','One',180,'daily'),
 ('00000000-0000-0000-0000-000000005002','Cg','Hourly',20,'hourly'),
 ('00000000-0000-0000-0000-000000005003','Cg','NoRate',null,null),
 ('00000000-0000-0000-0000-000000005004','Cg','High',300,'daily');
-- A home-specific rate for S1 at home 1: 190 (wins over the default 180).
insert into staff_role_assignment (staff_id, facility_id, status, pay_rate, pay_rate_type) values
 ('00000000-0000-0000-0000-000000005001','00000000-0000-0000-0000-00000000f001','active',190,'daily');

insert into timecard (id, staff_id, facility_id, work_date, status, pay_days) values
 ('00000000-0000-0000-0000-0000000c0001','00000000-0000-0000-0000-000000005001','00000000-0000-0000-0000-00000000f001','2026-12-25','approved',1),
 ('00000000-0000-0000-0000-0000000c0002','00000000-0000-0000-0000-000000005001','00000000-0000-0000-0000-00000000f001','2026-12-26','pending',2),
 ('00000000-0000-0000-0000-0000000c0003','00000000-0000-0000-0000-000000005001','00000000-0000-0000-0000-00000000f001','2026-12-27','approved',1),
 ('00000000-0000-0000-0000-0000000c0004','00000000-0000-0000-0000-000000005002','00000000-0000-0000-0000-00000000f001','2026-12-25','approved',1),
 ('00000000-0000-0000-0000-0000000c0005','00000000-0000-0000-0000-000000005004','00000000-0000-0000-0000-00000000f001','2026-12-25','approved',1),
 ('00000000-0000-0000-0000-0000000c0006','00000000-0000-0000-0000-000000005003','00000000-0000-0000-0000-00000000f001','2026-12-25','approved',1);

-- ── CHECK constraints ──
do $$ begin
  begin insert into task (task_type, approval_category, approval_day_rate, approval_pay_dates) values ('approval_request','holiday_pay',250,'{2026-12-25}');
        perform chk('day pay without a worker is refused', false); exception when check_violation then perform chk('day pay without a worker is refused', true); end;
  begin insert into task (task_type, approval_category, approval_day_rate, approval_pay_dates, regarding_kind, regarding_staff_id)
        values ('approval_request','holiday_pay',250, (select array_agg(d::date) from generate_series('2026-12-01'::date,'2026-12-15','1 day') d), 'caregiver','00000000-0000-0000-0000-000000005001');
        perform chk('more than 14 dates is refused', false); exception when check_violation then perform chk('more than 14 dates is refused', true); end;
  begin insert into task (task_type, regarding_kind, regarding_user_id) values ('approval_request','caregiver','00000000-0000-0000-0000-0000000000e1');
        perform chk('a login link needs kind leadership', false); exception when check_violation then perform chk('a login link needs kind leadership', true); end;
  begin insert into task (task_type, approval_category, approval_day_rate, approval_pay_dates, regarding_kind, regarding_staff_id)
        values ('task','holiday_pay',250,'{2026-12-25}','caregiver','00000000-0000-0000-0000-000000005001');
        perform chk('day pay only on an approval request', false); exception when check_violation then perform chk('day pay only on an approval request', true); end;
end $$;

-- ── The request: Team Lead asks $250/day for S1 on 12/25 and 12/26 ──
set role authenticated; select set_config('request.uid','00000000-0000-0000-0000-0000000000c1', false);
insert into task (id, title, task_type, status, assigned_to, assigned_by, approval_category, approval_amount, regarding_kind, regarding_staff_id, approval_day_rate, approval_pay_dates)
values ('00000000-0000-0000-0000-00000000aa01','Holiday pay','approval_request','pending','00000000-0000-0000-0000-0000000000c1','00000000-0000-0000-0000-0000000000c1',
        'holiday_pay',500,'caregiver','00000000-0000-0000-0000-000000005001',250,'{2026-12-25,2026-12-26}');
reset role;
select chk('nothing is paid before approval', (select count(*) = 0 from staff_payroll_adjustment));

set role authenticated; select set_config('request.uid','00000000-0000-0000-0000-0000000000c1', false);
select chk('preview before approval: waiting', (select (approval_pay_rate_preview('00000000-0000-0000-0000-00000000aa01')->'dates'->0->>'status') = 'waiting_for_approval'));
reset role;

-- Exec approves.
set role authenticated; select set_config('request.uid','00000000-0000-0000-0000-0000000000e1', false);
update task set status='approved', approved_by='00000000-0000-0000-0000-0000000000e1', closed_at=now() where id='00000000-0000-0000-0000-00000000aa01';
reset role;
select chk('approval adds one adjustment for the approved 12/25 report',
  (select count(*) = 1 from staff_payroll_adjustment where staff_id='00000000-0000-0000-0000-000000005001'));
select chk('amount = (250 - home rate 190) x 1 = 60',
  (select amount = 60 and adjustment_type='addition' and taxable_1099 and llc_id='LLC-1' and service_date='2026-12-25'
          and period_start='2026-12-21' and period_end='2027-01-03' and not applied and approved_by='Exec One'
     from staff_payroll_adjustment where service_date='2026-12-25'));
select chk('12/27 (not in the request) gets nothing', (select count(*) = 0 from staff_payroll_adjustment where service_date='2026-12-27'));

-- The 12/26 report (double shift) is approved later.
update timecard set status='approved' where id='00000000-0000-0000-0000-0000000c0002';
select chk('approving the 12/26 report adds (250-190) x 2 = 120',
  (select amount = 120 from staff_payroll_adjustment where service_date='2026-12-26'));
update timecard set status='paid' where id='00000000-0000-0000-0000-0000000c0002';
select chk('approved -> paid adds nothing', (select count(*) = 2 from staff_payroll_adjustment));

-- Idempotent: the payroll seat runs it again.
set role authenticated; select set_config('request.uid','00000000-0000-0000-0000-0000000000f2', false);
select chk('payroll dry run changes nothing', (select (approval_pay_rate_apply('00000000-0000-0000-0000-00000000aa01', true)->'rows'->0->>'action') = 'already_applied'));
select approval_pay_rate_apply('00000000-0000-0000-0000-00000000aa01', false);
reset role;
select chk('a second real run pays nothing more', (select count(*) = 2 and sum(amount) = 180 from staff_payroll_adjustment));

-- Who may run it by hand / read the preview.
set role authenticated; select set_config('request.uid','00000000-0000-0000-0000-0000000000c1', false);
do $$ begin perform approval_pay_rate_apply('00000000-0000-0000-0000-00000000aa01', true); perform chk('team lead cannot run apply', false);
exception when insufficient_privilege then perform chk('team lead cannot run apply', true); end $$;
select chk('requester sees status but no amount',
  (select (p->'dates'->0->>'status') = 'applied' and (p->'dates'->0->'amount') = 'null'::jsonb and (p->'day_rate') = 'null'::jsonb
     from (select approval_pay_rate_preview('00000000-0000-0000-0000-00000000aa01') p) x));
select set_config('request.uid','00000000-0000-0000-0000-0000000000f2', false);
select chk('payroll seat sees the amount', (select (approval_pay_rate_preview('00000000-0000-0000-0000-00000000aa01')->'dates'->0->>'amount')::numeric = 60));
select set_config('request.uid','00000000-0000-0000-0000-0000000000f1', false);
do $$ begin perform approval_pay_rate_preview('00000000-0000-0000-0000-00000000aa01'); perform chk('unrelated placement agent cannot read the preview', false);
exception when insufficient_privilege then perform chk('unrelated placement agent cannot read the preview', true); end $$;
reset role;

-- A second approved request for the same day never pays twice.
insert into task (id, title, task_type, status, assigned_to, assigned_by, approval_category, approval_amount, regarding_kind, regarding_staff_id, approval_day_rate, approval_pay_dates)
values ('00000000-0000-0000-0000-00000000aa02','Dup','approval_request','pending','00000000-0000-0000-0000-0000000000c1','00000000-0000-0000-0000-0000000000c1',
        'holiday_pay',300,'caregiver','00000000-0000-0000-0000-000000005001',300,'{2026-12-25}');
update task set status='approved', approved_by='00000000-0000-0000-0000-0000000000e1' where id='00000000-0000-0000-0000-00000000aa02';
select chk('a second request for 12/25 pays nothing', (select count(*) = 2 and sum(amount) = 180 from staff_payroll_adjustment));

-- The guard: an approved request's pay fields are fixed.
set role authenticated; select set_config('request.uid','00000000-0000-0000-0000-0000000000e1', false);
do $$ begin update task set approval_day_rate = 400 where id='00000000-0000-0000-0000-00000000aa01'; perform chk('approved day rate cannot change', false);
exception when insufficient_privilege then perform chk('approved day rate cannot change', true); end $$;
reset role;

-- Rejecting the 12/25 report before payout takes the adjustment back; approving again puts it back once.
update timecard set status='rejected' where id='00000000-0000-0000-0000-0000000c0001';
select chk('rejecting the report takes back the unpaid adjustment',
  (select count(*) = 0 from staff_payroll_adjustment where service_date='2026-12-25')
  and (select status = 'reversed' from approval_pay_application where timecard_id='00000000-0000-0000-0000-0000000c0001'));
update timecard set status='approved' where id='00000000-0000-0000-0000-0000000c0001';
select chk('approving it again adds it back once', (select count(*) = 1 and sum(amount) = 60 from staff_payroll_adjustment where service_date='2026-12-25'));

-- Paid, then the request is reopened: the paid one is left for review; nothing is deleted.
update staff_payroll_adjustment set applied = true where service_date='2026-12-25';
update task set status='pending', approved_by=null where id='00000000-0000-0000-0000-00000000aa01';
select chk('reopened request: paid 12/25 left and flagged',
  (select count(*) = 1 from staff_payroll_adjustment where service_date='2026-12-25')
  and (select status = 'paid_needs_review' from approval_pay_application where timecard_id='00000000-0000-0000-0000-0000000c0001'));
select chk('reopened request: unpaid 12/26 taken back',
  (select count(*) = 0 from staff_payroll_adjustment where service_date='2026-12-26'));
update task set status='approved', approved_by='00000000-0000-0000-0000-0000000000e1' where id='00000000-0000-0000-0000-00000000aa01';
select chk('re-approved: 12/25 not paid twice, 12/26 back', (select count(*) = 2 and sum(amount) = 180 from staff_payroll_adjustment));

-- Moving or deleting a report takes back its unpaid adjustment.
update timecard set work_date='2026-12-28' where id='00000000-0000-0000-0000-0000000c0002';
select chk('report moved off the date: adjustment taken back', (select count(*) = 0 from staff_payroll_adjustment where service_date='2026-12-26'));
update timecard set work_date='2026-12-26' where id='00000000-0000-0000-0000-0000000c0002';
select chk('moved back: adjustment returns', (select count(*) = 1 from staff_payroll_adjustment where service_date='2026-12-26'));
delete from timecard where id='00000000-0000-0000-0000-0000000c0002';
select chk('report deleted: adjustment taken back, record kept',
  (select count(*) = 0 from staff_payroll_adjustment where service_date='2026-12-26')
  and (select count(*) = 1 from approval_pay_application where status='reversed' and timecard_id is null));

-- Approver role, rate cases.
insert into task (id, title, task_type, status, assigned_to, assigned_by, approval_category, regarding_kind, regarding_staff_id, approval_day_rate, approval_pay_dates, approval_amount)
values ('00000000-0000-0000-0000-00000000aa03','HD-approved','approval_request','pending','00000000-0000-0000-0000-0000000000c1','00000000-0000-0000-0000-0000000000c1','holiday_pay','caregiver','00000000-0000-0000-0000-000000005004',250,'{2026-12-25}',250),
       ('00000000-0000-0000-0000-00000000aa04','Hourly','approval_request','pending','00000000-0000-0000-0000-0000000000c1','00000000-0000-0000-0000-0000000000c1','holiday_pay','caregiver','00000000-0000-0000-0000-000000005002',250,'{2026-12-25}',250),
       ('00000000-0000-0000-0000-00000000aa05','NoRate','approval_request','pending','00000000-0000-0000-0000-0000000000c1','00000000-0000-0000-0000-0000000000c1','holiday_pay','caregiver','00000000-0000-0000-0000-000000005003',250,'{2026-12-25}',250);
update task set status='approved', approved_by='00000000-0000-0000-0000-0000000000d1' where id='00000000-0000-0000-0000-00000000aa03';
select chk('approved by a home director only: no money', (select status = 'not_executive' and adjustment_id is null from approval_pay_application where timecard_id='00000000-0000-0000-0000-0000000c0005'));
update task set status='pending', approved_by=null where id='00000000-0000-0000-0000-00000000aa03';
update task set status='approved', approved_by='00000000-0000-0000-0000-0000000000e1' where id='00000000-0000-0000-0000-00000000aa03';
select chk('usual rate above the approved rate: nothing added', (select status = 'no_difference' and adjustment_id is null from approval_pay_application where timecard_id='00000000-0000-0000-0000-0000000c0005'));
update task set status='approved', approved_by='00000000-0000-0000-0000-0000000000e1' where id in ('00000000-0000-0000-0000-00000000aa04','00000000-0000-0000-0000-00000000aa05');
select chk('hourly worker: nothing added', (select status = 'hourly_rate' from approval_pay_application where timecard_id='00000000-0000-0000-0000-0000000c0004'));
select chk('no usual rate: nothing added', (select status = 'no_usual_rate' from approval_pay_application where timecard_id='00000000-0000-0000-0000-0000000c0006'));
select chk('total money added is still 180 (60 + 120 minus the taken-back 120, plus nothing else) -> 60',
  (select sum(amount) = 60 from staff_payroll_adjustment));

-- A fault inside the engine never blocks saving a time report.
insert into timecard (id, staff_id, facility_id, work_date, status) values
 ('00000000-0000-0000-0000-0000000c0009','00000000-0000-0000-0000-000000005001','00000000-0000-0000-0000-00000000f001','2026-12-26','pending');
delete from pay_cycle_setting;
update timecard set status='approved' where id='00000000-0000-0000-0000-0000000c0009';
select chk('engine fault: the report still saves as approved', (select status = 'approved' from timecard where id='00000000-0000-0000-0000-0000000c0009'));
insert into pay_cycle_setting values (1, '2026-12-07', '23:59');

-- Accountant read of money approvals (role-based, read only).
insert into task (id, title, task_type, status, assigned_to, assigned_by, approval_category, approval_amount)
values ('00000000-0000-0000-0000-00000000bb01','Refund','approval_request','approved','00000000-0000-0000-0000-0000000000c1','00000000-0000-0000-0000-0000000000c1','refund',100),
       ('00000000-0000-0000-0000-00000000bb02','Policy','approval_request','approved','00000000-0000-0000-0000-0000000000c1','00000000-0000-0000-0000-0000000000c1','policy_exception',null),
       ('00000000-0000-0000-0000-00000000bb03','Other $','approval_request','approved','00000000-0000-0000-0000-0000000000c1','00000000-0000-0000-0000-0000000000c1','other',40),
       ('00000000-0000-0000-0000-00000000bb04','Ext','approval_request','pending','00000000-0000-0000-0000-0000000000c1','00000000-0000-0000-0000-0000000000c1','task_extension',null),
       ('00000000-0000-0000-0000-00000000bb05','Plain','task','pending','00000000-0000-0000-0000-0000000000c1','00000000-0000-0000-0000-0000000000c1',null,null);
set role authenticated; select set_config('request.uid','00000000-0000-0000-0000-0000000000a1', false);
select chk('accountant reads the refund approval', exists (select 1 from task where id='00000000-0000-0000-0000-00000000bb01'));
select chk('accountant reads a $ "other" approval', exists (select 1 from task where id='00000000-0000-0000-0000-00000000bb03'));
select chk('accountant reads the holiday pay approval', exists (select 1 from task where id='00000000-0000-0000-0000-00000000aa01'));
select chk('accountant does not read a no-money policy exception', not exists (select 1 from task where id='00000000-0000-0000-0000-00000000bb02'));
select chk('accountant does not read an extension request', not exists (select 1 from task where id='00000000-0000-0000-0000-00000000bb04'));
select chk('accountant does not read an ordinary task', not exists (select 1 from task where id='00000000-0000-0000-0000-00000000bb05'));
with u as (update task set title = 'x' where id='00000000-0000-0000-0000-00000000bb01' returning 1) select chk('accountant cannot change an approval', (select count(*) = 0 from u));
select set_config('request.uid','00000000-0000-0000-0000-0000000000b1', false);
select chk('backup accountant reads the refund approval', exists (select 1 from task where id='00000000-0000-0000-0000-00000000bb01'));
select set_config('request.uid','00000000-0000-0000-0000-0000000000a2', false);
select chk('inactive accountant reads nothing', not exists (select 1 from task where id='00000000-0000-0000-0000-00000000bb01'));
select set_config('request.uid','00000000-0000-0000-0000-0000000000f1', false);
select chk('placement agent does not read the refund approval', not exists (select 1 from task where id='00000000-0000-0000-0000-00000000bb01'));
select set_config('request.uid','00000000-0000-0000-0000-0000000000c1', false);
select chk('requester still reads her own approvals', (select count(*) = 4 from task where id::text like '00000000-0000-0000-0000-00000000bb0%' and task_type='approval_request'));
reset role;

-- ── Review findings: forged approvals, reopen-and-raise, recompute, discarded payout run, two reports a day, overseer ──
insert into staff values ('00000000-0000-0000-0000-000000005005','Cg','Five',200,'daily');
insert into timecard (id, staff_id, facility_id, work_date, status, pay_days) values
 ('00000000-0000-0000-0000-0000000c0051','00000000-0000-0000-0000-000000005005','00000000-0000-0000-0000-00000000f001','2026-12-25','approved',2),
 ('00000000-0000-0000-0000-0000000c0052','00000000-0000-0000-0000-000000005005','00000000-0000-0000-0000-00000000f002','2026-12-25','approved',1);
set role authenticated; select set_config('request.uid','00000000-0000-0000-0000-0000000000c1', false);
do $$ begin
  insert into task (title, task_type, status, approved_by, assigned_to, assigned_by, approval_category, regarding_kind, regarding_staff_id, approval_day_rate, approval_pay_dates)
  values ('Forged','approval_request','approved','00000000-0000-0000-0000-0000000000e1','00000000-0000-0000-0000-0000000000c1','00000000-0000-0000-0000-0000000000c1','holiday_pay','caregiver','00000000-0000-0000-0000-000000005005',900,'{2026-12-25}');
  perform chk('requester cannot insert an already-approved pay request', false);
exception when insufficient_privilege then perform chk('requester cannot insert an already-approved pay request', true); end $$;
insert into task (id, title, task_type, status, assigned_to, assigned_by, approval_category, approval_amount, regarding_kind, regarding_staff_id, approval_day_rate, approval_pay_dates)
values ('00000000-0000-0000-0000-00000000aa06','Five','approval_request','pending','00000000-0000-0000-0000-0000000000c1','00000000-0000-0000-0000-0000000000c1','holiday_pay',100,'caregiver','00000000-0000-0000-0000-000000005005',250,'{2026-12-25}');
do $$ begin
  update task set status='approved', approved_by='00000000-0000-0000-0000-0000000000e1' where id='00000000-0000-0000-0000-00000000aa06';
  perform chk('requester cannot record an executive''s approval', false);
exception when insufficient_privilege then perform chk('requester cannot record an executive''s approval', true); end $$;
reset role;
select chk('forgery attempts added no money', (select count(*) = 0 from staff_payroll_adjustment where staff_id='00000000-0000-0000-0000-000000005005'));

set role authenticated; select set_config('request.uid','00000000-0000-0000-0000-0000000000e1', false);
update task set status='approved', approved_by='00000000-0000-0000-0000-0000000000e1' where id='00000000-0000-0000-0000-00000000aa06';
reset role;
select chk('one premium per worker per day: (250-200) x 2 on the first report, none on the second',
  (select count(*) = 1 and sum(amount) = 100 from staff_payroll_adjustment where staff_id='00000000-0000-0000-0000-000000005005'));

set role authenticated; select set_config('request.uid','00000000-0000-0000-0000-0000000000c1', false);
do $$ begin
  update task set status='pending', approval_day_rate=900 where id='00000000-0000-0000-0000-00000000aa06';
  perform chk('reopen-and-raise is refused', false);
exception when insufficient_privilege then perform chk('reopen-and-raise is refused', true); end $$;
reset role;

update timecard set pay_days = 1 where id='00000000-0000-0000-0000-0000000c0051';
select chk('unpaid adjustment recomputed when pay days change: 50',
  (select count(*) = 1 and sum(amount) = 50 from staff_payroll_adjustment where staff_id='00000000-0000-0000-0000-000000005005'));

-- Paid in a draft run, report rejected (flagged), run discarded (applied back to false): next sync takes it back.
update staff_payroll_adjustment set applied = true where staff_id='00000000-0000-0000-0000-000000005005';
update timecard set status='rejected' where id='00000000-0000-0000-0000-0000000c0051';
select chk('rejected after it went into a run: flagged, kept',
  (select status = 'paid_needs_review' from approval_pay_application where timecard_id='00000000-0000-0000-0000-0000000c0051'));
update staff_payroll_adjustment set applied = false where staff_id='00000000-0000-0000-0000-000000005005';
update timecard set status='rejected', pay_days = 1 where id='00000000-0000-0000-0000-0000000c0051';
select chk('run discarded: the next sync takes the unpaid adjustment back',
  (select count(*) = 0 from staff_payroll_adjustment where staff_id='00000000-0000-0000-0000-000000005005')
  and (select status = 'reversed' from approval_pay_application where timecard_id='00000000-0000-0000-0000-0000000c0051'));

set role authenticated; select set_config('request.uid','00000000-0000-0000-0000-0000000000c1', false);
select set_config('request.overseer','on', false);
select chk('an overseer gets no time-report detail from the preview',
  (select (p->>'hidden')::boolean and jsonb_array_length(p->'dates') = 0 from (select approval_pay_rate_preview('00000000-0000-0000-0000-00000000aa06') p) x));
select set_config('request.overseer','', false);
reset role;

-- ── Second review: un-approving, pay-days cap, a leaver's approval, a discarded run with nothing else touched ──
insert into staff values ('00000000-0000-0000-0000-000000005006','Cg','Six',200,'daily');
insert into timecard (id, staff_id, facility_id, work_date, status, pay_days) values
 ('00000000-0000-0000-0000-0000000c0061','00000000-0000-0000-0000-000000005006','00000000-0000-0000-0000-00000000f001','2026-12-25','approved',1);
insert into task (id, title, task_type, status, assigned_to, assigned_by, approval_category, approval_amount, regarding_kind, regarding_staff_id, approval_day_rate, approval_pay_dates)
values ('00000000-0000-0000-0000-00000000aa07','Six','approval_request','pending','00000000-0000-0000-0000-0000000000c1','00000000-0000-0000-0000-0000000000c1','holiday_pay',50,'caregiver','00000000-0000-0000-0000-000000005006',250,'{2026-12-25}');
set role authenticated; select set_config('request.uid','00000000-0000-0000-0000-0000000000e1', false);
update task set status='approved', approved_by='00000000-0000-0000-0000-0000000000e1' where id='00000000-0000-0000-0000-00000000aa07';
select set_config('request.uid','00000000-0000-0000-0000-0000000000c1', false);
do $$ begin
  update task set status='pending', approved_by=null where id='00000000-0000-0000-0000-00000000aa07';
  perform chk('requester cannot take an approval back (split reopen-then-raise)', false);
exception when insufficient_privilege then perform chk('requester cannot take an approval back (split reopen-then-raise)', true); end $$;
reset role;
select chk('approval still pays 50 after the refused reopen',
  (select sum(amount) = 50 from staff_payroll_adjustment where staff_id='00000000-0000-0000-0000-000000005006'));

update timecard set pay_days = 14 where id='00000000-0000-0000-0000-0000000c0061';
select chk('pay days capped at 2 per report: 14 pays 100, not 700',
  (select count(*) = 1 and sum(amount) = 100 from staff_payroll_adjustment where staff_id='00000000-0000-0000-0000-000000005006'));

update user_profile set is_active = false where id='00000000-0000-0000-0000-0000000000e1';
update timecard set pay_days = 1 where id='00000000-0000-0000-0000-0000000c0061';
select chk('approving executive leaves later: the approval stands (recomputed 50, not cancelled)',
  (select count(*) = 1 and sum(amount) = 50 from staff_payroll_adjustment where staff_id='00000000-0000-0000-0000-000000005006')
  and (select status = 'applied' from approval_pay_application where timecard_id='00000000-0000-0000-0000-0000000c0061'));
update user_profile set is_active = true where id='00000000-0000-0000-0000-0000000000e1';

update staff_payroll_adjustment set applied = true where staff_id='00000000-0000-0000-0000-000000005006';
set role authenticated; select set_config('request.uid','00000000-0000-0000-0000-0000000000e1', false);
update task set status='cancelled' where id='00000000-0000-0000-0000-00000000aa07';
reset role;
select chk('executive cancels after it went into a run: flagged, kept',
  (select status = 'paid_needs_review' from approval_pay_application where timecard_id='00000000-0000-0000-0000-0000000c0061'));
update staff_payroll_adjustment set applied = false where staff_id='00000000-0000-0000-0000-000000005006';
select chk('run discarded, nothing else touched: the adjustment is taken back at once',
  (select count(*) = 0 from staff_payroll_adjustment where staff_id='00000000-0000-0000-0000-000000005006')
  and (select status = 'reversed' from approval_pay_application where timecard_id='00000000-0000-0000-0000-0000000c0061'));

-- Grants.
select chk('anon cannot run the preview', not has_function_privilege('anon','public.approval_pay_rate_preview(uuid)','execute'));
select chk('signed-in logins cannot run the engine directly', not has_function_privilege('authenticated','public.approval_pay_rate_sync(uuid,uuid,boolean)','execute'));
select chk('application table: no client privilege', not has_table_privilege('authenticated','public.approval_pay_application','select'));
select chk('application table: row security on', (select relrowsecurity from pg_class where oid='public.approval_pay_application'::regclass));
