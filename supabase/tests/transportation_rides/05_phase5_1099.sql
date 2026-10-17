-- Behaviour of 20261017041047_transportation_phase5_1099_tracking.sql:
-- year-to-date per vendor (live, per calendar year), automatic "1099 required"
-- at the threshold, the W-9 flag, and the non-blocking Record Payment warning.
-- Runs after 04 (rides e001/e002 are unpaid again after its void).
\set ON_ERROR_STOP on

create or replace function pg_temp.check(label text, ok boolean) returns void language plpgsql as $$
begin
  if ok is not true then raise exception 'FAIL: %', label; end if;
  raise notice 'ok: %', label;
end $$;

select set_config('request.jwt.claim.sub', '00000000-0000-0000-0000-0000000004a1', false);

insert into vendor (id, name, display_name, is_1099, w9_on_file) values
  ('00000000-0000-0000-0000-0000000005a1', 'Pat Driver', 'Pat Driver', false, false),
  ('00000000-0000-0000-0000-0000000005a2', 'Not Reportable Inc', 'Not Reportable Inc', false, false),
  ('00000000-0000-0000-0000-0000000005a3', 'Check Only', 'Check Only', false, false),
  ('00000000-0000-0000-0000-0000000005a4', 'Two Years', 'Two Years', false, false);
update vendor set form_1099_type = 'none' where id = '00000000-0000-0000-0000-0000000005a2';

-- Gate: neither finance nor the payout team.
do $$ begin
  begin
    perform * from get_vendor_1099_ytd(2026);
  exception when insufficient_privilege then raise notice 'ok: refused — YTD needs finance or the payout team'; return;
  end;
  raise exception 'FAIL: get_vendor_1099_ytd readable without access';
end $$;
select set_config('test.can_run_payout', 'on', false);

-- Under the threshold: nothing changes.
insert into contractor_payment (vendor_id, llc_id, pay_date, net_amount, payment_type, status) values
  ('00000000-0000-0000-0000-0000000005a1', 'LLC-0001', '2026-03-02', 1200, 'transportation', 'recorded'),
  ('00000000-0000-0000-0000-0000000005a1', 'LLC-0002', '2026-06-02', 700, 'transportation', 'recorded');
select pg_temp.check('$1,900 in 2026: still not 1099 required',
  (select is_1099 is false from vendor where id = '00000000-0000-0000-0000-0000000005a1'));
select pg_temp.check('YTD $1,900, split by LLC, under threshold, no W-9 flag yet',
  (select ytd_total = 1900 and threshold = 2000 and not meets_threshold and not w9_flag and not has_w9
          and jsonb_array_length(by_llc) = 2 and payment_count = 2
     from get_vendor_1099_ytd(2026, array['00000000-0000-0000-0000-0000000005a1']::uuid[])));

-- The warning before the payment that crosses $2,000.
select pg_temp.check('warning: crossing $2,000 with no W-9, and will be marked 1099 required',
  (select w ? 'With this payment Pat Driver has been paid $2,050.00 in 2026, at or over the $2,000.00 1099 threshold, and no W-9 is on file. Get a W-9 before year-end.'
      and w ? 'Pat Driver will be marked "1099 required".'
     from (select vendor_1099_payment_warnings('00000000-0000-0000-0000-0000000005a1', '2026-10-20', 150) w) x));
select pg_temp.check('warning under the threshold is the plain W-9 note',
  vendor_1099_payment_warnings('00000000-0000-0000-0000-0000000005a1', '2026-10-20', 50) = '["No W-9 on file for Pat Driver."]'::jsonb);

-- Crossing it: flips is_1099 and writes one audit row.
insert into contractor_payment (vendor_id, llc_id, pay_date, net_amount, payment_type, status) values
  ('00000000-0000-0000-0000-0000000005a1', 'LLC-0002', '2026-10-20', 150, 'transportation', 'recorded');
select pg_temp.check('$2,050: 1099 required set automatically',
  (select is_1099 from vendor where id = '00000000-0000-0000-0000-0000000005a1'));
select pg_temp.check('one audit_log row: vendor, is_1099 false → true, by the signed-in user',
  (select count(*) = 1 and bool_and(entity_type = 'vendor' and source = 'system'
          and field_changes = '{"is_1099": {"old": false, "new": true}}'::jsonb
          and actor_id = '00000000-0000-0000-0000-0000000004a1'
          and notes like '1099 required set automatically: Pat Driver was paid $2,050.00 in 2026%')
     from audit_log where entity_id = '00000000-0000-0000-0000-0000000005a1'));
select pg_temp.check('W-9 flag on: over threshold, no W-9',
  (select ytd_total = 2050 and meets_threshold and is_1099 and w9_flag
     from get_vendor_1099_ytd(2026, array['00000000-0000-0000-0000-0000000005a1']::uuid[])));

-- Ticking "W-9 on file" clears the flag and the warning; an uploaded W-9 counts too.
update vendor set w9_on_file = true where id = '00000000-0000-0000-0000-0000000005a1';
select pg_temp.check('W-9 on file: flag off, no warning',
  (select has_w9 and not w9_flag from get_vendor_1099_ytd(2026, array['00000000-0000-0000-0000-0000000005a1']::uuid[]))
  and vendor_1099_payment_warnings('00000000-0000-0000-0000-0000000005a1', '2026-10-21', 10) = '[]'::jsonb);
update vendor set w9_on_file = false, w9_url = 'w9/pat.pdf' where id = '00000000-0000-0000-0000-0000000005a1';
select pg_temp.check('uploaded W-9 (box unticked) also counts as on file',
  (select has_w9 and not w9_flag from get_vendor_1099_ytd(2026, array['00000000-0000-0000-0000-0000000005a1']::uuid[])));

-- A void lowers the total but never clears "1099 required".
update contractor_payment set status = 'voided' where vendor_id = '00000000-0000-0000-0000-0000000005a1' and net_amount = 1200;
select pg_temp.check('void: YTD $850, still 1099 required, no second audit row',
  (select ytd_total = 850 and is_1099 from get_vendor_1099_ytd(2026, array['00000000-0000-0000-0000-0000000005a1']::uuid[]))
  and (select count(*) = 1 from audit_log where entity_id = '00000000-0000-0000-0000-0000000005a1'));

-- Typed "not reportable": never flipped, never flagged, no threshold warning.
insert into contractor_payment (vendor_id, llc_id, pay_date, net_amount, payment_type, status) values
  ('00000000-0000-0000-0000-0000000005a2', 'LLC-0001', '2026-05-01', 2500, 'transportation', 'recorded');
select pg_temp.check('form type none: not flipped, not flagged',
  (select is_1099 is false from vendor where id = '00000000-0000-0000-0000-0000000005a2')
  and (select meets_threshold and not w9_flag from get_vendor_1099_ytd(2026, array['00000000-0000-0000-0000-0000000005a2']::uuid[])));

-- A contractor check on the register counts too.
insert into check_register (check_number, llc_id, vendor_id, amount, check_date, check_type) values
  ('9001', 'LLC-0001', '00000000-0000-0000-0000-0000000005a3', 2100, '2026-08-01', 'contractor');
select pg_temp.check('contractor check over $2,000 flips 1099 required',
  (select is_1099 from vendor where id = '00000000-0000-0000-0000-0000000005a3'));

-- Calendar years are separate.
insert into contractor_payment (vendor_id, llc_id, pay_date, net_amount, payment_type, status) values
  ('00000000-0000-0000-0000-0000000005a4', 'LLC-0001', '2026-01-05', 1500, 'transportation', 'recorded');
update vendor set is_1099 = false where id = '00000000-0000-0000-0000-0000000005a4';
insert into contractor_payment (vendor_id, llc_id, pay_date, net_amount, payment_type, status) values
  ('00000000-0000-0000-0000-0000000005a4', 'LLC-0001', '2025-12-20', 500, 'transportation', 'recorded');
select pg_temp.check('2025 and 2026 totals kept apart ($500 / $1,500), not flipped',
  (select ytd_total = 1500 from get_vendor_1099_ytd(2026, array['00000000-0000-0000-0000-0000000005a4']::uuid[]))
  and (select ytd_total = 500 and threshold = 600 from get_vendor_1099_ytd(2025, array['00000000-0000-0000-0000-0000000005a4']::uuid[]))
  and (select is_1099 is false from vendor where id = '00000000-0000-0000-0000-0000000005a4'));

-- Record Payment (transportation): Gina at $1,950 this year, unticked → the $200 payment warns, still records, and flips her.
update vendor set is_1099 = false, w9_on_file = false, w9_url = null where id = '00000000-0000-0000-0000-00000000a001';
insert into contractor_payment (vendor_id, llc_id, pay_date, net_amount, payment_type, status) values
  ('00000000-0000-0000-0000-00000000a001', 'LLC-0001', '2026-02-01', 1950, 'transportation', 'recorded');
create temp table gina_dry as select record_transport_payout('LLC-0002', '00000000-0000-0000-0000-00000000a001',
  array['00000000-0000-0000-0000-00000000e001', '00000000-0000-0000-0000-00000000e002']::uuid[],
  '2026-10-20', 200, 'ach', 'ACH-P5', null, '2026-10-01', '2026-10-15', null, true) r;
select pg_temp.check('Record Payment dry run carries the threshold warning (not the plain W-9 note)',
  (select (r->>'ok')::boolean
          and r->'warnings' ? 'With this payment Gina Walker has been paid $2,150.00 in 2026, at or over the $2,000.00 1099 threshold, and no W-9 is on file. Get a W-9 before year-end.'
          and r->'warnings' ? 'Gina Walker will be marked "1099 required".'
          and not (r->'warnings' ? 'No W-9 on file for Gina Walker.')
     from gina_dry));
create temp table gina_paid as select record_transport_payout('LLC-0002', '00000000-0000-0000-0000-00000000a001',
  array['00000000-0000-0000-0000-00000000e001', '00000000-0000-0000-0000-00000000e002']::uuid[],
  '2026-10-20', 200, 'ach', 'ACH-P5', null, '2026-10-01', '2026-10-15', null, false) r;
select pg_temp.check('the warning does not block: payment recorded, Gina now 1099 required and flagged',
  (select (r->>'ok')::boolean from gina_paid)
  and (select is_1099 from vendor where id = '00000000-0000-0000-0000-00000000a001')
  and (select ytd_total = 2150 and w9_flag from get_vendor_1099_ytd(2026, array['00000000-0000-0000-0000-00000000a001']::uuid[])));

-- The report keeps its finance gate (finance is off in this fixture).
do $$ begin
  begin
    perform * from get_form_1099_report(2026);
  exception when insufficient_privilege then raise notice 'ok: refused — 1099 report still finance-only'; return;
  end;
  raise exception 'FAIL: get_form_1099_report readable without finance';
end $$;

select pg_temp.check('clients cannot call the internal functions',
  not has_function_privilege('authenticated', 'public.form_1099_report_rows(int)', 'execute')
  and not has_function_privilege('authenticated', 'public.vendor_1099_ytd_total(uuid,int)', 'execute')
  and not has_function_privilege('authenticated', 'public.vendor_1099_auto_flag(uuid,int)', 'execute')
  and not has_function_privilege('authenticated', 'public.vendor_1099_payment_warnings(uuid,date,numeric)', 'execute')
  and has_function_privilege('authenticated', 'public.get_vendor_1099_ytd(int,uuid[])', 'execute')
  and not has_function_privilege('anon', 'public.get_vendor_1099_ytd(int,uuid[])', 'execute'));

\echo 'transportation rides phase 5: all checks passed'
