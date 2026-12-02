-- Medication RBAC proof, part 2: the battery. One row per (state, seat, case). Every write attempt is rolled back, so every case sees the same data.
-- Needs part 1 (seats + data) in the same database. Part 3 (30_audit_check.sql) reads the audit afterwards.
-- Run it with:  select rbac_t.run_state('S0_live_today');   select rbac_t.report(...);
create schema if not exists rbac_t;
grant usage on schema rbac_t to public;
create table if not exists rbac_t.res (state text, ord int, label text, case_ord int, case_name text, outcome text, primary key (state, ord, case_ord));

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

-- The 21 cases. r1 sits in home f1 (overseer A's), r2 in home f2 (overseer B's), r3 is in no home. m1/m2/m3 are their medications.
create or replace function rbac_t.cases() returns table (case_ord int, case_name text, kind text, sql text)
language sql immutable as $$
  select * from (values
    (1,  'M.sel',        'count', 'select count(*) from public.medication'),
    (2,  'M.ins_r1',     'ins',   $q$insert into public.medication (resident_id, medication_name, status) values ('00000000-0000-0000-0000-0000000000a1', 't', 'active')$q$),
    (3,  'M.ins_r2',     'ins',   $q$insert into public.medication (resident_id, medication_name, status) values ('00000000-0000-0000-0000-0000000000a2', 't', 'active')$q$),
    (4,  'M.ins_r3',     'ins',   $q$insert into public.medication (resident_id, medication_name, status) values ('00000000-0000-0000-0000-0000000000a3', 't', 'active')$q$),
    (5,  'M.upd_r1',     'dml',   $q$update public.medication set dosage = 'x' where id = '00000000-0000-0000-0000-0000000000b1'$q$),
    (6,  'M.upd_r2',     'dml',   $q$update public.medication set dosage = 'x' where id = '00000000-0000-0000-0000-0000000000b2'$q$),
    (7,  'M.stop_r1',    'dml',   $q$update public.medication set status = 'discontinued' where id = '00000000-0000-0000-0000-0000000000b1'$q$),
    (8,  'M.move_r1_r2', 'dml',   $q$update public.medication set resident_id = '00000000-0000-0000-0000-0000000000a2' where id = '00000000-0000-0000-0000-0000000000b1'$q$),
    (9,  'M.del_r1',     'dml',   $q$delete from public.medication where id = '00000000-0000-0000-0000-0000000000b1'$q$),
    (10, 'M.del_r2',     'dml',   $q$delete from public.medication where id = '00000000-0000-0000-0000-0000000000b2'$q$),
    (11, 'L.sel',        'count', 'select count(*) from public.medication_log'),
    (12, 'L.ins_r1',     'ins',   $q$insert into public.medication_log (medication_id, resident_id, status) values ('00000000-0000-0000-0000-0000000000b1', '00000000-0000-0000-0000-0000000000a1', 'given')$q$),
    (13, 'L.ins_r2',     'ins',   $q$insert into public.medication_log (medication_id, resident_id, status) values ('00000000-0000-0000-0000-0000000000b2', '00000000-0000-0000-0000-0000000000a2', 'given')$q$),
    (14, 'L.ins_mism',   'ins',   $q$insert into public.medication_log (medication_id, resident_id, status) values ('00000000-0000-0000-0000-0000000000b1', '00000000-0000-0000-0000-0000000000a2', 'given')$q$),
    (15, 'L.ins_orph',   'ins',   $q$insert into public.medication_log (medication_id, resident_id, status) values ('00000000-0000-0000-0000-0000000000ee', '00000000-0000-0000-0000-0000000000a1', 'given')$q$),
    (16, 'L.upd_r1',     'dml',   $q$update public.medication_log set notes = 'x' where id = '00000000-0000-0000-0000-0000000000c1'$q$),
    (17, 'L.upd_r2',     'dml',   $q$update public.medication_log set notes = 'x' where id = '00000000-0000-0000-0000-0000000000c2'$q$),
    (18, 'L.upd_orph',   'dml',   $q$update public.medication_log set notes = 'x' where id = '00000000-0000-0000-0000-0000000000c9'$q$),
    (19, 'L.move_mism',  'dml',   $q$update public.medication_log set resident_id = '00000000-0000-0000-0000-0000000000a2' where id = '00000000-0000-0000-0000-0000000000c1'$q$),
    (20, 'L.del_r1',     'dml',   $q$delete from public.medication_log where id = '00000000-0000-0000-0000-0000000000c1'$q$),
    (21, 'L.del_r2',     'dml',   $q$delete from public.medication_log where id = '00000000-0000-0000-0000-0000000000c2'$q$)
  ) t(case_ord, case_name, kind, sql)
$$;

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
      insert into rbac_t.res values (p_state, s.ord, s.label, c.case_ord, c.case_name, v);
      n := n + 1;
    end loop;
  end loop;
  return n;
end $$;

-- Compact matrix for one state. Legend: rN = N rows visible, ok = insert allowed, nK = K rows touched, X = refused (42501), X<code> = other refusal.
create or replace function rbac_t.matrix(p_state text) returns setof text
language sql stable as $$
  with abbr as (
    select state, ord, label, case_ord, case_name,
           case when outcome like 'refused(42501)' then 'X' when outcome like 'refused(%' then 'X' || substr(outcome, 9, 5)
                when outcome like 'rows=%' then 'r' || substr(outcome, 6) when outcome like 'n=%' then 'n' || substr(outcome, 3)
                else outcome end as a
    from rbac_t.res where state = p_state)
  select line from (
    select 0 as k, format('%-3s %-13s | %s', 'ord', 'seat', string_agg(format('%-8s', case_name), '' order by case_ord)) as line
      from (select distinct case_ord, case_name from abbr) h
    union all
    select ord, format('%-3s %-13s | %s', ord, label, string_agg(format('%-8s', a), '' order by case_ord))
      from abbr group by ord, label
  ) m order by k
$$;
