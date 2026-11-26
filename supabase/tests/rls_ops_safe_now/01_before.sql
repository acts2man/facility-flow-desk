-- BEFORE the migration: the fixture reproduces live's starting point, so the AFTER test is a real change and not an empty one.
\set ON_ERROR_STOP 1
create or replace function pg_temp.ck(p_ok boolean, p_label text) returns void language plpgsql as $$
begin if p_ok then raise notice 'PASS %', p_label; else raise exception 'FAIL %', p_label; end if; end $$;
grant execute on function pg_temp.ck(boolean, text) to public;
create or replace function pg_temp.rows_seen(p_uid uuid, p_tbl text) returns int language plpgsql as $$
declare n int;
begin perform set_config('test.uid', coalesce(p_uid::text,''), true); execute format('select count(*) from public.%I', p_tbl) into n; return n; end $$;
grant execute on function pg_temp.rows_seen(uuid, text) to public;
set role authenticated;
do $$
declare v_care uuid; v_tl uuid; v_n int;
begin
  select uid into v_care from zz_persona where key = 'CARE';
  select uid into v_tl   from zz_persona where key = 'TEAMLEAD';
  perform pg_temp.ck(pg_temp.rows_seen(v_care, 'bank_transaction') = 1, 'BEFORE: a caregiver can read bank_transaction (the problem exists in the fixture)');
  perform pg_temp.ck(pg_temp.rows_seen(v_care, 'disbursement_entry') = 1, 'BEFORE: a caregiver can read disbursement_entry');
  perform pg_temp.ck(pg_temp.rows_seen(v_tl, 'intercompany_transfer') = 1, 'BEFORE: a Team Lead can read intercompany_transfer (gap 1 exists)');
  perform pg_temp.ck(pg_temp.rows_seen(v_tl, 'bed_lease_payout_rate') = 1, 'BEFORE: a Team Lead can read bed_lease_payout_rate (gap 1 exists)');
  perform pg_temp.ck(pg_temp.rows_seen(v_care, 'ai_knowledge') = 1, 'BEFORE: a caregiver can read ai_knowledge');
end $$;
reset role;
