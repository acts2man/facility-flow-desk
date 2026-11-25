-- Batch B2 live dry run. Paste AFTER "begin;" + B1 migration + B2 migration in ONE execute_sql call.
-- Ends in RAISE EXCEPTION so everything rolls back; the report comes back as the error text.
create temp table zz_persona(seq int, key text primary key, uid uuid, kind text);
create temp table zz_tbl(seq int, tbl text primary key, base_id text, upd_col text, home_fac uuid);
create temp table zz_cells(seq serial, persona text, tbl text, op text, expect text, actual text);
create temp table zz_lines(seq serial, line text);
grant all on zz_persona, zz_tbl, zz_cells, zz_lines to public;
grant usage on sequence zz_cells_seq_seq, zz_lines_seq_seq to public;
create function pg_temp.probe(p_kind text, p_sql text) returns text language plpgsql as $f$
declare n int := 0; v_msg text; v_state text;
begin
  begin
    if p_kind = 'count' then execute p_sql into n; else execute p_sql; get diagnostics n = row_count; end if;
    raise exception 'UNDO:%', n;
  exception when others then
    get stacked diagnostics v_msg = message_text;
    v_state := sqlstate;
    if v_msg like 'UNDO:%' then return case when substring(v_msg from 6)::int >= 1 then 'allowed' else 'blocked' end;
    elsif v_state = '42501' then return 'blocked';
    elsif v_state = '23505' then return 'allowed';
    else return 'ERROR ' || v_state || ' ' || left(v_msg, 100);
    end if;
  end;
end $f$;
set local session_replication_role = replica;
do $setup$
declare r record; v_uid uuid; v_sa_id text; v_sa_fac uuid; v_to_id text; v_to_fac uuid; v_other uuid; v_col text;
begin
  select id::text, facility_id into v_sa_id, v_sa_fac from public.schedule_assignment where facility_id is not null order by id limit 1;
  select t.id::text, sra.facility_id into v_to_id, v_to_fac from public.time_off t join public.staff_role_assignment sra on sra.staff_id = t.staff_id order by t.id limit 1;
  select id into v_other from public.facility where id not in (v_sa_fac, v_to_fac) order by id limit 1;
  if v_sa_id is null or v_to_id is null or v_other is null then raise exception 'SETUP: missing base rows'; end if;
  for r in select * from (values
    (1,'ED','user','executive_director','[]'::jsonb,true),
    (2,'APP','user','app_manager','[]'::jsonb,true),
    (3,'OFFICE','user','office_manager','[]'::jsonb,true),
    (4,'TEAMLEAD','user','compliance_manager','[]'::jsonb,true),
    (5,'HD','user','home_director','[]'::jsonb,true),
    (6,'HD_TS','user','home_director','["Workforce:timesheets"]'::jsonb,true),
    (7,'HADMIN_A','user','home_admin','[]'::jsonb,true),
    (8,'HADMIN_B','user','home_admin','[]'::jsonb,true),
    (9,'HADMIN_NOHOME','user','home_admin','[]'::jsonb,true),
    (10,'RSC_TCA_A','user','resident_services_coordinator','["Workforce:timecard-approval"]'::jsonb,true),
    (11,'RSC_WF','user','resident_services_coordinator','["Workforce:scheduling"]'::jsonb,true),
    (12,'ACCT','user','accounting_manager','[]'::jsonb,true),
    (13,'RSC','user','resident_services_coordinator','[]'::jsonb,true),
    (14,'PLACE','user','placement_agent','[]'::jsonb,true),
    (15,'CARE','user','caregiver','[]'::jsonb,true),
    (16,'IT','user','it_department','[]'::jsonb,true),
    (17,'PLATADMIN','admin',null,'[]'::jsonb,true),
    (18,'INACT_ED','user','executive_director','[]'::jsonb,false),
    (19,'RSC_AE','user','resident_services_coordinator','["Workforce:attendance-exceptions"]'::jsonb,true)
  ) t(seq, key, platform_role, assigned_role, tab_access, is_active)
  loop
    v_uid := gen_random_uuid();
    insert into auth.users (id) values (v_uid);
    insert into public.user_profile (id, email, role, is_active, tab_access, departments)
    values (v_uid, 'zzrlsb2-' || lower(r.key) || '@example.invalid', r.platform_role, r.is_active, r.tab_access, '[]'::jsonb);
    if r.assigned_role is not null then
      insert into public.functional_assignment (user_email, assigned_role, additional_roles)
      values ('zzrlsb2-' || lower(r.key) || '@example.invalid', r.assigned_role, '[]'::jsonb);
    end if;
    if r.key in ('HADMIN_A','RSC_TCA_A') then
      insert into public.user_facility_access (user_id, user_email, facility_id) values (v_uid, 'zzrlsb2-' || lower(r.key) || '@example.invalid', v_sa_fac);
      insert into public.user_facility_access (user_id, user_email, facility_id) values (v_uid, 'zzrlsb2-' || lower(r.key) || '@example.invalid', v_to_fac);
    elsif r.key = 'HADMIN_B' then
      insert into public.user_facility_access (user_id, user_email, facility_id) values (v_uid, 'zzrlsb2-hadmin_b@example.invalid', v_other);
    end if;
    insert into zz_persona values (r.seq, r.key, v_uid, 'auth');
  end loop;
  insert into zz_persona values (20, 'NOPROFILE', gen_random_uuid(), 'auth');
  insert into zz_persona values (21, 'ANON', null, 'anon');
  insert into zz_tbl values (1, 'schedule_assignment', v_sa_id, 'status', v_sa_fac);
  insert into zz_tbl values (2, 'time_off', v_to_id, 'scope', v_to_fac);
end $setup$;
create function pg_temp.expect(p_key text, p_tbl text, p_op text) returns text language sql as $f$
  select case
    when p_op = 'select' then
      case when p_key = any (array['ED','APP','OFFICE','TEAMLEAD','HD','HD_TS','RSC_WF','PLATADMIN','HADMIN_A','RSC_TCA_A','RSC_AE']) then 'allowed' else 'blocked' end
    else
      case when p_key = any (array['ED','APP','OFFICE','TEAMLEAD','HD_TS','RSC_WF','PLATADMIN']) then 'allowed' else 'blocked' end
  end
$f$;
grant execute on function pg_temp.expect(text, text, text) to public;
do $run$
declare p record; t record; o text; v_sql text; v_actual text;
begin
  for p in select * from zz_persona order by seq loop
    if p.kind = 'anon' then execute 'set local role anon';
    else
      execute 'set local role authenticated';
      perform set_config('request.jwt.claims', json_build_object('sub', p.uid::text, 'role', 'authenticated')::text, true);
    end if;
    for t in select * from zz_tbl order by seq loop
      foreach o in array array['select','insert','update','delete'] loop
        v_sql := case o
          when 'select' then format('select count(*) from public.%I where id::text = %L', t.tbl, t.base_id)
          when 'insert' then format('insert into public.%1$I select * from public.%1$I r where r.id::text = %2$L', t.tbl, t.base_id)
          when 'update' then format('update public.%I set %I = %I where id::text = %L', t.tbl, t.upd_col, t.upd_col, t.base_id)
          else format('delete from public.%I where id::text = %L', t.tbl, t.base_id)
        end;
        v_actual := pg_temp.probe(case when o = 'select' then 'count' else 'dml' end, v_sql);
        insert into zz_cells (persona, tbl, op, expect, actual) values (p.key, t.tbl, o, pg_temp.expect(p.key, t.tbl, o), v_actual);
      end loop;
    end loop;
    execute 'reset role';
  end loop;
end $run$;
set local session_replication_role = origin;
do $trig$
declare v_ed uuid; v_hd uuid; v_ha uuid; v_hb uuid; t record; r text; v_ha_homes uuid[];
begin
  select uid into v_ed from zz_persona where key='ED';
  select uid into v_hd from zz_persona where key='HD';
  select uid into v_ha from zz_persona where key='HADMIN_A';
  select uid into v_hb from zz_persona where key='HADMIN_B';
  select * into t from zz_tbl where tbl='schedule_assignment';
  select array_agg(facility_id) into v_ha_homes from public.user_facility_access where user_id = v_ha;
  execute 'set local role authenticated';
  perform set_config('request.jwt.claims', json_build_object('sub', v_ed::text, 'role', 'authenticated')::text, true);
  r := pg_temp.probe('dml', format('update public.schedule_assignment set status = status where id::text = %L', t.base_id));
  insert into zz_lines (line) values (case when r='allowed' then 'PASS' else 'FAIL' end || ' triggers ON: executive can update a shift (' || r || ')');
  r := pg_temp.probe('dml', format('update public.schedule_assignment set shift_end = shift_end where id::text = %L', t.base_id));
  insert into zz_lines (line) values (case when r='allowed' then 'PASS' else 'FAIL' end || ' triggers ON: executive can update shift_end (stagger trigger runs as caller) (' || r || ')');
  perform set_config('request.jwt.claims', json_build_object('sub', v_hd::text, 'role', 'authenticated')::text, true);
  r := pg_temp.probe('dml', format('update public.schedule_assignment set status = status where id::text = %L', t.base_id));
  insert into zz_lines (line) values (case when r='blocked' then 'PASS' else 'FAIL' end || ' triggers ON: Home Director cannot update a shift (' || r || ')');
  perform set_config('request.jwt.claims', json_build_object('sub', v_ha::text, 'role', 'authenticated')::text, true);
  r := pg_temp.probe('count', 'select count(*) from public.schedule_assignment where facility_id = ' || quote_literal(t.home_fac));
  insert into zz_lines (line) values (case when r='allowed' then 'PASS' else 'FAIL' end || ' Home Admin A reads shifts at an assigned home (' || r || ')');
  r := pg_temp.probe('count', 'select count(*) from public.schedule_assignment where facility_id <> all (' || quote_literal(v_ha_homes::text) || '::uuid[])');
  insert into zz_lines (line) values (case when r='blocked' then 'PASS' else 'FAIL' end || ' Home Admin A sees NO shift at any other home (' || r || ')');
  perform set_config('request.jwt.claims', json_build_object('sub', v_hb::text, 'role', 'authenticated')::text, true);
  r := pg_temp.probe('count', 'select count(*) from public.schedule_assignment where facility_id = ' || quote_literal(t.home_fac));
  insert into zz_lines (line) values (case when r='blocked' then 'PASS' else 'FAIL' end || ' Home Admin B sees no shift at home A (' || r || ')');
  execute 'reset role';
end $trig$;
do $priv$
declare t text; v_state text; v_msg text; v_ed uuid; v_n int; v_hd uuid;
begin
  foreach t in array array['schedule_assignment','time_off'] loop
    insert into zz_lines (line) values (
      case when (select relrowsecurity from pg_class where oid = ('public.' || t)::regclass)
            and (select count(*) from pg_policy where polrelid = ('public.' || t)::regclass) = 5
            and not has_table_privilege('anon', 'public.' || t, 'select,insert,update,delete,truncate,references,trigger')
            and not has_table_privilege('authenticated', 'public.' || t, 'truncate')
            and not has_table_privilege('authenticated', 'public.' || t, 'references')
            and not has_table_privilege('authenticated', 'public.' || t, 'trigger')
            and has_table_privilege('service_role', 'public.' || t, 'truncate')
           then 'PASS' else 'FAIL' end || ' ' || t || ': RLS on, 5 policies, anon none, authenticated no truncate/references/trigger, service_role keeps truncate');
  end loop;
  select uid into v_ed from zz_persona where key = 'ED';
  select uid into v_hd from zz_persona where key = 'HD';
  execute 'set local role authenticated';
  perform set_config('request.jwt.claims', json_build_object('sub', v_ed::text, 'role', 'authenticated')::text, true);
  begin execute 'truncate table public.time_off'; insert into zz_lines (line) values ('FAIL TRUNCATE succeeded for an executive');
  exception when others then get stacked diagnostics v_msg = message_text; v_state := sqlstate;
    insert into zz_lines (line) values (case when v_state = '42501' then 'PASS' else 'FAIL' end || ' TRUNCATE time_off as an executive refused: ' || v_state);
  end;
  execute 'reset role';
  execute 'set local role service_role';
  begin execute 'select count(*) from public.schedule_assignment' into v_n;
    insert into zz_lines (line) values (case when v_n > 1000 then 'PASS' else 'FAIL' end || ' service_role reads schedule_assignment (' || v_n || ' rows)');
  exception when others then insert into zz_lines (line) values ('FAIL service_role read: ' || sqlerrm); end;
  execute 'reset role';
  execute 'set local role authenticated';
  perform set_config('request.jwt.claims', json_build_object('sub', v_hd::text, 'role', 'authenticated')::text, true);
  begin execute 'select count(*) from public.schedule_assignment' into v_n;
    insert into zz_lines (line) values (case when v_n > 1000 then 'PASS' else 'FAIL' end || ' Home Director reads all shifts (' || v_n || ' rows)');
  exception when others then insert into zz_lines (line) values ('FAIL Home Director count: ' || sqlerrm); end;
  execute 'reset role';
  insert into zz_lines (line) values (
    case when not has_function_privilege('anon','public.can_write_schedule_rows()','execute')
          and not has_function_privilege('anon','public.can_read_all_schedule_rows()','execute')
          and not has_function_privilege('anon','public.my_scoped_home_ids()','execute')
          and not has_function_privilege('anon','public.my_scoped_home_staff_ids()','execute') then 'PASS' else 'FAIL' end || ' the three gates are not executable by anon');
  insert into zz_lines (line) values (
    case when exists (select 1 from pg_policy where polrelid in ('public.schedule_assignment'::regclass,'public.time_off'::regclass)
                         and (pg_get_expr(polqual, polrelid) = 'true' or pg_get_expr(polwithcheck, polrelid) = 'true'))
         then 'FAIL' else 'PASS' end || ' no policy is literally true');
end $priv$;
do $rollback_proof$
declare v_ok boolean := true; v_msg text; t text; pol record;
begin
  begin
    foreach t in array array['schedule_assignment','time_off'] loop
      for pol in select polname from pg_policy where polrelid = ('public.' || t)::regclass loop
        execute format('drop policy if exists %I on public.%I', pol.polname, t);
      end loop;
      execute format('alter table public.%I disable row level security', t);
      execute format('grant truncate, references, trigger on public.%I to authenticated', t);
    end loop;
    drop function if exists public.my_scoped_home_staff_ids();
    drop function if exists public.my_scoped_home_ids();
    drop function if exists public.can_write_schedule_rows();
    drop function if exists public.can_read_all_schedule_rows();
    foreach t in array array['schedule_assignment','time_off'] loop
      if (select relrowsecurity from pg_class where oid = ('public.' || t)::regclass) then raise exception 'RLS still on for %', t; end if;
      if exists (select 1 from pg_policy where polrelid = ('public.' || t)::regclass) then raise exception 'policy remains on %', t; end if;
    end loop;
  exception when others then
    get stacked diagnostics v_msg = message_text; v_ok := false;
    insert into zz_lines (line) values ('FAIL rollback proof: ' || left(v_msg, 200));
  end;
  if v_ok then insert into zz_lines (line) values ('PASS rollback proof: RLS off, 0 policies, 3 gates dropped, both tables'); end if;
end $rollback_proof$;
do $report$
declare v_total int; v_pass int; v_fail int; v_err int; v_lf int; v_lp int; v_report text;
begin
  select count(*), count(*) filter (where actual = expect), count(*) filter (where actual <> expect and actual not like 'ERROR%'),
         count(*) filter (where actual like 'ERROR%') into v_total, v_pass, v_fail, v_err from zz_cells;
  select count(*) filter (where line like 'FAIL%'), count(*) filter (where line like 'PASS%') into v_lf, v_lp from zz_lines;
  v_report := format(E'\nBATCH B2 RLS DRY RUN (ROLLED BACK) cells %s PASS %s FAIL %s ERROR %s | checks PASS %s FAIL %s\n', v_total, v_pass, v_fail, v_err, v_lp, v_lf);
  v_report := v_report || case when v_fail + v_err + v_lf = 0 then E'RESULT: ALL CHECKS PASSED\n' else E'RESULT: *** FAILURES - DO NOT MERGE ***\n' end;
  v_report := v_report || E'FAILURES: ' || coalesce((select string_agg(format('%s|%s|%s exp %s got %s', c.persona, c.tbl, c.op, c.expect, c.actual), E'\n' order by c.seq) from zz_cells c where c.actual <> c.expect), 'none') || E'\n';
  v_report := v_report || E'CHECKS:\n' || coalesce((select string_agg(line, E'\n' order by seq) from zz_lines), 'none') || E'\n';
  v_report := v_report || E'\nMATRIX (SEL INS UPD DEL per table; A=allowed B=blocked E=error ! differs)\n' ||
    (select string_agg(m.line, E'\n' order by m.tseq, m.pseq) from (
       select tb.seq as tseq, p.seq as pseq,
              format('%-20s %-14s %s', c.tbl, c.persona, string_agg(upper(left(c.actual, 1)) || case when c.actual = c.expect then '' else '!' end, '' order by c.seq)) as line
         from zz_cells c join zz_persona p on p.key = c.persona join zz_tbl tb on tb.tbl = c.tbl group by tb.seq, p.seq, c.tbl, c.persona) m) || E'\n';
  raise exception '%', v_report;
end $report$;
