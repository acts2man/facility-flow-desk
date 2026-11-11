-- Behaviour of apply_vendor_rules after the debit-only / business-LLC change.
-- Runs against the throwaway cluster only (see scripts/verify-vendor-rules-debit-census-sql.sh).
\set ON_ERROR_STOP on
create or replace function pg_temp.check(label text, ok boolean) returns void language plpgsql as $$
begin if not ok then raise exception 'FAIL: %', label; end if; raise notice 'ok - %', label; end $$;

insert into facility (id, name, llc_id) values
 ('00000000-0000-0000-0000-0000000000a1','Home A','LLC-0001'),
 ('00000000-0000-0000-0000-0000000000a2','Home B','LLC-0001'),
 ('00000000-0000-0000-0000-0000000000b1','Home C','LLC-0013'),
 ('00000000-0000-0000-0000-0000000000b2','Home D','LLC-0013');
insert into accounting_invoice (facility_id, resident_id, status, period_start, period_end)
select f.id, gen_random_uuid(), 'open', '2026-10-01', '2026-10-31'
  from facility f, generate_series(1,3);

insert into vendor_rule (match_pattern, vendor_id, category_id, facility_id, priority) values
 ('7044668', gen_random_uuid(), gen_random_uuid(), '00000000-0000-0000-0000-0000000000a1', 50);
insert into vendor_rule (match_pattern, vendor_id, category_id, split_by_census) values
 ('walmart', gen_random_uuid(), gen_random_uuid(), true);

-- 1. direction
insert into bank_transaction (id, llc_id, amount, direction, vendor_name, transaction_date) values
 ('00000000-0000-0000-0000-000000000001','LLC-0001',2457.99,'credit','SMUD ref 7044668','2026-10-05'),
 ('00000000-0000-0000-0000-000000000002','LLC-0001',100.00,'debit','SMUD ref 7044668','2026-10-05');
-- 2. census split
insert into bank_transaction (id, llc_id, amount, direction, vendor_name, transaction_date) values
 ('00000000-0000-0000-0000-000000000003','LLC-0001',50.01,'debit','Walmart','2026-10-06'),
 ('00000000-0000-0000-0000-000000000004','LLC-0013',70.00,'debit','Walmart','2026-10-06'),
 ('00000000-0000-0000-0000-000000000005','LLC-0013',9.00,'credit','Walmart refund','2026-10-06');

create temp table res as select public.apply_vendor_rules(null, false) j;
select pg_temp.check('examined only the 3 debits', (select (j->>'examined')::int = 3 from res));
select pg_temp.check('credit not coded and vendor not set',
  (select status='pending_coding' and payee_vendor_id is null from bank_transaction where id='00000000-0000-0000-0000-000000000001'));
select pg_temp.check('credit has no allocation', not exists (select 1 from transaction_allocation where bank_transaction_id='00000000-0000-0000-0000-000000000001'));
select pg_temp.check('debit SMUD coded to its home',
  (select count(*)=1 and min(facility_id::text)='00000000-0000-0000-0000-0000000000a1' from transaction_allocation where bank_transaction_id='00000000-0000-0000-0000-000000000002'));
select pg_temp.check('LLC-0001 walmart split across 2 homes, sums exactly',
  (select count(*)=2 and sum(amount)=50.01 from transaction_allocation where bank_transaction_id='00000000-0000-0000-0000-000000000003'));
select pg_temp.check('LLC-0013 walmart NOT split', not exists (select 1 from transaction_allocation where bank_transaction_id='00000000-0000-0000-0000-000000000004'));
select pg_temp.check('LLC-0013 walmart stays pending_coding', (select status='pending_coding' from bank_transaction where id='00000000-0000-0000-0000-000000000004'));
select pg_temp.check('LLC-0013 counted needs_facility, vendor still identified',
  (select (j->>'needs_facility')::int = 1 and (j->>'fully_coded')::int = 2 from res)
  and (select payee_vendor_id is not null from bank_transaction where id='00000000-0000-0000-0000-000000000004'));
select pg_temp.check('LLC-0013 credit untouched', (select payee_vendor_id is null from bank_transaction where id='00000000-0000-0000-0000-000000000005'));
