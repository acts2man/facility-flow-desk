-- Medication RBAC proof, part 3: (a) does the MAR audit from overseer migration 2 still record changes, and (b) the before/after report.
create schema if not exists rbac_t;
grant usage on schema rbac_t to public;

-- (a) Real writes by an executive, an overseer, a caregiver and a home admin; refused deletes; allowed deletes by the executive; an owner-side delete.
-- Run in S2. Asserts what the audit must (and must not) have recorded; every PASS/FAIL line is printed.
create or replace function rbac_t.audit_check() returns setof text language plpgsql as $$
declare
  r1 uuid := rbac_t.m('r1')::uuid;
  u_exec uuid := (select uid from rbac_t.seat where label = 'exec');
  u_a uuid := (select uid from rbac_t.seat where label = 'overseerA');
  u_cg uuid := (select uid from rbac_t.seat where label = 'caregiverA');
  u_ha uuid := (select uid from rbac_t.seat where label = 'homeadminA');
  x uuid; y uuid; z uuid; w uuid; v uuid; u uuid; ids uuid[]; n0 bigint; n1 bigint; rec record; v1 text; v2 text; v3 text; v4 text; pass int := 0; fail int := 0;
begin
  if to_regclass('public.medication_audit') is null then return next 'AUDIT: medication_audit table is absent in this state'; return; end if;

  perform set_config('request.jwt.claims', json_build_object('sub', u_exec, 'role', 'authenticated')::text, true);
  set local role authenticated;
  insert into public.medication (resident_id, medication_name, status) values (r1, 'audit-exec', 'active') returning id into x;
  update public.medication set dosage = 'y' where id = x;
  insert into public.medication_log (medication_id, resident_id, status) values (x, r1, 'given') returning id into y;
  update public.medication_log set notes = 'y' where id = y;
  reset role;

  perform set_config('request.jwt.claims', json_build_object('sub', u_a, 'role', 'authenticated')::text, true);
  set local role authenticated;
  insert into public.medication (resident_id, medication_name, status) values (r1, 'audit-overseerA', 'active') returning id into z;
  insert into public.medication_log (medication_id, resident_id, status) values (z, r1, 'given') returning id into w;
  reset role;

  perform set_config('request.jwt.claims', json_build_object('sub', u_cg, 'role', 'authenticated')::text, true);
  set local role authenticated;
  insert into public.medication_log (medication_id, resident_id, status) values (x, r1, 'given') returning id into v;
  reset role;

  perform set_config('request.jwt.claims', json_build_object('sub', u_ha, 'role', 'authenticated')::text, true);
  set local role authenticated;
  insert into public.medication (resident_id, medication_name, status) values (r1, 'audit-homeadminA', 'active') returning id into u;
  update public.medication set dosage = 'y' where id = u;
  reset role;

  ids := array[x, y, z, w, v, u, '00000000-0000-0000-0000-0000000000f0'::uuid];
  -- Refused deletes leave NO audit row: overseer A deletes a log, the caregiver deletes a log, the executive deletes a medication that has logs.
  select count(*) into n0 from public.medication_audit where row_id = any (ids);
  perform set_config('request.jwt.claims', json_build_object('sub', u_a, 'role', 'authenticated')::text, true);
  set local role authenticated;
  v1 := rbac_t.try(format('delete from public.medication_log where id = %L', w), 'dml');
  reset role;
  perform set_config('request.jwt.claims', json_build_object('sub', u_cg, 'role', 'authenticated')::text, true);
  set local role authenticated;
  v2 := rbac_t.try(format('delete from public.medication_log where id = %L', v), 'dml');
  reset role;
  perform set_config('request.jwt.claims', json_build_object('sub', u_exec, 'role', 'authenticated')::text, true);
  set local role authenticated;
  v3 := rbac_t.try(format('delete from public.medication where id = %L', z), 'dml');
  reset role;
  select count(*) into n1 from public.medication_audit where row_id = any (ids);
  return next format('AUDIT: refused deletes -> overseer A: %s ; caregiver: %s ; executive (medication has a log): %s ; audit rows before=%s after=%s (%s)', v1, v2, v3, n0, n1, case when n0 = n1 then 'no row written' else 'ROW WRITTEN' end);
  if v1 = 'refused(42501)' and v2 = 'refused(42501)' and v3 = 'refused(23001)' and n0 = n1 then pass := pass + 1; return next 'AUDIT PASS: the three refusals have the expected codes and wrote nothing'; else fail := fail + 1; return next 'AUDIT FAIL: refused deletes'; end if;

  -- The executive CAN delete: logs first, then the medications (x had two logs, z had one, u none). Every delete is recorded under the executive's login.
  perform set_config('request.jwt.claims', json_build_object('sub', u_exec, 'role', 'authenticated')::text, true);
  set local role authenticated;
  delete from public.medication_log where id in (y, v, w);
  delete from public.medication where id in (x, z, u);
  reset role;
  perform set_config('request.jwt.claims', '', true);

  return next (select format('AUDIT: rows of this check by action: insert=%s update=%s delete=%s ; by real login: exec=%s overseerA=%s caregiverA=%s homeadminA=%s none=%s', count(*) filter (where action = 'insert'),
      count(*) filter (where action = 'update'), count(*) filter (where action = 'delete'), count(*) filter (where real_actor_id = u_exec), count(*) filter (where real_actor_id = u_a),
      count(*) filter (where real_actor_id = u_cg), count(*) filter (where real_actor_id = u_ha), count(*) filter (where real_actor_id is null)) from public.medication_audit where row_id = any (ids));
  if (select count(*) from public.medication_audit where row_id = any (ids) and action = 'delete' and real_actor_id = u_exec) = 6 and (select count(*) from public.medication_audit where row_id = any (ids) and action = 'delete' and real_actor_id is null) = 0 then
    pass := pass + 1; return next 'AUDIT PASS: all 6 deletes carry the executive''s real login (and the old row)';
  else fail := fail + 1; return next 'AUDIT FAIL: delete attribution'; end if;
  if (select count(*) from public.medication_audit where row_id = any (ids) and action = 'delete' and old_row is not null) = 6 then pass := pass + 1; return next 'AUDIT PASS: every delete stored the old row';
  else fail := fail + 1; return next 'AUDIT FAIL: old_row missing on a delete'; end if;
  if (select count(*) from public.medication_audit where row_id = any (ids) and action = 'insert' and real_actor_id = u_cg) = 1 and (select count(*) from public.medication_audit where row_id = any (ids) and real_actor_id = u_ha) = 2 then
    pass := pass + 1; return next 'AUDIT PASS: the caregiver''s log insert and the home admin''s insert + update carry their own logins';
  else fail := fail + 1; return next 'AUDIT FAIL: caregiver / home admin attribution'; end if;

  -- The owner/service path still records a delete with no login (claims cleared).
  perform set_config('request.jwt.claims', '', true);
  insert into public.medication (id, resident_id, medication_name, status) values ('00000000-0000-0000-0000-0000000000f0', r1, 'audit-owner', 'active');
  delete from public.medication where id = '00000000-0000-0000-0000-0000000000f0';
  if (select count(*) from public.medication_audit where row_id = any (ids) and action = 'delete' and real_actor_id is null) = 1 then pass := pass + 1; return next 'AUDIT PASS: an owner-side delete is recorded with no login';
  else fail := fail + 1; return next 'AUDIT FAIL: owner-side delete'; end if;

  return next format('AUDIT: audit rows are append-only: update by owner -> %s', rbac_t.try('update public.medication_audit set old_row = null', 'dml'));
  perform set_config('request.jwt.claims', json_build_object('sub', u_exec, 'role', 'authenticated')::text, true);
  set local role authenticated;
  v4 := rbac_t.try('delete from public.medication_audit', 'dml');
  reset role;
  perform set_config('request.jwt.claims', '', true);
  return next format('AUDIT: audit rows cannot be deleted by a signed-in login -> %s', v4);
  if to_regclass('public.medication_audit_failure') is not null then
    return next format('AUDIT: audit write failures recorded = %s', (select count(*) from public.medication_audit_failure));
  end if;
  return next format('AUDIT: triggers present on medication tables = %s', (select count(*) from pg_trigger t join pg_class c on c.oid = t.tgrelid
     where not t.tgisinternal and c.relname in ('medication', 'medication_log') and t.tgname like 'trg_%audit_write'));
  return next format('AUDIT CHECKS: %s passed, %s failed', pass, fail);
end $$;

-- (b) Reporting.
create or replace function rbac_t.cmd_of(case_name text) returns text language sql immutable as $$
  select case when case_name ~ '\.sel' then 'SELECT' when case_name ~ '\.ins' then 'INSERT' when case_name ~ '\.del' then 'DELETE' else 'UPDATE' end $$;
create or replace function rbac_t.tbl_of(case_name text) returns text language sql immutable as $$
  select case when case_name like 'M.%' then 'medication' else 'medication_log' end $$;

-- Every single case whose outcome differs between two states.
create or replace function rbac_t.diff_cases(p_a text, p_b text) returns setof text language sql stable as $$
  select format('%-16s %-14s %-9s %-14s %-24s -> %-24s', a.label, rbac_t.tbl_of(a.case_name), rbac_t.cmd_of(a.case_name), a.case_name, a.outcome, b.outcome)
  from rbac_t.res a join rbac_t.res b on b.state = p_b and b.ord = a.ord and b.case_ord = a.case_ord
  where a.state = p_a and a.outcome is distinct from b.outcome
  order by a.ord, a.case_ord
$$;

-- The same, folded to (seat, table, command): which pairs change, and which do not.
create or replace function rbac_t.diff_pairs(p_a text, p_b text) returns setof text language sql stable as $$
  with j as (
    select a.ord, a.label, rbac_t.tbl_of(a.case_name) tbl, rbac_t.cmd_of(a.case_name) cmd, a.case_ord, a.case_name, a.outcome ao, b.outcome bo
    from rbac_t.res a join rbac_t.res b on b.state = p_b and b.ord = a.ord and b.case_ord = a.case_ord where a.state = p_a)
  select format('%-16s %-14s %-7s %s', label, tbl, cmd,
                case when bool_or(ao is distinct from bo) then 'CHANGES   ' || string_agg(case_name || ' ' || ao || ' -> ' || bo, ' ; ' order by case_ord) filter (where ao is distinct from bo)
                     else 'unchanged' end)
  from j group by ord, label, tbl, cmd order by ord, tbl, case cmd when 'SELECT' then 1 when 'INSERT' then 2 when 'UPDATE' then 3 else 4 end
$$;

create or replace function rbac_t.totals(p_a text, p_b text) returns setof text language sql stable as $$
  with j as (
    select a.ord, a.label, rbac_t.tbl_of(a.case_name) tbl, rbac_t.cmd_of(a.case_name) cmd, a.outcome ao, b.outcome bo
    from rbac_t.res a join rbac_t.res b on b.state = p_b and b.ord = a.ord and b.case_ord = a.case_ord where a.state = p_a),
  p as (select ord, label, tbl, cmd, bool_or(ao is distinct from bo) changed from j group by 1, 2, 3, 4)
  select format('seats=%s  cases per state=%s  cases changed=%s  (seat,table,command) pairs=%s  pairs changed=%s',
                (select count(distinct ord) from j), (select count(*) from j), (select count(*) from j where ao is distinct from bo),
                (select count(*) from p), (select count(*) from p where changed))
  union all
  select format('pairs changed by command: %s', (select string_agg(cmd || '=' || c, '  ' order by cmd) from (select cmd, count(*) c from p where changed group by cmd) q))
  union all
  select format('seats with at least one changed pair: %s of %s', (select count(distinct ord) from p where changed), (select count(distinct ord) from p))
$$;
