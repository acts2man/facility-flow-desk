-- LIVE DRY RUN, part 2 of 4: scaffolding. Creates ONLY new objects in a new schema (rbac_t); rolled back with everything else.
-- Same battery as supabase/tests/medication_rbac/20_battery.sql (22 cases per seat), but every id comes from rbac_t.meta, so it acts on REAL residents.
create schema rbac_t;
grant usage on schema rbac_t to public;
create table rbac_t.meta (k text primary key, v text);
create table rbac_t.pool (ord int primary key, uid uuid not null, email text not null);
create table rbac_t.seat (ord int primary key, label text unique not null, dbrole text not null, prim text, adds jsonb, pass int, uid uuid, email text, note text);
create table rbac_t.res (state text, ord int, label text, case_ord int, case_name text, outcome text, primary key (state, ord, case_ord));
create table rbac_t.log (ord serial, what text, n bigint);
-- The run stores its report here; the BOOTSTRAP raises it from the top level, so the error carries no copy of the statement that produced it.
create temp table rbac_report (txt text);

-- A SOFT deadline well inside the hard caps (statement_timeout 50 s; the tool gives up at 60 s): stop cleanly instead of being cut off.
create function rbac_t.check_deadline(p_where text) returns void language plpgsql as $$
declare started timestamptz := (select t0 from pg_temp.batch_clock); secs numeric;
begin
  secs := extract(epoch from clock_timestamp() - started);
  if secs > 40 then raise exception 'MEDICATION-RBAC STOP: deadline - % s elapsed at "%" (soft limit 40 s; hard statement cap 50 s; the tool gives up at 60 s)', round(secs, 1), p_where; end if;
end $$;

create function rbac_t.m(p_k text) returns text language sql stable as $$ select v from rbac_t.meta where k = p_k $$;

-- Runs ONE statement as the CURRENT role, reports what happened, and always undoes it.
create function rbac_t.try(p_sql text, p_kind text) returns text language plpgsql as $$
declare v text; n bigint;
begin
  begin
    if p_kind = 'count' then
      execute p_sql into n; v := 'rows=' || n;
    else
      execute p_sql; get diagnostics n = row_count;
      v := case p_kind when 'ins' then 'ok' else 'n=' || n end;
      raise exception 'rollback this attempt' using errcode = 'P0099';
    end if;
  exception
    when sqlstate 'P0099' then null;
    when others then v := 'refused(' || sqlstate || ')';
  end;
  return v;
end $$;

create function rbac_t.cases() returns table (case_ord int, case_name text, kind text, sql text) language plpgsql stable as $$
declare r1 text := rbac_t.m('r1'); r2 text := rbac_t.m('r2'); r3 text := rbac_t.m('r3');
        m1 text := rbac_t.m('m1'); m2 text := rbac_t.m('m2'); m3 text := rbac_t.m('m3');
        l1 text := rbac_t.m('l1'); l2 text := rbac_t.m('l2'); lo text := rbac_t.m('lo'); om text := rbac_t.m('orphan_med');
begin
  return query select * from (values
    (1,  'M.sel',        'count', format('select count(*) from public.medication where id in (%L, %L, %L)', m1, m2, m3)),
    (2,  'M.ins_r1',     'ins',   format('insert into public.medication (resident_id, medication_name, status) values (%L, ''t'', ''active'')', r1)),
    (3,  'M.ins_r2',     'ins',   format('insert into public.medication (resident_id, medication_name, status) values (%L, ''t'', ''active'')', r2)),
    (4,  'M.ins_r3',     'ins',   format('insert into public.medication (resident_id, medication_name, status) values (%L, ''t'', ''active'')', r3)),
    (5,  'M.upd_r1',     'dml',   format('update public.medication set dosage = ''x'' where id = %L', m1)),
    (6,  'M.upd_r2',     'dml',   format('update public.medication set dosage = ''x'' where id = %L', m2)),
    (7,  'M.stop_r1',    'dml',   format('update public.medication set status = ''discontinued'' where id = %L', m1)),
    (8,  'M.move_r1_r2', 'dml',   format('update public.medication set resident_id = %L where id = %L', r2, m1)),
    (9,  'M.del_r1',     'dml',   format('delete from public.medication where id = %L', m1)),
    (10, 'M.del_r2',     'dml',   format('delete from public.medication where id = %L', m2)),
    (11, 'L.sel',        'count', format('select count(*) from public.medication_log where id in (%L, %L, %L)', l1, l2, lo)),
    (12, 'L.ins_r1',     'ins',   format('insert into public.medication_log (medication_id, resident_id, status) values (%L, %L, ''given'')', m1, r1)),
    (13, 'L.ins_r2',     'ins',   format('insert into public.medication_log (medication_id, resident_id, status) values (%L, %L, ''given'')', m2, r2)),
    (14, 'L.ins_mism',   'ins',   format('insert into public.medication_log (medication_id, resident_id, status) values (%L, %L, ''given'')', m1, r2)),
    (15, 'L.ins_orph',   'ins',   format('insert into public.medication_log (medication_id, resident_id, status) values (%L, %L, ''given'')', om, r1)),
    (16, 'L.upd_r1',     'dml',   format('update public.medication_log set notes = ''x'' where id = %L', l1)),
    (17, 'L.upd_r2',     'dml',   format('update public.medication_log set notes = ''x'' where id = %L', l2)),
    (18, 'L.upd_orph',   'dml',   format('update public.medication_log set notes = ''x'' where id = %L', lo)),
    (19, 'L.move_mism',  'dml',   format('update public.medication_log set resident_id = %L where id = %L', r2, l1)),
    (20, 'L.del_r1',     'dml',   format('delete from public.medication_log where id = %L', l1)),
    (21, 'L.del_r2',     'dml',   format('delete from public.medication_log where id = %L', l2)),
    (22, 'L.sel_all',    'count', 'select count(*) from public.medication_log')
  ) t(case_ord, case_name, kind, sql);
end $$;

-- Gives the pass's seats their test roles by relabelling the borrowed logins (the main chat's harness does the same). Runs as the OWNER role.
-- Writes: delete + insert on functional_assignment for the borrowed logins; delete (+ insert for overseers) on user_facility_access. Nothing on user_profile.
create function rbac_t.relabel(p_labels text[]) returns text language plpgsql as $$
declare d1 bigint; d2 bigint; i1 bigint; i2 bigint; f1 uuid := rbac_t.m('f1')::uuid; f2 uuid := rbac_t.m('f2')::uuid;
begin
  if current_user in ('authenticated', 'anon') then raise exception 'MEDICATION-RBAC STOP: relabel must run as the owner role, not %', current_user; end if;
  delete from public.functional_assignment where lower(user_email) in (select lower(email) from rbac_t.pool);
  get diagnostics d1 = row_count;
  -- a borrowed login's REAL home access must not leak into an overseer seat
  delete from public.user_facility_access where user_id in (select uid from rbac_t.pool) or lower(coalesce(user_email, '')) in (select lower(email) from rbac_t.pool);
  get diagnostics d2 = row_count;
  insert into public.functional_assignment (user_email, assigned_role, additional_roles)
    select email, prim, adds from rbac_t.seat where label = any (p_labels) and dbrole = 'authenticated' and prim is not null;
  get diagnostics i1 = row_count;
  insert into public.user_facility_access (user_id, user_email, facility_id)
    select uid, email, case label when 'overseerA' then f1 else f2 end from rbac_t.seat where label = any (p_labels) and label in ('overseerA', 'overseerB');
  get diagnostics i2 = row_count;
  insert into rbac_t.log (what, n) values ('functional_assignment rows deleted (real rows of the borrowed logins)', d1), ('user_facility_access rows deleted', d2),
     ('functional_assignment rows inserted (test roles)', i1), ('user_facility_access rows inserted (overseers)', i2);
  return format('relabel %s: fa -%s +%s, ufa -%s +%s', p_labels, d1, i1, d2, i2);
end $$;

create function rbac_t.run_state(p_state text, p_pass int) returns int language plpgsql as $$
declare s record; c record; v text; n int := 0;
begin
  for s in select * from rbac_t.seat where pass = p_pass order by ord loop
    for c in select * from rbac_t.cases() order by case_ord loop
      perform set_config('request.jwt.claims', json_build_object('sub', s.uid, 'role', s.dbrole)::text, true);
      execute format('set local role %I', s.dbrole);
      v := rbac_t.try(c.sql, c.kind);
      reset role;
      perform set_config('request.jwt.claims', '', true);           -- no seat's identity may leak into the next owner-role statement
      insert into rbac_t.res values (p_state, s.ord, s.label, c.case_ord, c.case_name, v);
      n := n + 1;
    end loop;
  end loop;
  return n;
end $$;

create function rbac_t.matrix(p_state text) returns setof text language sql stable as $$
  with abbr as (
    select ord, label, case_ord,
           case when outcome like 'refused(42501)' then 'X' when outcome like 'refused(%' then 'X' || substr(outcome, 9, 5)
                when outcome like 'rows=%' then 'r' || substr(outcome, 6) when outcome like 'n=%' then 'n' || substr(outcome, 3) else outcome end as a
    from rbac_t.res where state = p_state),
  rws as (select ord, label, string_agg(format('%-3s', a), '' order by case_ord) r from abbr group by ord, label)
  select line from (
    select 0 as k, format('%s <= seats', string_agg(format('%-3s', case_ord), '' order by case_ord)) as line from (select distinct case_ord from abbr) h
    union all
    select min(ord), format('%s <= %s', r, string_agg(label, ', ' order by ord)) from rws group by r
  ) m order by k
$$;

create function rbac_t.legend() returns text language sql stable as $$
  select string_agg(case_ord || '=' || case_name, '  ' order by case_ord) from (select distinct case_ord, case_name from rbac_t.res) x $$;

create function rbac_t.cmd_of(p_case text) returns text language sql immutable as $$
  select case when p_case ~ '\.sel' then 'SELECT' when p_case ~ '\.ins' then 'INSERT' when p_case ~ '\.del' then 'DELETE' else 'UPDATE' end $$;

-- Seats with the same pattern share one line. For each (table, command) pair: CHG when ANY of its cases differs between the two states. (L.sel_all is shown in the matrix only.)
create function rbac_t.grid(p_a text, p_b text) returns setof text language sql stable as $$
  with j as (
    select a.ord, a.label, case when a.case_name like 'M.%' then 'M' else 'L' end || '.' || rbac_t.cmd_of(a.case_name) g, (a.outcome is distinct from b.outcome) ch
    from rbac_t.res a join rbac_t.res b on b.state = p_b and b.ord = a.ord and b.case_ord = a.case_ord where a.state = p_a and a.case_name <> 'L.sel_all'),
  p as (select ord, label, g, bool_or(ch) ch from j group by 1, 2, 3),
  pat as (select ord, label, format('%-7s%-7s%-7s%-7s%-7s%-7s%-7s%-7s %s',
      max(case when g = 'M.SELECT' then case when ch then 'CHG' else '.' end end), max(case when g = 'M.INSERT' then case when ch then 'CHG' else '.' end end),
      max(case when g = 'M.UPDATE' then case when ch then 'CHG' else '.' end end), max(case when g = 'M.DELETE' then case when ch then 'CHG' else '.' end end),
      max(case when g = 'L.SELECT' then case when ch then 'CHG' else '.' end end), max(case when g = 'L.INSERT' then case when ch then 'CHG' else '.' end end),
      max(case when g = 'L.UPDATE' then case when ch then 'CHG' else '.' end end), max(case when g = 'L.DELETE' then case when ch then 'CHG' else '.' end end),
      count(*) filter (where ch)) r from p group by ord, label)
  select line from (
    select 0 as k, format('%-7s%-7s%-7s%-7s%-7s%-7s%-7s%-7s %s', 'M.SEL', 'M.INS', 'M.UPD', 'M.DEL', 'L.SEL', 'L.INS', 'L.UPD', 'L.DEL', 'n <= seats') as line
    union all
    select min(ord), r || ' <= ' || string_agg(label, ', ' order by ord) from pat group by r
  ) x order by k
$$;

create function rbac_t.totals(p_a text, p_b text) returns setof text language sql stable as $$
  with j as (
    select a.ord, case when a.case_name like 'M.%' then 'M' else 'L' end || '.' || rbac_t.cmd_of(a.case_name) g, (a.outcome is distinct from b.outcome) ch
    from rbac_t.res a join rbac_t.res b on b.state = p_b and b.ord = a.ord and b.case_ord = a.case_ord where a.state = p_a and a.case_name <> 'L.sel_all'),
  p as (select ord, g, bool_or(ch) ch from j group by 1, 2)
  select format('seats=%s  (seat,table,command) pairs=%s  pairs changed=%s  cases compared=%s  cases changed=%s',
    (select count(distinct ord) from j), (select count(*) from p), (select count(*) from p where ch), (select count(*) from j), (select count(*) from j where ch))
  union all
  select format('pairs changed by command: %s', (select string_agg(g || '=' || c, '  ' order by g) from (select split_part(g, '.', 2) g, count(*) c from p where ch group by 1) q(g, c)))
$$;

-- The MAR audit re-check, in S2. Real writes by an executive and by overseer A on test rows, a refused delete, an owner-side delete.
create function rbac_t.audit_check() returns setof text language plpgsql as $$
declare r1 uuid := rbac_t.m('r1')::uuid; u_exec uuid := (select uid from rbac_t.seat where label = 'exec'); u_a uuid := (select uid from rbac_t.seat where label = 'overseerA');
        x uuid; y uuid; z uuid; w uuid; n0 bigint; n1 bigint; rec record; v text;
begin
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
  select count(*) into n0 from public.medication_audit;
  perform set_config('request.jwt.claims', json_build_object('sub', u_exec, 'role', 'authenticated')::text, true);
  set local role authenticated;
  v := rbac_t.try(format('delete from public.medication where id = %L', x), 'dml');
  reset role;
  select count(*) into n1 from public.medication_audit;
  return next format('AUDIT: executive delete attempt -> %s ; audit rows before=%s after=%s (%s)', v, n0, n1, case when n0 = n1 then 'no row written' else 'ROW WRITTEN' end);
  perform set_config('request.jwt.claims', '', true);
  delete from public.medication_log where id in (y, w);
  delete from public.medication where id in (x, z);
  for rec in
    select table_name, action, count(*) n, count(*) filter (where real_actor_id = u_exec) by_exec, count(*) filter (where real_actor_id = u_a) by_a, count(*) filter (where real_actor_id is null) by_none
    from public.medication_audit group by 1, 2 order by 1, 2
  loop
    return next format('AUDIT: %-15s %-7s rows=%s  by_exec=%s  by_overseerA=%s  no_login=%s', rec.table_name, rec.action, rec.n, rec.by_exec, rec.by_a, rec.by_none);
  end loop;
  return next format('AUDIT: total rows now = %s ; audit write failures recorded = %s', (select count(*) from public.medication_audit), (select count(*) from public.medication_audit_failure));
  return next format('AUDIT: update of audit rows by the owner -> %s', rbac_t.try('update public.medication_audit set old_row = null', 'dml'));
  perform set_config('request.jwt.claims', json_build_object('sub', u_exec, 'role', 'authenticated')::text, true);
  set local role authenticated;
  v := rbac_t.try('delete from public.medication_audit', 'dml');
  reset role;
  perform set_config('request.jwt.claims', '', true);
  return next format('AUDIT: delete of audit rows by a signed-in login -> %s', v);
  return next format('AUDIT: audit triggers present on the two tables = %s', (select count(*) from pg_trigger t join pg_class c on c.oid = t.tgrelid
     where not t.tgisinternal and c.relname in ('medication', 'medication_log') and t.tgname like 'trg_%audit_write'));
end $$;
