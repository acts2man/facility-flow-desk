-- Behaviour proof for migration 20270103203100. Runs after 02_checks.sql, 03_transfer_fixture.sql and the migration.
-- Every check raises on failure.
\set ON_ERROR_STOP 1
set client_min_messages = notice;
\pset tuples_only on
\pset format unaligned
create function pg_temp.ok(c boolean, what text) returns void language plpgsql as $$
begin if not coalesce(c, false) then raise exception 'FAIL: %', what; end if; raise notice 'PASS: %', what; end $$;

-- Dee: deposit d0005 ($2,500, LLC-B) and her Oct (ae10) and Nov (d011) invoices in LLC-A (from 02). Add a Dec one of the same amount,
-- one already on a live transfer and one whose month starts after the deposit (neither may be offered).
update bank_transaction set bank_account_id = '00000000-0000-0000-0000-0000000ba00b' where id = '00000000-0000-0000-0000-0000000d0005';
insert into accounting_invoice (id, number, resident_id, payer_alias_id, total, balance, status, period_start, period_end, llc_id) values
 ('00000000-0000-0000-0000-00000000d012', 'A-INV-2026-0312', '00000000-0000-0000-0000-000000000004', '00000000-0000-0000-0000-0000000000a1', 2500.00, 2500.00, 'open', '2026-12-01', '2026-12-31', 'LLC-A'),
 ('00000000-0000-0000-0000-00000000d013', 'A-INV-2026-0313', '00000000-0000-0000-0000-000000000004', '00000000-0000-0000-0000-0000000000a1', 2500.00, 2500.00, 'open', '2026-12-01', '2026-12-31', 'LLC-A'),
 ('00000000-0000-0000-0000-00000000d014', 'A-INV-2026-0314', '00000000-0000-0000-0000-000000000004', '00000000-0000-0000-0000-0000000000a1', 2500.00, 2500.00, 'open', '2027-01-01', '2027-01-31', 'LLC-A');
insert into intercompany_transfer (from_llc_id, to_llc_id, invoice_id, amount, status)
values ('LLC-B', 'LLC-A', '00000000-0000-0000-0000-00000000d013', 2500, 'in_transit');

create temp table _before as
  select (select count(*) from accounting_payment) pays, (select coalesce(sum(balance),0) from accounting_invoice) bal,
         (select count(*) from intercompany_transfer) icts, (select count(*) from task) tasks;

select pg_temp.ok(mc_deposit_plan('00000000-0000-0000-0000-0000000d0005')->>'reason' = mc_deposit_other_company_reason(),
                  'transfer: the plan reason matches the one the button keys on');
select pg_temp.ok((select jsonb_agg(e->>'invoice_number' order by e->>'invoice_number')
                     from jsonb_array_elements(mc_deposit_transfer_targets('00000000-0000-0000-0000-0000000d0005')) e)
                  = '["A-INV-2026-0311", "A-INV-2026-0312", "A-INV-2026-1310"]'::jsonb,
                  'transfer: targets = same resident, other company, exact balance, not on a live transfer, month started by the deposit date');

set test.money_ok = 'off';
do $$ begin
  perform mc_deposit_queue();
  raise exception 'FAIL: queue without the gate';
exception when insufficient_privilege then raise notice 'PASS: queue refuses without the gate'; end $$;
do $$ begin
  perform mc_deposit_start_transfer('00000000-0000-0000-0000-0000000d0005', '00000000-0000-0000-0000-00000000d011', true);
  raise exception 'FAIL: start without the gate';
exception when insufficient_privilege then raise notice 'PASS: start transfer refuses without the gate'; end $$;

set test.money_ok = 'on';
set request.jwt.claim.sub = '00000000-0000-0000-0000-0000000000f1';
select pg_temp.ok(jsonb_array_length((select e->'transfer_invoices' from jsonb_array_elements(mc_deposit_queue(date '2026-01-01')) e
                                       where e->>'bank_transaction_id' = '00000000-0000-0000-0000-0000000d0005')) = 3,
                  'queue: the wrong-company hold lists its three transfer invoices');
select pg_temp.ok((select count(*) from jsonb_array_elements(mc_deposit_queue(date '2026-01-01')) e
                    where e ? 'transfer_invoices' and e->>'bank_transaction_id' <> '00000000-0000-0000-0000-0000000d0005') = 0,
                  'queue: no other row gets transfer invoices');

select pg_temp.ok(mc_deposit_start_transfer('00000000-0000-0000-0000-0000000d0005', '00000000-0000-0000-0000-00000000d013', false)->>'error' like '%not one it could pay%',
                  'start: an invoice already on a live transfer is refused');
select pg_temp.ok(mc_deposit_start_transfer('00000000-0000-0000-0000-0000000d0005', '00000000-0000-0000-0000-00000000d014', false)->>'error' like '%not one it could pay%',
                  'start: an invoice for a month after the deposit is refused');
select pg_temp.ok(mc_deposit_start_transfer('00000000-0000-0000-0000-0000000d0005', '00000000-0000-0000-0000-00000000a010', false)->>'error' like '%not one it could pay%',
                  'start: another resident''s invoice is refused');
select pg_temp.ok(mc_deposit_start_transfer('00000000-0000-0000-0000-0000000d0001', '00000000-0000-0000-0000-00000000d011', false)->>'ok' = 'false',
                  'start: a deposit that is not a wrong-company hold is refused');

select pg_temp.ok((mc_deposit_start_transfer('00000000-0000-0000-0000-0000000d0005', '00000000-0000-0000-0000-00000000d011', true)->>'dry_run')::boolean
                  and (select icts from _before) = (select count(*) from intercompany_transfer)
                  and (select tasks from _before) = (select count(*) from task),
                  'start: the dry run writes nothing');

select pg_temp.ok(mc_deposit_start_transfer('00000000-0000-0000-0000-0000000d0005', '00000000-0000-0000-0000-00000000d011', false)->>'ok' = 'true',
                  'start: the real call succeeds');
select pg_temp.ok((select count(*) = 1 and bool_and(from_llc_id = 'LLC-B' and to_llc_id = 'LLC-A' and amount = 2500
                     and status = 'pending' and invoice_id = '00000000-0000-0000-0000-00000000d011'
                     and resident_id = '00000000-0000-0000-0000-000000000004'
                     and from_bank_account_id = '00000000-0000-0000-0000-0000000ba00b'
                     and to_bank_account_id = '00000000-0000-0000-0000-0000000ba00a'
                     and reason_id = (select id from intercompany_reason where label = 'Payer sent payment to wrong LLC')
                     and created_by_email = 'staff@example.test')
                     from intercompany_transfer where bank_transaction_id = '00000000-0000-0000-0000-0000000d0005'),
                  'start: one pending transfer LLC-B -> LLC-A on the picked invoice, both accounts, tied to the deposit');
select pg_temp.ok((select count(*) = 1 and bool_and(task_type = 'intercompany_send' and assigned_to = '00000000-0000-0000-0000-0000000000f9'
                     and source_entity_type = 'intercompany_transfer' and status = 'pending' and title like 'Send bank transfer $2,500.00:%')
                     from task t where t.source_entity_id = (select id from intercompany_transfer where bank_transaction_id = '00000000-0000-0000-0000-0000000d0005')),
                  'start: the sender gets one send task');
select pg_temp.ok((select count(*) from billing_audit_log where action = 'mc_deposit_transfer_started') = 1, 'start: one audit row');
select pg_temp.ok((select pays from _before) = (select count(*) from accounting_payment)
                  and (select bal from _before) = (select coalesce(sum(balance),0) from accounting_invoice),
                  'start: no payment posted and no invoice balance changed');

select pg_temp.ok(mc_deposit_start_transfer('00000000-0000-0000-0000-0000000d0005', '00000000-0000-0000-0000-00000000d012', false)->>'error' like '%already started%',
                  'start: a second transfer for the same deposit is refused');
select pg_temp.ok((select e->>'action' from jsonb_array_elements(mc_deposit_queue(date '2026-01-01')) e
                    where e->>'bank_transaction_id' = '00000000-0000-0000-0000-0000000d0005') = 'transfer',
                  'queue: the deposit now shows as transfer started');
select pg_temp.ok(mc_deposit_apply('00000000-0000-0000-0000-0000000d0005', coalesce(mc_deposit_plan('00000000-0000-0000-0000-0000000d0005')->>'plan_key', 'x'), false)->>'ok' = 'false',
                  'apply: the deposit still cannot be posted from the MasterCare tab');

-- Even if the plan flips to post_new (a same-company invoice of the same amount appears), the deposit cannot be posted.
insert into accounting_invoice (id, number, resident_id, payer_alias_id, total, balance, status, period_start, period_end, llc_id) values
 ('00000000-0000-0000-0000-00000000d0b1', 'B-INV-2026-0001', '00000000-0000-0000-0000-000000000004', '00000000-0000-0000-0000-0000000000a1', 2500.00, 2500.00, 'open', '2026-11-01', '2026-11-30', 'LLC-B');
select pg_temp.ok(mc_deposit_plan('00000000-0000-0000-0000-0000000d0005')->>'action' = 'post_new', 'flip: the plan now says post_new');
select pg_temp.ok(mc_deposit_apply('00000000-0000-0000-0000-0000000d0005', mc_deposit_plan('00000000-0000-0000-0000-0000000d0005')->>'plan_key', false)->>'error' like '%intercompany transfer was started%',
                  'flip: Post is refused while the transfer is pending');
update intercompany_transfer set status = 'confirmed' where bank_transaction_id = '00000000-0000-0000-0000-0000000d0005';
select pg_temp.ok(mc_deposit_apply('00000000-0000-0000-0000-0000000d0005', mc_deposit_plan('00000000-0000-0000-0000-0000000d0005')->>'plan_key', false)->>'error' like '%intercompany transfer was started%',
                  'flip: Post is refused after the transfer is confirmed');
select pg_temp.ok((select pays from _before) = (select count(*) from accounting_payment), 'flip: no payment was posted');
delete from accounting_invoice where id = '00000000-0000-0000-0000-00000000d0b1';
select pg_temp.ok((select e->>'action' from jsonb_array_elements(mc_deposit_queue(date '2026-01-01')) e
                    where e->>'bank_transaction_id' = '00000000-0000-0000-0000-0000000d0005') = 'done',
                  'queue: once confirmed the deposit is done (not shown)');
update intercompany_transfer set status = 'canceled' where bank_transaction_id = '00000000-0000-0000-0000-0000000d0005';
select pg_temp.ok((select e ? 'transfer_invoices' from jsonb_array_elements(mc_deposit_queue(date '2026-01-01')) e
                    where e->>'bank_transaction_id' = '00000000-0000-0000-0000-0000000d0005'),
                  'queue: a canceled transfer puts the button back');
reset request.jwt.claim.sub;
