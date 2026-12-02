-- Proof for 20261204010000_medication_pharmacy_fields.sql on a throwaway cluster. Run AFTER 00_fixture.sql.
--   :mig = the migration file (passed by scripts/verify-medication-fields-sql.sh). What is tested is the committed file.
-- Every attempt is made for real inside its own subtransaction and undone by a sentinel, so "ok" means the statement was genuinely
-- accepted, and a sqlstate means it was genuinely refused.
\set ON_ERROR_STOP 1
create or replace function pg_temp.ck(p_ok boolean, p_label text) returns void language plpgsql as $$
begin if p_ok then raise notice 'PASS %', p_label; else raise exception 'FAIL %', p_label; end if; end $$;

-- run one statement, then undo it. Returns 'ok' or the sqlstate it raised.
create or replace function pg_temp.try_sql(p_sql text, p_role text default null) returns text language plpgsql as $$
declare v_state text; v_msg text;
begin
  begin
    if p_role is not null then execute format('set local role %I', p_role); end if;
    execute p_sql;
    raise exception 'UNDO';
  exception when others then
    get stacked diagnostics v_state = returned_sqlstate, v_msg = message_text;
    if v_msg = 'UNDO' then return 'ok'; end if;
    return v_state;
  end;
end $$;

-- ---- snapshot BEFORE
create temp table snap_before as
select
  (select string_agg(column_name || ':' || data_type, ',' order by ordinal_position)
     from information_schema.columns where table_schema = 'public' and table_name = 'medication') as cols,
  (select md5(string_agg(m::text, '|' order by id)) from (select id, resident_id, medication_name, dosage, frequency, route,
        prescribing_physician, start_date, end_date, status, created_at, updated_at from public.medication) m) as rows_md5,
  (select count(*) from public.medication) as n_rows,
  (select md5(coalesce(string_agg(policyname || ':' || cmd || ':' || array_to_string(roles, ',') || ':' || coalesce(qual, '') || ':' || coalesce(with_check, ''), '|' order by policyname), ''))
     from pg_policies where schemaname = 'public' and tablename = 'medication') as pol_md5,
  (select count(*) from pg_policies where schemaname = 'public' and tablename = 'medication') as n_pol,
  (select coalesce(relacl::text, '') from pg_class where oid = 'public.medication'::regclass) as acl,
  (select relrowsecurity from pg_class where oid = 'public.medication'::regclass) as rls,
  (select count(*) from pg_constraint where conrelid = 'public.medication'::regclass) as n_con,
  (select count(*) from pg_trigger where tgrelid = 'public.medication'::regclass and not tgisinternal) as n_trg,
  (select count(*) from pg_index where indrelid = 'public.medication'::regclass) as n_idx;

select pg_temp.ck((select n_rows from snap_before) = 3, 'fixture has the 3 seeded rows before the migration');
select pg_temp.ck((select count(*) from information_schema.columns where table_schema = 'public' and table_name = 'medication') = 12,
                  'before: medication has 12 columns (the live list)');
select pg_temp.ck((select count(*) from information_schema.columns where table_schema = 'public' and table_name = 'medication'
                    and column_name in ('prescription_number','refills','pharmacy','date_filled','expiration_date','quantity','control_custody',
                                        'administration_times','instructions','prn','prn_indication')) = 0,
                  'before: none of the 11 new column names exists');

-- ---- apply the migration file itself
\i :mig

-- ---- the 11 columns, exactly
select pg_temp.ck((select count(*) from information_schema.columns where table_schema = 'public' and table_name = 'medication') = 23,
                  'after: 23 columns (12 + 11)');
select pg_temp.ck((select string_agg(column_name || ':' || udt_name, ',' order by column_name)
                     from information_schema.columns where table_schema = 'public' and table_name = 'medication'
                      and column_name in ('prescription_number','refills','pharmacy','date_filled','expiration_date','quantity','control_custody',
                                          'administration_times','instructions','prn','prn_indication'))
                   = 'administration_times:_time,control_custody:text,date_filled:date,expiration_date:date,instructions:text,pharmacy:text,'
                     || 'prescription_number:text,prn:bool,prn_indication:text,quantity:text,refills:int2',
                  'after: the 11 columns have the specified types (refills smallint, administration_times time[], prn boolean, two dates)');
select pg_temp.ck((select count(*) from information_schema.columns where table_schema = 'public' and table_name = 'medication'
                    and column_name in ('prescription_number','refills','pharmacy','date_filled','expiration_date','quantity','control_custody',
                                        'administration_times','instructions','prn','prn_indication') and is_nullable = 'YES') = 11,
                  'after: all 11 are nullable (optional)');
select pg_temp.ck((select string_agg(column_name || ':' || data_type, ',' order by ordinal_position)
                     from information_schema.columns where table_schema = 'public' and table_name = 'medication' and ordinal_position <= 12)
                   = (select cols from snap_before), 'after: the original 12 columns keep their names, types and order');

-- ---- existing rows, policies, grants untouched
select pg_temp.ck((select md5(string_agg(m::text, '|' order by id)) from (select id, resident_id, medication_name, dosage, frequency, route,
        prescribing_physician, start_date, end_date, status, created_at, updated_at from public.medication) m) = (select rows_md5 from snap_before),
        'after: every existing row is byte-identical in the original 12 columns');
select pg_temp.ck((select count(*) from public.medication) = (select n_rows from snap_before), 'after: same number of rows');
select pg_temp.ck((select count(*) from public.medication where prescription_number is not null or refills is not null or pharmacy is not null
                    or date_filled is not null or expiration_date is not null or quantity is not null or control_custody is not null
                    or administration_times is not null or instructions is not null or prn is not null or prn_indication is not null) = 0,
                  'after: existing rows read NULL (unknown) in all 11 new columns, including prn and administration_times');
select pg_temp.ck((select md5(coalesce(string_agg(policyname || ':' || cmd || ':' || array_to_string(roles, ',') || ':' || coalesce(qual, '') || ':' || coalesce(with_check, ''), '|' order by policyname), ''))
                     from pg_policies where schemaname = 'public' and tablename = 'medication') = (select pol_md5 from snap_before),
                  'after: policies are identical (names, commands, roles, predicates)');
select pg_temp.ck((select count(*) from pg_policies where schemaname = 'public' and tablename = 'medication') = (select n_pol from snap_before),
                  'after: same number of policies');
select pg_temp.ck((select coalesce(relacl::text, '') from pg_class where oid = 'public.medication'::regclass) = (select acl from snap_before),
                  'after: table privileges (relacl) are identical');
select pg_temp.ck((select relrowsecurity from pg_class where oid = 'public.medication'::regclass) = (select rls from snap_before) and (select rls from snap_before),
                  'after: row security is still on');
select pg_temp.ck((select count(*) from pg_attribute a where a.attrelid = 'public.medication'::regclass and a.attnum > 0 and not a.attisdropped
                    and a.attacl is not null) = 0, 'after: no column-level grants exist on medication (so the new columns inherit the table privileges)');
select pg_temp.ck((select count(*) from pg_trigger where tgrelid = 'public.medication'::regclass and not tgisinternal) = (select n_trg from snap_before),
                  'after: no trigger added or removed');
select pg_temp.ck((select count(*) from pg_index where indrelid = 'public.medication'::regclass) = (select n_idx from snap_before),
                  'after: no index added or removed');
select pg_temp.ck((select count(*) from pg_constraint where conrelid = 'public.medication'::regclass) = (select n_con from snap_before) + 4,
                  'after: exactly 4 constraints added');
select pg_temp.ck((select string_agg(conname, ',' order by conname) from pg_constraint where conrelid = 'public.medication'::regclass and contype = 'c')
                   = 'medication_administration_times_no_null_check,medication_instructions_len_check,medication_prn_indication_only_when_prn_check,medication_refills_nonneg_check',
                  'after: the 4 check constraints have the expected names');

-- ---- defaults apply to NEW rows only
select pg_temp.ck((select column_default from information_schema.columns where table_schema = 'public' and table_name = 'medication' and column_name = 'prn') = 'false',
                  'default: prn defaults to false');
select pg_temp.ck((select column_default is not null from information_schema.columns where table_schema = 'public' and table_name = 'medication' and column_name = 'administration_times'),
                  'default: administration_times has a default');
insert into public.medication (id, medication_name) values ('a0000000-0000-0000-0000-0000000000f1', 'New row, no new fields');
select pg_temp.ck((select prn is false and administration_times = '{}' and prescription_number is null and refills is null and pharmacy is null
                          and date_filled is null and expiration_date is null and quantity is null and control_custody is null
                          and instructions is null and prn_indication is null from public.medication where id = 'a0000000-0000-0000-0000-0000000000f1'),
                  'default: a NEW row with none of the new fields gets prn=false, administration_times={} and NULL everywhere else');
delete from public.medication where id = 'a0000000-0000-0000-0000-0000000000f1';

-- ---- values round-trip
insert into public.medication (id, medication_name, prescription_number, refills, pharmacy, date_filled, expiration_date, quantity, control_custody,
                               administration_times, instructions, prn, prn_indication)
values ('a0000000-0000-0000-0000-0000000000f2', 'Full row', 'RX-12345', 3, 'Corner Pharmacy', '2026-11-01', '2027-11-01', '30 tablets', 'Locked box A',
        array['08:00','20:30']::time[], 'Give with food.', true, 'Breakthrough pain');
select pg_temp.ck((select prescription_number = 'RX-12345' and refills = 3 and pharmacy = 'Corner Pharmacy' and date_filled = '2026-11-01'
                          and expiration_date = '2027-11-01' and quantity = '30 tablets' and control_custody = 'Locked box A'
                          and administration_times = array['08:00','20:30']::time[] and instructions = 'Give with food.'
                          and prn is true and prn_indication = 'Breakthrough pain'
                     from public.medication where id = 'a0000000-0000-0000-0000-0000000000f2'),
                  'round trip: all 11 values store and read back');
-- a refill overwrites: only the CURRENT fill and expiration date are kept
update public.medication set date_filled = '2026-12-01', expiration_date = '2027-12-01' where id = 'a0000000-0000-0000-0000-0000000000f2';
select pg_temp.ck((select date_filled = '2026-12-01' and expiration_date = '2027-12-01' from public.medication where id = 'a0000000-0000-0000-0000-0000000000f2')
                  and (select count(*) from public.medication where id = 'a0000000-0000-0000-0000-0000000000f2') = 1,
                  'refill: the dates are overwritten in place (current value only, no second row)');
delete from public.medication where id = 'a0000000-0000-0000-0000-0000000000f2';

-- ---- constraints: refused cases carry 23514, accepted cases are ok
select pg_temp.ck(pg_temp.try_sql($q$ insert into public.medication (medication_name, refills) values ('x', -1) $q$) = '23514', 'refills -1 is refused (23514)');
select pg_temp.ck(pg_temp.try_sql($q$ insert into public.medication (medication_name, refills) values ('x', 0) $q$) = 'ok', 'refills 0 is accepted');
select pg_temp.ck(pg_temp.try_sql($q$ insert into public.medication (medication_name, refills) values ('x', 32767) $q$) = 'ok', 'refills 32767 (smallint max) is accepted');
select pg_temp.ck(pg_temp.try_sql($q$ insert into public.medication (medication_name, refills) values ('x', null) $q$) = 'ok', 'refills NULL (unknown) is accepted');
select pg_temp.ck(pg_temp.try_sql($q$ update public.medication set refills = -5 where id = 'a0000000-0000-0000-0000-000000000001' $q$) = '23514', 'UPDATE to refills -5 is refused too');

select pg_temp.ck(pg_temp.try_sql($q$ insert into public.medication (medication_name, instructions) values ('x', repeat('a', 1000)) $q$) = 'ok', 'instructions of exactly 1000 characters are accepted');
select pg_temp.ck(pg_temp.try_sql($q$ insert into public.medication (medication_name, instructions) values ('x', repeat('a', 1001)) $q$) = '23514', 'instructions of 1001 characters are refused (23514)');
select pg_temp.ck(pg_temp.try_sql($q$ insert into public.medication (medication_name, instructions) values ('x', null) $q$) = 'ok', 'instructions NULL is accepted');

select pg_temp.ck(pg_temp.try_sql($q$ insert into public.medication (medication_name, prn, prn_indication) values ('x', true, 'pain') $q$) = 'ok', 'prn_indication with prn true is accepted');
select pg_temp.ck(pg_temp.try_sql($q$ insert into public.medication (medication_name, prn, prn_indication) values ('x', false, 'pain') $q$) = '23514', 'prn_indication with prn false is refused (23514)');
select pg_temp.ck(pg_temp.try_sql($q$ insert into public.medication (medication_name, prn, prn_indication) values ('x', null, 'pain') $q$) = '23514', 'prn_indication with prn NULL is refused (a NULL cannot slip past the CHECK)');
select pg_temp.ck(pg_temp.try_sql($q$ insert into public.medication (medication_name, prn_indication) values ('x', 'pain') $q$) = '23514', 'prn_indication with prn left at its default (false) is refused');
select pg_temp.ck(pg_temp.try_sql($q$ insert into public.medication (medication_name, prn, prn_indication) values ('x', false, null) $q$) = 'ok', 'prn false with no indication is accepted');
select pg_temp.ck(pg_temp.try_sql($q$ update public.medication set prn_indication = 'pain' where id = 'a0000000-0000-0000-0000-000000000001' $q$) = '23514', 'UPDATE adding an indication to a row whose prn is NULL is refused');
select pg_temp.ck(pg_temp.try_sql($q$ update public.medication set prn = true, prn_indication = 'pain' where id = 'a0000000-0000-0000-0000-000000000001' $q$) = 'ok', 'UPDATE setting prn true and an indication together is accepted');

select pg_temp.ck(pg_temp.try_sql($q$ insert into public.medication (medication_name, administration_times) values ('x', array['08:00','20:00']::time[]) $q$) = 'ok', 'two administration times are accepted');
select pg_temp.ck(pg_temp.try_sql($q$ insert into public.medication (medication_name, administration_times) values ('x', '{}') $q$) = 'ok', 'an empty list of times is accepted');
select pg_temp.ck(pg_temp.try_sql($q$ insert into public.medication (medication_name, administration_times) values ('x', null) $q$) = 'ok', 'administration_times NULL (unknown) is accepted');
select pg_temp.ck(pg_temp.try_sql($q$ insert into public.medication (medication_name, administration_times) values ('x', array[null]::time[]) $q$) = '23514', 'a list holding only a NULL time is refused (23514)');
select pg_temp.ck(pg_temp.try_sql($q$ insert into public.medication (medication_name, administration_times) values ('x', array['08:00', null]::time[]) $q$) = '23514', 'a list with a NULL element among real times is refused (23514)');

-- ---- the new columns are reachable by the same roles as the old ones
select pg_temp.ck(pg_temp.try_sql($q$ insert into public.medication (medication_name, pharmacy, refills) values ('x', 'P', 1) $q$, 'authenticated') = 'ok',
                  'authenticated can write the new columns (table-level grant, unchanged)');
select pg_temp.ck(pg_temp.try_sql($q$ select pharmacy, prn from public.medication $q$, 'authenticated') = 'ok', 'authenticated can read the new columns');
select pg_temp.ck(pg_temp.try_sql($q$ select pharmacy from public.medication $q$, 'anon') = '42501', 'anon still has no access (42501)');

-- ---- idempotent: applying the file again changes nothing and raises nothing
\i :mig
select pg_temp.ck((select count(*) from information_schema.columns where table_schema = 'public' and table_name = 'medication') = 23, 're-apply: still 23 columns');
select pg_temp.ck((select count(*) from pg_constraint where conrelid = 'public.medication'::regclass) = (select n_con from snap_before) + 4, 're-apply: still exactly 4 added constraints');
select pg_temp.ck((select md5(coalesce(string_agg(policyname || ':' || cmd || ':' || array_to_string(roles, ',') || ':' || coalesce(qual, '') || ':' || coalesce(with_check, ''), '|' order by policyname), ''))
                     from pg_policies where schemaname = 'public' and tablename = 'medication') = (select pol_md5 from snap_before), 're-apply: policies still identical');
select pg_temp.ck((select count(*) from public.medication where prescription_number is not null or prn is not null or administration_times is not null) = 0,
                  're-apply: existing rows were not stamped by the defaults (prn and administration_times still NULL on every row)');

-- ---- column comments exist for all 11
select pg_temp.ck((select count(*) from pg_description d join pg_attribute a on a.attrelid = d.objoid and a.attnum = d.objsubid
                    where d.objoid = 'public.medication'::regclass
                      and a.attname in ('prescription_number','refills','pharmacy','date_filled','expiration_date','quantity','control_custody',
                                        'administration_times','instructions','prn','prn_indication')) = 11, 'comments: all 11 columns are documented');
