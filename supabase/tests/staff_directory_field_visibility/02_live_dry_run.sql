-- LIVE DRY RUN for staff_directory field visibility (migration *_staff_directory_field_visibility.sql). Needs the owner's go to RUN: CLAUDE.md
-- section 0A allows a dry run over MCP only when it ends in a rollback, and this one always does. ONE DO block: it creates a few simulated
-- seats (rolled back with everything else), snapshots what every seat reads from staff_directory (counts only: no names, emails or values leave
-- the database), applies the migration's statements, snapshots again, then ALWAYS ends in RAISE EXCEPTION, so nothing persists and the migration
-- ledger is untouched. The result is the exception text.
-- Seats: REAL = every active login on live, labelled by uid8 + role only. SIM = simulated inside this rolled-back batch (live has no active
-- home_director, caregiver, home_admin, it_department or primary resident_services_coordinator, and no token-only seats).
-- Observable signals on live data: tax_id_type (non-null count), notes (non-null count), do_not_rehire (NOT NULL, so 175 when visible, 0 when
-- blank), reason+by+at (non-null counts), email_bounce_count (NOT NULL, so every row when visible, 0 when blank). Live has 0 bouncing rows, so the
-- bounce signal is the NOT NULL count column; the six bounce columns share one gate, which the throwaway proof exercises with real bounce values.
-- Added 2026-11-28 (review of PR #1245): the gated set is TWELVE columns. After the migration is applied inside the rollback, ONE seeded
-- staff row (inserted with triggers off, rolled back with everything) carries a value in all twelve, and every seat's 12 columns are read off it one
-- by one and compared with the owner's matrix, so a column that is gated by the wrong function is caught cell by cell, not by a group count. The five
-- functions' ACLs are read back with aclexplode (no PUBLIC grantee, no anon grantee, exactly postgres + authenticated + service_role, EXECUTE only).
-- The statements between the two $mig$ markers are the migration's with comments removed; src/lib/__tests__/staffDirectoryFieldVisibility.test.js
-- fails if they stop matching the committed file (regenerate: see scripts note in the PR).
do $dry$
declare
  v_pass int := 0; v_fail int := 0; v_lines text := ''; v_fails text := '';
  b jsonb := '{}'; a jsonb := '{}';
  seats jsonb := '[]';                       -- [{label, uid, src, exp:[tax,notes,flag,detail,bounce]}]
  s jsonb; v_uid uuid; v_email text; v_n int := 0;
  base record; r record; v_state text; v_exp jsonb;
  t_cols_b text; t_cols_a text; t_acl_b text; t_acl_a text; t_md5_b text; t_md5_a text; v_staff_b bigint; v_staff_a bigint;
  sim jsonb := $sim$[
    {"label":"SIM home_director","role":"home_director","exp":[false,true,true,true,true]},
    {"label":"SIM care_home_director (legacy name)","role":"care_home_director","exp":[false,true,true,true,true]},
    {"label":"SIM home_director + tab Workforce","role":"home_director","tabs":["Workforce"],"exp":[false,true,true,true,true]},
    {"label":"SIM resident_services_coordinator (primary)","role":"resident_services_coordinator","exp":[true,false,false,false,false]},
    {"label":"SIM caregiver","role":"caregiver","exp":[false,false,false,false,false]},
    {"label":"SIM home_admin","role":"home_admin","exp":[false,false,false,false,false]},
    {"label":"SIM it_department","role":"it_department","exp":[false,false,false,false,false]},
    {"label":"SIM caregiver + tab Workforce:scheduling","role":"caregiver","tabs":["Workforce:scheduling"],"exp":[false,false,true,false,true]},
    {"label":"SIM caregiver + tab Workforce:timesheets","role":"caregiver","tabs":["Workforce:timesheets"],"exp":[false,false,true,false,true]},
    {"label":"SIM caregiver + tab Workforce:unavailability","role":"caregiver","tabs":["Workforce:unavailability"],"exp":[false,false,false,false,true]},
    {"label":"SIM caregiver + tab Workforce:timecard-approval","role":"caregiver","tabs":["Workforce:timecard-approval"],"exp":[false,false,false,false,true]},
    {"label":"SIM caregiver + tab Workforce:training (negative)","role":"caregiver","tabs":["Workforce:training"],"exp":[false,false,false,false,false]},
    {"label":"SIM caregiver + ONLY tab Workforce:staff-directory","role":"caregiver","tabs":["Workforce:staff-directory"],"exp":[false,false,true,false,true]},
    {"label":"SIM caregiver + ONLY tab Workforce:staff-data-health","role":"caregiver","tabs":["Workforce:staff-data-health"],"exp":[false,false,true,false,true]},
    {"label":"SIM caregiver + BOTH new tokens","role":"caregiver","tabs":["Workforce:staff-directory","Workforce:staff-data-health"],"exp":[false,false,true,false,true]},
    {"label":"SIM INACTIVE caregiver + both new tokens","role":"caregiver","tabs":["Workforce:staff-directory","Workforce:staff-data-health"],"inactive":true,"exp":[false,false,false,false,false]},
    {"label":"SIM home_director + ONLY tab Workforce:staff-data-health","role":"home_director","tabs":["Workforce:staff-data-health"],"exp":[false,true,true,true,true]},
    {"label":"SIM caregiver + tab Workforce:time-clock (negative)","role":"caregiver","tabs":["Workforce:time-clock"],"exp":[false,false,false,false,false]},
    {"label":"SIM caregiver + tab Workforce:attendance-alerts (negative)","role":"caregiver","tabs":["Workforce:attendance-alerts"],"exp":[false,false,false,false,false]},
    {"label":"SIM caregiver + tab Workforce:staff (typo, negative)","role":"caregiver","tabs":["Workforce:staff"],"exp":[false,false,false,false,false]},
    {"label":"SIM caregiver in accounting department (finance)","role":"caregiver","depts":["accounting"],"exp":[true,false,false,false,false]},
    {"label":"SIM platform admin, no functional role","role":null,"platform":"admin","exp":[true,true,true,true,true]},
    {"label":"SIM inactive app_manager","role":"app_manager","inactive":true,"exp":[false,false,false,false,false]},
    {"label":"SIM office_manager (no accounting dept): NOT an executive","role":"office_manager","exp":[false,true,true,true,true]},
    {"label":"SIM office_manager in accounting dept (like the live one)","role":"office_manager","depts":["resident_services","accounting"],"exp":[true,true,true,true,true]},
    {"label":"SIM executive_director (not a platform admin)","role":"executive_director","exp":[true,true,true,true,true]},
    {"label":"SIM app_manager (not a platform admin)","role":"app_manager","exp":[true,true,true,true,true]}
  ]$sim$::jsonb;
  -- 4e2c7f9b is the live office_manager: tax_id_type stays visible to it ONLY because its profile lists the accounting department (has_finance_access).
  real_exp jsonb := $rx$ {
    "115f6bc1":[true,false,false,false,false], "41e48971":[true,true,true,true,true], "00e331ef":[false,true,true,true,true],
    "89ee67c1":[false,true,true,true,true],    "7c46209b":[true,true,true,true,true], "4e2c7f9b":[true,true,true,true,true],
    "56359539":[false,false,false,false,false], "cef8117f":[false,false,false,false,false] } $rx$::jsonb;
  grp text[] := array['tax_id_type','notes','do_not_rehire flag','reason+by+at','email_bounce_count'];
  i int;
  seed uuid := gen_random_uuid(); j jsonb; v_bits text; v_ebits text; f text;
begin
  execute 'create function pg_temp.bits(j jsonb) returns text language sql as $f$ select string_agg(case when jsonb_typeof(j->c) = ''null'' or j->c is null then ''0'' else ''1'' end, '''' order by ord) from unnest(array[''tax_id_type'',''notes'',''do_not_rehire'',''do_not_rehire_reason'',''do_not_rehire_by'',''do_not_rehire_at'',''email_bounced_at'',''email_bounce_reason'',''email_bounce_detail'',''email_bounce_count'',''email_last_bounce_at'',''email_delivery_delayed_at'']) with ordinality u(c, ord) $f$';
  -- real seats
  for r in select up.id, left(up.id::text, 8) u8, coalesce(normalize_role(fa.assigned_role), '(none)') fr, up.role pr
             from user_profile up left join functional_assignment fa on lower(fa.user_email) = lower(up.email)
            where up.is_active order by 2 loop
    seats := seats || jsonb_build_array(jsonb_build_object('label', format('REAL %s %s/%s', r.u8, r.fr, r.pr), 'uid', r.id::text,
                                          'exp', coalesce(real_exp -> r.u8, 'null'::jsonb)));
  end loop;
  -- simulated seats (rolled back with the batch)
  for s in select * from jsonb_array_elements(sim) loop
    v_n := v_n + 1; v_uid := gen_random_uuid(); v_email := 'zz-dryrun-' || v_n || '@example.invalid';
    insert into auth.users (id, instance_id, aud, role, email) values (v_uid, '00000000-0000-0000-0000-000000000000', 'authenticated', 'authenticated', v_email);
    execute 'set local session_replication_role = replica';
    update user_profile set is_active = coalesce(not (s ? 'inactive'), true),
           role = coalesce(s ->> 'platform', role),
           tab_access = coalesce(s -> 'tabs', '[]'::jsonb),
           departments = coalesce(s -> 'depts', departments) where id = v_uid;
    execute 'set local session_replication_role = origin';
    if s ->> 'role' is not null then insert into functional_assignment (user_email, assigned_role) values (v_email, s ->> 'role'); end if;
    seats := seats || jsonb_build_array(jsonb_build_object('label', s ->> 'label', 'uid', v_uid::text, 'exp', s -> 'exp'));
  end loop;
  execute 'set local session_replication_role = origin';
  -- Mark and Javier exist on live as executive_director + platform admin but are INACTIVE (read 2026-11-28). Activating them here, inside
  -- this rolled-back batch only, shows what each executive seat would read on the day they are switched on.
  for r in select id, left(id::text, 8) u8 from user_profile where not is_active and id::text like any (array['1648296e%', 'd3010beb%']) loop
    execute 'set local session_replication_role = replica';
    update user_profile set is_active = true where id = r.id;
    execute 'set local session_replication_role = origin';
    seats := seats || jsonb_build_array(jsonb_build_object('label', format('REAL-INACTIVE %s executive_director (activated inside this rolled-back batch)', r.u8),
                                          'uid', r.id::text, 'exp', '[true,true,true,true,true]'::jsonb));
  end loop;

  select count(*) n, count(tax_id_type) tax, count(notes) notes, count(do_not_rehire) flag,
         count(do_not_rehire_reason) + count(do_not_rehire_by) + count(do_not_rehire_at) detail, count(email_bounce_count) bounce into base from public.staff;
  select string_agg(attnum || ':' || attname || ':' || format_type(atttypid, atttypmod), ',' order by attnum) into t_cols_b from pg_attribute where attrelid = 'public.staff_directory'::regclass and attnum > 0 and not attisdropped;
  select relacl::text into t_acl_b from pg_class where oid = 'public.staff_directory'::regclass;
  select md5(pg_get_viewdef('public.staff_directory'::regclass, true)) into t_md5_b;
  select count(*) into v_staff_b from public.staff;

  -- BEFORE snapshot
  for s in select * from jsonb_array_elements(seats) loop
    perform set_config('request.jwt.claims', json_build_object('sub', s ->> 'uid', 'role', 'authenticated')::text, true);
    perform set_config('role', 'authenticated', true);
    select count(*) n, count(tax_id_type) tax, count(notes) notes, count(do_not_rehire) flag,
           count(do_not_rehire_reason) + count(do_not_rehire_by) + count(do_not_rehire_at) detail, count(email_bounce_count) bounce into r from public.staff_directory;
    perform set_config('role', 'postgres', true);
    b := b || jsonb_build_object(s ->> 'label', jsonb_build_array(r.n, r.tax, r.notes, r.flag, r.detail, r.bounce));
  end loop;

  execute $mig$
create or replace function public.can_see_staff_tax_id_type()
returns boolean language sql stable security definer set search_path to 'public' as $fn$
  select public.has_finance_access()
      or public.batch_c_seat(array['app_manager','executive_director','accounting_manager','resident_services_coordinator'], array[]::text[]);
$fn$;

create or replace function public.can_see_staff_notes()
returns boolean language sql stable security definer set search_path to 'public' as $fn$
  select public.batch_c_seat(array['app_manager','executive_director','office_manager','compliance_manager','home_director'],
                             array['Workforce']);
$fn$;

create or replace function public.can_see_staff_dnr_flag()
returns boolean language sql stable security definer set search_path to 'public' as $fn$
  select public.batch_c_seat(array['app_manager','executive_director','office_manager','compliance_manager','home_director'],
                             array['Workforce','Workforce:scheduling','Workforce:timesheets','Workforce:staff-directory','Workforce:staff-data-health']);
$fn$;

create or replace function public.can_see_staff_dnr_detail()
returns boolean language sql stable security definer set search_path to 'public' as $fn$
  select public.batch_c_seat(array['app_manager','executive_director','office_manager','compliance_manager','home_director'],
                             array[]::text[]);
$fn$;

create or replace function public.can_see_staff_email_bounce()
returns boolean language sql stable security definer set search_path to 'public' as $fn$
  select public.batch_c_seat(array['app_manager','executive_director','office_manager','compliance_manager','home_director'],
                             array['Workforce','Workforce:scheduling','Workforce:timesheets','Workforce:unavailability','Workforce:timecard-approval',
                                   'Workforce:staff-directory','Workforce:staff-data-health']);
$fn$;

revoke all on function public.can_see_staff_tax_id_type() from public, anon;
revoke all on function public.can_see_staff_notes()       from public, anon;
revoke all on function public.can_see_staff_dnr_flag()    from public, anon;
revoke all on function public.can_see_staff_dnr_detail()  from public, anon;
revoke all on function public.can_see_staff_email_bounce() from public, anon;
grant execute on function public.can_see_staff_tax_id_type()  to authenticated, service_role;
grant execute on function public.can_see_staff_notes()        to authenticated, service_role;
grant execute on function public.can_see_staff_dnr_flag()     to authenticated, service_role;
grant execute on function public.can_see_staff_dnr_detail()   to authenticated, service_role;
grant execute on function public.can_see_staff_email_bounce() to authenticated, service_role;

create or replace view public.staff_directory as
select id, first_name, last_name, role, assigned_facility_id, status, pto_eligible,
       case when (select public.can_see_staff_tax_id_type()) then tax_id_type end                  as tax_id_type,
       contact_email, contact_phone, profile_image_url,
       case when (select public.can_see_staff_notes()) then notes end                              as notes,
       legacy_base44_id, created_at, updated_at, aka_names,
       needs_facility_assignment, esign_consent_at,
       case when (select public.can_see_staff_dnr_flag()) then do_not_rehire end                   as do_not_rehire,
       case when (select public.can_see_staff_dnr_detail()) then do_not_rehire_reason end         as do_not_rehire_reason,
       case when (select public.can_see_staff_dnr_detail()) then do_not_rehire_by end             as do_not_rehire_by,
       case when (select public.can_see_staff_dnr_detail()) then do_not_rehire_at end             as do_not_rehire_at,
       case when (select public.can_see_staff_email_bounce()) then email_bounced_at end            as email_bounced_at,
       case when (select public.can_see_staff_email_bounce()) then email_bounce_reason end         as email_bounce_reason,
       case when (select public.can_see_staff_email_bounce()) then email_bounce_detail end         as email_bounce_detail,
       case when (select public.can_see_staff_email_bounce()) then email_bounce_count end          as email_bounce_count,
       case when (select public.can_see_staff_email_bounce()) then email_last_bounce_at end        as email_last_bounce_at,
       case when (select public.can_see_staff_email_bounce()) then email_delivery_delayed_at end   as email_delivery_delayed_at,
       (pay_rate is not null)                                   as has_pay_rate,
       (coalesce(btrim(payment_method::text), '') <> '')        as has_payment_method,
       (coalesce(btrim(tax_id_last4::text), '') <> '')          as has_tax_id
  from public.staff;

do $chk$
declare n int; priv text;
begin
  select count(*) into n from pg_attribute where attrelid = 'public.staff_directory'::regclass and attnum > 0 and not attisdropped;
  if n <> 31 then raise exception 'staff_directory has % columns, expected 31', n; end if;
  select string_agg(p, ',' order by p) into priv
    from unnest(array['SELECT','INSERT','UPDATE','DELETE','TRUNCATE','REFERENCES','TRIGGER']) p
   where has_table_privilege('authenticated', 'public.staff_directory', p);
  if priv is distinct from 'SELECT' then raise exception 'authenticated holds % on staff_directory, expected SELECT only', priv; end if;
  if has_table_privilege('anon', 'public.staff_directory', 'SELECT') then raise exception 'anon can read staff_directory'; end if;
end
$chk$;
  $mig$;

  select string_agg(attnum || ':' || attname || ':' || format_type(atttypid, atttypmod), ',' order by attnum) into t_cols_a from pg_attribute where attrelid = 'public.staff_directory'::regclass and attnum > 0 and not attisdropped;
  select relacl::text into t_acl_a from pg_class where oid = 'public.staff_directory'::regclass;
  select md5(pg_get_viewdef('public.staff_directory'::regclass, true)) into t_md5_a;
  select count(*) into v_staff_a from public.staff;

  -- AFTER snapshot, per seat, against the expectation
  for s in select * from jsonb_array_elements(seats) loop
    perform set_config('request.jwt.claims', json_build_object('sub', s ->> 'uid', 'role', 'authenticated')::text, true);
    perform set_config('role', 'authenticated', true);
    select count(*) n, count(tax_id_type) tax, count(notes) notes, count(do_not_rehire) flag,
           count(do_not_rehire_reason) + count(do_not_rehire_by) + count(do_not_rehire_at) detail, count(email_bounce_count) bounce into r from public.staff_directory;
    perform set_config('role', 'postgres', true);
    a := a || jsonb_build_object(s ->> 'label', jsonb_build_array(r.n, r.tax, r.notes, r.flag, r.detail, r.bounce));
    v_exp := s -> 'exp';
    v_lines := v_lines || format(E'\n%-62s rows %s>%s', s ->> 'label', b -> (s ->> 'label') -> 0, r.n);
    -- every seat saw everything before (the defect), and loses no row after
    if (b -> (s ->> 'label')) = jsonb_build_array(base.n, base.tax, base.notes, base.flag, base.detail, base.bounce) then v_pass := v_pass + 1;
    else v_fail := v_fail + 1; v_fails := v_fails || format(' FAIL before-state of [%s] was %s;', s ->> 'label', b -> (s ->> 'label')); end if;
    if r.n = base.n then v_pass := v_pass + 1; else v_fail := v_fail + 1; v_fails := v_fails || format(' FAIL [%s] lost rows;', s ->> 'label'); end if;
    for i in 1..5 loop
      v_lines := v_lines || format(' | %s %s>%s', grp[i], (b -> (s ->> 'label') -> i)::text,
                    (case i when 1 then r.tax when 2 then r.notes when 3 then r.flag when 4 then r.detail else r.bounce end)::text);
      if jsonb_typeof(v_exp) = 'array' then
        if (case i when 1 then r.tax when 2 then r.notes when 3 then r.flag when 4 then r.detail else r.bounce end)
             = (case when (v_exp -> (i - 1))::boolean then (case i when 1 then base.tax when 2 then base.notes when 3 then base.flag when 4 then base.detail else base.bounce end) else 0 end)
        then v_pass := v_pass + 1; else v_fail := v_fail + 1; v_fails := v_fails || format(' FAIL [%s] %s;', s ->> 'label', grp[i]); end if;
      end if;
    end loop;
    if jsonb_typeof(v_exp) <> 'array' then v_lines := v_lines || ' | NO EXPECTATION (login not in the owner-approved list)'; v_fail := v_fail + 1; v_fails := v_fails || format(' FAIL no expectation for [%s];', s ->> 'label'); end if;
  end loop;

  -- structure
  if t_md5_b = '8dd24d1b4615ff40529b4a0eeb832270' then v_pass := v_pass + 1; else v_fail := v_fail + 1; v_fails := v_fails || ' FAIL live view was not the committed one before;'; end if;
  if t_md5_a <> t_md5_b then v_pass := v_pass + 1; else v_fail := v_fail + 1; v_fails := v_fails || ' FAIL view unchanged by migration;'; end if;
  if t_cols_a = t_cols_b then v_pass := v_pass + 1; else v_fail := v_fail + 1; v_fails := v_fails || ' FAIL columns changed;'; end if;
  if t_acl_a = t_acl_b then v_pass := v_pass + 1; else v_fail := v_fail + 1; v_fails := v_fails || ' FAIL ACL changed;'; end if;
  if v_staff_a = v_staff_b then v_pass := v_pass + 1; else v_fail := v_fail + 1; v_fails := v_fails || ' FAIL staff row count changed;'; end if;
  perform set_config('role', 'anon', true);
  v_state := 'none';
  begin perform count(*) from public.staff_directory; exception when others then v_state := sqlstate; end;
  perform set_config('role', 'postgres', true);
  if v_state = '42501' then v_pass := v_pass + 1; else v_fail := v_fail + 1; v_fails := v_fails || format(' FAIL anon read state=%s;', v_state); end if;
  for i in 1..5 loop
    if not has_function_privilege('anon', (array['can_see_staff_tax_id_type','can_see_staff_notes','can_see_staff_dnr_flag','can_see_staff_dnr_detail','can_see_staff_email_bounce'])[i] || '()', 'execute')
       and has_function_privilege('authenticated', (array['can_see_staff_tax_id_type','can_see_staff_notes','can_see_staff_dnr_flag','can_see_staff_dnr_detail','can_see_staff_email_bounce'])[i] || '()', 'execute')
    then v_pass := v_pass + 1; else v_fail := v_fail + 1; v_fails := v_fails || format(' FAIL gate function %s privileges;', i); end if;
  end loop;

  -- per-cell proof on ONE seeded row (all twelve gated columns carry a value; triggers off; rolled back with the batch)
  execute 'set local session_replication_role = replica';
  insert into public.staff (id, first_name, last_name, tax_id_type, notes, do_not_rehire, do_not_rehire_reason, do_not_rehire_by, do_not_rehire_at,
         email_bounced_at, email_bounce_reason, email_bounce_detail, email_bounce_count, email_last_bounce_at, email_delivery_delayed_at)
  values (seed, 'ZZDryrun', 'Seed', 'ein', 'seed note', true, 'seed reason', gen_random_uuid(), now(), now(), 'seed', 'seed detail', 3, now(), now());
  execute 'set local session_replication_role = origin';
  for s in select * from jsonb_array_elements(seats) loop
    if jsonb_typeof(s -> 'exp') <> 'array' then continue; end if;
    perform set_config('request.jwt.claims', json_build_object('sub', s ->> 'uid', 'role', 'authenticated')::text, true);
    perform set_config('role', 'authenticated', true);
    select to_jsonb(d) into j from public.staff_directory d where d.id = seed;
    perform set_config('role', 'postgres', true);
    v_bits := pg_temp.bits(j);
    v_ebits := (case when (s -> 'exp' -> 0)::boolean then '1' else '0' end) || (case when (s -> 'exp' -> 1)::boolean then '1' else '0' end)
            || (case when (s -> 'exp' -> 2)::boolean then '1' else '0' end)
            || repeat(case when (s -> 'exp' -> 3)::boolean then '1' else '0' end, 3) || repeat(case when (s -> 'exp' -> 4)::boolean then '1' else '0' end, 6);
    if v_bits = v_ebits then v_pass := v_pass + 1; else v_fail := v_fail + 1; v_fails := v_fails || format(' FAIL [%s] 12-cell read %s expected %s;', s ->> 'label', v_bits, v_ebits); end if;
  end loop;
  -- ACL read-back of the five new functions
  foreach f in array array['can_see_staff_tax_id_type','can_see_staff_notes','can_see_staff_dnr_flag','can_see_staff_dnr_detail','can_see_staff_email_bounce'] loop
    if not exists (select 1 from pg_proc p, aclexplode(p.proacl) a where p.oid = ('public.' || f || '()')::regprocedure and a.grantee = 0)
       and not exists (select 1 from pg_proc p, aclexplode(p.proacl) a where p.oid = ('public.' || f || '()')::regprocedure and a.grantee = 'anon'::regrole)
       and (select array_agg(distinct a.grantee::regrole::text order by a.grantee::regrole::text) from pg_proc p, aclexplode(p.proacl) a where p.oid = ('public.' || f || '()')::regprocedure)
           = array['authenticated','postgres','service_role']
       and not exists (select 1 from pg_proc p, aclexplode(p.proacl) a where p.oid = ('public.' || f || '()')::regprocedure and a.privilege_type <> 'EXECUTE')
       and not has_function_privilege('anon', 'public.' || f || '()', 'execute')
    then v_pass := v_pass + 1; else v_fail := v_fail + 1; v_fails := v_fails || format(' FAIL ACL read-back of %s (PUBLIC/anon grantee or unexpected grantee/privilege);', f); end if;
  end loop;

  raise exception 'STAFF-DIRECTORY-VISIBILITY DRY RUN: pass=% fail=% | base rows=% tax=% notes=% flag=% detail=% bounce=% | view md5 % -> % | %',
    v_pass, v_fail, base.n, base.tax, base.notes, base.flag, base.detail, base.bounce, t_md5_b, t_md5_a,
    case when v_fail = 0 then 'ALL PASS' else v_fails end || E'\n' || v_lines;
end
$dry$;
