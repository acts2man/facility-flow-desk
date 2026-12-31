-- Behaviour of PNI checks in the Check Deposits queue. Local throwaway cluster only.
create temp table r (n serial, name text, ok boolean);
create function pg_temp.chk(p_name text, p_ok boolean) returns void language sql as
  $$ insert into r (name, ok) values (p_name, coalesce(p_ok, false)) $$;

-- an existing PNI row from before the fix: editing it must never add it
insert into public.pni_transaction (id, llc_id, txn_type, amount, transaction_date, reference_number, payment_method)
values ('00000000-0000-0000-0000-00000000f000', 'LLC-A', 'deposit', 50, '2026-12-17', '4836611', null);

-- signed in as the accountant from here on
select set_config('request.jwt.claim.sub', '00000000-0000-0000-0000-0000000000a1', false);

update public.pni_transaction set description = 'edited' where id = '00000000-0000-0000-0000-00000000f000';
select pg_temp.chk('old row edited: not queued', not exists (select 1 from public.check_deposit_pni));

-- 1. PNI-only check, method blank, check number in reference (the CEPS case)
insert into public.pni_transaction (id, resident_id, llc_id, txn_type, amount, transaction_date, reference_number, source_name)
values ('00000000-0000-0000-0000-00000000f001', '00000000-0000-0000-0000-0000000000c1', 'LLC-A', 'deposit', 200,
        '2026-12-18', '1441429', 'CEPS');
select pg_temp.chk('blank method + check number: one item',
  (select count(*) from public.check_deposit_pni where pni_transaction_id = '00000000-0000-0000-0000-00000000f001') = 1);
select pg_temp.chk('item amount 200',
  (select public.check_deposit_expected_amount(deposit_id) from public.check_deposit_pni
    where pni_transaction_id = '00000000-0000-0000-0000-00000000f001') = 200);
select pg_temp.chk('item company LLC-A',
  (select public.check_deposit_llcs(deposit_id) from public.check_deposit_pni
    where pni_transaction_id = '00000000-0000-0000-0000-00000000f001') = array['LLC-A']);
select pg_temp.chk('depositor task created',
  (select count(*) from public.task t join public.check_deposit d on d.task_id = t.id
    join public.check_deposit_pni l on l.deposit_id = d.id
    where l.pni_transaction_id = '00000000-0000-0000-0000-00000000f001'
      and t.assigned_to = '00000000-0000-0000-0000-0000000000a2' and t.status = 'pending') = 1);
select pg_temp.chk('first_pni_id set, first_payment_id null',
  (select first_pni_id = '00000000-0000-0000-0000-00000000f001' and first_payment_id is null
     from public.check_deposit d join public.check_deposit_pni l on l.deposit_id = d.id
    where l.pni_transaction_id = '00000000-0000-0000-0000-00000000f001'));

-- 2. method 'check', reference written "Check #1042"
insert into public.pni_transaction (id, llc_id, txn_type, amount, transaction_date, reference_number, payment_method)
values ('00000000-0000-0000-0000-00000000f002', 'LLC-A', 'deposit', 75, '2026-12-20', 'Check #1042', 'check');
select pg_temp.chk('method check: queued with number 1042',
  (select d.reference_number from public.check_deposit d join public.check_deposit_pni l on l.deposit_id = d.id
    where l.pni_transaction_id = '00000000-0000-0000-0000-00000000f002') = '1042');

-- 3. kept out: cash, ach, card, other, blank with no number, cash-not-deposited, banked, purchase, no login
insert into public.pni_transaction (id, llc_id, txn_type, amount, transaction_date, reference_number, payment_method, cash_not_deposited, bank_transaction_id)
values ('00000000-0000-0000-0000-00000000f010', 'LLC-A', 'deposit', 10, '2026-12-20', '1234', 'cash', false, null),
       ('00000000-0000-0000-0000-00000000f011', 'LLC-A', 'deposit', 10, '2026-12-20', '1235', 'ach', false, null),
       ('00000000-0000-0000-0000-00000000f012', 'LLC-A', 'deposit', 10, '2026-12-20', '1236', 'credit_card', false, null),
       ('00000000-0000-0000-0000-00000000f013', 'LLC-A', 'deposit', 10, '2026-12-20', '1237', 'other', false, null),
       ('00000000-0000-0000-0000-00000000f014', 'LLC-A', 'deposit', 10, '2026-12-20', 'QB CC', null, false, null),
       ('00000000-0000-0000-0000-00000000f015', 'LLC-A', 'deposit', 10, '2026-12-20', '1238', 'check', true, null),
       ('00000000-0000-0000-0000-00000000f016', 'LLC-A', 'deposit', 10, '2026-12-20', '1239', 'check', false, gen_random_uuid()),
       ('00000000-0000-0000-0000-00000000f017', 'LLC-A', 'purchase', 10, '2026-12-20', '1240', 'check', false, null);
select pg_temp.chk('cash/ach/card/other/no number/cash-not-deposited/banked/purchase all kept out',
  not exists (select 1 from public.check_deposit_pni where pni_transaction_id::text like '%f01_'));
select set_config('request.jwt.claim.sub', '', false);
insert into public.pni_transaction (id, llc_id, txn_type, amount, transaction_date, reference_number, payment_method)
values ('00000000-0000-0000-0000-00000000f018', 'LLC-A', 'deposit', 10, '2026-12-20', '1241', 'check');
select pg_temp.chk('insert with no login (import/migration) kept out',
  not exists (select 1 from public.check_deposit_pni where pni_transaction_id = '00000000-0000-0000-0000-00000000f018'));
select set_config('request.jwt.claim.sub', '00000000-0000-0000-0000-0000000000a1', false);

-- 4. split check: PNI row first (as Post Payment writes it), then two payment rows, one check group
insert into public.pni_transaction (id, llc_id, txn_type, amount, transaction_date, reference_number, payment_method, check_group_id)
values ('00000000-0000-0000-0000-00000000f020', 'LLC-A', 'deposit', 40, '2026-12-21', '5555', 'check',
        '00000000-0000-0000-0000-0000000000e1');
insert into public.accounting_payment (id, method, check_group_id, reference_number, llc_id, payment_date, amount)
values ('00000000-0000-0000-0000-00000000d001', 'check', '00000000-0000-0000-0000-0000000000e1', '5555', 'LLC-A', '2026-12-21', 100),
       ('00000000-0000-0000-0000-00000000d002', 'check', '00000000-0000-0000-0000-0000000000e1', '5555', 'LLC-A', '2026-12-21', 60);
select pg_temp.chk('split check: one item',
  (select count(*) from public.check_deposit where check_key = 'group:00000000-0000-0000-0000-0000000000e1') = 1);
select pg_temp.chk('split check: one task',
  (select count(*) from public.task t join public.check_deposit d on d.id = t.source_entity_id
    where d.check_key = 'group:00000000-0000-0000-0000-0000000000e1') = 1);
select pg_temp.chk('split check: expected 200 (PNI counted once)',
  (select public.check_deposit_expected_amount(id) from public.check_deposit
    where check_key = 'group:00000000-0000-0000-0000-0000000000e1') = 200);

-- 5. split check the other way round: payment first, then PNI
insert into public.accounting_payment (id, method, check_group_id, reference_number, llc_id, payment_date, amount)
values ('00000000-0000-0000-0000-00000000d003', 'check', '00000000-0000-0000-0000-0000000000e2', '6666', 'LLC-A', '2026-12-21', 100);
insert into public.pni_transaction (id, llc_id, txn_type, amount, transaction_date, reference_number, payment_method, check_group_id)
values ('00000000-0000-0000-0000-00000000f021', 'LLC-A', 'deposit', 25, '2026-12-21', '6666', 'check',
        '00000000-0000-0000-0000-0000000000e2');
select pg_temp.chk('payment first: one item, expected 125',
  (select count(*) = 1 and max(public.check_deposit_expected_amount(id)) = 125 from public.check_deposit
    where check_key = 'group:00000000-0000-0000-0000-0000000000e2'));

-- 6. voiding: the payment side of a split check alone does not drop it; the PNI-only item drops when voided
update public.accounting_payment set is_soft_deleted = true
 where id in ('00000000-0000-0000-0000-00000000d001', '00000000-0000-0000-0000-00000000d002');
select pg_temp.chk('payments voided, PNI live: item stays',
  (select status from public.check_deposit where check_key = 'group:00000000-0000-0000-0000-0000000000e1') = 'to_deposit');
select pg_temp.chk('...and expected is now the PNI part 40',
  (select public.check_deposit_expected_amount(id) from public.check_deposit
    where check_key = 'group:00000000-0000-0000-0000-0000000000e1') = 40);
update public.pni_transaction set voided_at = now() where id = '00000000-0000-0000-0000-00000000f020';
select pg_temp.chk('all voided: item removed, task cancelled',
  (select d.status = 'removed' and t.status = 'cancelled' from public.check_deposit d join public.task t on t.id = d.task_id
    where d.check_key = 'group:00000000-0000-0000-0000-0000000000e1'));
update public.pni_transaction set deleted_at = now() where id = '00000000-0000-0000-0000-00000000f002';
select pg_temp.chk('PNI-only deleted: item removed',
  (select d.status from public.check_deposit d join public.check_deposit_pni l on l.deposit_id = d.id
    where l.pni_transaction_id = '00000000-0000-0000-0000-00000000f002') = 'removed');

-- 7. the list shows the PNI row and its amount
select set_config('request.jwt.claim.sub', '00000000-0000-0000-0000-0000000000a2', false);
select pg_temp.chk('list: PNI-only item shows resident and source',
  exists (select 1 from jsonb_array_elements(public.check_deposit_list() -> 'items') i
           where i -> 'pni_rows' -> 0 ->> 'resident' = 'Pat Doe' and i -> 'pni_rows' -> 0 ->> 'source' = 'CEPS'
             and (i ->> 'pni_amount')::numeric = 200 and (i ->> 'expected_amount')::numeric = 200));

-- 8. a check number reused at another company/date does not merge
insert into public.pni_transaction (id, llc_id, txn_type, amount, transaction_date, reference_number, payment_method)
values ('00000000-0000-0000-0000-00000000f030', 'LLC-B', 'deposit', 200, '2026-12-18', '1441429', 'check');
select pg_temp.chk('same number other company: separate item',
  (select count(distinct deposit_id) from public.check_deposit_pni
    where pni_transaction_id in ('00000000-0000-0000-0000-00000000f001', '00000000-0000-0000-0000-00000000f030')) = 2);

-- 9. a fault never blocks the PNI deposit
alter table public.check_deposit rename to check_deposit_x;
insert into public.pni_transaction (id, llc_id, txn_type, amount, transaction_date, reference_number, payment_method)
values ('00000000-0000-0000-0000-00000000f040', 'LLC-A', 'deposit', 5, '2026-12-22', '7777', 'check');
alter table public.check_deposit_x rename to check_deposit;
select pg_temp.chk('queue fault: PNI deposit still saved',
  exists (select 1 from public.pni_transaction where id = '00000000-0000-0000-0000-00000000f040'));

-- 10. no client role can read the new link table
select pg_temp.chk('check_deposit_pni: no client privilege',
  not has_table_privilege('authenticated', 'public.check_deposit_pni', 'select')
  and not has_table_privilege('anon', 'public.check_deposit_pni', 'select'));

-- 11. Post Payment's undo: a PNI row hard-deleted after it queued -> delete works, item removed
insert into public.pni_transaction (id, llc_id, txn_type, amount, transaction_date, reference_number, payment_method)
values ('00000000-0000-0000-0000-00000000f050', 'LLC-A', 'deposit', 75, '2026-12-23', '5550001', 'check');
select pg_temp.chk('hard delete: queued first',
  exists (select 1 from public.check_deposit_pni where pni_transaction_id = '00000000-0000-0000-0000-00000000f050'));
delete from public.pni_transaction where id = '00000000-0000-0000-0000-00000000f050';
select pg_temp.chk('hard delete: row is gone',
  not exists (select 1 from public.pni_transaction where id = '00000000-0000-0000-0000-00000000f050'));
select pg_temp.chk('hard delete: item removed',
  (select d.status from public.check_deposit d join public.check_deposit_pni l on l.deposit_id = d.id
    where l.pni_transaction_id = '00000000-0000-0000-0000-00000000f050') = 'removed');

select n, name, case when ok then 'pass' else 'FAIL' end as result from r order by n;
select count(*) filter (where ok) as passed, count(*) filter (where not ok) as failed from r;
