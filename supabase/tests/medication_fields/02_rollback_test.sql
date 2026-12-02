-- Proof for supabase/rollbacks/20261204010000_rollback_medication_pharmacy_fields.sql. Run AFTER 00_fixture.sql and 01_migration_test.sql
-- on the same database (the migration is already applied there).
--   :mig = the migration file, :rb = the rollback file.
\set ON_ERROR_STOP 1
create or replace function pg_temp.ck(p_ok boolean, p_label text) returns void language plpgsql as $$
begin if p_ok then raise notice 'PASS %', p_label; else raise exception 'FAIL %', p_label; end if; end $$;

-- put real values in the new columns on two rows, so the rollback has something to discard (and the proof shows the OLD columns survive that)
update public.medication set pharmacy = 'Corner Pharmacy', refills = 2, prn = true, prn_indication = 'pain', administration_times = array['09:00']::time[]
 where id = 'a0000000-0000-0000-0000-000000000001';
update public.medication set instructions = 'With food', date_filled = '2026-11-01' where id = 'a0000000-0000-0000-0000-000000000003';

create temp table rb_before as
select
  (select md5(string_agg(m::text, '|' order by id)) from (select id, resident_id, medication_name, dosage, frequency, route,
        prescribing_physician, start_date, end_date, status, created_at, updated_at from public.medication) m) as rows_md5,
  (select count(*) from public.medication) as n_rows,
  (select md5(coalesce(string_agg(policyname || ':' || cmd || ':' || array_to_string(roles, ',') || ':' || coalesce(qual, '') || ':' || coalesce(with_check, ''), '|' order by policyname), ''))
     from pg_policies where schemaname = 'public' and tablename = 'medication') as pol_md5,
  (select coalesce(relacl::text, '') from pg_class where oid = 'public.medication'::regclass) as acl,
  (select count(*) from pg_constraint where conrelid = 'public.medication'::regclass and contype = 'p') as n_pk;

select pg_temp.ck((select count(*) from information_schema.columns where table_schema = 'public' and table_name = 'medication') = 23,
                  'before rollback: the migrated shape (23 columns) is in place');

\i :rb

select pg_temp.ck((select count(*) from information_schema.columns where table_schema = 'public' and table_name = 'medication') = 12,
                  'after rollback: back to 12 columns');
select pg_temp.ck((select string_agg(column_name || ':' || data_type, ',' order by ordinal_position) from information_schema.columns
                    where table_schema = 'public' and table_name = 'medication')
                   = 'id:uuid,resident_id:uuid,medication_name:text,dosage:text,frequency:text,route:text,prescribing_physician:text,'
                     || 'start_date:date,end_date:date,status:text,created_at:timestamp with time zone,updated_at:timestamp with time zone',
                  'after rollback: the column list is exactly the original 12, in the original order');
select pg_temp.ck((select count(*) from information_schema.columns where table_schema = 'public' and table_name = 'medication'
                    and column_name in ('prescription_number','refills','pharmacy','date_filled','expiration_date','quantity','control_custody',
                                        'administration_times','instructions','prn','prn_indication')) = 0,
                  'after rollback: none of the 11 columns remains');
select pg_temp.ck((select count(*) from pg_constraint where conrelid = 'public.medication'::regclass and contype = 'c') = 0,
                  'after rollback: the 4 check constraints are gone');
select pg_temp.ck((select count(*) from pg_constraint where conrelid = 'public.medication'::regclass and contype = 'p') = (select n_pk from rb_before)
                  and (select n_pk from rb_before) = 1, 'after rollback: the primary key is untouched');
select pg_temp.ck((select md5(string_agg(m::text, '|' order by id)) from (select id, resident_id, medication_name, dosage, frequency, route,
        prescribing_physician, start_date, end_date, status, created_at, updated_at from public.medication) m) = (select rows_md5 from rb_before),
        'after rollback: every row is byte-identical in the original 12 columns');
select pg_temp.ck((select count(*) from public.medication) = (select n_rows from rb_before), 'after rollback: same number of rows (the rollback deletes no row)');
select pg_temp.ck((select md5(coalesce(string_agg(policyname || ':' || cmd || ':' || array_to_string(roles, ',') || ':' || coalesce(qual, '') || ':' || coalesce(with_check, ''), '|' order by policyname), ''))
                     from pg_policies where schemaname = 'public' and tablename = 'medication') = (select pol_md5 from rb_before),
                  'after rollback: policies are identical');
select pg_temp.ck((select coalesce(relacl::text, '') from pg_class where oid = 'public.medication'::regclass) = (select acl from rb_before),
                  'after rollback: table privileges are identical');

-- idempotent
\i :rb
select pg_temp.ck((select count(*) from information_schema.columns where table_schema = 'public' and table_name = 'medication') = 12,
                  'second rollback run: no error, still 12 columns');

-- the rollback must not stop a re-apply (roll forward again)
\i :mig
select pg_temp.ck((select count(*) from information_schema.columns where table_schema = 'public' and table_name = 'medication') = 23,
                  'roll forward after rollback: 23 columns again');
select pg_temp.ck((select count(*) from public.medication where prescription_number is not null or pharmacy is not null or refills is not null
                    or prn is not null or administration_times is not null or instructions is not null or date_filled is not null) = 0,
                  'roll forward after rollback: the new columns come back empty (the rollback discarded what they held, as its header warns)');
select pg_temp.ck((select md5(string_agg(m::text, '|' order by id)) from (select id, resident_id, medication_name, dosage, frequency, route,
        prescribing_physician, start_date, end_date, status, created_at, updated_at from public.medication) m) = (select rows_md5 from rb_before),
        'roll forward after rollback: the original 12 columns are still byte-identical');
