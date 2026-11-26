-- DRY RUN for 20261125190000_rls_close_batch_b1_pay_period_tables.sql (+ its rollback). ALWAYS ROLLED BACK. NOT RUN YET.
--
-- HOW TO RUN ON LIVE (only with the owner at a computer to answer the Supabase confirmation prompt): `begin;`, the migration
-- file's text, then THIS file, in ONE execute_sql call. The last statement is a RAISE EXCEPTION, so the migration, every
-- synthetic login, every probe and the rollback proof are all undone; the report comes back as the error text. Afterwards
-- confirm nothing persisted (all must be 0 / false):
--   select count(*) from pg_proc where proname in ('can_use_workforce_pay_tables','can_read_pay_period_dates');            -- 0
--   select count(*) from pg_class where relname in ('pay_cycle_setting','pay_period','schedule_name_map','timesheet_recap')
--     and relrowsecurity;                                                                                                   -- 0
--   select exists (select 1 from public.user_profile where email like 'zzrlsb1-%');                                         -- false
--
-- WHAT IT DOES
--   * 19 SYNTHETIC logins (zzrlsb1-*@example.invalid): the full-access seats, Home Director with and without the Timesheets tab,
--     accounting manager, RSC with and without the Scheduling / Timecard Approval tab grants, an accounting-DEPARTMENT RSC,
--     placement agent, caregiver, home admin, IT, a platform admin with no role, a deactivated login, a signed-in login with no
--     profile, and anon.
--   * 4 tables x 19 logins x {select, insert, update, delete}. Probes copy one existing row (same id: a unique collision
--     23505 counts as "allowed" because the policy already passed). Each probe runs in an undone sub-transaction.
--   * Expected outcomes are written below from the proposal, NOT derived from the new functions.
--   * table privileges, TRUNCATE as an executive, service_role, the invoker functions the screens call (as a Home Director
--     and as a login with no access), the gates closed to anon, and a ROLLBACK PROOF.

create temp table zz_persona(seq int, key text primary key, uid uuid, kind text);
create temp table zz_tbl(seq int, tbl text primary key, base_id text, upd_col text);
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
    elsif v_state = '23505' then return 'allowed';   -- unique collision: the policy let the row through
    else return 'ERROR ' || v_state || ' ' || left(v_msg, 100);
    end if;
  end;
end $f$;

-- 1. SETUP (triggers off) -------------------------------------------------------------------------------------------------
set local session_replication_role = replica;

do $setup$
declare r record; v_uid uuid; t record; v_base text; v_col text;
begin
  for r in select * from (values
    (1,  'ED',        'user',  'executive_director',            '[]'::jsonb,                          '[]'::jsonb, true),
    (2,  'APP',       'user',  'app_manager',                   '[]'::jsonb,                          '[]'::jsonb, true),
    (3,  'OFFICE',    'user',  'office_manager',                '[]'::jsonb,                          '[]'::jsonb, true),
    (4,  'TEAMLEAD',  'user',  'compliance_manager',            '[]'::jsonb,                          '[]'::jsonb, true),
    (5,  'HD',        'user',  'home_director',                 '[]'::jsonb,                          '[]'::jsonb, true),
    (6,  'HD_TS',     'user',  'home_director',                 '["Workforce:timesheets"]'::jsonb,    '[]'::jsonb, true),
    (7,  'ACCT',      'user',  'accounting_manager',            '[]'::jsonb,                          '[]'::jsonb, true),
    (8,  'RSC',       'user',  'resident_services_coordinator', '[]'::jsonb,                          '[]'::jsonb, true),
    (9,  'RSC_WF',    'user',  'resident_services_coordinator', '["Workforce:scheduling"]'::jsonb,    '[]'::jsonb, true),
    (10, 'RSC_TCA',   'user',  'resident_services_coordinator', '["Workforce:timecard-approval"]'::jsonb, '[]'::jsonb, true),
    (11, 'RSC_ACCT',  'user',  'resident_services_coordinator', '[]'::jsonb,                          '["accounting"]'::jsonb, true),
    (12, 'PLACE',     'user',  'placement_agent',               '[]'::jsonb,                          '[]'::jsonb, true),
    (13, 'CARE',      'user',  'caregiver',                     '[]'::jsonb,                          '[]'::jsonb, true),
    (14, 'HADMIN',    'user',  'home_admin',                    '[]'::jsonb,                          '[]'::jsonb, true),
    (15, 'IT',        'user',  'it_department',                 '[]'::jsonb,                          '[]'::jsonb, true),
    (16, 'PLATADMIN', 'admin', null,                            '[]'::jsonb,                          '[]'::jsonb, true),
    (17, 'INACT_ED',  'user',  'executive_director',            '[]'::jsonb,                          '[]'::jsonb, false),
    (18, 'RSC_AE',    'user',  'resident_services_coordinator', '["Workforce:attendance-exceptions"]'::jsonb, '[]'::jsonb, true)
  ) t(seq, key, platform_role, assigned_role, tab_access, departments, is_active)
  loop
    v_uid := gen_random_uuid();
    insert into auth.users (id) values (v_uid);
    insert into public.user_profile (id, email, role, is_active, tab_access, departments)
    values (v_uid, 'zzrlsb1-' || lower(r.key) || '@example.invalid', r.platform_role, r.is_active, r.tab_access, r.departments);
    if r.assigned_role is not null then
      insert into public.functional_assignment (user_email, assigned_role, additional_roles)
      values ('zzrlsb1-' || lower(r.key) || '@example.invalid', r.assigned_role, '[]'::jsonb);
    end if;
    insert into zz_persona values (r.seq, r.key, v_uid, 'auth');
  end loop;
  insert into zz_persona values (19, 'NOPROFILE', gen_random_uuid(), 'auth');
  insert into zz_persona values (20, 'ANON',      null,              'anon');

  for t in select * from (values (1,'pay_period'),(2,'pay_cycle_setting'),(3,'schedule_name_map'),(4,'timesheet_recap')) x(seq, tbl)
  loop
    execute format('select id::text from public.%I order by id limit 1', t.tbl) into v_base;
    if v_base is null then raise exception 'SETUP: % has no row to probe', t.tbl; end if;
    select column_name into v_col from information_schema.columns
     where table_schema = 'public' and table_name = t.tbl and column_name <> 'id' and data_type in ('text','character varying')
     order by ordinal_position limit 1;
    insert into zz_tbl values (t.seq, t.tbl, v_base, v_col);
  end loop;
end $setup$;

set local session_replication_role = origin;

do $sanity$
begin
  if to_regprocedure('public.can_use_workforce_pay_tables()') is null then
    raise exception 'SANITY: paste 20261125190000_rls_close_batch_b1_pay_period_tables.sql ahead of this file';
  end if;
end $sanity$;

-- 3. EXPECTED OUTCOMES (from the proposal) ----------------------------------------------------------------------------------
-- workforce set = the four full seats + anyone holding a Workforce / :scheduling / :timesheets grant + platform admin w/o role
-- period readers = workforce set + home_director + the :timecard-approval grant
-- payroll tier = ED, APP, OFFICE (active)
create function pg_temp.expect(p_key text, p_tbl text, p_op text) returns text language sql as $f$
  select case
    when p_tbl = 'pay_period' and p_op = 'select'
      then case when p_key = any (array['ED','APP','OFFICE','TEAMLEAD','HD','HD_TS','RSC_WF','RSC_AE','RSC_TCA','PLATADMIN']) then 'allowed' else 'blocked' end
    when p_tbl = 'pay_period' and p_op = 'update'
      then case when p_key = any (array['ED','APP','OFFICE','TEAMLEAD','HD_TS','RSC_WF','RSC_AE','PLATADMIN']) then 'allowed' else 'blocked' end
    when p_tbl = 'pay_cycle_setting' and p_op = 'select'
      then case when p_key = any (array['ED','APP','OFFICE','TEAMLEAD','HD_TS','RSC_WF','RSC_AE','PLATADMIN']) then 'allowed' else 'blocked' end
    when p_tbl = 'pay_cycle_setting' and p_op = 'update'
      then case when p_key = any (array['ED','APP','OFFICE']) then 'allowed' else 'blocked' end
    when p_tbl = 'schedule_name_map' and p_op in ('select','insert','update')
      then case when p_key = any (array['ED','APP','OFFICE','TEAMLEAD','HD_TS','RSC_WF','RSC_AE','PLATADMIN']) then 'allowed' else 'blocked' end
    when p_tbl = 'timesheet_recap' and p_op = 'select'
      then case when p_key = any (array['ED','APP','OFFICE','TEAMLEAD','HD_TS','RSC_WF','RSC_AE','PLATADMIN']) then 'allowed' else 'blocked' end
    else 'blocked'  -- every other command (client insert/delete on pay_period and pay_cycle_setting, delete on schedule_name_map, any write on timesheet_recap)
  end
$f$;
grant execute on function pg_temp.expect(text, text, text) to public;

-- 4. THE RUN --------------------------------------------------------------------------------------------------------------------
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

-- 5. PRIVILEGES, TRUNCATE, SERVICE ROLE, THE INVOKER FUNCTIONS THE SCREENS CALL, GATES ---------------------------------------
do $priv$
declare t text; v_n int; v_ed uuid; v_hd uuid; v_care uuid; v_state text; v_msg text; v_start date;
  v_tables text[] := array['pay_cycle_setting','pay_period','schedule_name_map','timesheet_recap'];
begin
  foreach t in array v_tables loop
    insert into zz_lines (line) values (
      case when (select relrowsecurity from pg_class where oid = ('public.' || t)::regclass)
            and (select count(*) from pg_policy where polrelid = ('public.' || t)::regclass) >= 1
            and not has_table_privilege('anon', 'public.' || t, 'select,insert,update,delete,truncate,references,trigger')
            and not has_table_privilege('authenticated', 'public.' || t, 'truncate')
            and not has_table_privilege('authenticated', 'public.' || t, 'references')
            and not has_table_privilege('authenticated', 'public.' || t, 'trigger')
            and has_table_privilege('service_role', 'public.' || t, 'truncate')
           then 'PASS' else 'FAIL' end || ' ' || t || ': RLS on, >=1 policy, anon none, authenticated no truncate/references/trigger, service_role keeps truncate');
  end loop;

  select uid into v_ed from zz_persona where key = 'ED';
  select uid into v_hd from zz_persona where key = 'HD';
  select uid into v_care from zz_persona where key = 'CARE';

  -- TRUNCATE as an executive must fail (42501)
  execute 'set local role authenticated';
  perform set_config('request.jwt.claims', json_build_object('sub', v_ed::text, 'role', 'authenticated')::text, true);
  begin
    execute 'truncate table public.pay_period';
    insert into zz_lines (line) values ('FAIL TRUNCATE succeeded for an executive');
  exception when others then
    get stacked diagnostics v_msg = message_text; v_state := sqlstate;
    insert into zz_lines (line) values (case when v_state = '42501' then 'PASS' else 'FAIL' end || ' TRUNCATE as an executive refused: ' || v_state);
  end;
  execute 'reset role';

  -- service_role bypasses row security (cron, edge functions)
  execute 'set local role service_role';
  begin
    execute 'select count(*) from public.pay_period' into v_n;
    insert into zz_lines (line) values (case when v_n > 0 then 'PASS' else 'FAIL' end || ' service_role reads pay_period (' || v_n || ' rows)');
  exception when others then insert into zz_lines (line) values ('FAIL service_role read: ' || sqlerrm);
  end;
  execute 'reset role';

  -- The Home Director's page: get_adjustment_period_window() must still return its window rows
  execute 'set local role authenticated';
  perform set_config('request.jwt.claims', json_build_object('sub', v_hd::text, 'role', 'authenticated')::text, true);
  begin
    select count(*) into v_n from public.get_adjustment_period_window();
    insert into zz_lines (line) values (case when v_n >= 2 then 'PASS' else 'FAIL' end || ' Home Director: get_adjustment_period_window returns ' || v_n || ' rows');
  exception when others then insert into zz_lines (line) values ('FAIL Home Director window: ' || sqlerrm);
  end;
  execute 'reset role';

  -- The Scheduling header: get_pay_period() works for an executive, returns nothing useful for a login with no access
  execute 'set local role authenticated';
  perform set_config('request.jwt.claims', json_build_object('sub', v_ed::text, 'role', 'authenticated')::text, true);
  begin
    select period_start into v_start from public.get_pay_period((now() at time zone 'America/Los_Angeles')::date);
    insert into zz_lines (line) values (case when v_start is not null then 'PASS' else 'FAIL' end || ' executive: get_pay_period returns a period');
  exception when others then insert into zz_lines (line) values ('FAIL executive get_pay_period: ' || sqlerrm);
  end;
  perform set_config('request.jwt.claims', json_build_object('sub', v_care::text, 'role', 'authenticated')::text, true);
  begin
    select period_start into v_start from public.get_pay_period((now() at time zone 'America/Los_Angeles')::date);
    insert into zz_lines (line) values (case when v_start is null then 'PASS' else 'FAIL' end || ' caregiver: get_pay_period returns no period (cannot read pay_cycle_setting)');
  exception when others then insert into zz_lines (line) values ('PASS caregiver: get_pay_period refused (' || sqlstate || ')');
  end;
  execute 'reset role';

  insert into zz_lines (line) values (
    case when not has_function_privilege('anon', 'public.can_use_workforce_pay_tables()', 'execute')
          and not has_function_privilege('anon', 'public.can_read_pay_period_dates()', 'execute') then 'PASS' else 'FAIL' end
    || ' the two gates are not executable by anon');
  insert into zz_lines (line) values (
    case when exists (select 1 from pg_policy where polrelid in ('public.pay_period'::regclass,'public.pay_cycle_setting'::regclass,'public.schedule_name_map'::regclass,'public.timesheet_recap'::regclass)
                         and (pg_get_expr(polqual, polrelid) = 'true' or pg_get_expr(polwithcheck, polrelid) = 'true'))
         then 'FAIL' else 'PASS' end || ' no policy is literally true');
  insert into zz_lines (line) values (
    case when exists (select 1 from pg_policy where polrelid = 'public.pay_period'::regclass and polcmd = 'w' and pg_get_expr(polqual, polrelid) ilike '%can_read_pay_period_dates%')
         then 'FAIL' else 'PASS' end || ' the pay_period change policy does not use the (wider) read gate');
end $priv$;

-- 6. ROLLBACK PROOF -------------------------------------------------------------------------------------------------------------
do $rollback_proof$
declare v_ok boolean := true; v_msg text; t text; pol record;
  v_tables text[] := array['pay_cycle_setting','pay_period','schedule_name_map','timesheet_recap'];
begin
  begin
    foreach t in array v_tables loop
      for pol in select polname from pg_policy where polrelid = ('public.' || t)::regclass loop
        execute format('drop policy if exists %I on public.%I', pol.polname, t);
      end loop;
      execute format('alter table public.%I disable row level security', t);
      execute format('grant truncate, references, trigger on public.%I to authenticated', t);
    end loop;
    drop function if exists public.can_read_pay_period_dates();
    drop function if exists public.can_use_workforce_pay_tables();
    foreach t in array v_tables loop
      if (select relrowsecurity from pg_class where oid = ('public.' || t)::regclass) then raise exception 'RLS still on for %', t; end if;
      if exists (select 1 from pg_policy where polrelid = ('public.' || t)::regclass) then raise exception 'policy remains on %', t; end if;
    end loop;
  exception when others then
    get stacked diagnostics v_msg = message_text; v_ok := false;
    insert into zz_lines (line) values ('FAIL rollback proof: ' || left(v_msg, 200));
  end;
  if v_ok then insert into zz_lines (line) values ('PASS rollback proof: RLS off, 0 policies, gates dropped, on all 4 tables'); end if;
end $rollback_proof$;

-- 7. REPORT (an error, so EVERYTHING above rolls back) ---------------------------------------------------------------------------
do $report$
declare v_total int; v_pass int; v_fail int; v_err int; v_lf int; v_lp int; v_report text;
begin
  select count(*), count(*) filter (where actual = expect), count(*) filter (where actual <> expect and actual not like 'ERROR%'),
         count(*) filter (where actual like 'ERROR%') into v_total, v_pass, v_fail, v_err from zz_cells;
  select count(*) filter (where line like 'FAIL%'), count(*) filter (where line like 'PASS%') into v_lf, v_lp from zz_lines;
  v_report := format(E'\nBATCH B1 RLS DRY RUN (ROLLED BACK) cells %s PASS %s FAIL %s ERROR %s | checks PASS %s FAIL %s\n', v_total, v_pass, v_fail, v_err, v_lp, v_lf);
  v_report := v_report || case when v_fail + v_err + v_lf = 0 then E'RESULT: ALL CHECKS PASSED\n' else E'RESULT: *** FAILURES - DO NOT MERGE ***\n' end;
  v_report := v_report || E'FAILURES: ' || coalesce((select string_agg(format('%s|%s|%s exp %s got %s', c.persona, c.tbl, c.op, c.expect, c.actual), E'\n' order by c.seq)
                from zz_cells c where c.actual <> c.expect), 'none') || E'\n';
  v_report := v_report || E'CHECKS (non-PASS lines):\n' || coalesce((select string_agg(line, E'\n' order by seq) from zz_lines where line not like 'PASS%'), 'none') || E'\n';
  v_report := v_report || E'\nMATRIX A=allowed B=blocked E=error ! = differs. Letters are SEL INS UPD DEL per table.\n' ||
    (select string_agg(m.line, E'\n' order by m.tseq, m.pseq) from (
       select tb.seq as tseq, p.seq as pseq,
              format('%-20s %-10s %s', c.tbl, c.persona, string_agg(upper(left(c.actual, 1)) || case when c.actual = c.expect then '' else '!' end, '' order by c.seq)) as line
         from zz_cells c join zz_persona p on p.key = c.persona join zz_tbl tb on tb.tbl = c.tbl group by tb.seq, p.seq, c.tbl, c.persona) m) || E'\n';
  raise exception '%', v_report;
end $report$;
