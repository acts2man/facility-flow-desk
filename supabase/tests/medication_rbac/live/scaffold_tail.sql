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
