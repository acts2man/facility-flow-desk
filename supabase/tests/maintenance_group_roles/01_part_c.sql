do $c$
declare s record; o text; b text; a text; n_pass int := 0; n_fail int := 0; out text := ''; ok boolean; changed text; expected text; init text;
  ops text[] := array['list', 'add', 'set_primary', 'remove_member', 'remove_primary'];
  lc text; acl_after text; refused_labels text[];
begin
  select v into init from ctx2 where k = 'init';
  for s in select * from subj order by ord loop
    foreach o in array ops loop
      insert into mx values ('after', s.label, o, pg_temp.probe(s.uid, o));
    end loop;
  end loop;

  -- (a) who changes: exactly the two new seats, exactly where expected, and nobody else
  for s in select * from subj order by ord loop
    select string_agg(x.op, ',' order by x.op) into changed from (
      select mb.op from mx mb join mx ma on ma.label = mb.label and ma.op = mb.op and ma.phase = 'after'
      where mb.phase = 'before' and mb.label = s.label and mb.res is distinct from ma.res) x;
    expected := case s.ord when 3 then 'add,remove_member,remove_primary,set_primary'
                           when 4 then 'add,list,remove_member,remove_primary,set_primary' else null end;
    ok := changed is not distinct from expected;
    if ok then n_pass := n_pass + 1; else n_fail := n_fail + 1; end if;
    out := out || (case when ok then 'PASS' else 'FAIL' end) || '|' || s.label || ': operations that behave differently after = ' || coalesce(changed, 'none')
           || ' (expected ' || coalesce(expected, 'none') || E')\n';
  end loop;

  -- what the two new seats now get, and that the rules inside the functions still hold for them
  for s in select * from subj where ord in (3, 4) order by ord loop
    select string_agg(op || ' [before: ' || (select res from mx where phase='before' and label=s.label and op=m.op) || '] -> [after: ' || res || ']', E'\n      ' order by op)
      into b from mx m where phase = 'after' and label = s.label;
    out := out || 'INFO|' || s.label || E'\n      ' || b || E'\n';
    ok := (select res from mx where phase='after' and label=s.label and op='add') like 'ok=true%'
      and (select res from mx where phase='after' and label=s.label and op='set_primary') like 'ok=true%'
      and (select res from mx where phase='after' and label=s.label and op='remove_member') like 'ok=true%'
      and (select res from mx where phase='after' and label=s.label and op='remove_primary') like 'ok=false This person is the Primary.%'
      and (select res from mx where phase='after' and label=s.label and op='list') like 'ok count=%';
    if ok then n_pass := n_pass + 1; else n_fail := n_fail + 1; end if;
    out := out || (case when ok then 'PASS' else 'FAIL' end) || '|' || s.label || ' can list, add, make Primary and remove a member; removing the Primary is still refused by the rule' || E'\n';
  end loop;

  -- (b) everyone who must be refused is refused (42501) on all three changing functions, and the group is untouched
  for s in select * from subj where ord in (6, 7, 8, 9, 10, 11, 12, 13, 14, 15) order by ord loop
    ok := true;
    foreach o in array array['add', 'set_primary', 'remove_member', 'remove_primary'] loop
      a := (select res from mx where phase = 'after' and label = s.label and op = o);
      if a not like 'REFUSED 42501 | state=' || init then ok := false; out := out || '   detail: ' || s.label || ' ' || o || ' -> ' || a || E'\n'; end if;
    end loop;
    if ok then n_pass := n_pass + 1; else n_fail := n_fail + 1; end if;
    out := out || (case when ok then 'PASS' else 'FAIL' end) || '|' || s.label || ' is refused with 42501 on add, make Primary and remove, and the group is unchanged' || E'\n';
  end loop;

  -- (c) the list: who still sees it, identical before and after (the office manager is the only change, checked above)
  for s in select * from subj where ord in (1, 2, 5, 6, 7, 8, 9, 10, 11, 12, 13, 14, 15) order by ord loop
    a := (select res from mx where phase = 'after' and label = s.label and op = 'list');
    b := (select res from mx where phase = 'before' and label = s.label and op = 'list');
    ok := a = b;
    if ok then n_pass := n_pass + 1; else n_fail := n_fail + 1; end if;
    out := out || (case when ok then 'PASS' else 'FAIL' end) || '|list for ' || s.label || ' identical before and after: ' || left(a, 70) || E'\n';
  end loop;

  -- exactly one Primary in every single result, before and after
  ok := not exists (select 1 from mx where res not like '%| state=1/%');
  if ok then n_pass := n_pass + 1; else n_fail := n_fail + 1; end if;
  out := out || (case when ok then 'PASS' else 'FAIL' end) || '|exactly one active Primary in the group after every one of ' || (select count(*) from mx) || E' probes (before and after)\n';

  -- lifecycle for every seat that may change the group
  for s in select * from subj where ord in (1, 2, 3, 4, 5) order by ord loop
    lc := pg_temp.lifecycle(s.uid);
    ok := lc like 'PASS %';
    if ok then n_pass := n_pass + 1; else n_fail := n_fail + 1; end if;
    out := out || (case when ok then 'PASS' else 'FAIL' end) || '|lifecycle as ' || s.label || ': ' || substr(lc, 6) || E'\n';
  end loop;

  -- grants unchanged
  select string_agg(p.proname || '=' || coalesce(p.proacl::text, 'null'), ';' order by p.proname) into acl_after
    from pg_proc p where p.pronamespace = 'public'::regnamespace and p.proname in ('maintenance_member_add', 'maintenance_member_set_primary', 'maintenance_member_remove', 'maintenance_members_list');
  ok := acl_after = (select v from ctx2 where k = 'acl_before');
  if ok then n_pass := n_pass + 1; else n_fail := n_fail + 1; end if;
  out := out || (case when ok then 'PASS' else 'FAIL' end) || '|execute grants on the four functions are identical before and after (no anon, no PUBLIC): ' || acl_after || E'\n';

  raise exception E'DRY RUN, ROLLED BACK ON PURPOSE\nPASS=% FAIL=%\n%', n_pass, n_fail, out;
end $c$;
