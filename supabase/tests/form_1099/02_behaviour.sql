-- Behaviour of 20261002194233_vendor_form_1099_type_and_report.sql.
\set ON_ERROR_STOP on

create or replace function pg_temp.expect(label text, got anyelement, want anyelement) returns void language plpgsql as $$
begin
  if got is distinct from want then
    raise exception 'FAIL: % — got %, want %', label, got, want;
  end if;
  raise notice 'ok: %', label;
end $$;

-- 0. The migration edited NO vendor row: every form_1099_type is still NULL.
select pg_temp.expect('no backfill — every form_1099_type is NULL',
  (select count(*) from public.vendor where form_1099_type is not null), 0::bigint);

-- 1. The CHECK constraint accepts the three values and rejects anything else.
update public.vendor set form_1099_type = 'misc_rent' where id = '00000000-0000-0000-0000-0000000000b1';
update public.vendor set form_1099_type = 'none'      where id = '00000000-0000-0000-0000-0000000000c1';
do $$ begin
  update public.vendor set form_1099_type = 'misc' where id = '00000000-0000-0000-0000-0000000000c1';
  raise exception 'FAIL: constraint accepted ''misc''';
exception when check_violation then
  raise notice 'ok: constraint rejects an unknown form type';
end $$;

-- 2. Thresholds.
select pg_temp.expect('threshold 2025 = 600',  public.form_1099_threshold(2025), 600::numeric);
select pg_temp.expect('threshold 2026 = 2000', public.form_1099_threshold(2026), 2000::numeric);
select pg_temp.expect('threshold 2027 = 2000', public.form_1099_threshold(2027), 2000::numeric);

-- 3. 2026 report.
create temp table r26 as select * from public.get_form_1099_report(2026);

select pg_temp.expect('2026: four payee rows (A nec, B misc_rent, C none, D nec)', (select count(*) from r26), 4::bigint);

-- A (worker): ledger 1500 (check 1001, counted ONCE) + 250 (no vendor_id, via staff) = 1750;
--             register-only check 1002 = 400; advance / void / 'payment' type excluded. Total 2150.
select pg_temp.expect('A: form is nec',            (select form_type       from r26 where vendor_id = '00000000-0000-0000-0000-0000000000a1'), 'nec');
select pg_temp.expect('A: ledger_total 1750',      (select ledger_total    from r26 where vendor_id = '00000000-0000-0000-0000-0000000000a1'), 1750::numeric);
select pg_temp.expect('A: register_total 400',     (select register_total  from r26 where vendor_id = '00000000-0000-0000-0000-0000000000a1'), 400::numeric);
select pg_temp.expect('A: total 2150',             (select total           from r26 where vendor_id = '00000000-0000-0000-0000-0000000000a1'), 2150::numeric);
select pg_temp.expect('A: 3 payments',             (select payment_count   from r26 where vendor_id = '00000000-0000-0000-0000-0000000000a1'), 3::bigint);
select pg_temp.expect('A: meets 2026 threshold',   (select meets_threshold from r26 where vendor_id = '00000000-0000-0000-0000-0000000000a1'), true);
select pg_temp.expect('A: W-9 missing flagged',    (select w9_missing      from r26 where vendor_id = '00000000-0000-0000-0000-0000000000a1'), true);
select pg_temp.expect('A: register money used the nec default (type unset)',
                                                   (select form_type_defaulted from r26 where vendor_id = '00000000-0000-0000-0000-0000000000a1'), true);
select pg_temp.expect('A: staff resolved',         (select staff_id        from r26 where vendor_id = '00000000-0000-0000-0000-0000000000a1'), '00000000-0000-0000-0000-00000000000a'::uuid);
select pg_temp.expect('A: by_llc split',
  (select by_llc from r26 where vendor_id = '00000000-0000-0000-0000-0000000000a1'),
  '[{"llc_id":"LLC-0001","llc_name":"Alpha Care LLC","total":1500},{"llc_id":"LLC-0002","llc_name":"Beta Homes LLC","total":650}]'::jsonb);

-- B (landlord): 1200 + 900 = 2100, void excluded, misc_rent, W-9 on file, type NOT defaulted.
select pg_temp.expect('B: form is misc_rent',      (select form_type       from r26 where vendor_id = '00000000-0000-0000-0000-0000000000b1'), 'misc_rent');
select pg_temp.expect('B: total 2100',             (select total           from r26 where vendor_id = '00000000-0000-0000-0000-0000000000b1'), 2100::numeric);
select pg_temp.expect('B: meets 2026 threshold',   (select meets_threshold from r26 where vendor_id = '00000000-0000-0000-0000-0000000000b1'), true);
select pg_temp.expect('B: has W-9',                (select has_w9          from r26 where vendor_id = '00000000-0000-0000-0000-0000000000b1'), true);
select pg_temp.expect('B: not defaulted',          (select form_type_defaulted from r26 where vendor_id = '00000000-0000-0000-0000-0000000000b1'), false);

-- C (corporation): 300 under 'none'.
select pg_temp.expect('C: form is none',           (select form_type       from r26 where vendor_id = '00000000-0000-0000-0000-0000000000c1'), 'none');
select pg_temp.expect('C: total 300',              (select total           from r26 where vendor_id = '00000000-0000-0000-0000-0000000000c1'), 300::numeric);
select pg_temp.expect('C: below threshold',        (select meets_threshold from r26 where vendor_id = '00000000-0000-0000-0000-0000000000c1'), false);

-- D (driver): register duplicates of UNLINKED ledger rows.
--   ledger: 260 (07-01, no vendor_id → via staff) + 90 (09-02, vendor_id) = 350, 2 rows
--   register: g1 260 SUPPRESSED (dup of the 260 ledger row);
--             g2 130 counts (same day, different amount);
--             g3+g4 65+65 both count (identical checks, no ledger row);
--             g5/g6 90+90 → ONE suppressed by the single 90 ledger row, one counts.
--   register_total = 130 + 65 + 65 + 90 = 350; total 700; 6 payments; 2 suppressed = 350.
select pg_temp.expect('D: ledger_total 350 (260 via staff + 90 via vendor)',
                                                   (select ledger_total    from r26 where vendor_id = '00000000-0000-0000-0000-0000000000d1'), 350::numeric);
select pg_temp.expect('D: register_total 350 — dup 260 and ONE dup 90 dropped',
                                                   (select register_total  from r26 where vendor_id = '00000000-0000-0000-0000-0000000000d1'), 350::numeric);
select pg_temp.expect('D: total 700 (not 1050)',   (select total           from r26 where vendor_id = '00000000-0000-0000-0000-0000000000d1'), 700::numeric);
select pg_temp.expect('D: 6 payments counted',     (select payment_count   from r26 where vendor_id = '00000000-0000-0000-0000-0000000000d1'), 6::bigint);
select pg_temp.expect('D: 2 register rows suppressed',
                                                   (select register_suppressed_count from r26 where vendor_id = '00000000-0000-0000-0000-0000000000d1'), 2::bigint);
select pg_temp.expect('D: suppressed total 350',   (select register_suppressed_total from r26 where vendor_id = '00000000-0000-0000-0000-0000000000d1'), 350::numeric);
select pg_temp.expect('D: by_llc — LLC-0001 260+130, LLC-0002 90+65+65+90',
  (select by_llc from r26 where vendor_id = '00000000-0000-0000-0000-0000000000d1'),
  '[{"llc_id":"LLC-0001","llc_name":"Alpha Care LLC","total":390},{"llc_id":"LLC-0002","llc_name":"Beta Homes LLC","total":310}]'::jsonb);
-- Nobody else has suppressed rows.
select pg_temp.expect('A/B/C: nothing suppressed',
  (select coalesce(sum(register_suppressed_count), 0) from r26 where vendor_id <> '00000000-0000-0000-0000-0000000000d1'), 0::numeric);

-- Identical checks with NO ledger rows: isolated proof that the duplicate-check
-- shape alone never suppresses — only a matching unlinked ledger row does.
select pg_temp.expect('two identical checks, no ledger: both count (2 x 65 = 130)',
  (select sum(amount) from public.check_register where check_number = 'ACH-D-0805' and status <> 'void'), 130::numeric);
select pg_temp.expect('two identical checks, no ledger: payment_count counts both',
  (select count(*) from public.check_register where check_number = 'ACH-D-0805'), 2::bigint);
-- …and the D row above already proves it end-to-end: register_total includes 65 + 65.

-- A linked ledger row never ALSO suppresses via the same-day rule (it is excluded
-- from the unlinked pool), so linking g2 to a new ledger row shifts exactly 130
-- from register to ledger and changes nothing else.
insert into public.contractor_payment (staff_id, vendor_id, llc_id, pay_date, net_amount, taxable_1099, check_register_id, status) values
  ('00000000-0000-0000-0000-00000000000b', '00000000-0000-0000-0000-0000000000d1', 'LLC-0001', '2026-07-01', 130.00, true, '00000000-0000-0000-0000-0000000000d3', 'recorded');
select pg_temp.expect('linking g2: total unchanged at 700',
  (select total from public.get_form_1099_report(2026) where vendor_id = '00000000-0000-0000-0000-0000000000d1'), 700::numeric);
select pg_temp.expect('linking g2: suppressed count unchanged at 2',
  (select register_suppressed_count from public.get_form_1099_report(2026) where vendor_id = '00000000-0000-0000-0000-0000000000d1'), 2::bigint);
delete from public.contractor_payment where check_register_id = '00000000-0000-0000-0000-0000000000d3';

-- 4. 2025 report: old $600 floor. A has 500 (below), B has 700 (meets).
create temp table r25 as select * from public.get_form_1099_report(2025);
select pg_temp.expect('2025: two payee rows',      (select count(*) from r25), 2::bigint);
select pg_temp.expect('2025 A: 500 below 600',     (select meets_threshold from r25 where vendor_id = '00000000-0000-0000-0000-0000000000a1'), false);
select pg_temp.expect('2025 A: threshold 600',     (select threshold       from r25 where vendor_id = '00000000-0000-0000-0000-0000000000a1'), 600::numeric);
select pg_temp.expect('2025 B: 700 meets 600',     (select meets_threshold from r25 where vendor_id = '00000000-0000-0000-0000-0000000000b1'), true);

-- 5. Typing the worker's vendor does NOT move the ledger: staff payments stay NEC.
update public.vendor set form_1099_type = 'none' where id = '00000000-0000-0000-0000-0000000000a1';
select pg_temp.expect('A typed none: ledger money still reports as nec',
  (select ledger_total from public.get_form_1099_report(2026) where vendor_id = '00000000-0000-0000-0000-0000000000a1' and form_type = 'nec'), 1750::numeric);
select pg_temp.expect('A typed none: register-only check follows the vendor type',
  (select register_total from public.get_form_1099_report(2026) where vendor_id = '00000000-0000-0000-0000-0000000000a1' and form_type = 'none'), 400::numeric);

-- 6. An empty year is empty, not an error.
select pg_temp.expect('2019: no rows', (select count(*) from public.get_form_1099_report(2019)), 0::bigint);

-- 6b. A loan installment taken out of a payout still counts (20261222111700):
-- the report adds net_amount + loan_deduction, and ignores gross.
create temp table before_loan as select total from public.get_form_1099_report(2026) where vendor_id = '00000000-0000-0000-0000-0000000000a1' and form_type = 'nec';
insert into public.contractor_payment (staff_id, vendor_id, llc_id, pay_date, net_amount, gross, loan_deduction, taxable_1099, status) values
  ('00000000-0000-0000-0000-00000000000a', '00000000-0000-0000-0000-0000000000a1', 'LLC-0001', '2026-08-01', 300.00, 50.00, 100.00, true, 'recorded'),
  ('00000000-0000-0000-0000-00000000000a', '00000000-0000-0000-0000-0000000000a1', 'LLC-0001', '2026-08-15', 200.00, null, null, true, 'recorded');
select pg_temp.expect('loan: net 300 + loan 100 + net 200 (no loan) adds 600, gross ignored',
  (select total from public.get_form_1099_report(2026) where vendor_id = '00000000-0000-0000-0000-0000000000a1' and form_type = 'nec') - (select total from before_loan), 600::numeric);
delete from public.contractor_payment where pay_date in ('2026-08-01', '2026-08-15') and staff_id = '00000000-0000-0000-0000-00000000000a';

-- 7. Without finance access the report refuses.
set app.finance = 'off';
do $$ begin
  perform * from public.get_form_1099_report(2026);
  raise exception 'FAIL: report ran without finance access';
exception when insufficient_privilege then
  raise notice 'ok: report refuses without finance access';
end $$;
reset app.finance;

-- 8. Nothing in the money tables changed.
select pg_temp.expect('check_register untouched', (select count(*) from public.check_register), 15::bigint);
select pg_temp.expect('contractor_payment untouched', (select sum(net_amount) from public.contractor_payment), 4377.00::numeric);

select 'all form_1099 proofs passed' as passed;
