-- Behaviour proof for 20261227083700 on the throwaway cluster. Prints one line per check;
-- any FAIL makes the script exit non-zero. Ids are md5('name')::uuid so the file stays readable.
\set ON_ERROR_STOP on
\o /dev/null
create temp table r (n serial, name text, ok boolean, got text);
create function pg_temp.chk(p_name text, p_ok boolean, p_got text) returns void
language sql as $$ insert into r (name, ok, got) values (p_name, coalesce(p_ok, false), p_got) $$;
create function pg_temp.u(p text) returns uuid language sql immutable as $$ select md5(p)::uuid $$;
-- run a statement as the given user; report 'ok' when it fails with the expected sqlstate
create function pg_temp.fails(p_sql text, p_state text) returns text language plpgsql as $$
begin
  execute p_sql;
  return 'no error';
exception when others then
  return case when sqlstate = p_state then 'ok' else sqlstate || ' ' || sqlerrm end;
end $$;
create function pg_temp.as_user(p text) returns void language sql as
  $$ select set_config('request.jwt.claim.sub', md5(p)::uuid::text, false) $$;
-- "P&L effect" of a set of bank lines: income allocations count +, expense allocations count -.
create function pg_temp.pnl(p_ids uuid[]) returns numeric language sql as $$
  select coalesce(sum(case ec.account_type when 'income' then a.amount when 'expense' then -a.amount else 0 end), 0)
    from transaction_allocation a join expense_category ec on ec.id = a.expense_category_id
   where a.bank_transaction_id = any(p_ids) $$;

insert into llc values ('LLC-1', 'active', false), ('LLC-C', 'active', true);
insert into facility values (pg_temp.u('home1'), 'LLC-1', 'Home 1'), (pg_temp.u('home9'), 'LLC-9', 'Other company home');
insert into user_profile values (pg_temp.u('acct'), 'acct@example.test', 'money'),
                                (pg_temp.u('agent'), 'agent@example.test', 'placement');
insert into resident values (pg_temp.u('res1'), 'Res', 'One'), (pg_temp.u('res2'), 'Res', 'Two');
insert into expense_category (code, name, account_type) values ('600', 'Resident Revenue', 'income'),
                                                               ('550', 'Bank Fees', 'expense');

-- Scenario A: a $1,000 deposit posted to invoice A (paid), returned by the bank.
insert into accounting_invoice (id, number, resident_id, subtotal, total, amount_paid, balance, status, period_start,
                                period_end, due_date, llc_id, facility_id, delivery_status, delivered_at)
values (pg_temp.u('invA'), 'LLC1-INV-A', pg_temp.u('res1'), 1000, 1000, 1000, 0, 'paid', '2026-11-01', '2026-11-30',
        '2026-11-05', 'LLC-1', pg_temp.u('home1'), 'delivered', '2026-11-01');
insert into bank_transaction (id, bank_account_id, llc_id, transaction_date, amount, direction, description, status)
values (pg_temp.u('depA'), pg_temp.u('acct1'), 'LLC-1', '2026-11-10', 1000, 'credit', 'DEPOSIT', 'reconciled'),
       (pg_temp.u('retA'), pg_temp.u('acct1'), 'LLC-1', '2026-11-14', -1000, 'debit', 'DEPOSITED ITEM RETURNED', 'pending_coding');
insert into accounting_payment (id, llc_id, invoice_id, resident_id, amount, payment_date, method, bank_transaction_id)
values (pg_temp.u('payA'), 'LLC-1', pg_temp.u('invA'), pg_temp.u('res1'), 1000, '2026-11-10', 'check', pg_temp.u('depA'));
insert into bank_payment_match (bank_transaction_id, payment_id, amount_applied) values (pg_temp.u('depA'), pg_temp.u('payA'), 1000);

-- Not a money seat: refused before anything is read.
select pg_temp.as_user('agent');
select pg_temp.chk('A0 placement seat refused (42501)',
  pg_temp.fails($$select bank_record_returned_item(md5('retA')::uuid, md5('depA')::uuid, array[md5('payA')::uuid],
                  '2026-11-14', 'nsf')$$, '42501') = 'ok', null);
select pg_temp.chk('A0 placement seat cannot list candidates (42501)',
  pg_temp.fails($$select bank_returned_item_candidates(md5('retA')::uuid)$$, '42501') = 'ok', null);

select pg_temp.as_user('acct');
select pg_temp.chk('A1 candidates list the deposit, exact amount first, with its payment',
  (c->'candidates'->0->>'deposit_txn_id')::uuid = pg_temp.u('depA')
   and (c->'candidates'->0->>'exact')::boolean
   and (c->'candidates'->0->'payments'->0->>'payment_id')::uuid = pg_temp.u('payA')
   and c->'candidates'->0->'payments'->0->>'resident_name' = 'Res One'
   and (c->>'is_debit')::boolean, c::text)
  from (select bank_returned_item_candidates(pg_temp.u('retA')) c) s;

select pg_temp.chk('A2 picking the deposit itself as the returned line is refused',
  pg_temp.fails($$select bank_record_returned_item(md5('depA')::uuid, md5('retA')::uuid, '{}', '2026-11-14', 'nsf')$$, '22023') = 'ok', null);
select pg_temp.chk('A3 no payment ticked on a posted deposit is refused',
  pg_temp.fails($$select bank_record_returned_item(md5('retA')::uuid, md5('depA')::uuid, '{}', '2026-11-14', 'nsf')$$, '22023') = 'ok', null);
select pg_temp.chk('A4 a future return date is refused',
  pg_temp.fails($$select bank_record_returned_item(md5('retA')::uuid, md5('depA')::uuid, array[md5('payA')::uuid], '2099-01-01', 'nsf')$$, '22023') = 'ok', null);

-- Dry run changes nothing.
create temp table snap as
  select (select md5(string_agg(to_jsonb(x)::text, '' order by x.id)) from accounting_payment x) p,
         (select md5(string_agg(to_jsonb(x)::text, '' order by x.id)) from accounting_invoice x) i,
         (select md5(coalesce(string_agg(to_jsonb(x)::text, '' order by x.id), '')) from transaction_allocation x) a,
         (select md5(string_agg((to_jsonb(x) - 'updated_at')::text, '' order by x.id)) from bank_transaction x) b,
         (select count(*) from returned_payment_event) e, (select count(*) from bank_returned_item) k;
select pg_temp.chk('A5 dry run answers the plan',
  (v->>'dry_run')::boolean and (v->>'returned_total')::numeric = 1000
   and v->'payments_returned' = jsonb_build_array(pg_temp.u('payA')) and (v->>'facility_id')::uuid = pg_temp.u('home1'), v::text)
  from (select bank_record_returned_item(pg_temp.u('retA'), pg_temp.u('depA'), array[pg_temp.u('payA')], '2026-11-14', 'nsf') v) s;
select pg_temp.chk('A6 dry run changed nothing',
  s.p = (select md5(string_agg(to_jsonb(x)::text, '' order by x.id)) from accounting_payment x)
  and s.i = (select md5(string_agg(to_jsonb(x)::text, '' order by x.id)) from accounting_invoice x)
  and s.a = (select md5(coalesce(string_agg(to_jsonb(x)::text, '' order by x.id), '')) from transaction_allocation x)
  and s.b = (select md5(string_agg((to_jsonb(x) - 'updated_at')::text, '' order by x.id)) from bank_transaction x)
  and s.e = (select count(*) from returned_payment_event) and s.k = (select count(*) from bank_returned_item), null)
  from snap s;

-- Real run.
select bank_record_returned_item(pg_temp.u('retA'), pg_temp.u('depA'), array[pg_temp.u('payA')], '2026-11-14', 'nsf',
                                 'check bounced', true, true, true, null, false);
select pg_temp.chk('A7 the payment is voided as returned',
  is_soft_deleted and soft_deleted_reason like 'returned unpaid 11/14/2026 (NSF%', soft_deleted_reason)
  from accounting_payment where id = pg_temp.u('payA');
select pg_temp.chk('A8 the SAME invoice reopens: total 1035 (fee), paid 0, balance 1035, overdue',
  total = 1035 and amount_paid = 0 and balance = 1035 and status = 'overdue', to_jsonb(i)::text)
  from accounting_invoice i where id = pg_temp.u('invA');
select pg_temp.chk('A9 no second invoice was created', count(*) = 1, count(*)::text) from accounting_invoice;
select pg_temp.chk('A10 the invoice is queued to resend once (delivery_status queued, send time set)',
  delivery_status = 'queued' and scheduled_send_at > now(), delivery_status) from accounting_invoice where id = pg_temp.u('invA');
select pg_temp.chk('A11 one $35 Returned Check Fee line', count(*) = 1 and sum(amount) = 35, count(*)::text)
  from invoice_line_item where invoice_id = pg_temp.u('invA');
select pg_temp.chk('A12 the returned line is coded: one 985 allocation of $1,000 at Home 1',
  b.status = 'coded' and (select count(*) from transaction_allocation a where a.bank_transaction_id = b.id) = 1
   and (select ec.code from transaction_allocation a join expense_category ec on ec.id = a.expense_category_id
         where a.bank_transaction_id = b.id) = '985'
   and (select a.amount from transaction_allocation a where a.bank_transaction_id = b.id) = 1000
   and (select a.facility_id from transaction_allocation a where a.bank_transaction_id = b.id) = pg_temp.u('home1'), b.status)
  from bank_transaction b where id = pg_temp.u('retA');
select pg_temp.chk('A13 the posted deposit is untouched (still reconciled, no coding, match kept)',
  b.status = 'reconciled' and not exists (select 1 from transaction_allocation a where a.bank_transaction_id = b.id)
   and exists (select 1 from bank_payment_match m where m.bank_transaction_id = b.id), b.status)
  from bank_transaction b where id = pg_temp.u('depA');
select pg_temp.chk('A14 P&L effect of the pair is 0', pg_temp.pnl(array[pg_temp.u('depA'), pg_temp.u('retA')]) = 0, null);
select pg_temp.chk('A15 one link row and one returned-payment event',
  (select count(*) from bank_returned_item where return_txn_id = pg_temp.u('retA')) = 1
   and (select count(*) from returned_payment_event where payment_id = pg_temp.u('payA')) = 1, null);
select pg_temp.chk('A16 a second run on the same line is refused (23505)',
  pg_temp.fails($$select bank_record_returned_item(md5('retA')::uuid, md5('depA')::uuid, array[md5('payA')::uuid],
                  '2026-11-14', 'nsf', null, true, true, true, null, false)$$, '23505') = 'ok', null);
select pg_temp.chk('A17 audit row written', count(*) = 1, count(*)::text)
  from billing_audit_log where action = 'bank_returned_item' and entity_id = pg_temp.u('retA')::text;

-- Scenario B: a $500 deposit nobody posted to an invoice, coded as income, then returned.
insert into bank_transaction (id, bank_account_id, llc_id, transaction_date, amount, direction, description, status)
values (pg_temp.u('depB'), pg_temp.u('acct1'), 'LLC-1', '2026-11-02', 500, 'credit', 'DEPOSIT', 'coded'),
       (pg_temp.u('retB'), pg_temp.u('acct1'), 'LLC-1', '2026-11-20', -500, 'debit', 'DEPOSITED ITEM RETN UNPAID', 'pending_coding');
insert into transaction_allocation (bank_transaction_id, facility_id, expense_category_id, amount, notes)
select pg_temp.u('depB'), pg_temp.u('home1'), id, 500, 'rent' from expense_category where code = '600';
select pg_temp.chk('B0 before: the pair shows $500 income', pg_temp.pnl(array[pg_temp.u('depB'), pg_temp.u('retB')]) = 500, null);
select bank_record_returned_item(pg_temp.u('retB'), pg_temp.u('depB'), '{}', '2026-11-20', 'account_closed',
                                 null, false, false, true, null, false);
select pg_temp.chk('B1 deposit recoded to 985 (one allocation, $500, coded)',
  b.status = 'coded' and (select string_agg(ec.code, ',') from transaction_allocation a
                            join expense_category ec on ec.id = a.expense_category_id where a.bank_transaction_id = b.id) = '985',
  b.status) from bank_transaction b where id = pg_temp.u('depB');
select pg_temp.chk('B2 after: P&L effect of the pair is 0', pg_temp.pnl(array[pg_temp.u('depB'), pg_temp.u('retB')]) = 0, null);
select pg_temp.chk('B3 the deposit''s earlier coding is kept on the link row',
  deposit_recoded and deposit_prior_status = 'coded' and jsonb_array_length(deposit_prior_allocations) = 1
   and (deposit_prior_allocations->0->>'amount')::numeric = 500, to_jsonb(k)::text)
  from bank_returned_item k where return_txn_id = pg_temp.u('retB');
select pg_temp.chk('B4 no payment or invoice touched', (select count(*) from returned_payment_event) = 1, null);

-- Scenario C: one $800 deposit carrying two residents' payments; only the $300 one bounced.
insert into accounting_invoice (id, number, resident_id, subtotal, total, amount_paid, balance, status, period_start,
                                period_end, due_date, llc_id, facility_id)
values (pg_temp.u('invC1'), 'LLC1-INV-C1', pg_temp.u('res1'), 500, 500, 500, 0, 'paid', '2026-12-01', '2026-12-31', '2099-12-05', 'LLC-1', pg_temp.u('home1')),
       (pg_temp.u('invC2'), 'LLC1-INV-C2', pg_temp.u('res2'), 300, 300, 300, 0, 'paid', '2026-12-01', '2026-12-31', '2099-12-05', 'LLC-1', pg_temp.u('home1'));
insert into bank_transaction (id, bank_account_id, llc_id, transaction_date, amount, direction, description, status)
values (pg_temp.u('depC'), pg_temp.u('acct1'), 'LLC-1', '2026-12-01', 800, 'credit', 'DEPOSIT', 'pending_coding'),
       (pg_temp.u('retC'), pg_temp.u('acct1'), 'LLC-1', '2026-12-04', -300, 'debit', 'DEPOSITED ITEM RETURNED', 'pending_coding'),
       (pg_temp.u('depX'), pg_temp.u('acct2'), 'LLC-1', '2026-12-01', 300, 'credit', 'OTHER ACCOUNT', 'pending_coding');
insert into accounting_payment (id, llc_id, invoice_id, resident_id, amount, payment_date, method, bank_transaction_id)
values (pg_temp.u('payC1'), 'LLC-1', pg_temp.u('invC1'), pg_temp.u('res1'), 500, '2026-12-01', 'check', pg_temp.u('depC')),
       (pg_temp.u('payC2'), 'LLC-1', pg_temp.u('invC2'), pg_temp.u('res2'), 300, '2026-12-01', 'check', pg_temp.u('depC'));
select pg_temp.chk('C0 a payment of another deposit is refused',
  pg_temp.fails($$select bank_record_returned_item(md5('retC')::uuid, md5('depC')::uuid, array[md5('payA')::uuid], '2026-12-04', 'nsf')$$, '22023') = 'ok', null);
select pg_temp.chk('C1 a deposit on another bank account is refused',
  pg_temp.fails($$select bank_record_returned_item(md5('retC')::uuid, md5('depX')::uuid, '{}', '2026-12-04', 'nsf')$$, '22023') = 'ok', null);
select pg_temp.chk('C2a the dry run refuses over-ticking too, the way saving would',
  pg_temp.fails($$select bank_record_returned_item(md5('retC')::uuid, md5('depC')::uuid, array[md5('payC1')::uuid, md5('payC2')::uuid],
                  '2026-12-04', 'nsf', null, true, true, true, null, true)$$, '22023') = 'ok', null);
select pg_temp.chk('C2 ticking both ($800 vs $300 returned) is refused, so nothing extra is voided',
  pg_temp.fails($$select bank_record_returned_item(md5('retC')::uuid, md5('depC')::uuid, array[md5('payC1')::uuid, md5('payC2')::uuid],
                  '2026-12-04', 'nsf')$$, '22023') = 'ok', null);
select bank_record_returned_item(pg_temp.u('retC'), pg_temp.u('depC'), array[pg_temp.u('payC2')], '2026-12-04', 'stopped_payment',
                                 null, false, true, true, null, false);
select pg_temp.chk('C3 only the bounced payment is voided',
  (select is_soft_deleted from accounting_payment where id = pg_temp.u('payC2'))
   and not (select is_soft_deleted from accounting_payment where id = pg_temp.u('payC1')), null);
select pg_temp.chk('C4 only its invoice reopens ($300 open, the other stays paid)',
  (select balance = 300 and status = 'open' from accounting_invoice where id = pg_temp.u('invC2'))
   and (select balance = 0 and status = 'paid' and delivery_status is null from accounting_invoice where id = pg_temp.u('invC1')), null);
select pg_temp.chk('C5 the $800 deposit is not recoded (it carries payments)',
  not exists (select 1 from transaction_allocation where bank_transaction_id = pg_temp.u('depC'))
   and (select status from bank_transaction where id = pg_temp.u('depC')) = 'pending_coding', null);

-- Scenario D: the payment was already marked returned on the Payments screen; the bank line is linked, not redone.
insert into accounting_invoice (id, number, resident_id, subtotal, total, amount_paid, balance, status, period_start,
                                period_end, due_date, llc_id, facility_id)
values (pg_temp.u('invD'), 'LLC1-INV-D', pg_temp.u('res1'), 400, 400, 400, 0, 'paid', '2026-12-01', '2026-12-31', '2099-12-05', 'LLC-1', pg_temp.u('home1'));
insert into bank_transaction (id, bank_account_id, llc_id, transaction_date, amount, direction, description, status)
values (pg_temp.u('depD'), pg_temp.u('acct1'), 'LLC-1', '2026-12-02', 400, 'credit', 'DEPOSIT', 'pending_coding'),
       (pg_temp.u('retD'), pg_temp.u('acct1'), 'LLC-1', '2026-12-08', -400, 'debit', 'DEPOSITED ITEM RETURNED', 'pending_coding');
insert into accounting_payment (id, llc_id, invoice_id, resident_id, amount, payment_date, method, bank_transaction_id)
values (pg_temp.u('payD'), 'LLC-1', pg_temp.u('invD'), pg_temp.u('res1'), 400, '2026-12-02', 'check', pg_temp.u('depD'));
select record_returned_payment(pg_temp.u('payD'), '2026-12-08', 'nsf', null, false, true, false);
select bank_record_returned_item(pg_temp.u('retD'), pg_temp.u('depD'), array[pg_temp.u('payD')], '2026-12-08', 'nsf',
                                 null, true, true, true, null, false);
select pg_temp.chk('D1 linked as already returned; no second void, event or fee',
  k.already_returned_payment_ids = array[pg_temp.u('payD')] and k.returned_payment_ids = '{}'
   and (select count(*) from returned_payment_event where payment_id = pg_temp.u('payD')) = 1
   and (select count(*) from invoice_line_item where invoice_id = pg_temp.u('invD')) = 0
   and (select total from accounting_invoice where id = pg_temp.u('invD')) = 400, to_jsonb(k)::text)
  from bank_returned_item k where return_txn_id = pg_temp.u('retD');
select pg_temp.chk('D2 its return line is coded 985', status = 'coded', status) from bank_transaction where id = pg_temp.u('retD');

-- Scenario E: an unposted deposit larger than the return keeps its coding and warns.
insert into bank_transaction (id, bank_account_id, llc_id, transaction_date, amount, direction, description, status)
values (pg_temp.u('depE'), pg_temp.u('acct3'), 'LLC-1', '2026-12-02', 900, 'credit', 'DEPOSIT', 'coded'),
       (pg_temp.u('retE'), pg_temp.u('acct3'), 'LLC-1', '2026-12-09', -250, 'debit', 'DEPOSITED ITEM RETURNED', 'pending_coding');
insert into transaction_allocation (bank_transaction_id, facility_id, expense_category_id, amount)
select pg_temp.u('depE'), pg_temp.u('home1'), id, 900 from expense_category where code = '600';
select pg_temp.chk('E1 larger unposted deposit: left alone, with a warning',
  not (v->>'deposit_recoded')::boolean and jsonb_array_length(v->'warnings') = 1, v::text)
  from (select bank_record_returned_item(pg_temp.u('retE'), pg_temp.u('depE'), '{}', '2026-12-09', 'other',
                                         null, false, false, true, null, false) v) s;
select pg_temp.chk('E2 the larger deposit''s coding is unchanged (one 600 allocation of $900)',
  count(*) = 1 and sum(amount) = 900, count(*)::text) from transaction_allocation where bank_transaction_id = pg_temp.u('depE');

-- Scenario F: home rules. A home of another company is refused; a company-level company needs none.
insert into bank_transaction (id, bank_account_id, llc_id, transaction_date, amount, direction, description, status)
values (pg_temp.u('depF'), pg_temp.u('acct4'), 'LLC-1', '2026-12-02', 75, 'credit', 'DEPOSIT', 'pending_coding'),
       (pg_temp.u('retF'), pg_temp.u('acct4'), 'LLC-1', '2026-12-09', -75, 'debit', 'DEPOSITED ITEM RETURNED', 'pending_coding'),
       (pg_temp.u('depG'), pg_temp.u('acct5'), 'LLC-C', '2026-12-02', 60, 'credit', 'DEPOSIT', 'reconciled'),
       (pg_temp.u('retG'), pg_temp.u('acct5'), 'LLC-C', '2026-12-09', -60, 'debit', 'DEPOSITED ITEM RETURNED', 'pending_coding');
select pg_temp.chk('F1 no home and none to derive is refused',
  pg_temp.fails($$select bank_record_returned_item(md5('retF')::uuid, md5('depF')::uuid, '{}', '2026-12-09', 'nsf')$$, '22023') = 'ok', null);
select pg_temp.chk('F2 a home of another company is refused',
  pg_temp.fails($$select bank_record_returned_item(md5('retF')::uuid, md5('depF')::uuid, '{}', '2026-12-09', 'nsf',
                  null, false, false, true, md5('home9')::uuid)$$, '22023') = 'ok', null);
select pg_temp.chk('F3 a chosen home works and recodes both lines',
  (v->>'deposit_recoded')::boolean, v::text)
  from (select bank_record_returned_item(pg_temp.u('retF'), pg_temp.u('depF'), '{}', '2026-12-09', 'nsf',
                                         null, false, false, true, pg_temp.u('home1'), false) v) s;
select bank_record_returned_item(pg_temp.u('retG'), pg_temp.u('depG'), '{}', '2026-12-09', 'nsf',
                                 null, false, false, true, null, false);
select pg_temp.chk('F4 company-level company: returned line coded with no home',
  b.status = 'coded' and (select facility_id from transaction_allocation where bank_transaction_id = b.id) is null, b.status)
  from bank_transaction b where b.id = pg_temp.u('retG');

-- Scenario H: one $900 check split over two invoices of one resident (two payment rows, same reference).
insert into accounting_invoice (id, number, resident_id, subtotal, total, amount_paid, balance, status, period_start,
                                period_end, due_date, llc_id, facility_id)
values (pg_temp.u('invH1'), 'LLC1-INV-H1', pg_temp.u('res1'), 600, 600, 600, 0, 'paid', '2026-11-01', '2026-11-30', '2099-12-05', 'LLC-1', pg_temp.u('home1')),
       (pg_temp.u('invH2'), 'LLC1-INV-H2', pg_temp.u('res1'), 300, 300, 300, 0, 'paid', '2026-12-01', '2026-12-31', '2099-12-05', 'LLC-1', pg_temp.u('home1'));
insert into bank_transaction (id, bank_account_id, llc_id, transaction_date, amount, direction, description, status)
values (pg_temp.u('depH'), pg_temp.u('acct6'), 'LLC-1', '2026-12-01', 900, 'credit', 'DEPOSIT', 'reconciled'),
       (pg_temp.u('retH'), pg_temp.u('acct6'), 'LLC-1', '2026-12-05', -900, 'debit', 'DEPOSITED ITEM RETURNED', 'pending_coding');
insert into accounting_payment (id, llc_id, invoice_id, resident_id, amount, payment_date, method, reference_number, bank_transaction_id)
values (pg_temp.u('payH1'), 'LLC-1', pg_temp.u('invH1'), pg_temp.u('res1'), 600, '2026-12-01', 'check', '4411', pg_temp.u('depH')),
       (pg_temp.u('payH2'), 'LLC-1', pg_temp.u('invH2'), pg_temp.u('res1'), 300, '2026-12-01', 'check', '4411', pg_temp.u('depH'));
select pg_temp.chk('H1 dry run previews both reversals and ONE fee',
  (v->>'dry_run')::boolean and (v->>'returned_total')::numeric = 900
   and (select count(*) from jsonb_array_elements(v->'payment_results') x where x->>'fee' is not null) = 1, v::text)
  from (select bank_record_returned_item(pg_temp.u('retH'), pg_temp.u('depH'), array[pg_temp.u('payH1'), pg_temp.u('payH2')],
                                         '2026-12-05', 'nsf') v) s;
select pg_temp.chk('H2 the dry run left both payments and both invoices as they were',
  (select count(*) from accounting_payment where id in (pg_temp.u('payH1'), pg_temp.u('payH2')) and not is_soft_deleted) = 2
   and (select count(*) from invoice_line_item where invoice_id in (pg_temp.u('invH1'), pg_temp.u('invH2'))) = 0
   and not exists (select 1 from bank_returned_item where return_txn_id = pg_temp.u('retH')), null);
select bank_record_returned_item(pg_temp.u('retH'), pg_temp.u('depH'), array[pg_temp.u('payH1'), pg_temp.u('payH2')],
                                 '2026-12-05', 'nsf', null, true, true, true, null, false);
select pg_temp.chk('H3 both invoices reopen; exactly one $35 fee for the one returned check',
  (select balance from accounting_invoice where id = pg_temp.u('invH1')) + (select balance from accounting_invoice where id = pg_temp.u('invH2')) = 935
   and (select count(*) from invoice_line_item where invoice_id in (pg_temp.u('invH1'), pg_temp.u('invH2'))) = 1, null);

-- Scenario I: the bounced payment was voided by hand earlier (plain Void, not "Payment returned").
insert into bank_transaction (id, bank_account_id, llc_id, transaction_date, amount, direction, description, status, has_matched_payments)
values (pg_temp.u('depI'), pg_temp.u('acct7'), 'LLC-1', '2026-12-01', 200, 'credit', 'DEPOSIT', 'pending_coding', false),
       (pg_temp.u('retI'), pg_temp.u('acct7'), 'LLC-1', '2026-12-05', -200, 'debit', 'DEPOSITED ITEM RETURNED', 'pending_coding', false);
insert into accounting_payment (id, llc_id, invoice_id, resident_id, amount, payment_date, method, bank_transaction_id, is_soft_deleted)
values (pg_temp.u('payI'), 'LLC-1', pg_temp.u('invH1'), pg_temp.u('res1'), 200, '2026-12-01', 'check', pg_temp.u('depI'), true);
select bank_record_returned_item(pg_temp.u('retI'), pg_temp.u('depI'), '{}', '2026-12-05', 'nsf', null, true, true, true, pg_temp.u('home1'), false);
select pg_temp.chk('I1 hand-voided payment: return line coded, deposit left alone, no new return event',
  (select status from bank_transaction where id = pg_temp.u('retI')) = 'coded'
   and not exists (select 1 from transaction_allocation where bank_transaction_id = pg_temp.u('depI'))
   and not exists (select 1 from returned_payment_event where payment_id = pg_temp.u('payI'))
   and (select deposit_recoded from bank_returned_item where return_txn_id = pg_temp.u('retI')) = false, null);

-- Scenario J: a deposit the database says is matched (flag set) is never recoded, and the dry run says so.
insert into bank_transaction (id, bank_account_id, llc_id, transaction_date, amount, direction, description, status, has_matched_payments)
values (pg_temp.u('depJ'), pg_temp.u('acct8'), 'LLC-1', '2026-12-01', 150, 'credit', 'DEPOSIT', 'pending_coding', true),
       (pg_temp.u('retJ'), pg_temp.u('acct8'), 'LLC-1', '2026-12-05', -150, 'debit', 'DEPOSITED ITEM RETURNED', 'pending_coding', false);
select pg_temp.chk('J1 matched-flag deposit: not recoded, warned',
  not (v->>'deposit_recoded')::boolean and jsonb_array_length(v->'warnings') = 1, v::text)
  from (select bank_record_returned_item(pg_temp.u('retJ'), pg_temp.u('depJ'), '{}', '2026-12-05', 'nsf',
                                         null, false, false, true, pg_temp.u('home1')) v) s;

-- Scenario K: one payment of a split check was already returned (with its fee) on the Payments screen; the other
-- is ticked here. No second fee.
insert into accounting_invoice (id, number, resident_id, subtotal, total, amount_paid, balance, status, period_start,
                                period_end, due_date, llc_id, facility_id)
values (pg_temp.u('invK1'), 'LLC1-INV-K1', pg_temp.u('res1'), 100, 100, 100, 0, 'paid', '2026-11-01', '2026-11-30', '2099-12-05', 'LLC-1', pg_temp.u('home1')),
       (pg_temp.u('invK2'), 'LLC1-INV-K2', pg_temp.u('res1'), 100, 100, 100, 0, 'paid', '2026-12-01', '2026-12-31', '2099-12-05', 'LLC-1', pg_temp.u('home1'));
insert into bank_transaction (id, bank_account_id, llc_id, transaction_date, amount, direction, description, status)
values (pg_temp.u('depK'), pg_temp.u('acct9'), 'LLC-1', '2026-12-01', 200, 'credit', 'DEPOSIT', 'reconciled'),
       (pg_temp.u('retK'), pg_temp.u('acct9'), 'LLC-1', '2026-12-05', -200, 'debit', 'DEPOSITED ITEM RETURNED', 'pending_coding');
insert into accounting_payment (id, llc_id, invoice_id, resident_id, amount, payment_date, method, reference_number, bank_transaction_id)
values (pg_temp.u('payK1'), 'LLC-1', pg_temp.u('invK1'), pg_temp.u('res1'), 100, '2026-12-01', 'check', '5511', pg_temp.u('depK')),
       (pg_temp.u('payK2'), 'LLC-1', pg_temp.u('invK2'), pg_temp.u('res1'), 100, '2026-12-01', 'check', '5511', pg_temp.u('depK'));
select record_returned_payment(pg_temp.u('payK1'), '2026-12-05', 'nsf', null, true, true, false);
select bank_record_returned_item(pg_temp.u('retK'), pg_temp.u('depK'), array[pg_temp.u('payK1'), pg_temp.u('payK2')],
                                 '2026-12-05', 'nsf', null, true, true, true, null, false);
select pg_temp.chk('K1 the second payment of the check is reversed with no second fee',
  (select is_soft_deleted from accounting_payment where id = pg_temp.u('payK2'))
   and (select count(*) from invoice_line_item where invoice_id in (pg_temp.u('invK1'), pg_temp.u('invK2'))) = 1, null);

-- Grants.
select pg_temp.chk('G1 anon cannot run either function',
  not has_function_privilege('anon', 'bank_record_returned_item(uuid,uuid,uuid[],date,text,text,boolean,boolean,boolean,uuid,boolean)', 'execute')
  and not has_function_privilege('anon', 'bank_returned_item_candidates(uuid)', 'execute'), null);
select pg_temp.chk('G2 signed-in users cannot write the link table or call the internal helper',
  not has_table_privilege('authenticated', 'bank_returned_item', 'insert')
  and not has_table_privilege('authenticated', 'bank_returned_item', 'update')
  and not has_table_privilege('authenticated', 'bank_returned_item', 'delete')
  and not has_function_privilege('authenticated', 'bank_deposit_root_payments(uuid)', 'execute'), null);
select pg_temp.chk('G3 category 985 is non_expense and exists once',
  count(*) = 1 and bool_and(account_type = 'non_expense'), count(*)::text) from expense_category where code = '985';

\o
select n, case when ok then 'PASS' else 'FAIL' end as result, name, case when ok then null else got end as got from r order by n;
do $$ begin
  if exists (select 1 from r where not ok) then
    raise exception '% check(s) failed', (select count(*) from r where not ok);
  end if;
  raise notice 'all % checks passed', (select count(*) from r);
end $$;
