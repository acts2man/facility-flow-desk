-- Reads public.proof_snap and prints PASS / FAIL lines. Run as the database owner after passes 1 (before), 2 (after the migration) and 3
-- (after the rollback). Expectations are written out, not inferred.
\set ON_ERROR_STOP 1
\pset tuples_only on
\pset format unaligned
create temp table seats (seat text, kind text);
insert into seats values
  ('app_manager','other'),('executive_director','other'),('office_manager','other'),('compliance_manager','other'),('home_director','other'),
  ('home_admin','other'),('accounting_manager','other'),('resident_services_coordinator','other'),('placement_agent','other'),('caregiver','other'),
  ('platform_admin_no_role','other'),('login_no_role','other'),('service_role','api'),('anon','api'),
  ('overseer','locked'),('overseer_2','locked'),('overseer_inactive','locked'),('overseer_role_not_first','locked'),('overseer_also_executive','locked');
create function pg_temp.v(p int, s text, kk text) returns text language sql as $$ select v from public.proof_snap where pass = p and seat = s and k = kk $$;

-- (a) everybody who is not a locked overseer: identical before and after, key by key
select case when bool_and(pg_temp.v(1, s.seat, k.k) is not distinct from pg_temp.v(2, s.seat, k.k)) then 'PASS' else 'FAIL' end
       || '  ' || rpad(s.seat, 32) || 'rows ' || pg_temp.v(1, s.seat, 'rows') || '->' || pg_temp.v(2, s.seat, 'rows')
       || ', every value / column list / caller-run function / insert / update / delete outcome identical before vs after ('
       || count(*) || ' measures); insert=' || pg_temp.v(2, s.seat, 'insert') || ', update=' || pg_temp.v(2, s.seat, 'update')
       || ', delete=' || pg_temp.v(2, s.seat, 'delete')
  from seats s, (values ('rows'),('values'),('cols'),('fn_rows'),('fn_values'),('lock'),('insert'),('update'),('delete')) k(k)
 where s.kind in ('other', 'api') group by s.seat order by 1;
select case when pg_temp.v(2, seat, 'lock') = 'false' or seat in ('anon') then 'PASS' else 'FAIL' end || '  ' || rpad(seat, 32) || 'the lock does NOT apply to this seat (lock=' || coalesce(pg_temp.v(2, seat, 'lock'), 'n/a') || ')'
  from seats where kind = 'other';

-- (b) every locked overseer: before = she could read and write; after = nothing
select case when pg_temp.v(1, seat, 'lock') = 'true' and pg_temp.v(2, seat, 'lock') = 'true' and pg_temp.v(1, seat, 'rows') = '12' and pg_temp.v(2, seat, 'rows') = '0'
             and pg_temp.v(2, seat, 'fn_rows') = '0'
             and pg_temp.v(2, seat, 'insert') = 'refused 42501' and pg_temp.v(2, seat, 'update') = 'updated 0' and pg_temp.v(2, seat, 'delete') = 'deleted 0'
             and pg_temp.v(1, seat, 'update') = 'updated 1' and pg_temp.v(1, seat, 'delete') = 'deleted 1' and pg_temp.v(1, seat, 'insert') = 'inserted 1'
        then 'PASS' else 'FAIL' end
       || '  ' || rpad(seat, 32) || 'BEFORE rows=' || pg_temp.v(1, seat, 'rows') || ' insert=' || pg_temp.v(1, seat, 'insert') || ' update=' || pg_temp.v(1, seat, 'update') || ' delete=' || pg_temp.v(1, seat, 'delete')
       || ' | AFTER rows=' || pg_temp.v(2, seat, 'rows') || ' insert=' || pg_temp.v(2, seat, 'insert') || ' update=' || pg_temp.v(2, seat, 'update') || ' delete=' || pg_temp.v(2, seat, 'delete')
       || ' | caller-run function rows ' || pg_temp.v(1, seat, 'fn_rows') || '->' || pg_temp.v(2, seat, 'fn_rows')
  from seats where kind = 'locked' order by seat;
-- the column list a locked overseer is granted is not what changed (the policy removes ROWS only)
select case when pg_temp.v(1, seat, 'cols') = pg_temp.v(2, seat, 'cols') then 'PASS' else 'FAIL' end || '  ' || rpad(seat, 32) || 'column privileges unchanged (the policy removes rows, not grants)'
  from seats where kind = 'locked' order by seat;

-- (c) the rollback puts every locked overseer back exactly where she was (and nobody else moves)
select case when pg_temp.v(3, seat, 'rows') = pg_temp.v(1, seat, 'rows') and pg_temp.v(3, seat, 'values') = pg_temp.v(1, seat, 'values') then 'PASS' else 'FAIL' end
       || '  ' || rpad(seat, 32) || 'after the rollback file she reads ' || pg_temp.v(3, seat, 'rows') || ' rows again, same values as before the migration'
  from seats where kind = 'locked' order by seat;
select case when bool_and(pg_temp.v(1, s.seat, k.k) is not distinct from pg_temp.v(3, s.seat, k.k)) then 'PASS' else 'FAIL' end || '  ' || rpad(s.seat, 32) || 'identical before the migration and after the rollback'
  from seats s, (values ('rows'),('values'),('cols'),('fn_values'),('insert'),('update'),('delete')) k(k) where s.kind in ('other', 'api') group by s.seat order by 1;

-- the table itself
select case when pg_temp.v(1, 'schema', 'policies') = 'authenticated_all:PERMISSIVE:ALL' then 'PASS' else 'FAIL' end || '  BEFORE: the only policy is ' || pg_temp.v(1, 'schema', 'policies');
select case when pg_temp.v(2, 'schema', 'policies') = 'authenticated_all:PERMISSIVE:ALL,timecard_overseer_lock:RESTRICTIVE:ALL' then 'PASS' else 'FAIL' end || '  AFTER: policies are ' || pg_temp.v(2, 'schema', 'policies');
select case when pg_temp.v(3, 'schema', 'policies') = pg_temp.v(1, 'schema', 'policies') then 'PASS' else 'FAIL' end || '  AFTER ROLLBACK: policies are back to ' || pg_temp.v(3, 'schema', 'policies');
select case when pg_temp.v(1, 'schema', 'triggers') = pg_temp.v(2, 'schema', 'triggers') and pg_temp.v(1, 'schema', 'triggers') = pg_temp.v(3, 'schema', 'triggers') then 'PASS' else 'FAIL' end || '  the triggers on timecard are unchanged (' || pg_temp.v(2, 'schema', 'trigger_count') || ' triggers, definitions identical in all three passes)';
select case when pg_temp.v(1, 'schema', 'acl') = pg_temp.v(2, 'schema', 'acl') and pg_temp.v(1, 'schema', 'rls') = pg_temp.v(2, 'schema', 'rls') then 'PASS' else 'FAIL' end || '  table privileges and the row-security flags are unchanged (acl ' || pg_temp.v(2, 'schema', 'acl') || ', rls/force ' || pg_temp.v(2, 'schema', 'rls') || ')';
select case when pg_temp.v(2, 'schema', 'other_objects') = pg_temp.v(1, 'schema', 'other_objects') then 'PASS' else 'FAIL' end || '  nothing else changed: every other policy, function and table has the same fingerprint (' || pg_temp.v(2, 'schema', 'other_objects') || ')';
select case when pg_temp.v(2, 'schema', 'audit_rows') = pg_temp.v(1, 'schema', 'audit_rows') then 'PASS' else 'FAIL' end || '  a refused overseer write leaves no audit row (audit rows ' || pg_temp.v(1, 'schema', 'audit_rows') || ' -> ' || pg_temp.v(2, 'schema', 'audit_rows') || ')';
select case when pg_temp.v(2, 'schema', 'apply_twice') = 'ok: one lock policy' then 'PASS' else 'FAIL' end || '  applying the migration a second time is harmless (' || pg_temp.v(2, 'schema', 'apply_twice') || ')';
