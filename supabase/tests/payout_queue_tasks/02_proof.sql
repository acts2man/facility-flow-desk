-- Proof for 20261231194700_payout_queue_accounting_tasks (throwaway cluster). Raises on the first failure.
create or replace function pg_temp.ok(c boolean, msg text) returns void language plpgsql as $$
begin if not coalesce(c, false) then raise exception 'FAIL: %', msg; end if; raise notice 'PASS: %', msg; end $$;
create or replace function pg_temp.n(et text, eid uuid, st text) returns int language sql as $$
  select count(*)::int from public.task where task_type='payout_queue' and source_entity_type=et and source_entity_id=eid and status=st $$;

-- Catch-up
select pg_temp.ok(pg_temp.n('placement_payout','30000000-0000-0000-0000-000000000001','pending') = 2, 'catch-up: placement task for Desiree + Esther');
select pg_temp.ok(not exists (select 1 from task where task_type='payout_queue' and assigned_to in
  ('00000000-0000-0000-0000-000000000004','00000000-0000-0000-0000-000000000005')), 'no task for inactive accountant or caregiver');
select pg_temp.ok(not exists (select 1 from task where task_type='payout_queue' and source_entity_type <> 'outside_placement'
  and assigned_to='00000000-0000-0000-0000-000000000003'), 'Sophia (cannot open payout pages) gets no payout-page task');
select pg_temp.ok(pg_temp.n('transport_payout_period', md5('transport_payout_period:2026-12-16')::uuid,'pending') = 2, 'catch-up: transport period task');
select pg_temp.ok((select is_paused from recurring_task_template), 'weekly placement-fee template paused');
select pg_temp.ok((select action from generate_transportation_payment_tasks(false, '2027-01-01')) like 'retired%', 'calendar transport job retired');
select pg_temp.ok((select every(reviewer_id = assigned_to and assigned_by is null) from task where task_type='payout_queue'), 'reviewer = assignee, no assigner');

-- Placement: new payout -> task; fee + company lines show up; settle -> auto close
insert into placement_payout (id, resident_id, move_in_date, status) values
 ('30000000-0000-0000-0000-000000000002','20000000-0000-0000-0000-000000000002', current_date, 'active');
select pg_temp.ok(pg_temp.n('placement_payout','30000000-0000-0000-0000-000000000002','pending') = 2, 'new placement creates 2 copies');
select pg_temp.ok((select min(due_date) from task where source_entity_id='30000000-0000-0000-0000-000000000002') = current_date + 8, 'due on ready date');
insert into placement_payout_line (payout_id, payee, amount) values ('30000000-0000-0000-0000-000000000002','Jose Aranda',150),('30000000-0000-0000-0000-000000000002','Mike Her',150);
insert into placement_fee_item (payout_id, facility_id, facility_name, home_number, payer_llc_id, state, fee_amount)
  values ('30000000-0000-0000-0000-000000000002','10000000-0000-0000-0000-000000000001','#7 Test Home','7','LLC-0001','owed',2500);
insert into placement_company_item (payout_id, company_name, amount, state) values ('30000000-0000-0000-0000-000000000002','APFM',null,'needs_terms');
select pg_temp.ok((select description from task where source_entity_id='30000000-0000-0000-0000-000000000002' limit 1)
  like '%Golden Test LLC pays Sac Senior Placement $2,500.00%Jose Aranda $150.00 (not paid yet)%APFM%', 'description lists fee, lines, outside company');
select pg_temp.ok((select title from task where source_entity_id='30000000-0000-0000-0000-000000000002' limit 1) like 'Placement payout: Bob Bee%', 'title names the resident');
update placement_payout_line set check_register_id = gen_random_uuid() where payout_id='30000000-0000-0000-0000-000000000002';
update placement_fee_item set state='paid' where payout_id='30000000-0000-0000-0000-000000000002';
select pg_temp.ok(pg_temp.n('placement_payout','30000000-0000-0000-0000-000000000002','pending') = 2, 'still open while the outside company is unpaid');
update placement_company_item set state='paid', amount=200 where payout_id='30000000-0000-0000-0000-000000000002';
select pg_temp.ok(pg_temp.n('placement_payout','30000000-0000-0000-0000-000000000002','approved') = 2, 'all paid -> both copies closed');
-- Cancelled placement cancels
update placement_payout set status='cancelled' where id='30000000-0000-0000-0000-000000000001';
select pg_temp.ok(pg_temp.n('placement_payout','30000000-0000-0000-0000-000000000001','cancelled') = 2, 'cancelled placement cancels its task');

-- Sibling close: one person marks done
insert into placement_payout (id, resident_id, move_in_date, status) values
 ('30000000-0000-0000-0000-000000000003','20000000-0000-0000-0000-000000000002', current_date, 'needs_review');
select pg_temp.ok((select description from task where source_entity_id='30000000-0000-0000-0000-000000000003' limit 1) like '%needs review first%', 'needs_review explained');
update task set status='approved' where source_entity_id='30000000-0000-0000-0000-000000000003' and assigned_to='00000000-0000-0000-0000-000000000001';
select pg_temp.ok(pg_temp.n('placement_payout','30000000-0000-0000-0000-000000000003','approved') = 2, 'Mark done by one closes the other copy');
select pg_temp.ok((select review_note from task where source_entity_id='30000000-0000-0000-0000-000000000003' and assigned_to='00000000-0000-0000-0000-000000000002') like 'Closed automatically - done by%', 'sibling note');

-- Maintenance
insert into facility_maintenance (id, facility_id, vendor_name) values ('40000000-0000-0000-0000-000000000001','10000000-0000-0000-0000-000000000001','CJ');
select pg_temp.ok(pg_temp.n('facility_maintenance','40000000-0000-0000-0000-000000000001','pending') = 0, 'no amount -> no task');
update facility_maintenance set invoice_amount = 300 where id='40000000-0000-0000-0000-000000000001';
select pg_temp.ok(pg_temp.n('facility_maintenance','40000000-0000-0000-0000-000000000001','pending') = 2, 'amount owed -> task');
select pg_temp.ok((select (maintenance_log_request_payment('40000000-0000-0000-0000-000000000001'))->>'already') = 'true', 'Send to accounting does not duplicate');
select pg_temp.ok((select count(*) from task where task_type='task' and source_entity_id='40000000-0000-0000-0000-000000000001') = 0, 'no second Pay vendor task');
update facility_maintenance set invoice_amount = 350 where id='40000000-0000-0000-0000-000000000001';
select pg_temp.ok(pg_temp.n('facility_maintenance','40000000-0000-0000-0000-000000000001','pending') = 2
  and (select bool_and(title like '%$350.00%') from task where source_entity_id='40000000-0000-0000-0000-000000000001'), 'amount edit refreshes, no new copies');
update facility_maintenance set paid = true where id='40000000-0000-0000-0000-000000000001';
select pg_temp.ok(pg_temp.n('facility_maintenance','40000000-0000-0000-0000-000000000001','approved') = 2, 'marked paid -> closed');
update facility_maintenance set paid = false where id='40000000-0000-0000-0000-000000000001';
select pg_temp.ok(pg_temp.n('facility_maintenance','40000000-0000-0000-0000-000000000001','pending') = 2, 'undo paid -> new task');
update facility_maintenance set status = 'cancelled' where id='40000000-0000-0000-0000-000000000001';
select pg_temp.ok(pg_temp.n('facility_maintenance','40000000-0000-0000-0000-000000000001','cancelled') = 2, 'cancelled row cancels task');
-- A row that already has an open manual Pay vendor task gets no queue task
insert into task (id, task_type, title, status) values ('50000000-0000-0000-0000-000000000001','task','Pay vendor: X','pending');
insert into facility_maintenance (id, facility_id, invoice_amount, pay_task_id) values ('40000000-0000-0000-0000-000000000002','10000000-0000-0000-0000-000000000001',90,'50000000-0000-0000-0000-000000000001');
select pg_temp.ok(pg_temp.n('facility_maintenance','40000000-0000-0000-0000-000000000002','pending') = 0, 'manual task already open -> no queue task');

-- Transport
insert into resident_transportation (appointment_date, who_pays, calculated_total) values ('2027-01-05','llc',60), ('2027-01-07',null,40);
select pg_temp.ok(pg_temp.n('transport_payout_period', md5('transport_payout_period:2027-01-01')::uuid,'pending') = 2, 'new ride -> period task');
select pg_temp.ok((select description from task where source_entity_id=md5('transport_payout_period:2027-01-01')::uuid limit 1) like '%1 ride(s), $60.00%1 more ride(s) still need%', 'counts + payer missing');
select pg_temp.ok((select due_date from task where source_entity_id=md5('transport_payout_period:2027-01-01')::uuid limit 1) = '2027-01-20', 'due on pay date');
update resident_transportation set who_pays='llc' where appointment_date='2027-01-07';
select pg_temp.ok((select count(*) from task where source_entity_id=md5('transport_payout_period:2027-01-01')::uuid) = 2, 'second ride refreshes, no new copies');
update resident_transportation set contractor_payment_id = gen_random_uuid() where appointment_date in ('2027-01-05');
select pg_temp.ok(pg_temp.n('transport_payout_period', md5('transport_payout_period:2027-01-01')::uuid,'pending') = 2, 'one ride still unpaid -> open');
update resident_transportation set contractor_payment_id = gen_random_uuid() where appointment_date in ('2027-01-07');
select pg_temp.ok(pg_temp.n('transport_payout_period', md5('transport_payout_period:2027-01-01')::uuid,'approved') = 2, 'all paid -> closed');
-- Moving a ride to another period moves it
insert into resident_transportation (id, appointment_date, who_pays, calculated_total) values ('60000000-0000-0000-0000-000000000001','2027-02-03','llc',50);
update resident_transportation set appointment_date='2027-02-20' where id='60000000-0000-0000-0000-000000000001';
select pg_temp.ok(pg_temp.n('transport_payout_period', md5('transport_payout_period:2027-02-01')::uuid,'approved') = 2
  and pg_temp.n('transport_payout_period', md5('transport_payout_period:2027-02-16')::uuid,'pending') = 2, 'date moved -> old period closes, new opens');
delete from resident_transportation where id='60000000-0000-0000-0000-000000000001';
select pg_temp.ok(pg_temp.n('transport_payout_period', md5('transport_payout_period:2027-02-16')::uuid,'approved') = 2, 'deleted ride -> period closes');

-- Outside placements
insert into outside_placement_partner values ('70000000-0000-0000-0000-000000000001','Sunrise Care');
insert into outside_placement values ('71000000-0000-0000-0000-000000000001','70000000-0000-0000-0000-000000000001','Cara Dee', current_date);
insert into outside_placement_bill (placement_id, number, installment_no, amount, balance, due_date, status) values
 ('71000000-0000-0000-0000-000000000001','OP-1',1,1000,1000,current_date+10,'open'),
 ('71000000-0000-0000-0000-000000000001','OP-2',2,500,500,current_date+40,'open');
select pg_temp.ok(pg_temp.n('outside_placement','71000000-0000-0000-0000-000000000001','pending') = 3, 'outside bills -> 3 copies (Sophia too)');
update outside_placement_bill set status='paid', balance=0 where number='OP-1';
select pg_temp.ok(pg_temp.n('outside_placement','71000000-0000-0000-0000-000000000001','pending') = 3, 'one bill left -> open');
update outside_placement_bill set status='paid', balance=0 where number='OP-2';
select pg_temp.ok(pg_temp.n('outside_placement','71000000-0000-0000-0000-000000000001','approved') = 3, 'all bills paid -> closed');

-- Failure never blocks a save
alter table public.task add constraint t_block check (title not like 'Pay transportation: rides Mar%');
insert into resident_transportation (appointment_date, who_pays, calculated_total) values ('2027-03-03','llc',10);
select pg_temp.ok((select count(*) from resident_transportation where appointment_date='2027-03-03') = 1, 'ride saves even when the task insert fails');
alter table public.task drop constraint t_block;

-- No money table touched: payouts / lines unchanged by the triggers
select pg_temp.ok((select count(*) from placement_payout_line) = 3, 'no lines created or removed');
select pg_temp.ok(not has_function_privilege('anon', 'public.payout_queue_recipients(text)', 'execute')
  and not has_function_privilege('authenticated', 'public.payout_queue_task_create(text,text,uuid,text,text,date,uuid)', 'execute'), 'helpers not callable by clients');
