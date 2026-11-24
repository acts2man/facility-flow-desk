-- DRY RUN for 20261124011000_rls_close_eight_open_tables.sql. ALWAYS ROLLED BACK.  NOT RUN YET - waits for the owner's "go".
--
-- HOW TO RUN ON LIVE (only when told to): paste the migration file's full text, then THIS file, into ONE execute_sql
-- call (one implicit transaction). The last statement is a RAISE EXCEPTION, so the migration, every persona, every test
-- row and every probe are rolled back; the whole report (counts, every FAIL, the allowed/blocked matrix) comes back as
-- the error text. Afterwards confirm nothing persisted (all three must return nothing / 0 / false):
--   select count(*) from pg_proc where proname in ('can_open_resident_records','can_use_cardholder_contacts',
--          'can_manage_ach_enrollment','can_manage_payroll_adjustments','can_adjust_staff_pay');          -- 0
--   select count(*) from pg_class where relname in ('resident_contact','resident_status_history','resident_transportation',
--          'resident_transportation_profile','lead_condition','cardholder_contact','staff_llc_ach_enrollment',
--          'staff_payroll_adjustment') and relrowsecurity;                                                  -- 0
--   select exists (select 1 from auth.users u join public.user_profile p on p.id = u.id where p.email like 'zzrls-%'); -- false
--
-- WHAT IT DOES
--   * Builds 16 SYNTHETIC logins inside the transaction (auth.users + user_profile + functional_assignment rows named
--     zzrls-*@example.invalid), so no real person's account is touched and the answers do not depend on who happens to
--     hold a role today. To insert them without firing the sign-up / guard / audit triggers it sets
--     session_replication_role = replica for the SETUP block only, then returns to origin before any test, so every
--     probe runs with every trigger and constraint live.
--   * For each of the 7 ordinary tables x 16 logins x {select, insert, update, delete}: runs the statement as that login
--     (set local role authenticated / anon + request.jwt.claims.sub) inside a sub-transaction that is undone, and
--     records allowed (row affected / visible) or blocked (0 rows, or SQLSTATE 42501). Anything else is an ERROR and
--     counts as a failure. staff_payroll_adjustment gets its own 10-case matrix (in / out of scope, dollar / days row,
--     pre-applied insert, update, delete).
--   * Compares every cell to the expected outcome written in section 3, and prints PASS/FAIL plus the matrix.
--   * Checks table privileges (anon: none; authenticated: no TRUNCATE / REFERENCES / TRIGGER) and tries a real TRUNCATE
--     as the Executive Director (expected: refused), and checks service_role still sees every table (BYPASSRLS).
--
-- WHAT IT DOES NOT PROVE (be honest with the owner about these)
--   * That the BROWSER screens still work. It proves the database answers; it does not click anything.
--   * Real people's access. It proves the rules for each role shape; the doc lists which real logins land in which shape.
--   * Invoker payroll functions called by the payroll tier get one INFORMATIONAL probe (section 6), not a full run.
--
-- The first statement that can fail for environmental reasons is the `set local session_replication_role` below
-- (needs a role allowed to set it; the Supabase `postgres` role normally is). If it is refused the batch aborts before
-- anything is written - nothing to clean up.

create temp table zz_persona(seq int, key text primary key, label text, uid uuid, kind text);
create temp table zz_tbl(seq int, tbl text primary key, base_id uuid, upd_col text, ins_sql text);
create temp table zz_expect(persona text, tbl text, op text, expect text, primary key (persona, tbl, op));
create temp table zz_adj_cases(seq int, label text, kind text, sql text);
create temp table zz_cells(seq serial, persona text, tbl text, op text, expect text, actual text);
create temp table zz_f(k text primary key, v text);
create temp table zz_lines(seq serial, line text);
grant all on zz_persona, zz_tbl, zz_expect, zz_adj_cases, zz_cells, zz_f, zz_lines to public;
grant usage on sequence zz_cells_seq_seq, zz_lines_seq_seq to public;

-- One probe: run the statement, always undo it, say what happened.
create function pg_temp.probe(p_kind text, p_sql text) returns text language plpgsql as $f$
declare n int := 0; v_msg text; v_state text;
begin
  begin
    if p_kind = 'count' then execute p_sql into n;
    elsif p_kind = 'exec' then execute p_sql; n := 1;
    else execute p_sql; get diagnostics n = row_count;
    end if;
    raise exception 'UNDO:%', n;
  exception when others then
    get stacked diagnostics v_msg = message_text;
    v_state := sqlstate;
    if v_msg like 'UNDO:%' then
      return case when substring(v_msg from 6)::int >= 1 then 'allowed' else 'blocked' end;
    elsif v_state = '42501' then
      return 'blocked';
    else
      return 'ERROR ' || v_state || ' ' || left(v_msg, 100);
    end if;
  end;
end $f$;

-- ===========================================================================================================
-- 1. SETUP (as the owner role, triggers off): logins and base rows
-- ===========================================================================================================
set local session_replication_role = replica;

do $setup$
declare
  r record; v_uid uuid;
  s1 uuid; f1 uuid; l1 text; s2 uuid; l_a text; l_b text;
  res uuid; lead_id uuid; code1 text; code2 text; ch uuid;
  b_contact uuid; b_hist uuid; b_ride uuid; b_prof uuid; b_cond uuid; b_card uuid; b_ach uuid;
  a_in uuid; a_out uuid; a_days uuid;
begin
  -- 16 synthetic logins ------------------------------------------------------------------------------------
  for r in select * from (values
    (1,  'ED',           'Executive Director',                  'user',  'executive_director',            '[]'::jsonb, '[]'::jsonb, true),
    (2,  'APP',          'App Manager',                         'user',  'app_manager',                   '[]'::jsonb, '[]'::jsonb, true),
    (3,  'OFFICE',       'Office Manager',                      'user',  'office_manager',                '[]'::jsonb, '[]'::jsonb, true),
    (4,  'TEAMLEAD',     'Team Lead (compliance_manager)',      'user',  'compliance_manager',            '[]'::jsonb, '[]'::jsonb, true),
    (5,  'HD',           'Home Director (no tab grants)',       'user',  'home_director',                 '[]'::jsonb, '[]'::jsonb, true),
    (6,  'HD_RESTAB',    'Home Director + Residents tab grant', 'user',  'home_director',                 '[]'::jsonb, '["Residents"]'::jsonb, true),
    (7,  'ACCT',         'Accounting Manager',                  'user',  'accounting_manager',            '[]'::jsonb, '[]'::jsonb, true),
    (8,  'RSC',          'Resident Services Coordinator',       'user',  'resident_services_coordinator', '[]'::jsonb, '[]'::jsonb, true),
    (9,  'PLACE',        'Placement Agent',                     'user',  'placement_agent',               '[]'::jsonb, '[]'::jsonb, true),
    (10, 'CARE',         'Caregiver',                           'user',  'caregiver',                     '[]'::jsonb, '[]'::jsonb, true),
    (11, 'IT',           'IT Department',                       'user',  'it_department',                 '[]'::jsonb, '[]'::jsonb, true),
    (12, 'PLATADMIN',    'Platform admin, no functional role',  'admin', null,                            '[]'::jsonb, '[]'::jsonb, true),
    (13, 'PLATADMIN_HD', 'Platform admin + home_director',      'admin', 'home_director',                 '[]'::jsonb, '[]'::jsonb, true),
    (14, 'INACTIVE_ED',  'Executive Director, DEACTIVATED',     'user',  'executive_director',            '[]'::jsonb, '[]'::jsonb, false)
  ) t(seq, key, label, platform_role, assigned_role, additional_roles, tab_access, is_active)
  loop
    v_uid := gen_random_uuid();
    insert into auth.users (id) values (v_uid);
    insert into public.user_profile (id, email, role, is_active, tab_access)
    values (v_uid, 'zzrls-' || lower(r.key) || '@example.invalid', r.platform_role, r.is_active, r.tab_access);
    if r.assigned_role is not null then
      insert into public.functional_assignment (user_email, assigned_role, additional_roles)
      values ('zzrls-' || lower(r.key) || '@example.invalid', r.assigned_role, r.additional_roles);
    end if;
    insert into zz_persona values (r.seq, r.key, r.label, v_uid, 'auth');
  end loop;
  -- signed in, but no user_profile row at all; and no login whatsoever
  insert into zz_persona values (15, 'NOPROFILE', 'Signed in, no profile row', gen_random_uuid(), 'auth');
  insert into zz_persona values (16, 'ANON',      'No login (anon)',           null,              'anon');

  -- real parents to hang test rows on (nothing real is modified) -----------------------------------------------
  select sra.staff_id, sra.facility_id, f.llc_id into s1, f1, l1
    from public.staff_role_assignment sra join public.facility f on f.id = sra.facility_id
   where sra.status = 'active' and f.llc_id is not null order by sra.staff_id limit 1;
  if s1 is null then raise exception 'SETUP: no active staff_role_assignment with an LLC to build the floor-scope case on'; end if;

  select st.id into s2 from public.staff st
   where st.id <> s1
     and not exists (select 1 from public.staff_role_assignment x where x.staff_id = st.id and x.facility_id = f1)
     and not exists (select 1 from public.schedule_assignment x where x.staff_id = st.id and x.facility_id = f1)
     and not exists (select 1 from public.timecard x where x.staff_id = st.id and x.facility_id = f1)
   order by st.id limit 1;
  if s2 is null then raise exception 'SETUP: no staff member without presence at the test home'; end if;

  -- two companies this worker has no ACH enrollment at (unique on staff_id + llc_id)
  select llc_id into l_a from public.llc l
   where l.llc_id <> l1 and not exists (select 1 from public.staff_llc_ach_enrollment e where e.staff_id = s1 and e.llc_id = l.llc_id)
   order by llc_id limit 1;
  select llc_id into l_b from public.llc l
   where l.llc_id <> l1 and l.llc_id <> l_a and not exists (select 1 from public.staff_llc_ach_enrollment e where e.staff_id = s1 and e.llc_id = l.llc_id)
   order by llc_id limit 1;
  if l_a is null or l_b is null then raise exception 'SETUP: need two companies without an ACH enrollment for the test worker'; end if;

  select id into res from public.resident order by id limit 1;
  select id into lead_id from public.lead order by id limit 1;
  select code into code1 from public.title22_condition order by code limit 1;
  select code into code2 from public.title22_condition order by code offset 1 limit 1;
  select id into ch from public.card_holder order by id limit 1;
  if res is null or lead_id is null or code1 is null or code2 is null or ch is null then
    raise exception 'SETUP: missing a parent row (resident %, lead %, condition codes % / %, card_holder %)', res, lead_id, code1, code2, ch;
  end if;

  -- floor management scope: the home director and the team lead both hold the test home -------------------------
  insert into public.user_facility_access (user_id, user_email, facility_id)
  select p.uid, 'zzrls-' || lower(p.key) || '@example.invalid', f1 from zz_persona p where p.key in ('HD', 'TEAMLEAD');

  -- one base row per table -------------------------------------------------------------------------------------
  insert into public.resident_contact (resident_id, name, relationship, notes) values (res, 'ZZRls Contact', 'test', 'zz') returning id into b_contact;
  insert into public.resident_status_history (resident_id, previous_status, new_status, notes) values (res, 'active', 'active', 'zz') returning id into b_hist;
  insert into public.resident_transportation (resident_id, notes) values (res, 'zz') returning id into b_ride;
  insert into public.resident_transportation_profile (resident_id, motivcare_zip_on_record) values (res, 'zz') returning id into b_prof;
  insert into public.lead_condition (lead_id, condition_code, detail) values (lead_id, code1, 'zz') returning id into b_cond;
  insert into public.cardholder_contact (cardholder_id, name, email) values (ch, 'ZZRls Card Contact', 'zzrls@example.invalid') returning id into b_card;
  insert into public.staff_llc_ach_enrollment (staff_id, llc_id, notes) values (s1, l_a, 'zz') returning id into b_ach;

  insert into zz_tbl values
    (1, 'resident_contact',                b_contact, 'notes',                   format($i$insert into public.resident_contact (resident_id, name, relationship) values (%L, 'ZZRls Insert', 'test')$i$, res)),
    (2, 'resident_status_history',         b_hist,    'notes',                   format($i$insert into public.resident_status_history (resident_id, previous_status, new_status, notes) values (%L, 'active', 'active', 'zz')$i$, res)),
    (3, 'resident_transportation',         b_ride,    'notes',                   format($i$insert into public.resident_transportation (resident_id, notes) values (%L, 'zz')$i$, res)),
    (4, 'resident_transportation_profile', b_prof,    'motivcare_zip_on_record', format($i$insert into public.resident_transportation_profile (resident_id, motivcare_zip_on_record) values (%L, 'zz')$i$, res)),
    (5, 'lead_condition',                  b_cond,    'detail',                  format($i$insert into public.lead_condition (lead_id, condition_code, detail) values (%L, %L, 'zz')$i$, lead_id, code2)),
    (6, 'cardholder_contact',              b_card,    'name',                    format($i$insert into public.cardholder_contact (cardholder_id, name, email) values (%L, 'ZZRls Insert', 'zzrls2@example.invalid')$i$, ch)),
    (7, 'staff_llc_ach_enrollment',        b_ach,     'notes',                   format($i$insert into public.staff_llc_ach_enrollment (staff_id, llc_id, notes) values (%L, %L, 'zz')$i$, s1, l_b)),
    (8, 'staff_payroll_adjustment',        null,      'description',             null);

  -- staff_payroll_adjustment: in-scope dollar row, out-of-scope dollar row, in-scope DAYS row ----------------------
  insert into public.staff_payroll_adjustment (staff_id, period_start, period_end, adjustment_type, amount, description, llc_id, taxable_1099)
  values (s1, date '2026-11-01', date '2026-11-15', 'deduction', -1.00, 'ZZRls in scope', l1, false) returning id into a_in;
  insert into public.staff_payroll_adjustment (staff_id, period_start, period_end, adjustment_type, amount, description, llc_id, taxable_1099)
  values (s2, date '2026-11-01', date '2026-11-15', 'deduction', -1.00, 'ZZRls out of scope', l1, false) returning id into a_out;
  insert into public.staff_payroll_adjustment (staff_id, period_start, period_end, adjustment_type, amount, description, llc_id, taxable_1099, days_count)
  values (s1, date '2026-11-01', date '2026-11-15', 'addition', 100.00, 'ZZRls days row', l1, true, 1) returning id into a_days;

  insert into zz_adj_cases values
    (1,  'select in-scope dollar row',      'count', format('select count(*) from public.staff_payroll_adjustment where id = %L', a_in)),
    (2,  'select out-of-scope dollar row',  'count', format('select count(*) from public.staff_payroll_adjustment where id = %L', a_out)),
    (3,  'select in-scope DAYS row',        'count', format('select count(*) from public.staff_payroll_adjustment where id = %L', a_days)),
    (4,  'insert in-scope dollar row',      'dml',   format($i$insert into public.staff_payroll_adjustment (staff_id, period_start, period_end, adjustment_type, amount, description, llc_id) values (%L, date '2026-11-01', date '2026-11-15', 'deduction', -1.00, 'ZZRls', %L)$i$, s1, l1)),
    (5,  'insert for out-of-scope staff',   'dml',   format($i$insert into public.staff_payroll_adjustment (staff_id, period_start, period_end, adjustment_type, amount, description, llc_id) values (%L, date '2026-11-01', date '2026-11-15', 'deduction', -1.00, 'ZZRls', %L)$i$, s2, l1)),
    (6,  'insert in-scope staff, other LLC','dml',   format($i$insert into public.staff_payroll_adjustment (staff_id, period_start, period_end, adjustment_type, amount, description, llc_id) values (%L, date '2026-11-01', date '2026-11-15', 'deduction', -1.00, 'ZZRls', %L)$i$, s1, l_a)),
    (7,  'insert a DAYS row',               'dml',   format($i$insert into public.staff_payroll_adjustment (staff_id, period_start, period_end, adjustment_type, amount, description, llc_id, days_count) values (%L, date '2026-11-01', date '2026-11-15', 'addition', 100.00, 'ZZRls', %L, 1)$i$, s1, l1)),
    (8,  'insert already-applied row',      'dml',   format($i$insert into public.staff_payroll_adjustment (staff_id, period_start, period_end, adjustment_type, amount, description, llc_id, applied) values (%L, date '2026-11-01', date '2026-11-15', 'deduction', -1.00, 'ZZRls', %L, true)$i$, s1, l1)),
    (9,  'update in-scope row',             'dml',   format('update public.staff_payroll_adjustment set description = description where id = %L', a_in)),
    (10, 'delete in-scope row',             'dml',   format('delete from public.staff_payroll_adjustment where id = %L', a_in));

  insert into zz_f values ('staff_in', s1::text), ('staff_out', s2::text), ('home', f1::text), ('llc', l1);
end $setup$;

set local session_replication_role = origin;

-- ===========================================================================================================
-- 2. SANITY: the migration's objects exist (it was pasted ahead of this file)
-- ===========================================================================================================
do $sanity$
begin
  if to_regprocedure('public.can_open_resident_records()') is null
     or to_regprocedure('public.can_use_cardholder_contacts(boolean)') is null
     or to_regprocedure('public.can_manage_ach_enrollment()') is null
     or to_regprocedure('public.can_manage_payroll_adjustments()') is null
     or to_regprocedure('public.can_adjust_staff_pay(uuid,text)') is null then
    raise exception 'SANITY: paste 20261124011000_rls_close_eight_open_tables.sql ahead of this file';
  end if;
end $sanity$;

-- ===========================================================================================================
-- 3. EXPECTED OUTCOMES (written from the proposal, NOT derived from the migration's functions)
-- ===========================================================================================================
insert into zz_expect (persona, tbl, op, expect)
select p.key, t.tbl, o.op,
  case
    -- resident-family tables: everyone who can open /residents/:id today (incl. the Residents tab grant)
    when t.tbl in ('resident_contact', 'resident_transportation', 'resident_transportation_profile') then
      case when p.key = any (array['ED','APP','OFFICE','TEAMLEAD','HD_RESTAB','ACCT','RSC','PLACE','PLATADMIN']) then 'allowed' else 'blocked' end
    -- audit trail: read + append for those seats, never UPDATE, DELETE only for the four full-access seats
    when t.tbl = 'resident_status_history' then
      case
        when o.op in ('select', 'insert') then
          case when p.key = any (array['ED','APP','OFFICE','TEAMLEAD','HD_RESTAB','ACCT','RSC','PLACE','PLATADMIN']) then 'allowed' else 'blocked' end
        when o.op = 'update' then 'blocked'
        else case when p.key = any (array['ED','APP','OFFICE','TEAMLEAD']) then 'allowed' else 'blocked' end
      end
    -- lead pre-screen: can_access_pipeline() (the seats that can open /leads/:id); the Residents tab does not open it
    when t.tbl = 'lead_condition' then
      case when p.key = any (array['ED','APP','OFFICE','TEAMLEAD','RSC','PLACE','PLATADMIN']) then 'allowed' else 'blocked' end
    -- card contacts: read = Card Holders + Expense Coding + Bank Import seats; write = Card Holders page seats (no RSC).
    -- A platform admin of ANY functional role passes has_finance_access(), so PLATADMIN_HD is in.
    when t.tbl = 'cardholder_contact' then
      case when o.op = 'select'
        then case when p.key = any (array['ED','APP','OFFICE','TEAMLEAD','ACCT','RSC','PLATADMIN','PLATADMIN_HD']) then 'allowed' else 'blocked' end
        else case when p.key = any (array['ED','APP','OFFICE','TEAMLEAD','ACCT','PLATADMIN','PLATADMIN_HD']) then 'allowed' else 'blocked' end
      end
    -- ACH enrollment: payroll tier + any active platform admin; nobody else, accounting included
    when t.tbl = 'staff_llc_ach_enrollment' then
      case when p.key = any (array['ED','APP','OFFICE','PLATADMIN','PLATADMIN_HD']) then 'allowed' else 'blocked' end
  end
from zz_persona p
cross join (select tbl from zz_tbl where tbl <> 'staff_payroll_adjustment') t
cross join (values ('select'), ('insert'), ('update'), ('delete')) o(op);

create function pg_temp.adj_expect(p_key text, p_seq int) returns text language sql as $f$
  select case
    when p_key = any (array['ED','APP','OFFICE']) then case when p_seq = 10 then 'blocked' else 'allowed' end   -- payroll tier: all but delete
    when p_key = any (array['HD','TEAMLEAD'])     then case when p_seq in (1, 4) then 'allowed' else 'blocked' end -- floor: in-scope dollar read + insert only
    else 'blocked'
  end
$f$;
grant execute on function pg_temp.adj_expect(text, int) to public;

-- ===========================================================================================================
-- 4. THE RUN: every login x every table x every command, as that login
-- ===========================================================================================================
do $run$
declare
  p record; t record; c record; o text; v_sql text; v_actual text; v_expect text;
begin
  for p in select * from zz_persona order by seq loop
    if p.kind = 'anon' then
      execute 'set local role anon';
    else
      execute 'set local role authenticated';
      perform set_config('request.jwt.claims', json_build_object('sub', p.uid::text, 'role', 'authenticated')::text, true);
    end if;

    for t in select * from zz_tbl where tbl <> 'staff_payroll_adjustment' order by seq loop
      foreach o in array array['select', 'insert', 'update', 'delete'] loop
        v_sql := case o
                   when 'select' then format('select count(*) from public.%I where id = %L', t.tbl, t.base_id)
                   when 'insert' then t.ins_sql
                   when 'update' then format('update public.%I set %I = %I where id = %L', t.tbl, t.upd_col, t.upd_col, t.base_id)
                   else format('delete from public.%I where id = %L', t.tbl, t.base_id)
                 end;
        v_actual := pg_temp.probe(case when o = 'select' then 'count' else 'dml' end, v_sql);
        select expect into v_expect from zz_expect where persona = p.key and tbl = t.tbl and op = o;
        insert into zz_cells (persona, tbl, op, expect, actual) values (p.key, t.tbl, o, v_expect, v_actual);
      end loop;
    end loop;

    for c in select * from zz_adj_cases order by seq loop
      v_actual := pg_temp.probe(c.kind, c.sql);
      insert into zz_cells (persona, tbl, op, expect, actual)
      values (p.key, 'staff_payroll_adjustment', lpad(c.seq::text, 2, '0') || ' ' || c.label, pg_temp.adj_expect(p.key, c.seq), v_actual);
    end loop;

    execute 'reset role';
  end loop;
end $run$;

-- ===========================================================================================================
-- 5. PRIVILEGES, TRUNCATE, SERVICE ROLE
-- ===========================================================================================================
do $priv$
declare
  t text; v_actual text; v_ed uuid;
  v_tables text[] := array['resident_contact','resident_status_history','resident_transportation','resident_transportation_profile',
                           'lead_condition','cardholder_contact','staff_llc_ach_enrollment','staff_payroll_adjustment'];
begin
  foreach t in array v_tables loop
    insert into zz_lines (line) values (
      case when not has_table_privilege('anon', 'public.' || t, 'select,insert,update,delete,truncate,references,trigger')
           then 'PASS' else 'FAIL' end || ' anon holds no privilege on ' || t);
    insert into zz_lines (line) values (
      case when not (has_table_privilege('authenticated', 'public.' || t, 'truncate')
                  or has_table_privilege('authenticated', 'public.' || t, 'references')
                  or has_table_privilege('authenticated', 'public.' || t, 'trigger'))
           then 'PASS' else 'FAIL' end || ' authenticated holds no TRUNCATE / REFERENCES / TRIGGER on ' || t);
  end loop;

  select uid into v_ed from zz_persona where key = 'ED';
  execute 'set local role authenticated';
  perform set_config('request.jwt.claims', json_build_object('sub', v_ed::text, 'role', 'authenticated')::text, true);
  foreach t in array v_tables loop
    v_actual := pg_temp.probe('exec', 'truncate table public.' || t);
    insert into zz_lines (line) values (
      case when v_actual = 'blocked' then 'PASS' else 'FAIL' end || ' even the Executive Director cannot TRUNCATE ' || t || ' (' || v_actual || ')');
  end loop;
  execute 'reset role';

  execute 'set local role service_role';
  foreach t in array v_tables loop
    v_actual := pg_temp.probe('count', format('select count(*) from public.%I', t));
    insert into zz_lines (line) values (
      case when v_actual = 'allowed' then 'PASS' else 'FAIL' end || ' service_role (BYPASSRLS) still reads ' || t || ' (' || v_actual || ')');
  end loop;
  execute 'reset role';
end $priv$;

-- ===========================================================================================================
-- 6. INFORMATIONAL (not pass/fail): functions that read these tables as the CALLER
-- ===========================================================================================================
do $info$
declare v_ed uuid; v_hd uuid;
begin
  select uid into v_ed from zz_persona where key = 'ED';
  select uid into v_hd from zz_persona where key = 'HD';
  execute 'set local role authenticated';
  perform set_config('request.jwt.claims', json_build_object('sub', v_ed::text, 'role', 'authenticated')::text, true);
  insert into zz_lines (line) values ('INFO get_period_payout_preview() as Executive Director: ' ||
    pg_temp.probe('exec', 'select count(*) from public.get_period_payout_preview()'));
  perform set_config('request.jwt.claims', json_build_object('sub', v_hd::text, 'role', 'authenticated')::text, true);
  insert into zz_lines (line) values ('INFO get_period_payout_preview() as Home Director (cannot reach the page; expected to see no adjustment rows): ' ||
    pg_temp.probe('exec', 'select count(*) from public.get_period_payout_preview()'));
  execute 'reset role';
  insert into zz_lines (line) values ('INFO sync_motivecare_prep_alerts() as the owner role (what pg_cron does; reads resident_transportation): ' ||
    pg_temp.probe('exec', 'select public.sync_motivecare_prep_alerts()'));
end $info$;

-- ===========================================================================================================
-- 7. REPORT (raised as an error so EVERYTHING above is rolled back)
-- ===========================================================================================================
do $report$
declare
  v_total int; v_pass int; v_fail int; v_err int; v_priv_fail int; v_report text;
begin
  select count(*), count(*) filter (where actual = expect),
         count(*) filter (where actual <> expect and actual not like 'ERROR%'),
         count(*) filter (where actual like 'ERROR%')
    into v_total, v_pass, v_fail, v_err from zz_cells;
  select count(*) into v_priv_fail from zz_lines where line like 'FAIL%';

  v_report := format(E'\n=== RLS DRY RUN - 8 tables - ROLLED BACK ===\ncells %s | PASS %s | FAIL (wrong outcome) %s | ERROR (unexpected error) %s | privilege/truncate/service FAIL %s\n',
                     v_total, v_pass, v_fail, v_err, v_priv_fail);
  v_report := v_report || case when v_fail + v_err + v_priv_fail = 0
                               then E'RESULT: ALL CHECKS PASSED\n' else E'RESULT: *** FAILURES - DO NOT MERGE ***\n' end;

  v_report := v_report || E'\n--- FAILURES / ERRORS ---\n' ||
    coalesce((select string_agg(format('FAIL %s | %s | %s : expected %s, got %s', c.persona, c.tbl, c.op, c.expect, c.actual), E'\n' order by c.seq)
                from zz_cells c where c.actual <> c.expect), '(none)') || E'\n';

  v_report := v_report || E'\n--- PRIVILEGES / TRUNCATE / SERVICE ROLE / INFO ---\n' ||
    (select string_agg(line, E'\n' order by seq) from zz_lines) || E'\n';

  v_report := v_report || E'\n--- MATRIX (A = allowed, B = blocked, E = error; "!" marks a cell that differs from expected) ---\n' ||
    (select string_agg(m.line, E'\n' order by m.tseq, m.pseq)
       from (select tb.seq as tseq, p.seq as pseq,
                    format('%-32s %-14s %s', c.tbl, c.persona,
                           string_agg(left(upper(c.op), 3) || '=' || upper(left(c.actual, 1)) || case when c.actual = c.expect then '' else '!' end,
                                      ' ' order by c.seq)) as line
               from zz_cells c
               join zz_persona p on p.key = c.persona
               join zz_tbl tb on tb.tbl = c.tbl
              group by tb.seq, p.seq, c.tbl, c.persona) m) || E'\n';

  v_report := v_report || E'\n--- LOGINS USED ---\n' ||
    (select string_agg(format('%-14s %s', key, label), E'\n' order by seq) from zz_persona) || E'\n';

  raise exception '%', v_report;
end $report$;
