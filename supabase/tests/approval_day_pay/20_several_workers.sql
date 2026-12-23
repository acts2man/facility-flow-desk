-- Checks for 20261223101500_holiday_pay_several_workers.sql (runs after 10_checks.sql, which already passed with it applied).
-- One request, three workers, team lead knows only the TOTAL day pay: the CRM works out each worker's difference.
insert into staff values
 ('00000000-0000-0000-0000-000000005101','W','One',190,'daily'),
 ('00000000-0000-0000-0000-000000005102','W','Two',200,'daily'),
 ('00000000-0000-0000-0000-000000005103','W','Three',170,'daily');
insert into timecard (id, staff_id, facility_id, work_date, status, pay_days) values
 ('00000000-0000-0000-0000-0000000c1011','00000000-0000-0000-0000-000000005101','00000000-0000-0000-0000-00000000f001','2026-12-25','approved',1),
 ('00000000-0000-0000-0000-0000000c1021','00000000-0000-0000-0000-000000005102','00000000-0000-0000-0000-00000000f001','2026-12-25','approved',1),
 ('00000000-0000-0000-0000-0000000c1031','00000000-0000-0000-0000-000000005103','00000000-0000-0000-0000-00000000f001','2026-12-25','approved',1);

do $$ begin
  insert into task (title, task_type, status, assigned_to, assigned_by, approval_category, regarding_kind, regarding_staff_id,
                    approval_day_rate, approval_pay_dates, approval_pay_staff_ids, approval_pay_staff_rates)
  values ('Bad','approval_request','pending','00000000-0000-0000-0000-0000000000c1','00000000-0000-0000-0000-0000000000c1','holiday_pay','caregiver',
          '00000000-0000-0000-0000-000000005101',250,'{2026-12-25}','{00000000-0000-0000-0000-000000005102}','{250,250}');
  perform chk('extra workers and their day pay must pair up', false);
exception when check_violation then perform chk('extra workers and their day pay must pair up', true); end $$;
do $$ begin
  insert into task (title, task_type, status, assigned_to, assigned_by, approval_category, regarding_kind, regarding_staff_id,
                    approval_day_rate, approval_pay_dates, approval_pay_staff_ids, approval_pay_staff_rates)
  values ('Bad2','approval_request','pending','00000000-0000-0000-0000-0000000000c1','00000000-0000-0000-0000-0000000000c1','holiday_pay','caregiver',
          '00000000-0000-0000-0000-000000005101',250,'{2026-12-25}','{00000000-0000-0000-0000-000000005101}','{250}');
  perform chk('the main worker cannot be listed again as an extra', false);
exception when check_violation then perform chk('the main worker cannot be listed again as an extra', true); end $$;

set role authenticated; select set_config('request.uid','00000000-0000-0000-0000-0000000000c1', false);
insert into task (id, title, task_type, status, assigned_to, assigned_by, approval_category, approval_amount, regarding_kind, regarding_staff_id,
                  approval_day_rate, approval_pay_dates, approval_pay_staff_ids, approval_pay_staff_rates)
values ('00000000-0000-0000-0000-00000000ab01','Christmas pay x3','approval_request','pending','00000000-0000-0000-0000-0000000000c1','00000000-0000-0000-0000-0000000000c1',
        'holiday_pay',0,'caregiver','00000000-0000-0000-0000-000000005101',250,'{2026-12-25}',
        '{00000000-0000-0000-0000-000000005102,00000000-0000-0000-0000-000000005103}','{250,300}');
select set_config('request.uid','00000000-0000-0000-0000-0000000000e1', false);
update task set status='approved', approved_by='00000000-0000-0000-0000-0000000000e1' where id='00000000-0000-0000-0000-00000000ab01';
reset role;
select chk('three workers, totals 250/250/300 over usual 190/200/170: premiums 60, 50, 130',
  (select string_agg(amount::text, ',' order by staff_id) = '60.00,50.00,130.00' from staff_payroll_adjustment
    where staff_id in ('00000000-0000-0000-0000-000000005101','00000000-0000-0000-0000-000000005102','00000000-0000-0000-0000-000000005103')),
  (select string_agg(amount::text, ',' order by staff_id) from staff_payroll_adjustment
    where staff_id in ('00000000-0000-0000-0000-000000005101','00000000-0000-0000-0000-000000005102','00000000-0000-0000-0000-000000005103')));
select chk('the application stores each worker''s own total',
  (select string_agg(approved_rate::text, ',' order by staff_id) = '250.00,250.00,300.00' from approval_pay_application
    where task_id='00000000-0000-0000-0000-00000000ab01'));

-- An extra worker's time report filed after the approval is picked up.
insert into staff values ('00000000-0000-0000-0000-000000005104','W','Four',150,'daily');
set role authenticated; select set_config('request.uid','00000000-0000-0000-0000-0000000000c1', false);
do $$ begin
  update task set approval_pay_staff_ids = approval_pay_staff_ids || '00000000-0000-0000-0000-000000005104'::uuid,
                  approval_pay_staff_rates = approval_pay_staff_rates || 250::numeric
   where id='00000000-0000-0000-0000-00000000ab01';
  perform chk('a worker cannot be added to an approved request', false);
exception when insufficient_privilege then perform chk('a worker cannot be added to an approved request', true); end $$;
do $$ begin
  update task set approval_pay_staff_rates = '{900,900}' where id='00000000-0000-0000-0000-00000000ab01';
  perform chk('an extra worker''s total cannot be raised after approval', false);
exception when insufficient_privilege then perform chk('an extra worker''s total cannot be raised after approval', true); end $$;
reset role;
insert into timecard (id, staff_id, facility_id, work_date, status, pay_days) values
 ('00000000-0000-0000-0000-0000000c1032','00000000-0000-0000-0000-000000005103','00000000-0000-0000-0000-00000000f001','2026-12-26','approved',1);
select chk('a date not on the request adds nothing for an extra worker',
  (select count(*) = 1 from staff_payroll_adjustment where staff_id='00000000-0000-0000-0000-000000005103'));
update timecard set status='rejected' where id='00000000-0000-0000-0000-0000000c1021';
select chk('an extra worker''s report rejected: only that worker''s unpaid premium is taken back',
  (select count(*) = 0 from staff_payroll_adjustment where staff_id='00000000-0000-0000-0000-000000005102')
  and (select count(*) = 1 from staff_payroll_adjustment where staff_id='00000000-0000-0000-0000-000000005101')
  and (select count(*) = 1 from staff_payroll_adjustment where staff_id='00000000-0000-0000-0000-000000005103'));
update timecard set status='approved' where id='00000000-0000-0000-0000-0000000c1021';
select chk('re-approved report pays again once (50)',
  (select count(*) = 1 and sum(amount) = 50 from staff_payroll_adjustment where staff_id='00000000-0000-0000-0000-000000005102'));
select chk('idempotent: a re-run adds nothing',
  (select (r->'rows') is not null from (select approval_pay_rate_sync('00000000-0000-0000-0000-00000000ab01') r) x)
  and (select count(*) = 3 from staff_payroll_adjustment
        where staff_id in ('00000000-0000-0000-0000-000000005101','00000000-0000-0000-0000-000000005102','00000000-0000-0000-0000-000000005103')));

set role authenticated; select set_config('request.uid','00000000-0000-0000-0000-0000000000f2', false);
select chk('preview lists all three workers with their totals, one row per worker per date',
  (select jsonb_array_length(p->'workers') = 3 and jsonb_array_length(p->'dates') = 3
          and (p->'workers'->2->>'day_rate')::numeric = 300
     from (select approval_pay_rate_preview('00000000-0000-0000-0000-00000000ab01') p) x));
reset role;

-- A time report moved between two workers on the same request (independent review, blocker).
-- Case A: W1's report moved to W3, who already has a premium that day -> W1's premium taken back, W3 still paid once.
update timecard set staff_id='00000000-0000-0000-0000-000000005103' where id='00000000-0000-0000-0000-0000000c1011';
select chk('moved report: old worker''s unpaid premium taken back',
  (select count(*) = 0 from staff_payroll_adjustment where staff_id='00000000-0000-0000-0000-000000005101'),
  (select count(*)::text from staff_payroll_adjustment where staff_id='00000000-0000-0000-0000-000000005101'));
select chk('moved report: new worker still paid exactly once (130)',
  (select count(*) = 1 and sum(amount) = 130 from staff_payroll_adjustment where staff_id='00000000-0000-0000-0000-000000005103'));
-- Case B: W2's own report rejected, the moved report goes to W2, then W2's own report is re-approved -> W2 paid once.
update timecard set status='rejected' where id='00000000-0000-0000-0000-0000000c1021';
update timecard set staff_id='00000000-0000-0000-0000-000000005102' where id='00000000-0000-0000-0000-0000000c1011';
update timecard set status='approved' where id='00000000-0000-0000-0000-0000000c1021';
select chk('report moved onto a worker who is also on the request: one premium for that day, not two',
  (select count(*) = 1 and sum(amount) = 50 from staff_payroll_adjustment where staff_id='00000000-0000-0000-0000-000000005102'),
  (select string_agg(amount::text, ',') from staff_payroll_adjustment where staff_id='00000000-0000-0000-0000-000000005102'));
select chk('application rows follow the report''s current worker',
  (select staff_id = '00000000-0000-0000-0000-000000005102' from approval_pay_application where timecard_id='00000000-0000-0000-0000-0000000c1011'));
-- A paid premium whose report moves is flagged, never paid twice.
update staff_payroll_adjustment set applied = true where staff_id='00000000-0000-0000-0000-000000005103';
update timecard set staff_id='00000000-0000-0000-0000-000000005101' where id='00000000-0000-0000-0000-0000000c1031';
select chk('paid premium, report moved: flagged for review, nothing new paid to the new worker',
  (select status = 'paid_needs_review' from approval_pay_application where timecard_id='00000000-0000-0000-0000-0000000c1031')
  and (select count(*) = 0 from staff_payroll_adjustment where staff_id='00000000-0000-0000-0000-000000005101')
  and (select count(*) = 1 from staff_payroll_adjustment where staff_id='00000000-0000-0000-0000-000000005103'));

-- CHECK holes found by the review.
do $$ begin
  insert into task (title, task_type, status, assigned_to, assigned_by, approval_category, regarding_kind, regarding_staff_id,
                    approval_day_rate, approval_pay_dates, approval_pay_staff_ids)
  values ('Bad3','approval_request','pending','00000000-0000-0000-0000-0000000000c1','00000000-0000-0000-0000-0000000000c1','holiday_pay','caregiver',
          '00000000-0000-0000-0000-000000005101',250,'{2026-12-25}','{00000000-0000-0000-0000-000000005102}');
  perform chk('extra workers with no day pay list are refused', false);
exception when check_violation then perform chk('extra workers with no day pay list are refused', true); end $$;
do $$ begin
  insert into task (title, task_type, status, assigned_to, assigned_by, approval_category, regarding_kind, regarding_staff_id,
                    approval_day_rate, approval_pay_dates, approval_pay_staff_rates)
  values ('Bad4','approval_request','pending','00000000-0000-0000-0000-0000000000c1','00000000-0000-0000-0000-0000000000c1','holiday_pay','caregiver',
          '00000000-0000-0000-0000-000000005101',250,'{2026-12-25}','{300}');
  perform chk('day pay list with no workers is refused', false);
exception when check_violation then perform chk('day pay list with no workers is refused', true); end $$;
do $$ begin
  insert into task (title, task_type, status, assigned_to, assigned_by, approval_category, regarding_kind, regarding_staff_id,
                    approval_day_rate, approval_pay_dates, approval_pay_staff_ids, approval_pay_staff_rates)
  values ('Bad5','approval_request','pending','00000000-0000-0000-0000-0000000000c1','00000000-0000-0000-0000-0000000000c1','holiday_pay','caregiver',
          '00000000-0000-0000-0000-000000005101',250,'{2026-12-25}',
          '{00000000-0000-0000-0000-000000005102,00000000-0000-0000-0000-000000005102}','{300,900}');
  perform chk('the same extra worker twice is refused', false);
exception when check_violation then perform chk('the same extra worker twice is refused', true); end $$;
set role authenticated; select set_config('request.uid','00000000-0000-0000-0000-0000000000c1', false);
insert into task (title, task_type, status, assigned_to, assigned_by, approval_category, approval_amount, regarding_kind, regarding_staff_id,
                  approval_day_rate, approval_pay_dates, approval_pay_staff_ids, approval_pay_staff_rates)
values ('Signed-in insert with extras','approval_request','pending','00000000-0000-0000-0000-0000000000c1','00000000-0000-0000-0000-0000000000c1',
        'holiday_pay',0,'caregiver','00000000-0000-0000-0000-000000005101',250,'{2026-12-31}','{00000000-0000-0000-0000-000000005102}','{260}');
reset role;
select chk('a signed-in login can file a request with extra workers (CHECK helper is executable)',
  (select count(*) = 1 from task where title = 'Signed-in insert with extras'));
