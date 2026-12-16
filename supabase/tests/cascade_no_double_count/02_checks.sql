-- Behaviour proof for 20261216104500 on the throwaway cluster. Each scenario
-- inserts a payment the way the screens do (insert, then bump the invoice by the
-- RE-READ payment row), then checks every row and total. Ends with one line per
-- check; any FAIL makes the script exit non-zero.
\set ON_ERROR_STOP on
create temp table r (n serial, name text, ok boolean, got text);

create function pg_temp.chk(p_name text, p_ok boolean, p_got text) returns void
language sql as $$ insert into r (name, ok, got) values (p_name, coalesce(p_ok,false), p_got) $$;

-- caller twin: insert, re-read the row, bump the invoice by what stayed there
create function pg_temp.post(p_inv uuid, p_amt numeric, p_ref text) returns uuid language plpgsql as $$
declare v_id uuid; v_amt numeric; i record;
begin
  select * into i from accounting_invoice where id = p_inv;
  insert into accounting_payment (llc_id, facility_id, invoice_id, resident_id, payer_alias_id, amount, payment_date, method,
    reference_number, bank_transaction_id, check_group_id)
  values (i.llc_id, i.facility_id, p_inv, i.resident_id, i.payer_alias_id, p_amt, date '2026-12-16', 'check', p_ref,
    '00000000-0000-0000-0000-0000000000b1', '00000000-0000-0000-0000-0000000000c1')
  returning id into v_id;
  select amount into v_amt from accounting_payment where id = v_id;
  select * into i from accounting_invoice where id = p_inv;
  update accounting_invoice set amount_paid = i.amount_paid + v_amt,
    balance = i.total - (i.amount_paid + v_amt) - i.credits_applied - i.write_offs_applied,
    status = case when i.total - (i.amount_paid + v_amt) <= 0 then 'paid' else i.status end
   where id = p_inv;
  return v_id;
end $$;

create function pg_temp.reset() returns void language sql as $$
  delete from accounting_payment;
  delete from accounting_invoice;
  insert into accounting_invoice (id, number, resident_id, payer_alias_id, total, balance, status, period_start, llc_id, facility_id)
  values ('00000000-0000-0000-0000-00000000000a','A','00000000-0000-0000-0000-000000000001','00000000-0000-0000-0000-000000000002',1000,1000,'open','2030-01-01','LLC-1','00000000-0000-0000-0000-0000000000f1'),
         ('00000000-0000-0000-0000-00000000000b','B','00000000-0000-0000-0000-000000000001','00000000-0000-0000-0000-000000000002',600,600,'overdue','2020-01-01','LLC-1','00000000-0000-0000-0000-0000000000f2'),
         ('00000000-0000-0000-0000-00000000000c','C-other-payer','00000000-0000-0000-0000-000000000001','00000000-0000-0000-0000-000000000009',300,300,'open','2019-01-01','LLC-1',null),
         ('00000000-0000-0000-0000-00000000000d','D-write-off','00000000-0000-0000-0000-000000000001','00000000-0000-0000-0000-000000000002',300,300,'write_off','2018-01-01','LLC-1',null),
         ('00000000-0000-0000-0000-00000000000e','E-other-company','00000000-0000-0000-0000-000000000001','00000000-0000-0000-0000-000000000002',300,300,'open','2017-01-01','LLC-2',null);
$$;

do $s$
declare v uuid; inv record; t numeric; rows_total numeric;
begin
  -- S1: $1,500 on A (total 1,000); B owes 600 -> 500 moves to B.
  perform pg_temp.reset();
  v := pg_temp.post('00000000-0000-0000-0000-00000000000a', 1500, 'S1');
  select amount into t from accounting_payment where id = v;
  perform pg_temp.chk('S1 parent keeps 1000', t = 1000, t::text);
  select * into inv from accounting_invoice where number = 'A';
  perform pg_temp.chk('S1 A paid 1000 balance 0', inv.amount_paid = 1000 and inv.balance = 0 and inv.status = 'paid', inv.amount_paid||'/'||inv.balance||'/'||inv.status);
  select * into inv from accounting_invoice where number = 'B';
  perform pg_temp.chk('S1 B credited 500, balance 100, still overdue', inv.amount_paid = 500 and inv.balance = 100 and inv.status = 'overdue', inv.amount_paid||'/'||inv.balance||'/'||inv.status);
  select sum(amount) into rows_total from accounting_payment;
  perform pg_temp.chk('S1 rows add up to 1500, once', rows_total = 1500, rows_total::text);
  perform pg_temp.chk('S1 payment_cascade_total = 1500', payment_cascade_total(v) = 1500, payment_cascade_total(v)::text);
  perform pg_temp.chk('S1 child copies deposit links',
    exists (select 1 from accounting_payment where cascaded_from_payment_id = v and amount = 500
            and bank_transaction_id = '00000000-0000-0000-0000-0000000000b1' and check_group_id = '00000000-0000-0000-0000-0000000000c1'), null);
  perform pg_temp.chk('S1 other payer, write-off and OTHER COMPANY untouched',
    (select count(*) from accounting_invoice where number in ('C-other-payer','D-write-off','E-other-company') and amount_paid = 0 and balance = 300) = 3, null);
  perform pg_temp.chk('S1 child carries the target home, parent company, and parent is marked',
    exists (select 1 from accounting_payment where cascaded_from_payment_id = v and facility_id = '00000000-0000-0000-0000-0000000000f2' and llc_id = 'LLC-1')
    and (select cascade_reduced from accounting_payment where id = v), null);
  perform pg_temp.chk('S1 a second real cascade outside the trigger is refused',
    (cascade_payment_to_oldest(v, false)->>'ok') = 'false', cascade_payment_to_oldest(v, false)::text);
  perform pg_temp.chk('S1 a dry run of the same payment reports already cascaded',
    (cascade_payment_to_oldest(v, true)->>'skipped') = 'already cascaded', null);
  select sum(greatest(balance,0)) + sum(least(balance,0)) into t from accounting_invoice where payer_alias_id = '00000000-0000-0000-0000-000000000002' and status <> 'write_off' and llc_id = 'LLC-1';
  perform pg_temp.chk('S1 payer net = 1600 billed - 1500 paid = 100', t = 100, t::text);

  -- S2: $2,000 on A; B owes 600 -> 600 moves, 400 stays as a real credit on A.
  perform pg_temp.reset();
  v := pg_temp.post('00000000-0000-0000-0000-00000000000a', 2000, 'S2');
  select amount into t from accounting_payment where id = v;
  perform pg_temp.chk('S2 parent keeps 1400', t = 1400, t::text);
  select * into inv from accounting_invoice where number = 'A';
  perform pg_temp.chk('S2 A shows -400 credit once', inv.balance = -400, inv.balance::text);
  select * into inv from accounting_invoice where number = 'B';
  perform pg_temp.chk('S2 B paid', inv.amount_paid = 600 and inv.balance = 0 and inv.status = 'paid', inv.amount_paid||'/'||inv.balance||'/'||inv.status);
  select sum(greatest(balance,0)) + sum(least(balance,0)) into t from accounting_invoice where payer_alias_id = '00000000-0000-0000-0000-000000000002' and status <> 'write_off' and llc_id = 'LLC-1';
  perform pg_temp.chk('S2 payer net = 1600 - 2000 = -400 (not -1000)', t = -400, t::text);
  perform pg_temp.chk('S2 payment_cascade_total = 2000', payment_cascade_total(v) = 2000, payment_cascade_total(v)::text);

  -- S3: $250 on B, under its total: nothing moves.
  perform pg_temp.reset();
  v := pg_temp.post('00000000-0000-0000-0000-00000000000b', 250, 'S3');
  perform pg_temp.chk('S3 no child, parent 250', (select count(*) from accounting_payment) = 1 and (select amount from accounting_payment where id = v) = 250, null);

  -- S4: an older parent (not marked by the cascade) is read at its own amount.
  insert into accounting_payment (invoice_id, amount, cascaded_from_payment_id, payment_date)
  values ('00000000-0000-0000-0000-00000000000a', 99, v, date '2026-01-01');
  perform pg_temp.chk('S4 old parent not double-added', payment_cascade_total(v) = 250, payment_cascade_total(v)::text);

  -- S5: fee rows and a balance already at 0 that rows say is unpaid push nothing.
  perform pg_temp.reset();
  insert into accounting_payment (invoice_id, resident_id, payer_alias_id, amount, payment_kind, payment_date)
  values ('00000000-0000-0000-0000-00000000000a','00000000-0000-0000-0000-000000000001','00000000-0000-0000-0000-000000000002', 1200, 'card_fee', date '2026-12-16');
  perform pg_temp.chk('S5 fee row not cascaded', (select count(*) from accounting_payment where cascaded_from_payment_id is not null) = 0, null);
  update accounting_invoice set balance = 0, amount_paid = 1000, status = 'paid' where number = 'A';
  v := pg_temp.post('00000000-0000-0000-0000-00000000000a', 300, 'S5b');
  perform pg_temp.chk('S5 300 on an invoice whose care rows stay under its total: nothing moves (rows rule)', (select coalesce(sum(amount),0) from accounting_payment where cascaded_from_payment_id = v) = 0, (select coalesce(sum(amount),0) from accounting_payment where cascaded_from_payment_id = v)::text);
end $s$;

-- S6: the three replaced functions carry the new text, and grants stay closed.
do $s6$ begin
perform pg_temp.chk('S6 _collector_work uses payment_cascade_total', pg_get_functiondef('_collector_work'::regproc) like '%payment_cascade_total(p.id) as amount%', null);
perform pg_temp.chk('S6 _collector_report uses payment_cascade_total', pg_get_functiondef('_collector_report'::regproc) like '%payment_cascade_total(p.id) as amount, p.payment_date%', null);
perform pg_temp.chk('S6 record_returned_payment uses payment_cascade_total', pg_get_functiondef('record_returned_payment'::regproc) like '%v_total := public.payment_cascade_total(v_root);%', null);
perform pg_temp.chk('S6 anon cannot run the cascade or helpers',
  not has_function_privilege('anon','cascade_payment_to_oldest(uuid,boolean)','execute')
  and not has_function_privilege('authenticated','payment_cascade_total(uuid)','execute')
  and not has_function_privilege('anon','cascade_payment_to_oldest(uuid,boolean)','execute'), null);

end $s6$;

select n, case when ok then 'PASS' else 'FAIL' end as result, name, got from r order by n;
do $$ begin if exists (select 1 from r where not ok) then raise exception '% check(s) failed', (select count(*) from r where not ok); end if; end $$;
