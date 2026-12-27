-- Behaviour proof for migration 20261225211700. Every check raises on failure.
\set ON_ERROR_STOP 1
set client_min_messages = notice;
\pset tuples_only on
\pset format unaligned
create function pg_temp.ok(c boolean, what text) returns void language plpgsql as $$
begin if not coalesce(c, false) then raise exception 'FAIL: %', what; end if; raise notice 'PASS: %', what; end $$;

insert into payer_alias (id, canonical) values
 ('00000000-0000-0000-0000-0000000000a1', 'mastercare_long_term'),
 ('00000000-0000-0000-0000-0000000000a2', 'private_pay');
insert into resident (id, first_name, last_name, llc_id) values
 ('00000000-0000-0000-0000-000000000001', 'Ava',  'Quillfeather', 'LLC-A'),
 ('00000000-0000-0000-0000-000000000002', 'Bea',  'Tollan',   'LLC-A'),
 ('00000000-0000-0000-0000-000000000003', 'Cal',  'Ruizer',   'LLC-A'),
 ('00000000-0000-0000-0000-000000000004', 'Dee',  'Crossley', 'LLC-A'),
 ('00000000-0000-0000-0000-000000000005', 'Ed',   'Smithson', 'LLC-A'),
 ('00000000-0000-0000-0000-000000000006', 'Eli',  'Smithers', 'LLC-A'),
 ('00000000-0000-0000-0000-000000000007', 'Fay',  'Privton',  'LLC-A');
insert into user_profile values ('00000000-0000-0000-0000-0000000000f1', 'staff@example.test');

-- Ava: Oct + Nov 6,517.97 and May 7,500 open; a collection case of 20,535.94.
insert into accounting_invoice (id, number, resident_id, payer_alias_id, total, balance, status, period_start, period_end, llc_id) values
 ('00000000-0000-0000-0000-00000000a005', 'A-INV-2026-0005', '00000000-0000-0000-0000-000000000001', '00000000-0000-0000-0000-0000000000a1', 5200.00, 5200.00, 'overdue', '2026-05-01', '2026-05-31', 'LLC-A'),
 ('00000000-0000-0000-0000-00000000a010', 'A-INV-2026-0010', '00000000-0000-0000-0000-000000000001', '00000000-0000-0000-0000-0000000000a1', 4810.55, 4810.55, 'overdue', '2026-10-01', '2026-10-31', 'LLC-A'),
 ('00000000-0000-0000-0000-00000000a011', 'A-INV-2026-0011', '00000000-0000-0000-0000-000000000001', '00000000-0000-0000-0000-0000000000a1', 4810.55, 4810.55, 'open',    '2026-11-01', '2026-11-30', 'LLC-A'),
-- Bea: one invoice, payment already posted with the Bill.com id.
 ('00000000-0000-0000-0000-00000000b011', 'A-INV-2026-0111', '00000000-0000-0000-0000-000000000002', '00000000-0000-0000-0000-0000000000a1', 4000.00, 0, 'paid', '2026-11-01', '2026-11-30', 'LLC-A'),
-- Cal: paid by hand, no reference.
 ('00000000-0000-0000-0000-00000000c011', 'A-INV-2026-0211', '00000000-0000-0000-0000-000000000003', '00000000-0000-0000-0000-0000000000a1', 3000.00, 0, 'paid', '2026-11-01', '2026-11-30', 'LLC-A'),
-- Dee: invoice in LLC-A, money lands in LLC-B.
 ('00000000-0000-0000-0000-00000000d011', 'A-INV-2026-0311', '00000000-0000-0000-0000-000000000004', '00000000-0000-0000-0000-0000000000a1', 2500.00, 2500.00, 'open', '2026-11-01', '2026-11-30', 'LLC-A'),
-- Ed and Eli: both "E Smith..." on MasterCare.
 ('00000000-0000-0000-0000-00000000e011', 'A-INV-2026-0411', '00000000-0000-0000-0000-000000000005', '00000000-0000-0000-0000-0000000000a1', 1000.00, 1000.00, 'open', '2026-11-01', '2026-11-30', 'LLC-A'),
 ('00000000-0000-0000-0000-00000000e012', 'A-INV-2026-0412', '00000000-0000-0000-0000-000000000006', '00000000-0000-0000-0000-0000000000a1', 1000.00, 1000.00, 'open', '2026-11-01', '2026-11-30', 'LLC-A'),
-- Fay: private pay only.
 ('00000000-0000-0000-0000-00000000f011', 'A-INV-2026-0511', '00000000-0000-0000-0000-000000000007', '00000000-0000-0000-0000-0000000000a2', 900.00, 900.00, 'open', '2026-11-01', '2026-11-30', 'LLC-A');
insert into collection_case (id, resident_id, payer_alias_id, llc_id, balance_due) values
 ('00000000-0000-0000-0000-0000000cc001', '00000000-0000-0000-0000-000000000001', '00000000-0000-0000-0000-0000000000a1', 'LLC-A', 14821.10),
 ('00000000-0000-0000-0000-0000000cc004', '00000000-0000-0000-0000-000000000004', '00000000-0000-0000-0000-0000000000a1', 'LLC-A', 2500.00);
insert into collection_payment_plan (collection_case_id) values ('00000000-0000-0000-0000-0000000cc004');
insert into collections_worklist_item (collection_case_id) values ('00000000-0000-0000-0000-0000000cc004');

insert into accounting_payment (id, llc_id, invoice_id, resident_id, payer_alias_id, amount, payment_date, method, reference_number) values
 ('00000000-0000-0000-0000-0000000bb001', 'LLC-A', '00000000-0000-0000-0000-00000000b011', '00000000-0000-0000-0000-000000000002', '00000000-0000-0000-0000-0000000000a1', 4000.00, '2026-12-18', 'ach', '456BBBBBBBBBBB1'),
 ('00000000-0000-0000-0000-0000000cc101', 'LLC-A', '00000000-0000-0000-0000-00000000c011', '00000000-0000-0000-0000-000000000003', '00000000-0000-0000-0000-0000000000a1', 3000.00, '2026-12-15', 'check', 'chk 1001');

insert into bank_transaction (id, llc_id, transaction_date, amount, direction, description, source, pending) values
 ('00000000-0000-0000-0000-0000000d0001', 'LLC-A', '2026-12-22', 4810.55, 'credit', 'Mastercare Receivable 016AAAAAAAAAAA1 016AAAAAAAAAAA1 Mastercare Bill.com Inv A Quillfeather - Oct', 'plaid', false),
 ('00000000-0000-0000-0000-0000000d0002', 'LLC-A', '2026-12-22', 4810.55, 'credit', 'Mastercare Receivable 016AAAAAAAAAAA2 016AAAAAAAAAAA2 Mastercare Bill.com Inv A Quillfeather', 'plaid', false),
 ('00000000-0000-0000-0000-0000000d0003', 'LLC-A', '2026-12-20', 4000.00, 'credit', 'Mastercare Receivable 456BBBBBBBBBBB1 456BBBBBBBBBBB1 Mastercare Bill.com Inv B Tollan', 'plaid', false),
 ('00000000-0000-0000-0000-0000000d0004', 'LLC-A', '2026-12-19', 3000.00, 'credit', 'Mastercare Receivable 777CCCCCCCCCCC1 777CCCCCCCCCCC1 Mastercare Bill.com Inv C Ruiz', 'csv', false),
 ('00000000-0000-0000-0000-0000000d0005', 'LLC-B', '2026-12-19', 2500.00, 'credit', 'Mastercare Receivable 777DDDDDDDDDDD1 777DDDDDDDDDDD1 Mastercare Bill.com Inv D Crossley', 'plaid', false),
 ('00000000-0000-0000-0000-0000000d0006', 'LLC-A', '2026-12-19', 1000.00, 'credit', 'Mastercare Receivable 777EEEEEEEEEEE1 777EEEEEEEEEEE1 Mastercare Bill.com Inv E Smith', 'plaid', false),
 ('00000000-0000-0000-0000-0000000d0007', 'LLC-A', '2026-12-19', 1500.00, 'credit', 'Mastercare Receivable 888GGGGGGGGGGG1 888GGGGGGGGGGG1 Mastercare Bill.com Inv A Quillfeather', 'plaid', false),
 ('00000000-0000-0000-0000-0000000d0008', 'LLC-A', '2026-12-19', 1500.00, 'credit', 'Mastercare Receivable 888GGGGGGGGGGG1 888GGGGGGGGGGG1 Mastercare Bill.com Inv A Quillfeather', 'csv', false),
 ('00000000-0000-0000-0000-0000000d0009', 'LLC-A', '2026-12-23', 4810.55, 'credit', 'Mastercare Receivable 016AAAAAAAAAAA9 016AAAAAAAAAAA9 Mastercare Bill.com Inv A Quillfeather', 'plaid', true),
 ('00000000-0000-0000-0000-0000000d0010', 'LLC-A', '2026-12-19', 900.00, 'credit', 'MOBILE DEPOSIT REF 12345', 'plaid', false),
 ('00000000-0000-0000-0000-0000000d0011', 'LLC-A', '2026-12-19', 1000.00, 'credit', 'Mastercare Receivable 777HHHHHHHHHHH1 777HHHHHHHHHHH1 Mastercare Bill.com Inv M', 'csv', false);

-- Parser
select pg_temp.ok((mc_deposit_memo_parse('Mastercare Receivable 016AAAAAAAAAAA1 016AAAAAAAAAAA1 Mastercare Bill.com Inv A Quillfeather')->>'billcom_id') = '016AAAAAAAAAAA1', 'parser takes the Bill.com id');
select pg_temp.ok((mc_deposit_memo_parse('MASTERCARE Bill.com 996123456789012 Inv A Quill')->>'billcom_id') is null, 'parser ignores an all-digit trace number');
select pg_temp.ok((mc_deposit_memo_parse('Mastercare Receivable 016AAAAAAAAAAA1 016AAAAAAAAAAA1 Mastercare Bill.com Inv 2001 T. Whitfield - Oct')) @> '{"invoice_no":"2001","initial":"T","surname_norm":"whitfield","month":10}', 'parser reads invoice no, initial, surname, month');
select pg_temp.ok((mc_deposit_memo_parse('Mastercare Receivable 016AAAAAAAAAAA1 016AAAAAAAAAAA1 Mastercare Bill.com Inv A Quill Outpatient')->>'month') is null, 'a word that is not a month is not a month');
select pg_temp.ok(not (mc_deposit_memo_parse('ZELLE FROM X')->>'is_mastercare')::boolean, 'non-MasterCare memo');

-- Plans
select pg_temp.ok(mc_deposit_plan('00000000-0000-0000-0000-0000000d0001') @> '{"action":"post_new","confidence":"medium","invoice_number":"A-INV-2026-0010"}', 'two same-balance invoices: the memo month picks October, medium (not automatic)');
select pg_temp.ok(mc_deposit_plan('00000000-0000-0000-0000-0000000d0002') @> '{"action":"hold","matching_invoices":2}'
  and mc_deposit_plan('00000000-0000-0000-0000-0000000d0002')->>'reason' like '%does not say which month%'
  and jsonb_array_length(mc_deposit_plan('00000000-0000-0000-0000-0000000d0002')->'candidate_invoices') = 2
  and mc_deposit_plan('00000000-0000-0000-0000-0000000d0002')->>'open_invoices' like '%A-INV-2026-0010%A-INV-2026-0011%'
  and mc_deposit_plan('00000000-0000-0000-0000-0000000d0002')->>'plan_key' is null,
  'two same-balance invoices and no month in the memo: hold, lists both, nothing to apply');
select pg_temp.ok(mc_deposit_plan('00000000-0000-0000-0000-0000000d0003') @> '{"action":"link_existing","confidence":"high"}', 'payment already posted with the Bill.com id: link, high');
select pg_temp.ok(mc_deposit_plan('00000000-0000-0000-0000-0000000d0004') @> '{"action":"link_existing","confidence":"medium"}', 'hand-posted payment, same amount, near date: link, medium');
select pg_temp.ok(mc_deposit_plan('00000000-0000-0000-0000-0000000d0005') @> '{"action":"hold"}' and mc_deposit_plan('00000000-0000-0000-0000-0000000d0005')->>'reason' like '%intercompany%', 'money in another company: hold for an intercompany transfer');
select pg_temp.ok(mc_deposit_plan('00000000-0000-0000-0000-0000000d0006')->>'reason' like 'More than one MasterCare resident%', 'two residents match: hold');
select pg_temp.ok(mc_deposit_plan('00000000-0000-0000-0000-0000000d0007')->>'reason' like 'The same Bill.com payment id%', 'same Bill.com id on two bank lines: hold');
select pg_temp.ok(mc_deposit_plan('00000000-0000-0000-0000-0000000d0009')->>'reason' like '%pending%', 'pending at the bank: hold');
select pg_temp.ok(mc_deposit_plan('00000000-0000-0000-0000-0000000d0010')->>'reason' = 'Not a MasterCare deposit.', 'not MasterCare: hold');
select pg_temp.ok(mc_deposit_plan('00000000-0000-0000-0000-0000000d0011')->>'reason' like '%no usable resident name%', 'initial only: hold');

-- Gates
do $$ begin
  perform mc_deposit_queue(null);
  raise exception 'FAIL: queue opened without money access';
exception when insufficient_privilege then raise notice 'PASS: queue refused without money access'; end $$;
select pg_temp.ok(not has_function_privilege('authenticated', 'mc_deposit_plan(uuid)', 'execute'), 'signed-in users cannot run the plan function directly');
select pg_temp.ok(not has_function_privilege('authenticated', 'mc_deposit_apply__impl(uuid,text,boolean,boolean)', 'execute'), 'signed-in users cannot run the inner apply');
select pg_temp.ok(not has_function_privilege('authenticated', 'mc_deposit_autopost_run(boolean)', 'execute'), 'signed-in users cannot run the auto post');
select pg_temp.ok(not has_function_privilege('anon', 'mc_deposit_apply(uuid,text,boolean)', 'execute'), 'anon cannot apply');
select pg_temp.ok((select not active from cron.job where jobname = 'mc-deposit-autopost-daily'), 'cron job registered inactive');

set test.money_ok = 'on';
set request.jwt.claim.sub = '00000000-0000-0000-0000-0000000000f1';
select pg_temp.ok(jsonb_array_length(mc_deposit_queue('2026-01-01')) = 10, 'queue lists the 10 open MasterCare deposits (not the non-MasterCare one)');

select pg_temp.ok(mc_deposit_apply('00000000-0000-0000-0000-0000000d0002', null, false)->>'error' like '%does not say which month%', 'a hold cannot be applied');
insert into bank_transaction (id, llc_id, transaction_date, amount, direction, description, source) values
 ('00000000-0000-0000-0000-0000000d0019', 'LLC-A', '2026-12-22', 4810.55, 'credit', 'Mastercare Receivable 016AAAAAAAAAAB9 016AAAAAAAAAAB9 Mastercare Bill.com Inv A Quillfeather - Mar', 'csv');
select pg_temp.ok(mc_deposit_plan('00000000-0000-0000-0000-0000000d0019') @> '{"action":"hold","matching_invoices":2}', 'memo month that matches no candidate: hold');
insert into accounting_invoice (id, number, resident_id, payer_alias_id, total, balance, status, period_start, period_end, llc_id)
  select '00000000-0000-0000-0000-00000000ad10', 'A-INV-2025-0010', resident_id, payer_alias_id, total, balance, 'open', '2025-10-01', '2025-10-31', llc_id
    from accounting_invoice where number = 'A-INV-2026-0010';
select pg_temp.ok(mc_deposit_plan('00000000-0000-0000-0000-0000000d0001') @> '{"action":"hold","matching_invoices":3}', 'two candidates share the memo month (two years): hold');
delete from accounting_invoice where id = '00000000-0000-0000-0000-00000000ad10';
delete from bank_transaction where id = '00000000-0000-0000-0000-0000000d0019';
-- Dry run writes nothing.
create temp table snap as
  select (select count(*) from accounting_payment) p, (select sum(balance) from accounting_invoice) b,
         (select count(*) from billing_audit_log) l, (select count(*) filter (where status = 'reconciled') from bank_transaction) r;
select pg_temp.ok(mc_deposit_apply('00000000-0000-0000-0000-0000000d0001',
  mc_deposit_plan('00000000-0000-0000-0000-0000000d0001')->>'plan_key') @> '{"ok":true,"dry_run":true}', 'dry run answers ok');
select pg_temp.ok((select (select count(*) from accounting_payment) = p and (select sum(balance) from accounting_invoice) = b
   and (select count(*) from billing_audit_log) = l and (select count(*) filter (where status = 'reconciled') from bank_transaction) = r from snap),
  'dry run left every table as it was');

-- Stale plan refused.
select pg_temp.ok(mc_deposit_apply('00000000-0000-0000-0000-0000000d0001', 'stale', false)->>'error' like '%changed since%', 'stale plan key refused');

-- Real apply: Ava deposit 1 -> October invoice.
select pg_temp.ok(mc_deposit_apply('00000000-0000-0000-0000-0000000d0001',
  mc_deposit_plan('00000000-0000-0000-0000-0000000d0001')->>'plan_key', false) @> '{"ok":true,"action":"post_new"}', 'post Ava deposit 1');
select pg_temp.ok((select balance = 0 and status = 'paid' and amount_paid = 4810.55 from accounting_invoice where number = 'A-INV-2026-0010'), 'October invoice paid in full');
select pg_temp.ok((select count(*) = 1 and sum(amount) = 4810.55 from accounting_payment where bank_transaction_id = '00000000-0000-0000-0000-0000000d0001'), 'one payment, tied to the bank line');
select pg_temp.ok((select count(*) = 0 from accounting_payment where cascaded_from_payment_id is not null), 'the overpayment cascade moved nothing');
select pg_temp.ok((select status = 'reconciled' and has_matched_payments from bank_transaction where id = '00000000-0000-0000-0000-0000000d0001'), 'bank line reconciled and matched');
select pg_temp.ok((select balance_due = 10010.55 and status = 'open' from collection_case where id = '00000000-0000-0000-0000-0000000cc001'), 'collection case re-totalled');
select pg_temp.ok((select performed_by = 'CRM user' and performed_by_id = '00000000-0000-0000-0000-0000000000f1' and performed_by_email = 'staff@example.test' from billing_audit_log where action = 'mc_deposit_posted'), 'audit row names the signed-in staff member');
select pg_temp.ok(mc_deposit_plan('00000000-0000-0000-0000-0000000d0001')->>'action' = 'done', 'posted deposit now plans as done');
select pg_temp.ok(mc_deposit_plan('00000000-0000-0000-0000-0000000d0002') @> '{"action":"post_new","confidence":"high","invoice_number":"A-INV-2026-0011"}', 'second Ava deposit now plans November, high');

-- Link by Bill.com id.
select pg_temp.ok(mc_deposit_apply('00000000-0000-0000-0000-0000000d0003', mc_deposit_plan('00000000-0000-0000-0000-0000000d0003')->>'plan_key', false) @> '{"ok":true,"action":"link_existing"}', 'link Bea deposit');
select pg_temp.ok((select bank_transaction_id = '00000000-0000-0000-0000-0000000d0003' from accounting_payment where id = '00000000-0000-0000-0000-0000000bb001'), 'Bea payment tied, no new payment');
select pg_temp.ok((select count(*) = 0 from accounting_payment where resident_id = '00000000-0000-0000-0000-000000000002' and id <> '00000000-0000-0000-0000-0000000bb001'), 'no second Bea payment');

-- Automatic run.
reset request.jwt.claim.sub;
select pg_temp.ok(mc_deposit_autopost_run(false) @> '{"skipped":"switch is off"}', 'auto run does nothing while the switch is off');
select pg_temp.ok((mc_deposit_autopost_run(true)->>'would_do')::int = 1, 'auto dry run: only the high-confidence Ava November deposit');
insert into app_config values ('mc_deposit_autopost', 'on');
create temp table before_auto as select count(*) n from accounting_payment;
select pg_temp.ok(mc_deposit_autopost_run(false) @> '{"done":1,"failed":0}', 'auto run posts exactly one');
select pg_temp.ok((select source = 'plaid' from bank_transaction where id = (select bank_transaction_id from accounting_payment p join billing_audit_log l on l.entity_id = p.id::text where l.action = 'mc_deposit_autopost')), 'auto run only takes bank feed rows');
select pg_temp.ok((select balance = 0 and status = 'paid' from accounting_invoice where number = 'A-INV-2026-0011'), 'November invoice paid by the auto run');
select pg_temp.ok((select count(*) from accounting_payment) = (select n + 1 from before_auto), 'one new payment row');
select pg_temp.ok((select performed_by = 'System (automatic)' and performed_by_id is null from billing_audit_log where action = 'mc_deposit_autopost'), 'auto rows say System');
select pg_temp.ok((select bank_transaction_id is null from accounting_payment where id = '00000000-0000-0000-0000-0000000cc101'), 'medium-confidence hand-posted link left for a person');
set request.jwt.claim.sub = '00000000-0000-0000-0000-0000000000f1';
do $$ begin
  perform mc_deposit_autopost_run(true);
  raise exception 'FAIL: signed-in user ran the auto post';
exception when insufficient_privilege then raise notice 'PASS: auto post refused for a signed-in user'; end $$;

-- A deposit that clears a resident's last balance closes the collection case, plan and worklist item.
insert into resident (id, first_name, last_name, llc_id) values ('00000000-0000-0000-0000-000000000008', 'Gus', 'Hallorann', 'LLC-A'),
  ('00000000-0000-0000-0000-000000000009', 'Hal', 'Ingersoll', 'LLC-A');
insert into accounting_invoice (id, number, resident_id, payer_alias_id, total, balance, status, period_start, period_end, llc_id, legacy_qb_invoice_number) values
 ('00000000-0000-0000-0000-000000009a11', 'A-INV-2026-0611', '00000000-0000-0000-0000-000000000008', '00000000-0000-0000-0000-0000000000a1', 1200.00, 1200.00, 'overdue', '2026-11-01', '2026-11-30', 'LLC-A', null),
 ('00000000-0000-0000-0000-000000009a12', 'A-INV-2026-0612', '00000000-0000-0000-0000-000000000008', '00000000-0000-0000-0000-0000000000a1', 1200.00, 1200.00, 'open', '2026-12-01', '2026-12-31', 'LLC-A', '1043'),
 ('00000000-0000-0000-0000-0000000098a1', 'A-INV-2026-0711', '00000000-0000-0000-0000-000000000009', '00000000-0000-0000-0000-0000000000a1', 800.00, 0, 'paid', '2026-11-01', '2026-11-30', 'LLC-A', null);
insert into collection_case (id, resident_id, payer_alias_id, llc_id, balance_due) values
 ('00000000-0000-0000-0000-0000000cc008', '00000000-0000-0000-0000-000000000008', '00000000-0000-0000-0000-0000000000a1', 'LLC-A', 2400.00);
insert into collection_payment_plan (collection_case_id) values ('00000000-0000-0000-0000-0000000cc008');
insert into collections_worklist_item (collection_case_id) values ('00000000-0000-0000-0000-0000000cc008');
insert into accounting_payment (id, llc_id, invoice_id, resident_id, payer_alias_id, amount, payment_date, method, reference_number) values
 ('00000000-0000-0000-0000-00000009b001', 'LLC-A', '00000000-0000-0000-0000-0000000098a1', '00000000-0000-0000-0000-000000000009', '00000000-0000-0000-0000-0000000000a1', 800.00, '2026-12-18', 'ach', '999IIIIIIIIIII1');
insert into bank_transaction (id, llc_id, transaction_date, amount, direction, description, source) values
 ('00000000-0000-0000-0000-0000000d0012', 'LLC-A', '2026-12-21', 1200.00, 'credit', 'Mastercare Receivable 555JJJJJJJJJJJ1 555JJJJJJJJJJJ1 Mastercare Bill.com Inv 1043 G Hallor', 'csv'),
 ('00000000-0000-0000-0000-0000000d0013', 'LLC-A', '2026-12-21', 1200.00, 'credit', 'Mastercare Receivable 555JJJJJJJJJJJ2 555JJJJJJJJJJJ2 Mastercare Bill.com Inv G Hallorann', 'csv'),
 ('00000000-0000-0000-0000-0000000d0014', 'LLC-B', '2026-12-21', 800.00, 'credit', 'Mastercare Receivable 999IIIIIIIIIII1 999IIIIIIIIIII1 Mastercare Bill.com Inv H Ingersoll', 'plaid');
select pg_temp.ok(mc_deposit_plan('00000000-0000-0000-0000-0000000d0012') @> '{"action":"post_new","confidence":"medium","name_match":"start of name only","invoice_number":"A-INV-2026-0612"}', 'memo invoice number picks December; a cut-off surname keeps it medium');
select pg_temp.ok(mc_deposit_plan('00000000-0000-0000-0000-0000000d0012')->>'open_invoices' like '%A-INV-2026-0611%A-INV-2026-0612%', 'a post plan lists the other open invoices');
select pg_temp.ok(mc_deposit_plan('00000000-0000-0000-0000-0000000d0014')->>'reason' like 'This Bill.com payment was posted in another company%', 'Bill.com payment posted in another company: hold');
select pg_temp.ok(mc_deposit_apply('00000000-0000-0000-0000-0000000d0012', mc_deposit_plan('00000000-0000-0000-0000-0000000d0012')->>'plan_key', false) @> '{"ok":true}', 'post Gus December');
select pg_temp.ok((select balance_due = 1200 and status = 'open' from collection_case where id = '00000000-0000-0000-0000-0000000cc008'), 'Gus case still open at 1,200');
select pg_temp.ok(mc_deposit_apply('00000000-0000-0000-0000-0000000d0013', mc_deposit_plan('00000000-0000-0000-0000-0000000d0013')->>'plan_key', false) @> '{"ok":true}', 'post Gus November');
select pg_temp.ok((select status = 'closed' and balance_due = 0 from collection_case where id = '00000000-0000-0000-0000-0000000cc008'), 'Gus case closed at zero');
select pg_temp.ok((select status = 'completed' from collection_payment_plan where collection_case_id = '00000000-0000-0000-0000-0000000cc008'), 'Gus payment plan completed');
select pg_temp.ok((select status = 'done' from collections_worklist_item where collection_case_id = '00000000-0000-0000-0000-0000000cc008'), 'Gus worklist item done');

-- Review findings (2026-12-24): next month's payment, another deposit's payment, returned payments.
insert into resident (id, first_name, last_name, llc_id) values ('00000000-0000-0000-0000-000000000010', 'Ivy', 'Jarrow', 'LLC-A'),
  ('00000000-0000-0000-0000-000000000011', 'Kai', 'Lorne', 'LLC-A'), ('00000000-0000-0000-0000-000000000012', 'Liv', 'Marsh', 'LLC-A');
insert into accounting_invoice (id, number, resident_id, payer_alias_id, total, balance, status, period_start, period_end, llc_id) values
 ('00000000-0000-0000-0000-00000000aa10', 'A-INV-2026-0810', '00000000-0000-0000-0000-000000000010', '00000000-0000-0000-0000-0000000000a1', 3333.00, 3333.00, 'open', '2026-10-01', '2026-10-31', 'LLC-A'),
 ('00000000-0000-0000-0000-00000000aa11', 'A-INV-2026-0811', '00000000-0000-0000-0000-000000000010', '00000000-0000-0000-0000-0000000000a1', 3333.00, 0, 'paid', '2026-11-01', '2026-11-30', 'LLC-A'),
 ('00000000-0000-0000-0000-00000000ab11', 'A-INV-2026-0911', '00000000-0000-0000-0000-000000000011', '00000000-0000-0000-0000-0000000000a1', 2222.00, 0, 'paid', '2026-11-01', '2026-11-30', 'LLC-A'),
 ('00000000-0000-0000-0000-00000000ac11', 'A-INV-2026-1011', '00000000-0000-0000-0000-000000000012', '00000000-0000-0000-0000-0000000000a1', 1111.00, 1111.00, 'open', '2026-11-01', '2026-11-30', 'LLC-A');
insert into accounting_payment (llc_id, invoice_id, resident_id, payer_alias_id, amount, payment_date, method, reference_number, status) values
 ('LLC-A', '00000000-0000-0000-0000-00000000aa11', '00000000-0000-0000-0000-000000000010', '00000000-0000-0000-0000-0000000000a1', 3333.00, '2026-11-10', 'ach', '996KKKKKKKKKKK1', 'completed'),
 ('LLC-A', '00000000-0000-0000-0000-00000000ab11', '00000000-0000-0000-0000-000000000011', '00000000-0000-0000-0000-0000000000a1', 2222.00, '2026-11-08', 'check', null, 'completed'),
 ('LLC-A', '00000000-0000-0000-0000-00000000ac11', '00000000-0000-0000-0000-000000000012', '00000000-0000-0000-0000-0000000000a1', 1111.00, '2026-11-08', 'ach', '996MMMMMMMMMMM1', 'returned');
insert into bank_transaction (id, llc_id, transaction_date, amount, direction, description, source) values
 ('00000000-0000-0000-0000-0000000d0015', 'LLC-A', '2026-11-05', 3333.00, 'credit', 'Mastercare Receivable 996LLLLLLLLLLL1 996LLLLLLLLLLL1 Mastercare Bill.com Inv I Jarrow', 'csv'),
 ('00000000-0000-0000-0000-0000000d0016', 'LLC-A', '2026-11-05', 2222.00, 'credit', 'Mastercare Receivable 996NNNNNNNNNNN1 996NNNNNNNNNNN1 Mastercare Bill.com Inv K Lorne', 'csv'),
 ('00000000-0000-0000-0000-0000000d0017', 'LLC-A', '2026-11-06', 2222.00, 'credit', 'Mastercare Receivable 996NNNNNNNNNNN2 996NNNNNNNNNNN2 Mastercare Bill.com Inv K Lorne', 'csv'),
 ('00000000-0000-0000-0000-0000000d0018', 'LLC-A', '2026-11-09', 1111.00, 'credit', 'Mastercare Receivable 996MMMMMMMMMMM1 996MMMMMMMMMMM1 Mastercare Bill.com Inv L Marsh', 'csv');
select pg_temp.ok(mc_deposit_plan('00000000-0000-0000-0000-0000000d0015') @> '{"action":"post_new","invoice_number":"A-INV-2026-0810"}', 'a payment carrying another Bill.com id is not taken as hand-posted');
select pg_temp.ok(mc_deposit_plan('00000000-0000-0000-0000-0000000d0016')->>'reason' like 'Another open deposit of the same amount%', 'one hand-posted payment, two open deposits it could be: hold');
select pg_temp.ok(mc_deposit_plan('00000000-0000-0000-0000-0000000d0018')->>'action' = 'post_new', 'a returned payment with the Bill.com id is not tied');

-- Pick button (migration 20261227160500): a held deposit with several possible invoices, posted by a person.
insert into resident (id, first_name, last_name, llc_id) values ('00000000-0000-0000-0000-000000000013', 'Max', 'Nordwell', 'LLC-A');
insert into accounting_invoice (id, number, resident_id, payer_alias_id, total, balance, status, period_start, period_end, llc_id) values
 ('00000000-0000-0000-0000-00000000ad03', 'A-INV-2026-1203', '00000000-0000-0000-0000-000000000013', '00000000-0000-0000-0000-0000000000a1', 5555.00, 5555.00, 'overdue', '2026-03-01', '2026-03-31', 'LLC-A'),
 ('00000000-0000-0000-0000-00000000ad10', 'A-INV-2026-1210', '00000000-0000-0000-0000-000000000013', '00000000-0000-0000-0000-0000000000a1', 5555.00, 5555.00, 'open', '2026-10-01', '2026-10-31', 'LLC-A'),
 ('00000000-0000-0000-0000-00000000ae10', 'A-INV-2026-1310', '00000000-0000-0000-0000-000000000004', '00000000-0000-0000-0000-0000000000a1', 2500.00, 2500.00, 'open', '2026-10-01', '2026-10-31', 'LLC-A');
insert into bank_transaction (id, llc_id, transaction_date, amount, direction, description, source) values
 ('00000000-0000-0000-0000-0000000d0020', 'LLC-A', '2026-12-24', 5555.00, 'credit', 'Mastercare Receivable 996PPPPPPPPPPP1 996PPPPPPPPPPP1 Mastercare Bill.com Inv M Nordwell', 'plaid');
select pg_temp.ok(mc_deposit_plan('00000000-0000-0000-0000-0000000d0020') @> '{"action":"hold","matching_invoices":2}', 'pick: deposit held with two possible invoices');
select pg_temp.ok(mc_deposit_plan('00000000-0000-0000-0000-0000000d0005')->'candidate_invoices' is null
  and mc_deposit_plan('00000000-0000-0000-0000-0000000d0005')->>'reason' like '%intercompany%', 'pick: the wrong-account hold lists no invoices to pick');
select pg_temp.ok(mc_deposit_apply_pick('00000000-0000-0000-0000-0000000d0005', '00000000-0000-0000-0000-00000000d011', false)->>'error' like '%not one it could be%', 'pick: a wrong-account hold cannot be posted');
select pg_temp.ok(mc_deposit_apply_pick('00000000-0000-0000-0000-0000000d0005', '00000000-0000-0000-0000-00000000ae10', false)->>'error' like '%not one it could be%', 'pick: not even to a same-company invoice of the right amount');
select pg_temp.ok(mc_deposit_apply_pick('00000000-0000-0000-0000-0000000d0020', '00000000-0000-0000-0000-00000000ae10', false)->>'error' like '%not one it could be%', 'pick: an invoice outside the list is refused');
select pg_temp.ok(mc_deposit_apply_pick('00000000-0000-0000-0000-0000000d0020', null, false)->>'error' = 'Pick an invoice.', 'pick: no invoice, nothing done');
select pg_temp.ok(mc_deposit_apply_pick('00000000-0000-0000-0000-0000000d0012', '00000000-0000-0000-0000-000000009a12', false)->>'ok' = 'false', 'pick: a deposit that is already posted cannot be picked');
select pg_temp.ok(mc_deposit_apply('00000000-0000-0000-0000-0000000d0020', 'pick|00000000-0000-0000-0000-00000000ad10', false)->>'ok' = 'false', 'pick: the normal Post button cannot be used to post a hold');
select pg_temp.ok(mc_deposit_apply__impl('00000000-0000-0000-0000-0000000d0020', 'x', false, true, '00000000-0000-0000-0000-00000000ad10')->>'error' = 'A pick is never automatic.', 'pick: never automatic');
drop table if exists snap2;
create temp table snap2 as
  select (select count(*) from accounting_payment) p, (select sum(balance) from accounting_invoice) b,
         (select count(*) from billing_audit_log) l, (select count(*) filter (where status = 'reconciled') from bank_transaction) r;
select pg_temp.ok(mc_deposit_apply_pick('00000000-0000-0000-0000-0000000d0020', '00000000-0000-0000-0000-00000000ad10') @> '{"ok":true,"dry_run":true}', 'pick: dry run (the default) answers ok');
select pg_temp.ok((select (select count(*) from accounting_payment) = p and (select sum(balance) from accounting_invoice) = b
   and (select count(*) from billing_audit_log) = l and (select count(*) filter (where status = 'reconciled') from bank_transaction) = r from snap2),
  'pick: dry run left every table as it was');
select pg_temp.ok(mc_deposit_apply_pick('00000000-0000-0000-0000-0000000d0020', '00000000-0000-0000-0000-00000000ad10', false) @> '{"ok":true,"action":"post_new"}', 'pick: staff posts it to October');
select pg_temp.ok((select balance = 0 and status = 'paid' from accounting_invoice where id = '00000000-0000-0000-0000-00000000ad10')
  and (select balance = 5555 and status = 'overdue' from accounting_invoice where id = '00000000-0000-0000-0000-00000000ad03'), 'pick: October paid, March untouched');
select pg_temp.ok((select count(*) = 1 and sum(amount) = 5555 from accounting_payment where bank_transaction_id = '00000000-0000-0000-0000-0000000d0020'), 'pick: one payment, tied to the bank line');
select pg_temp.ok((select status = 'reconciled' from bank_transaction where id = '00000000-0000-0000-0000-0000000d0020'), 'pick: bank line reconciled');
select pg_temp.ok((select performed_by = 'CRM user' and performed_by_id = '00000000-0000-0000-0000-0000000000f1' and notes like '%picked by staff%' from billing_audit_log where action = 'mc_deposit_posted_pick'), 'pick: audit row names the staff member and says it was picked');
select pg_temp.ok(mc_deposit_apply_pick('00000000-0000-0000-0000-0000000d0020', '00000000-0000-0000-0000-00000000ad03', false)->>'ok' = 'false'
  and (select count(*) = 1 from accounting_payment where bank_transaction_id = '00000000-0000-0000-0000-0000000d0020'), 'pick: pressing again posts nothing more');
select pg_temp.ok(not has_function_privilege('authenticated', 'mc_deposit_apply__impl(uuid,text,boolean,boolean,uuid)', 'execute')
  and not has_function_privilege('anon', 'mc_deposit_apply_pick(uuid,uuid,boolean)', 'execute')
  and has_function_privilege('authenticated', 'mc_deposit_apply_pick(uuid,uuid,boolean)', 'execute'), 'pick: grants (signed-in only, inner function closed)');
reset test.money_ok;
do $$ begin
  if mc_deposit_apply_pick('00000000-0000-0000-0000-0000000d0020', '00000000-0000-0000-0000-00000000ad03', true) is not null then
    raise exception 'FAIL: pick ran without the money check'; end if;
exception when insufficient_privilege then raise notice 'PASS: pick refused without money access'; end $$;
set test.money_ok = 'on';

\pset tuples_only off
\pset format aligned
\echo '--- every row after the run ---'
select number, total, amount_paid, balance, status from accounting_invoice order by number;
select resident_id, invoice_id is not null as has_invoice, amount, payment_date, reference_number, bank_transaction_id is not null as tied
  from accounting_payment order by payment_date, amount;
select right(id::text, 4) bank, llc_id, amount, status, has_matched_payments, left(description, 50) memo from bank_transaction order by id;
select id, balance_due, status from collection_case order by id;
select action, performed_by, entity_type from billing_audit_log order by performed_at;
select 'totals' t, (select sum(amount) from accounting_payment where bank_transaction_id is not null) tied_payments,
       (select sum(amount) from bank_transaction where status = 'reconciled') reconciled_deposits,
       (select sum(balance) from accounting_invoice) open_balance;
