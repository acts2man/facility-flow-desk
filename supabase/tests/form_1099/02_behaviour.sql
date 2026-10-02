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

select pg_temp.expect('2026: three payee rows (A nec, B misc_rent, C none)', (select count(*) from r26), 3::bigint);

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
select pg_temp.expect('check_register untouched', (select count(*) from public.check_register), 9::bigint);
select pg_temp.expect('contractor_payment untouched', (select sum(net_amount) from public.contractor_payment), 4027.00::numeric);

select 'all form_1099 proofs passed' as passed;
