-- LIVE DRY RUN, part 2 of 4: scaffolding. Creates ONLY new objects in a new schema (rbac_t); rolled back with everything else.
-- Same battery as supabase/tests/medication_rbac/20_battery.sql (cases 1-25; 26-27 need a resident who has left and run only on the throwaway cluster),
-- but every id comes from rbac_t.meta, so it acts on REAL residents. The functions marked "shared" are copied from the local proof files by
-- supabase/tests/medication_rbac/live/gen_scaffold.py and compared with them again by rehearse_local.sh, so the two cannot drift.
create schema rbac_t;
grant usage on schema rbac_t to public;
create table rbac_t.meta (k text primary key, v text);
create table rbac_t.pool (ord int primary key, uid uuid not null, email text not null);
create table rbac_t.seat (ord int primary key, label text unique not null, dbrole text not null, prim text, adds jsonb, pass int, uid uuid, email text, home text, note text);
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

-- shared: m, try, cases, abbr, expected_tokens, token_string, check_expected, try_msg, as_seat, audit_check
create function rbac_t.m(p_k text) returns text language sql stable as $$ select v from rbac_t.meta where k = p_k $$;

create function rbac_t.try(p_sql text, p_kind text) returns text
language plpgsql as $$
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
declare r1 text := rbac_t.m('r1'); r2 text := rbac_t.m('r2'); r3 text := rbac_t.m('r3'); r4 text := rbac_t.m('r4');
        m1 text := rbac_t.m('m1'); m2 text := rbac_t.m('m2'); m3 text := rbac_t.m('m3'); m4 text := rbac_t.m('m4'); m5 text := rbac_t.m('m5'); m6 text := rbac_t.m('m6');
        l1 text := rbac_t.m('l1'); l2 text := rbac_t.m('l2'); lo text := rbac_t.m('lo'); om text := rbac_t.m('orphan_med');
begin
  return query select * from (values
    (1,  'M.sel',        'count', format('select count(*) from public.medication where id in (%L, %L, %L, %L, %L)', m1, m2, m3, m4, m5)),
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
    (22, 'L.sel_all',    'count', 'select count(*) from (select 1 from public.medication_log limit 99) s'),
    (23, 'M.del_r3',     'dml',   format('delete from public.medication where id = %L', m3)),
    (24, 'L.ins_disc',   'ins',   format('insert into public.medication_log (medication_id, resident_id, status) values (%L, %L, ''given'')', m4, r1)),
    (25, 'L.ins_null',   'ins',   format('insert into public.medication_log (medication_id, resident_id, status) values (%L, %L, ''given'')', m5, r1)),
    (26, 'M.ins_former', 'ins',   format('insert into public.medication (resident_id, medication_name, status) values (%L, ''t'', ''active'')', r4)),
    (27, 'L.ins_former', 'ins',   format('insert into public.medication_log (medication_id, resident_id, status) values (%L, %L, ''given'')', m6, r4))
  ) t(case_ord, case_name, kind, sql) where t.case_ord <= coalesce(nullif(current_setting('rbac.max_case', true), '')::int, 99);
end $$;

create function rbac_t.abbr(p_outcome text) returns text language sql immutable as $$
  select case when p_outcome = 'refused(42501)' then 'X' when p_outcome = 'refused(23001)' then 'B' when p_outcome like 'refused(%' then 'X' || substr(p_outcome, 9, 5)
              when p_outcome like 'rows=%' then 'r' || substr(p_outcome, 6) when p_outcome like 'n=%' then 'n' || substr(p_outcome, 3) else p_outcome end $$;

create function rbac_t.expected_tokens(p_label text) returns text[] language sql immutable as $$
  select string_to_array(case p_label
    when 'exec' then 'EDIT' when 'appmgr' then 'EDIT' when 'homedir' then 'EDIT' when 'teamlead' then 'EDIT' when 'rsc' then 'EDIT' when 'office' then 'EDIT'
    when 'padmin' then 'EDIT' when 'borrow_edit' then 'EDIT' when 'mixed' then 'EDIT'
    when 'overseerA' then 'OVA' when 'overseerB' then 'OVB' when 'homeadminA' then 'HAA' when 'homeadminB' then 'HAB'
    when 'caregiverA' then 'CGA' when 'caregiverB' then 'CGB' when 'caregiver_nohome' then 'CG0' when 'borrow_view' then 'CG0'
    when 'placement' then 'NONE' when 'acctmgr' then 'NONE' when 'it' then 'NONE' when 'nofunc' then 'NONE' when 'legacy' then 'NONE' when 'inactive' then 'NONE'
    when 'overseer_inactive' then 'NONE' when 'overseer_multi' then 'LOCKED'
    when 'anon' then 'ANON' when 'service_role' then 'SVC' end, ' ') $$;

create function rbac_t.token_string(p_group text) returns text language sql immutable as $$
  select case p_group
    --       1  2  3  4  5  6  7  8  9  10 11 12 13 14 15 16 17 18 19 20 21 22 23 24 25 26 27
    when 'EDIT' then 'r5 ok ok ok n1 n1 n1 n1 B  B  r3 ok ok X  X  n1 n1 X  X  n1 n1 -  n1 X  ok ok ok'
    when 'OVA'  then 'r3 ok X  X  n1 n0 n1 X  X  X  r2 ok X  X  X  n1 n0 X  X  X  X  -  X  X  ok X  X'
    when 'OVB'  then 'r1 X  ok X  n0 n1 n0 n0 X  X  r1 X  ok X  X  n0 n1 n0 n0 X  X  -  X  X  X  X  X'
    when 'HAA'  then 'r5 ok X  X  n1 n0 n1 X  X  X  r3 ok X  X  X  n0 n0 n0 n0 X  X  -  X  X  ok ok ok'
    when 'HAB'  then 'r5 X  ok X  n0 n1 n0 n0 X  X  r3 X  ok X  X  n0 n0 n0 n0 X  X  -  X  X  X  X  X'
    when 'CGA'  then 'r5 X  X  X  n0 n0 n0 n0 X  X  r3 ok X  X  X  n0 n0 n0 n0 X  X  -  X  X  ok X  X'
    when 'CGB'  then 'r5 X  X  X  n0 n0 n0 n0 X  X  r3 X  ok X  X  n0 n0 n0 n0 X  X  -  X  X  X  X  X'
    when 'CG0'  then 'r5 X  X  X  n0 n0 n0 n0 X  X  r3 X  X  X  X  n0 n0 n0 n0 X  X  -  X  X  X  X  X'
    when 'NONE' then 'r0 X  X  X  n0 n0 n0 n0 X  X  r0 X  X  X  X  n0 n0 n0 n0 X  X  -  X  X  X  X  X'
    -- an edit-level login that ALSO holds a home_overseer row: the fail-closed restrictive lock hides every row from her and refuses every write; a delete matches 0 rows (the gate lets her through, she is edit level)
    when 'LOCKED' then 'r0 X  X  X  n0 n0 n0 n0 n0 n0 r0 X  X  X  X  n0 n0 n0 n0 n0 n0 -  n0 X  X  X  X'
    when 'ANON' then 'X  X  X  X  X  X  X  X  X  X  X  X  X  X  X  X  X  X  X  X  X  -  X  X  X  X  X'
    when 'SVC'  then 'r5 ok ok ok n1 n1 n1 n1 n1 n1 r3 ok ok ok ok n1 n1 n1 n1 n1 n1 -  n1 ok ok ok ok'
  end $$;

create function rbac_t.check_expected(p_state text) returns setof text language plpgsql stable as $$
declare rec record; n int := 0; bad int := 0; shown int := 0; toks text[];
begin
  for rec in select r.label, r.case_ord, r.case_name, rbac_t.abbr(r.outcome) got, r.outcome from rbac_t.res r where r.state = p_state order by r.ord, r.case_ord loop
    toks := string_to_array(regexp_replace(rbac_t.token_string((rbac_t.expected_tokens(rec.label))[1]), '\s+', ' ', 'g'), ' ');
    if toks[rec.case_ord] is null or toks[rec.case_ord] = '-' then continue; end if;
    n := n + 1;
    if toks[rec.case_ord] <> rec.got then
      bad := bad + 1;
      if shown < 12 then shown := shown + 1; return next format('  MISMATCH %-16s case %-2s %-13s expected %-4s got %s (%s)', rec.label, rec.case_ord, rec.case_name, toks[rec.case_ord], rec.got, rec.outcome); end if;
    end if;
  end loop;
  return next format('EXPECTATIONS in %s: %s cells asserted, %s mismatches', p_state, n, bad);
end $$;

create function rbac_t.try_msg(p_sql text) returns text language plpgsql as $$
declare v text; n bigint;
begin
  begin
    execute p_sql; get diagnostics n = row_count; v := 'ok n=' || n;
    raise exception 'rollback this attempt' using errcode = 'P0099';
  exception
    when sqlstate 'P0099' then null;
    when others then v := sqlstate || '|' || sqlerrm;
  end;
  return v;
end $$;

create function rbac_t.as_seat(p_label text, p_sql text) returns text language plpgsql as $$
declare s record; v text;
begin
  select * into s from rbac_t.seat where label = p_label;
  perform set_config('request.jwt.claims', json_build_object('sub', s.uid, 'role', s.dbrole)::text, true);
  execute format('set local role %I', s.dbrole);
  v := rbac_t.try_msg(p_sql);
  reset role;
  perform set_config('request.jwt.claims', '', true);
  return v;
end $$;

create function rbac_t.audit_check() returns setof text language plpgsql as $$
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

-- Gives the pass's seats their test roles by relabelling the borrowed logins (the main chat's harness does the same). Runs as the OWNER role.
-- Writes: delete + insert on functional_assignment for the borrowed logins; delete + insert on user_facility_access (a test home row for each seat that has one).
-- Nothing on user_profile.
create function rbac_t.relabel(p_labels text[]) returns text language plpgsql as $$
declare d1 bigint; d2 bigint; i1 bigint; i2 bigint; f1 uuid := rbac_t.m('f1')::uuid; f2 uuid := rbac_t.m('f2')::uuid;
begin
  if current_user in ('authenticated', 'anon') then raise exception 'MEDICATION-RBAC STOP: relabel must run as the owner role, not %', current_user; end if;
  delete from public.functional_assignment where lower(user_email) in (select lower(email) from rbac_t.pool);
  get diagnostics d1 = row_count;
  -- a borrowed login's REAL home access must not leak into a test seat
  delete from public.user_facility_access where user_id in (select uid from rbac_t.pool) or lower(coalesce(user_email, '')) in (select lower(email) from rbac_t.pool);
  get diagnostics d2 = row_count;
  insert into public.functional_assignment (user_email, assigned_role, additional_roles)
    select email, prim, adds from rbac_t.seat where label = any (p_labels) and dbrole = 'authenticated' and prim is not null;
  get diagnostics i1 = row_count;
  insert into public.user_facility_access (user_id, user_email, facility_id)
    select uid, email, case home when 'f1' then f1 else f2 end from rbac_t.seat where label = any (p_labels) and dbrole = 'authenticated' and home is not null;
  get diagnostics i2 = row_count;
  insert into rbac_t.log (what, n) values ('functional_assignment rows deleted (real rows of the borrowed logins)', d1), ('user_facility_access rows deleted', d2),
     ('functional_assignment rows inserted (test roles)', i1), ('user_facility_access rows inserted (test homes)', i2);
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

-- One line per distinct pattern of outcomes; seats with the same pattern share a line.
create function rbac_t.matrix(p_state text) returns setof text language sql stable as $$
  with abbr as (select ord, label, case_ord, rbac_t.abbr(outcome) a from rbac_t.res where state = p_state),
  rws as (select ord, label, string_agg(format('%-4s', a), '' order by case_ord) r from abbr group by ord, label)
  select line from (
    select 0 as k, format('%s <= seats', string_agg(format('%-4s', case_ord), '' order by case_ord)) as line from (select distinct case_ord from abbr) h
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
