-- Run as postgres. Each case: set role, set who, try a statement, report PASS/FAIL. Everything rolls back.
begin;
\set ON_ERROR_STOP off
create temp table res(case_name text, ok boolean);
grant all on res to authenticated; grant all on res to public;
create function pg_temp.try(p_sql text, p_expect text) returns boolean language plpgsql as $$
declare n bigint; begin
  begin execute p_sql; get diagnostics n = row_count;
    return case p_expect when 'rows1' then n = 1 when 'rows0' then n = 0 else false end;
  exception when others then raise notice 'ERR % %', sqlstate, sqlerrm; return sqlstate = p_expect; end; end $$;
\set A '''11111111-1111-1111-1111-111111111111'''
\set B '''22222222-2222-2222-2222-222222222222'''
set test.overseer = 'on'; set test.homes = '11111111-1111-1111-1111-111111111111';
set role authenticated;
select 'RESULT|' || 'BEFORE: overseer may NOT edit her own care_home notes (hole closed pre-migration)' || '|' || (pg_temp.try($$update public.care_home set notes='x' where id='chA'$$, '42501') or pg_temp.try($$update public.care_home set notes='x' where id='chA'$$, 'rows0'))::text;
reset role;
set role authenticated;
select 'RESULT|' || 'overseer edits own care_home notes/admin_staff/address/region' || '|' || (pg_temp.try($$update public.care_home set notes='n', admin_staff='a@b.c', address='9 Z', region='north' where id='chA'$$, 'rows1'))::text;
select 'RESULT|' || 'overseer cannot rename own care_home' || '|' || (pg_temp.try($$update public.care_home set name='Hacked' where id='chA'$$, '42501'))::text;
select 'RESULT|' || 'overseer cannot change care_home.facility_id' || '|' || (pg_temp.try($$update public.care_home set facility_id='22222222-2222-2222-2222-222222222222' where id='chA'$$, '42501'))::text;
select 'RESULT|' || 'overseer cannot edit other home care_home' || '|' || (pg_temp.try($$update public.care_home set notes='x' where id='chB'$$, 'rows0'))::text;
select 'RESULT|' || 'overseer cannot insert care_home' || '|' || (pg_temp.try($$insert into public.care_home(id,facility_id) values ('chC','11111111-1111-1111-1111-111111111111')$$, '42501'))::text;
select 'RESULT|' || 'overseer cannot delete care_home' || '|' || (pg_temp.try($$delete from public.care_home where id='chA'$$, 'rows0'))::text;
select 'RESULT|' || 'overseer edits own facility phone + email' || '|' || (pg_temp.try($$update public.facility set phone='555', facility_email='x@y.z' where id='11111111-1111-1111-1111-111111111111'$$, 'rows1'))::text;
select 'RESULT|' || 'overseer cannot change license number' || '|' || (pg_temp.try($$update public.facility set care_home_license_number='ZZ' where id='11111111-1111-1111-1111-111111111111'$$, '42501'))::text;
select 'RESULT|' || 'overseer cannot change facility name' || '|' || (pg_temp.try($$update public.facility set name='Hacked' where id='11111111-1111-1111-1111-111111111111'$$, '42501'))::text;
select 'RESULT|' || 'overseer cannot edit other facility' || '|' || (pg_temp.try($$update public.facility set phone='555' where id='22222222-2222-2222-2222-222222222222'$$, 'rows0'))::text;
select 'RESULT|' || 'overseer cannot insert/delete facility' || '|' || (pg_temp.try($$insert into public.facility(id,name) values (gen_random_uuid(),'x')$$, '42501') and pg_temp.try($$delete from public.facility where id='11111111-1111-1111-1111-111111111111'$$, 'rows0'))::text;
reset role;
set test.overseer = 'off';
set role authenticated;
select 'RESULT|' || 'non-overseer still edits any care_home column' || '|' || (pg_temp.try($$update public.care_home set name='Renamed', compliance_score=5 where id='chB'$$, 'rows1'))::text;
select 'RESULT|' || 'non-overseer still edits license number' || '|' || (pg_temp.try($$update public.facility set care_home_license_number='NEW' where id='22222222-2222-2222-2222-222222222222'$$, 'rows1'))::text;
select 'RESULT|' || 'non-overseer can still delete care_home' || '|' || (pg_temp.try($$delete from public.care_home where id='chB'$$, 'rows1'))::text;
reset role;
rollback;
