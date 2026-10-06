-- Behaviour of 20261006204454_staff_payout_deposit_holder.sql.
\set ON_ERROR_STOP on

create or replace function pg_temp.expect(label text, got anyelement, want anyelement) returns void language plpgsql as $$
begin
  if got is distinct from want then
    raise exception 'FAIL: % — got %, want %', label, got, want;
  end if;
  raise notice 'ok: %', label;
end $$;

-- Every row of the 1099 report, every column, in a stable order.
create or replace function pg_temp.report_1099(y int) returns jsonb language sql as $$
  select coalesce(jsonb_agg(to_jsonb(r) order by r.vendor_id, r.form_type), '[]'::jsonb)
  from public.get_form_1099_report(y) r
$$;

-- The money tables, whole rows, as one fingerprint each.
create or replace function pg_temp.money_fingerprint() returns text language sql as $$
  select md5(
    coalesce((select string_agg(to_jsonb(c)::text, '|' order by c.id) from public.check_register c), '') || '#' ||
    coalesce((select string_agg(to_jsonb(p)::text, '|' order by p.id) from public.contractor_payment p), '') || '#' ||
    coalesce((select string_agg(to_jsonb(v)::text, '|' order by v.id) from public.vendor v), '')
  )
$$;

-- 0. Shape: three nullable columns, no backfill.
select pg_temp.expect('three payout_deposit_* columns exist',
  (select count(*) from information_schema.columns
    where table_schema = 'public' and table_name = 'staff' and column_name like 'payout_deposit%'), 3::bigint);
select pg_temp.expect('all three are nullable',
  (select count(*) from information_schema.columns
    where table_schema = 'public' and table_name = 'staff' and column_name like 'payout_deposit%' and is_nullable = 'YES'), 3::bigint);
select pg_temp.expect('no backfill — every staff row is NULL on all three',
  (select count(*) from public.staff
    where payout_deposit_holder_staff_id is not null or payout_deposit_account_last4 is not null or payout_deposit_note is not null), 0::bigint);
select pg_temp.expect('holder column is uuid',
  (select data_type from information_schema.columns
    where table_schema = 'public' and table_name = 'staff' and column_name = 'payout_deposit_holder_staff_id'), 'uuid'::information_schema.character_data);
select pg_temp.expect('column comment says 1099 attribution is unchanged',
  col_description('public.staff'::regclass,
    (select attnum from pg_attribute where attrelid = 'public.staff'::regclass and attname = 'payout_deposit_holder_staff_id'))
  like '%never changes 1099 attribution%', true);
select pg_temp.expect('no column on staff can hold a full account number (only *_last4)',
  (select count(*) from information_schema.columns
    where table_schema = 'public' and table_name = 'staff'
      and column_name like '%account%' and column_name not like '%last4'), 0::bigint);

-- Baselines, taken BEFORE any deposit holder is set.
create temp table base as select
  pg_temp.report_1099(2026) as r26,
  pg_temp.report_1099(2025) as r25,
  pg_temp.money_fingerprint() as money;

-- 1. CHECK: exactly 4 digits or NULL.
update public.staff set payout_deposit_account_last4 = '0932' where id = '00000000-0000-0000-0000-00000000000a';
select pg_temp.expect('accepts 0932 (leading zero kept)',
  (select payout_deposit_account_last4 from public.staff where id = '00000000-0000-0000-0000-00000000000a'), '0932');
update public.staff set payout_deposit_account_last4 = null where id = '00000000-0000-0000-0000-00000000000a';
select pg_temp.expect('accepts NULL',
  (select payout_deposit_account_last4 from public.staff where id = '00000000-0000-0000-0000-00000000000a'), null::text);

do $$
declare bad text;
begin
  foreach bad in array array['093', '09321', 'abcd', '09a2', ' 0932', '0932 ', '', '1234567890123456'] loop
    begin
      update public.staff set payout_deposit_account_last4 = bad where id = '00000000-0000-0000-0000-00000000000a';
      raise exception 'FAIL: CHECK accepted %', quote_literal(bad);
    exception when check_violation then
      raise notice 'ok: CHECK rejects %', quote_literal(bad);
    end;
  end loop;
end $$;

-- 2. A worker cannot be their own holder; an unknown holder is refused by the FK.
do $$ begin
  update public.staff set payout_deposit_holder_staff_id = id where id = '00000000-0000-0000-0000-00000000000a';
  raise exception 'FAIL: worker accepted as their own deposit holder';
exception when check_violation then
  raise notice 'ok: a worker cannot be their own deposit holder';
end $$;
do $$ begin
  update public.staff set payout_deposit_holder_staff_id = '00000000-0000-0000-0000-00000000ffff' where id = '00000000-0000-0000-0000-00000000000a';
  raise exception 'FAIL: unknown holder accepted';
exception when foreign_key_violation then
  raise notice 'ok: holder must be a real staff row';
end $$;

-- 3. Set a deposit holder: Ana (a paid worker) → Hana (also a paid worker).
update public.staff set
  payout_deposit_holder_staff_id = '00000000-0000-0000-0000-0000000000aa',
  payout_deposit_account_last4   = '0932',
  payout_deposit_note            = 'owner-approved'
where id = '00000000-0000-0000-0000-00000000000a';

-- 4. The 1099 report is IDENTICAL with and without the holder set — every row,
--    every column, both years. Ana's income stays Ana's; Hana's stays Hana's.
select pg_temp.expect('get_form_1099_report(2026) identical with a deposit holder set',
  pg_temp.report_1099(2026), (select r26 from base));
select pg_temp.expect('get_form_1099_report(2025) identical with a deposit holder set',
  pg_temp.report_1099(2025), (select r25 from base));
select pg_temp.expect('Ana still reports 2150 on her own vendor',
  (select total from public.get_form_1099_report(2026) where vendor_id = '00000000-0000-0000-0000-0000000000a1'), 2150::numeric);
select pg_temp.expect('Hana still reports only her own 2200',
  (select total from public.get_form_1099_report(2026) where vendor_id = '00000000-0000-0000-0000-0000000000a9'), 2200::numeric);
select pg_temp.expect('grand total unchanged',
  (select sum(total) from public.get_form_1099_report(2026)),
  (select sum((e->>'total')::numeric) from base, jsonb_array_elements(base.r26) e));

-- 5. Re-running the migration keeps the values (IF NOT EXISTS, no reset).
\set QUIET on
set client_min_messages = warning;
\ir ../../migrations/20261006204454_staff_payout_deposit_holder.sql
reset client_min_messages;
\set QUIET off
select pg_temp.expect('re-run keeps the holder',
  (select payout_deposit_holder_staff_id from public.staff where id = '00000000-0000-0000-0000-00000000000a'),
  '00000000-0000-0000-0000-0000000000aa'::uuid);
select pg_temp.expect('re-run keeps last4',
  (select payout_deposit_account_last4 from public.staff where id = '00000000-0000-0000-0000-00000000000a'), '0932');
select pg_temp.expect('re-run did not duplicate the CHECK',
  (select count(*) from pg_constraint where conrelid = 'public.staff'::regclass
     and contype = 'c' and conname like 'staff_payout_deposit%'), 2::bigint);
select pg_temp.expect('re-run did not duplicate the FK',
  (select count(*) from pg_constraint where conrelid = 'public.staff'::regclass
     and contype = 'f' and conname like 'staff_payout_deposit%'), 1::bigint);

-- 6. Deleting the holder's staff row nulls the link (ON DELETE SET NULL) and
--    leaves the worker's own row, last4 and note in place.
update public.staff set payout_deposit_holder_staff_id = '00000000-0000-0000-0000-0000000000ab'
  where id = '00000000-0000-0000-0000-00000000000b';
delete from public.staff where id = '00000000-0000-0000-0000-0000000000ab';
select pg_temp.expect('holder deleted → link is NULL',
  (select payout_deposit_holder_staff_id from public.staff where id = '00000000-0000-0000-0000-00000000000b'), null::uuid);
select pg_temp.expect('holder deleted → worker row still there',
  (select count(*) from public.staff where id = '00000000-0000-0000-0000-00000000000b'), 1::bigint);
select pg_temp.expect('the other worker''s link is untouched',
  (select payout_deposit_holder_staff_id from public.staff where id = '00000000-0000-0000-0000-00000000000a'),
  '00000000-0000-0000-0000-0000000000aa'::uuid);

-- 7. Clearing the holder: report still identical.
update public.staff set payout_deposit_holder_staff_id = null, payout_deposit_account_last4 = null, payout_deposit_note = null
  where id = '00000000-0000-0000-0000-00000000000a';
select pg_temp.expect('get_form_1099_report(2026) identical after clearing',
  pg_temp.report_1099(2026), (select r26 from base));

-- 8. Money tables unchanged by everything above.
select pg_temp.expect('check_register / contractor_payment / vendor byte-identical',
  pg_temp.money_fingerprint(), (select money from base));
select pg_temp.expect('check_register row count', (select count(*) from public.check_register), 15::bigint);
select pg_temp.expect('contractor_payment total', (select sum(net_amount) from public.contractor_payment), 6577.00::numeric);

select 'all payout_deposit_holder proofs passed' as passed;
