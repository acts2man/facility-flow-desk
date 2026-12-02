-- Medication RBAC proof, part 3: (a) does the MAR audit from overseer migration 2 still record changes, and (b) the before/after report.
create schema if not exists rbac_t;
grant usage on schema rbac_t to public;

-- (a) Real writes by an executive and by overseer A, a refused delete, and an owner-side delete (the service path). Run in S2.
create or replace function rbac_t.audit_check() returns setof text language plpgsql as $$
declare
  r1 constant uuid := '00000000-0000-0000-0000-0000000000a1';
  u_exec constant uuid := '00000000-0000-0000-0000-00000000e001';
  u_a constant uuid := '00000000-0000-0000-0000-00000000e007';
  x uuid; y uuid; z uuid; w uuid; n0 bigint; n1 bigint; rec record; v text;
begin
  if to_regclass('public.medication_audit') is null then return next 'AUDIT: medication_audit table is absent in this state'; return; end if;
  select count(*) into n0 from public.medication_audit;
  return next format('AUDIT: rows in medication_audit before these writes = %s', n0);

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

  -- A signed-in delete is refused AND leaves no audit row.
  select count(*) into n0 from public.medication_audit;
  perform set_config('request.jwt.claims', json_build_object('sub', u_exec, 'role', 'authenticated')::text, true);
  set local role authenticated;
  v := rbac_t.try(format('delete from public.medication where id = %L', x), 'dml');
  reset role;
  select count(*) into n1 from public.medication_audit;
  return next format('AUDIT: executive delete attempt -> %s ; audit rows before=%s after=%s (%s)', v, n0, n1, case when n0 = n1 then 'no row written' else 'ROW WRITTEN' end);

  -- The owner/service path can still delete; the audit records it with no real login (claims cleared first).
  perform set_config('request.jwt.claims', '', true);
  delete from public.medication_log where id in (y, w);
  delete from public.medication where id in (x, z);

  for rec in
    select table_name, action, count(*) n,
           count(*) filter (where real_actor_id = u_exec) by_exec, count(*) filter (where real_actor_id = u_a) by_a, count(*) filter (where real_actor_id is null) by_none
    from public.medication_audit group by 1, 2 order by 1, 2
  loop
    return next format('AUDIT: %-15s %-7s rows=%s  by_exec=%s  by_overseerA=%s  no_login=%s', rec.table_name, rec.action, rec.n, rec.by_exec, rec.by_a, rec.by_none);
  end loop;
  select count(*) into n1 from public.medication_audit;
  return next format('AUDIT: total rows now = %s', n1);
  return next format('AUDIT: audit rows are append-only: update by owner -> %s', rbac_t.try('update public.medication_audit set old_row = null', 'dml'));
  perform set_config('request.jwt.claims', json_build_object('sub', u_exec, 'role', 'authenticated')::text, true);
  set local role authenticated;
  v := rbac_t.try('delete from public.medication_audit', 'dml');
  reset role;
  return next format('AUDIT: audit rows cannot be deleted by a signed-in login -> %s', v);
  if to_regclass('public.medication_audit_failure') is not null then
    return next format('AUDIT: audit write failures recorded = %s', (select count(*) from public.medication_audit_failure));
  end if;
  return next format('AUDIT: triggers present on medication tables = %s', (select count(*) from pg_trigger t join pg_class c on c.oid = t.tgrelid
     where not t.tgisinternal and c.relname in ('medication', 'medication_log') and t.tgname like 'trg_%audit_write'));
end $$;

-- (b) Reporting.
create or replace function rbac_t.cmd_of(case_name text) returns text language sql immutable as $$
  select case when case_name ~ '\.sel$' then 'SELECT' when case_name ~ '\.ins' then 'INSERT' when case_name ~ '\.del' then 'DELETE' else 'UPDATE' end $$;
create or replace function rbac_t.tbl_of(case_name text) returns text language sql immutable as $$
  select case when case_name like 'M.%' then 'medication' else 'medication_log' end $$;

-- Every single case whose outcome differs between two states.
create or replace function rbac_t.diff_cases(p_a text, p_b text) returns setof text language sql stable as $$
  select format('%-13s %-14s %-9s %-14s %-24s -> %-24s', a.label, rbac_t.tbl_of(a.case_name), rbac_t.cmd_of(a.case_name), a.case_name, a.outcome, b.outcome)
  from rbac_t.res a join rbac_t.res b on b.state = p_b and b.ord = a.ord and b.case_ord = a.case_ord
  where a.state = p_a and a.outcome is distinct from b.outcome
  order by a.ord, a.case_ord
$$;

-- The same, folded to (seat, table, command): which pairs change, and which do not.
create or replace function rbac_t.diff_pairs(p_a text, p_b text) returns setof text language sql stable as $$
  with j as (
    select a.ord, a.label, rbac_t.tbl_of(a.case_name) tbl, rbac_t.cmd_of(a.case_name) cmd, a.case_ord, a.case_name, a.outcome ao, b.outcome bo
    from rbac_t.res a join rbac_t.res b on b.state = p_b and b.ord = a.ord and b.case_ord = a.case_ord where a.state = p_a)
  select format('%-13s %-14s %-7s %s', label, tbl, cmd,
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
