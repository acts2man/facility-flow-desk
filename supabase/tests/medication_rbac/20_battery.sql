-- Medication RBAC proof, part 2: the battery. One row per (state, seat, case). Every write attempt is rolled back, so every case sees the same data.
-- Needs part 1 (seats + data + rbac_t.meta) in the same database. Part 3 (30_audit_and_report.sql) reads the audit afterwards.
-- Run it with:  select rbac_t.run_state('S0_live_today');   select rbac_t.check_expected('S2_with_pr_c');
create schema if not exists rbac_t;
grant usage on schema rbac_t to public;
create table if not exists rbac_t.res (state text, ord int, label text, case_ord int, case_name text, outcome text, primary key (state, ord, case_ord));

create or replace function rbac_t.m(p_k text) returns text language sql stable as $$ select v from rbac_t.meta where k = p_k $$;

-- Runs ONE statement as the CURRENT role, reports what happened, and always undoes it.
--   kind 'count' -> 'rows=N'   kind 'ins' -> 'ok'   kind 'dml' -> 'n=<rows touched>'   any error -> 'refused(<SQLSTATE>)'
create or replace function rbac_t.try(p_sql text, p_kind text) returns text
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

-- The cases. r1 sits in home f1 (overseer A's), r2 in home f2 (overseer B's), r3 is in no home, r4 LEFT (local proof only: cases 26 and 27).
-- m1/m2/m3 are the medications of r1/r2/r3 (m1 and m2 have logs, m3 has none), m4 is discontinued, m5 has a NULL status, m6 belongs to r4.
-- Cases 1-25 are the same ones the live batch runs; 26-27 need a resident who has left, which the live dry run does not create.
create or replace function rbac_t.cases() returns table (case_ord int, case_name text, kind text, sql text) language plpgsql stable as $$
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

create or replace function rbac_t.run_state(p_state text) returns int
language plpgsql as $$
declare s record; c record; v text; n int := 0;
begin
  delete from rbac_t.res where state = p_state;
  for s in select * from rbac_t.seat order by ord loop
    for c in select * from rbac_t.cases() order by case_ord loop
      perform set_config('request.jwt.claims', json_build_object('sub', s.uid, 'role', s.dbrole)::text, true);
      execute format('set local role %I', s.dbrole);
      v := rbac_t.try(c.sql, c.kind);
      reset role;
      perform set_config('request.jwt.claims', '', true);
      insert into rbac_t.res values (p_state, s.ord, s.label, c.case_ord, c.case_name, v);
      n := n + 1;
    end loop;
  end loop;
  return n;
end $$;

-- Abbreviations. rN = N rows seen, ok = insert allowed, nK = K rows touched, X = refused 42501, B = refused 23001 (a medication that has logs cannot be deleted).
create or replace function rbac_t.abbr(p_outcome text) returns text language sql immutable as $$
  select case when p_outcome = 'refused(42501)' then 'X' when p_outcome = 'refused(23001)' then 'B' when p_outcome like 'refused(%' then 'X' || substr(p_outcome, 9, 5)
              when p_outcome like 'rows=%' then 'r' || substr(p_outcome, 6) when p_outcome like 'n=%' then 'n' || substr(p_outcome, 3) else p_outcome end $$;

-- Compact matrix for one state, one line per seat.
create or replace function rbac_t.matrix(p_state text) returns setof text
language sql stable as $$
  with abbr as (select ord, label, case_ord, case_name, rbac_t.abbr(outcome) a from rbac_t.res where state = p_state)
  select line from (
    select 0 as k, format('%-3s %-16s | %s', 'ord', 'seat', string_agg(format('%-4s', case_ord), '' order by case_ord)) as line from (select distinct case_ord from abbr) h
    union all
    select ord, format('%-3s %-16s | %s', ord, label, string_agg(format('%-4s', a), '' order by case_ord)) from abbr group by ord, label
  ) m order by k
$$;

-- ── The EXPECTED outcome of every cell in the final state (S2), written from the RULES in the migration header, not copied from a run. ──
-- One token per case, in case order; '-' = not asserted (case 22 counts every log row, which depends on the data).
create or replace function rbac_t.expected_tokens(p_label text) returns text[] language sql immutable as $$
  select string_to_array(case p_label
    when 'exec' then 'EDIT' when 'appmgr' then 'EDIT' when 'homedir' then 'EDIT' when 'teamlead' then 'EDIT' when 'rsc' then 'EDIT' when 'office' then 'EDIT'
    when 'padmin' then 'EDIT' when 'borrow_edit' then 'EDIT' when 'mixed' then 'EDIT'
    when 'overseerA' then 'OVA' when 'overseerB' then 'OVB' when 'homeadminA' then 'HAA' when 'homeadminB' then 'HAB'
    when 'caregiverA' then 'CGA' when 'caregiverB' then 'CGB' when 'caregiver_nohome' then 'CG0' when 'borrow_view' then 'CG0'
    when 'placement' then 'NONE' when 'acctmgr' then 'NONE' when 'it' then 'NONE' when 'nofunc' then 'NONE' when 'legacy' then 'NONE' when 'inactive' then 'NONE'
    when 'overseer_inactive' then 'NONE' when 'overseer_multi' then 'LOCKED'
    when 'anon' then 'ANON' when 'service_role' then 'SVC' end, ' ') $$;

create or replace function rbac_t.token_string(p_group text) returns text language sql immutable as $$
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

-- Every asserted cell of one state: returns one summary line, then one line per mismatch (at most 12).
create or replace function rbac_t.check_expected(p_state text) returns setof text language plpgsql stable as $$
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
