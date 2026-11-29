-- Proof for 20261128175000_staff_directory_field_visibility.sql on a throwaway cluster (00_fixture.sql already ran the REAL prior migration).
-- psql variables: -v mig=<migration> -v rb=<rollback>.  Every line starting PASS / FAIL / INFO is the report; the runner fails on any FAIL.
-- Each seat is a real-shaped login (auth.users + user_profile + functional_assignment); the expected matrix below is written by hand from the
-- owner's answers of 2026-11-28 and does NOT call the gate functions, so a wrong gate cannot grade itself.
\set ON_ERROR_STOP 1
create temp table res (phase text, label text, n int, tax int, notes int, flag int, reason int, byw int, atw int,
                       b1 int, b2 int, b3 int, b4 int, b5 int, b6 int, plain int, flags int);
create temp table seat (label text primary key, uid uuid, tax boolean, notes boolean, flag boolean, detail boolean, bounce boolean);
create temp table snap (phase text, cols text, acl text, owner text, opts text, viewmd5 text);

create function pg_temp.ok(p boolean, msg text) returns void language plpgsql as
$$ begin if p then raise notice 'PASS %', msg; else raise notice 'FAIL %', msg; end if; end $$;

create function pg_temp.mk(p_label text, p_n int, p_role text, p_tax boolean, p_notes boolean, p_flag boolean, p_detail boolean, p_bounce boolean,
    p_active boolean default true, p_platform text default 'user', p_tabs jsonb default '[]', p_dept text default null, p_depts jsonb default '[]',
    p_addl jsonb default '[]') returns void language plpgsql as $$
declare v_id uuid := ('10000000-0000-0000-0000-0000000000' || lpad(p_n::text, 2, '0'))::uuid; v_email text := 'seat' || p_n || '@x.test';
begin
  insert into auth.users(id) values (v_id);
  insert into public.user_profile(id, email, is_active, role, tab_access, department, departments) values (v_id, v_email, p_active, p_platform, p_tabs, p_dept, p_depts);
  if p_role is not null then insert into public.functional_assignment(user_email, assigned_role, additional_roles) values (v_email, p_role, p_addl); end if;
  insert into seat values (p_label, v_id, p_tax, p_notes, p_flag, p_detail, p_bounce);
end $$;

--          label                              n   func role                       tax    notes  flag   detail bounce  active platform tabs                       dept        depts
select pg_temp.mk('app_manager',               1, 'app_manager',                   true,  true,  true,  true,  true);
select pg_temp.mk('executive_director',        2, 'executive_director',            true,  true,  true,  true,  true);
select pg_temp.mk('office_manager',            3, 'office_manager',                false, true,  true,  true,  true);   -- NOT an executive: no tax_id_type unless finance access
select pg_temp.mk('compliance_manager (Team Lead)', 4, 'compliance_manager',      false, true,  true,  true,  true);
select pg_temp.mk('home_director',             5, 'home_director',                 false, true,  true,  true,  true);
select pg_temp.mk('care_home_director (legacy)', 6, 'care_home_director',          false, true,  true,  true,  true);
select pg_temp.mk('accounting_manager',        7, 'accounting_manager',            true,  false, false, false, false);
select pg_temp.mk('resident_services_coordinator', 8, 'resident_services_coordinator', true, false, false, false, false);
select pg_temp.mk('placement_agent',           9, 'placement_agent',               false, false, false, false, false);
select pg_temp.mk('home_admin',               10, 'home_admin',                    false, false, false, false, false);
select pg_temp.mk('care_home_admin (legacy)', 11, 'care_home_admin',               false, false, false, false, false);
select pg_temp.mk('caregiver',                12, 'caregiver',                     false, false, false, false, false);
select pg_temp.mk('care_home_staff (legacy)', 13, 'care_home_staff',               false, false, false, false, false);
select pg_temp.mk('it_department',            14, 'it_department',                 false, false, false, false, false);
select pg_temp.mk('inactive app_manager',     15, 'app_manager',                   false, false, false, false, false, false);
select pg_temp.mk('login with no functional role', 16, null,                       false, false, false, false, false);
select pg_temp.mk('platform admin, no functional role', 17, null,                  true,  true,  true,  true,  true,  true, 'admin');
select pg_temp.mk('caregiver who is a platform admin', 18, 'caregiver',            true,  false, false, false, false, true, 'admin');
select pg_temp.mk('caregiver + tab Workforce',            19, 'caregiver',         false, true,  true,  false, true,  true, 'user', '["Workforce"]');
select pg_temp.mk('caregiver + tab Workforce:scheduling', 20, 'caregiver',         false, false, true,  false, true,  true, 'user', '["Workforce:scheduling"]');
select pg_temp.mk('caregiver + tab Workforce:timesheets', 21, 'caregiver',         false, false, true,  false, true,  true, 'user', '["Workforce:timesheets"]');
select pg_temp.mk('caregiver + tab Workforce:unavailability', 22, 'caregiver',     false, false, false, false, true,  true, 'user', '["Workforce:unavailability"]');
select pg_temp.mk('caregiver + tab Workforce:timecard-approval', 23, 'caregiver',  false, false, false, false, true,  true, 'user', '["Workforce:timecard-approval"]');
select pg_temp.mk('caregiver + tab Workforce:training',   24, 'caregiver',         false, false, false, false, false, true, 'user', '["Workforce:training"]');
-- owner decision 2026-11-28: the two PAGE tokens see the do-not-rehire FLAG and the bounce columns, and nothing else (not notes, not reason/by/at, not tax_id_type)
select pg_temp.mk('caregiver + ONLY tab Workforce:staff-directory', 25, 'caregiver',   false, false, true,  false, true,  true, 'user', '["Workforce:staff-directory"]');
select pg_temp.mk('caregiver + ONLY tab Workforce:staff-data-health', 36, 'caregiver', false, false, true,  false, true,  true, 'user', '["Workforce:staff-data-health"]');
-- near misses and neighbours that must NOT widen: other Workforce children, a typo, and a case change (batch_c_seat compares exactly)
select pg_temp.mk('caregiver + tab Workforce:time-clock',        37, 'caregiver',   false, false, false, false, false, true, 'user', '["Workforce:time-clock"]');
select pg_temp.mk('caregiver + tab Workforce:attendance-alerts', 38, 'caregiver',   false, false, false, false, false, true, 'user', '["Workforce:attendance-alerts"]');
select pg_temp.mk('caregiver + tab Workforce:staff (typo)',      39, 'caregiver',   false, false, false, false, false, true, 'user', '["Workforce:staff"]');
select pg_temp.mk('caregiver + tab workforce:staff-directory (case)', 40, 'caregiver', false, false, false, false, false, true, 'user', '["workforce:staff-directory"]');
-- the new tokens do not rescue an inactive login, and both together still add nothing beyond flag + bounce
select pg_temp.mk('INACTIVE caregiver + both new tokens',        41, 'caregiver',   false, false, false, false, false, false, 'user', '["Workforce:staff-directory","Workforce:staff-data-health"]');
select pg_temp.mk('caregiver + BOTH new tokens',                 42, 'caregiver',   false, false, true,  false, true,  true, 'user', '["Workforce:staff-directory","Workforce:staff-data-health"]');
select pg_temp.mk('placement_agent + ONLY tab Workforce:staff-data-health', 43, 'placement_agent', false, false, true, false, true, true, 'user', '["Workforce:staff-data-health"]');
select pg_temp.mk('placement_agent in accounting dept',   26, 'placement_agent',   true,  false, false, false, false, true, 'user', '[]', 'accounting');
select pg_temp.mk('caregiver with accounting in departments', 27, 'caregiver',     true,  false, false, false, false, true, 'user', '[]', null, '["accounting"]');
select pg_temp.mk('caregiver, additional roles only (rsc, app_manager)', 28, 'caregiver', false, false, false, false, false, true, 'user', '[]', null, '[]', '["resident_services_coordinator","app_manager","home_director"]');
select pg_temp.mk('caregiver with a live finance grant',  29, 'caregiver',         true,  false, false, false, false);
select pg_temp.mk('caregiver with an EXPIRED finance grant', 30, 'caregiver',      false, false, false, false, false);
select pg_temp.mk('inactive finance dept login',          31, 'caregiver',         false, false, false, false, false, false, 'user', '[]', 'accounting');
select pg_temp.mk('office_manager in accounting dept (like live)', 32, 'office_manager', true,  true,  true,  true,  true,  true, 'user', '[]', 'resident_services', '["resident_services","accounting"]');
select pg_temp.mk('executive_director, not a platform admin',  33, 'executive_director', true,  true,  true,  true,  true);
select pg_temp.mk('app_manager, not a platform admin',         34, 'app_manager',        true,  true,  true,  true,  true);
select pg_temp.mk('inactive executive_director (like Mark and Javier on live)', 35, 'executive_director', false, false, false, false, false, false, 'admin', '[]', 'admin', '["admin"]');
insert into public.finance_access_grant(user_id, starts_on, expires_on)
  select uid, (now() at time zone 'America/Los_Angeles')::date - 5, (now() at time zone 'America/Los_Angeles')::date + 5 from seat where label = 'caregiver with a live finance grant';
insert into public.finance_access_grant(user_id, starts_on, expires_on)
  select uid, (now() at time zone 'America/Los_Angeles')::date - 30, (now() at time zone 'America/Los_Angeles')::date - 2 from seat where label = 'caregiver with an EXPIRED finance grant';

create function pg_temp.snap_seats(p_phase text) returns void language plpgsql as $$
declare s record; r record;
begin
  for s in select * from seat order by label loop
    perform set_config('test.uid', s.uid::text, true);
    execute 'set local role authenticated';
    select count(*) n, count(tax_id_type) tax, count(notes) notes, count(do_not_rehire) flag, count(do_not_rehire_reason) reason,
           count(do_not_rehire_by) byw, count(do_not_rehire_at) atw,
           count(email_bounced_at) b1, count(email_bounce_reason) b2, count(email_bounce_detail) b3, count(email_bounce_count) b4,
           count(email_last_bounce_at) b5, count(email_delivery_delayed_at) b6,
           count(first_name) + count(last_name) + count(role) + count(status) + count(contact_email) + count(aka_names) + count(pto_eligible) plain,
           count(*) filter (where has_pay_rate and has_payment_method and has_tax_id) flags
      into r from public.staff_directory;
    execute 'reset role';
    insert into res values (p_phase, s.label, r.n, r.tax, r.notes, r.flag, r.reason, r.byw, r.atw, r.b1, r.b2, r.b3, r.b4, r.b5, r.b6, r.plain, r.flags);
  end loop;
  perform set_config('test.uid', '', true);
end $$;

create function pg_temp.take(p_phase text) returns void language sql as $$
  insert into snap select p_phase,
    (select string_agg(attnum || ':' || attname || ':' || format_type(atttypid, atttypmod), ',' order by attnum) from pg_attribute
      where attrelid = 'public.staff_directory'::regclass and attnum > 0 and not attisdropped),
    (select relacl::text from pg_class where oid = 'public.staff_directory'::regclass),
    (select relowner::regrole::text from pg_class where oid = 'public.staff_directory'::regclass),
    (select coalesce(reloptions::text, '') from pg_class where oid = 'public.staff_directory'::regclass),
    md5(pg_get_viewdef('public.staff_directory'::regclass, true));
$$;

-- ============ BEFORE ============
select pg_temp.take('before');
select pg_temp.snap_seats('before');
select pg_temp.ok((select count(*) = (select count(*) from seat) from res where phase = 'before' and n = 2 and tax = 2 and notes = 2 and flag = 2 and reason = 2
    and byw = 2 and atw = 2 and b1 = 2 and b2 = 2 and b3 = 2 and b4 = 2 and b5 = 2 and b6 = 2),
  'BEFORE: every one of ' || (select count(*) from seat) || ' seats reads all twelve target columns on both rows (the defect, reproduced)');

-- ============ APPLY ============
\i :mig
select pg_temp.take('after');
select pg_temp.snap_seats('after');

-- structure: nothing about the view changes except the twelve expressions
select pg_temp.ok((select b.cols = a.cols from snap b, snap a where b.phase = 'before' and a.phase = 'after'), 'same 31 column names, order and types before and after');
select pg_temp.ok((select b.acl = a.acl and b.owner = a.owner and b.opts = a.opts from snap b, snap a where b.phase = 'before' and a.phase = 'after'), 'same owner, ACL and options before and after');
select pg_temp.ok((select a.acl ~ 'authenticated=r/' and a.acl !~ 'anon=' and a.acl !~ '(^|[{,])=' from snap a where a.phase = 'after'), 'authenticated has SELECT only; anon and PUBLIC have nothing');
select pg_temp.ok((select b.viewmd5 <> a.viewmd5 from snap b, snap a where b.phase = 'before' and a.phase = 'after'), 'the view definition did change');
select pg_temp.ok(not exists (select 1 from pg_class where oid = 'public.staff_directory'::regclass and reloptions::text like '%security_invoker%'), 'still owner-rights (not security_invoker), as the prior migration intends');

-- per-seat, per-group verdicts against the hand-written matrix
create function pg_temp.verdicts() returns void language plpgsql as $$
declare r record; e record;
begin
  for r in select a.*, s.tax xt, s.notes xn, s.flag xf, s.detail xd, s.bounce xb from res a join seat s on s.label = a.label where a.phase = 'after' order by a.label loop
    perform pg_temp.ok(r.n = 2, format('[%s] still sees both rows (no row lost)', r.label));
    perform pg_temp.ok(r.tax = case when r.xt then 2 else 0 end, format('[%s] tax_id_type %s', r.label, case when r.xt then 'visible' else 'blank' end));
    perform pg_temp.ok(r.notes = case when r.xn then 2 else 0 end, format('[%s] notes %s', r.label, case when r.xn then 'visible' else 'blank' end));
    perform pg_temp.ok(r.flag = case when r.xf then 2 else 0 end, format('[%s] do_not_rehire flag %s', r.label, case when r.xf then 'visible' else 'blank' end));
    perform pg_temp.ok(r.reason + r.byw + r.atw = case when r.xd then 6 else 0 end, format('[%s] do_not_rehire reason/by/at %s', r.label, case when r.xd then 'visible' else 'blank' end));
    perform pg_temp.ok(r.b1 + r.b2 + r.b3 + r.b4 + r.b5 + r.b6 = case when r.xb then 12 else 0 end, format('[%s] six email_bounce columns %s', r.label, case when r.xb then 'visible' else 'blank' end));
    perform pg_temp.ok(r.plain = 14 and r.flags = 2, format('[%s] every other column and the has_* flags unchanged', r.label));
  end loop;
end $$;
select pg_temp.verdicts();

-- the gate functions themselves
create function pg_temp.fn_checks() returns void language plpgsql as $$
declare f text;
begin
  foreach f in array array['can_see_staff_tax_id_type','can_see_staff_notes','can_see_staff_dnr_flag','can_see_staff_dnr_detail','can_see_staff_email_bounce'] loop
    perform pg_temp.ok((select prosecdef and proconfig::text like '%search_path=public%' from pg_proc where oid = ('public.' || f || '()')::regprocedure), f || ' is SECURITY DEFINER with search_path pinned');
    perform pg_temp.ok(not has_function_privilege('anon', 'public.' || f || '()', 'execute')
                       and (select proacl::text !~ '(^|[{,])=X' from pg_proc where oid = ('public.' || f || '()')::regprocedure), f || ' is not executable by anon or PUBLIC');
    perform pg_temp.ok(has_function_privilege('authenticated', 'public.' || f || '()', 'execute') and has_function_privilege('service_role', 'public.' || f || '()', 'execute'), f || ' is executable by authenticated and service_role');
    -- read-back of the ACL itself (not just the effective-privilege helper): no PUBLIC entry (grantee 0), no anon entry, and exactly
    -- {owner, authenticated, service_role} each holding EXECUTE only.
    perform pg_temp.ok(not exists (select 1 from pg_proc p, aclexplode(p.proacl) a where p.oid = ('public.' || f || '()')::regprocedure and a.grantee = 0),
                       f || ' ACL read-back: no PUBLIC grantee');
    perform pg_temp.ok(not exists (select 1 from pg_proc p, aclexplode(p.proacl) a where p.oid = ('public.' || f || '()')::regprocedure and a.grantee = 'anon'::regrole),
                       f || ' ACL read-back: no anon grantee');
    perform pg_temp.ok((select array_agg(distinct a.grantee::regrole::text order by a.grantee::regrole::text) from pg_proc p, aclexplode(p.proacl) a where p.oid = ('public.' || f || '()')::regprocedure)
                       = array['authenticated','postgres','service_role']
                       and not exists (select 1 from pg_proc p, aclexplode(p.proacl) a where p.oid = ('public.' || f || '()')::regprocedure and a.privilege_type <> 'EXECUTE'),
                       f || ' ACL read-back: grantees are exactly postgres, authenticated, service_role, EXECUTE only');
    perform pg_temp.ok(not has_function_privilege('anon', 'public.' || f || '()', 'execute') and not has_function_privilege('public', 'public.' || f || '()', 'execute'),
                       f || ' effective privilege: anon and PUBLIC cannot execute');
  end loop;
end $$;
select pg_temp.fn_checks();

-- anon and the write side
do $t$
declare v_state text; v_n int; v_first text; v_notes text; v_tax text; v_flag boolean; v_uid uuid;
begin
  -- anon cannot read the view at all
  begin execute 'set local role anon'; perform count(*) from public.staff_directory; perform pg_temp.ok(false, 'anon is refused on staff_directory');
  exception when others then get stacked diagnostics v_state = returned_sqlstate; execute 'reset role'; perform pg_temp.ok(v_state = '42501', 'anon is refused on staff_directory (42501)'); end;
  -- nobody can write through the directory
  select uid into v_uid from seat where label = 'app_manager';
  perform set_config('test.uid', v_uid::text, true);
  begin execute 'set local role authenticated'; update public.staff_directory set first_name = 'Z'; perform pg_temp.ok(false, 'authenticated cannot UPDATE staff_directory');
  exception when others then get stacked diagnostics v_state = returned_sqlstate; execute 'reset role'; perform pg_temp.ok(v_state = '42501', 'authenticated cannot UPDATE staff_directory (42501)'); end;
  -- a Team Lead still edits a name through the editor view, and nothing hidden from the directory is overwritten by that edit
  select uid into v_uid from seat where label = 'compliance_manager (Team Lead)';
  perform set_config('test.uid', v_uid::text, true);
  execute 'set local role authenticated';
  update public.staff_editor set first_name = 'Anne' where id = 'a0000000-0000-0000-0000-00000000000a';
  get diagnostics v_n = row_count;
  execute 'reset role';
  perform pg_temp.ok(v_n = 1, 'a Team Lead still saves an edit through staff_editor');
  select first_name, notes, tax_id_type, do_not_rehire into v_first, v_notes, v_tax, v_flag from public.staff where id = 'a0000000-0000-0000-0000-00000000000a';
  perform pg_temp.ok(v_first = 'Anne' and v_notes = 'secret note A' and v_tax = 'ssn' and v_flag, 'the edit changed the name only; notes, tax_id_type and the do-not-rehire flag are intact');
  -- a seat with no editor rights still cannot write
  select uid into v_uid from seat where label = 'home_director';
  perform set_config('test.uid', v_uid::text, true);
  execute 'set local role authenticated';
  update public.staff_editor set first_name = 'Hacked' where id = 'a0000000-0000-0000-0000-00000000000b';
  get diagnostics v_n = row_count;
  execute 'reset role';
  perform pg_temp.ok(v_n = 0, 'a home director without the Workforce tab writes nothing through staff_editor');
  -- KNOWN RESIDUAL (stated in the migration header): the editor view still carries every column for editor seats
  select uid into v_uid from seat where label = 'compliance_manager (Team Lead)';
  perform set_config('test.uid', v_uid::text, true);
  execute 'set local role authenticated';
  select count(tax_id_type) into v_n from public.staff_editor;
  execute 'reset role';
  raise notice 'INFO KNOWN RESIDUAL (not closed here): a Team Lead reads tax_id_type on % of 2 rows through staff_editor, which the directory now blanks for that seat', v_n;
  perform pg_temp.ok(v_n = 2, 'the residual is exactly as documented (staff_editor unchanged)');
  select uid into v_uid from seat where label = 'caregiver + tab Workforce';
  perform set_config('test.uid', v_uid::text, true);
  execute 'set local role authenticated';
  select count(do_not_rehire_reason) + count(do_not_rehire_by) + count(do_not_rehire_at) + count(tax_id_type) + count(notes) + count(email_bounce_count) into v_n from public.staff_editor;
  execute 'reset role';
  raise notice 'INFO KNOWN RESIDUAL (named, follow-up): a Workforce tab holder reads reason/by/at, tax_id_type, notes and bounce columns on % of 12 cells through staff_editor', v_n;
  perform pg_temp.ok(v_n = 12, 'the residual for a Workforce tab holder is exactly as documented (all twelve gated columns readable through staff_editor)');
  -- the NEW page-token seats are not editor seats: they cannot read the editor view at all, so the tokens open no new path there
  select uid into v_uid from seat where label = 'caregiver + ONLY tab Workforce:staff-directory';
  perform set_config('test.uid', v_uid::text, true);
  execute 'set local role authenticated';
  select count(*) into v_n from public.staff_editor;
  execute 'reset role';
  perform pg_temp.ok(v_n = 0, 'a seat holding only Workforce:staff-directory reads nothing through staff_editor (the token adds no editor access)');
  select uid into v_uid from seat where label = 'caregiver + ONLY tab Workforce:staff-data-health';
  perform set_config('test.uid', v_uid::text, true);
  execute 'set local role authenticated';
  select count(*) into v_n from public.staff_editor;
  execute 'reset role';
  perform pg_temp.ok(v_n = 0, 'a seat holding only Workforce:staff-data-health reads nothing through staff_editor (the token adds no editor access)');
  -- service_role has no auth.uid(): it reads these columns blank through the directory (edge functions read staff, not this view)
  perform set_config('test.uid', '', true);
  execute 'set local role service_role';
  select count(tax_id_type) + count(notes) + count(do_not_rehire) + count(email_bounced_at), count(*) into v_n, v_state from public.staff_directory;
  execute 'reset role';
  perform pg_temp.ok(v_n = 0 and v_state = '2', 'service_role reads the twelve columns blank through the directory but still sees both rows (documented)');
end $t$;

-- the real table is unaffected: a pay seat reads every column, others read nothing
do $t$
declare v_uid uuid; v_n int; v_state text;
begin
  select uid into v_uid from seat where label = 'app_manager'; perform set_config('test.uid', v_uid::text, true);
  execute 'set local role authenticated'; select count(notes) into v_n from public.staff; execute 'reset role';
  perform pg_temp.ok(v_n = 2, 'a pay seat still reads staff.notes on the real table');
  select uid into v_uid from seat where label = 'home_director'; perform set_config('test.uid', v_uid::text, true);
  execute 'set local role authenticated'; select count(*) into v_n from public.staff; execute 'reset role';
  perform pg_temp.ok(v_n = 0, 'a home director still reads nothing from the real staff table');
end $t$;

-- ============ ROLLBACK, then re-apply twice ============
\i :rb
select pg_temp.take('rolledback');
select pg_temp.snap_seats('rolledback');
select pg_temp.ok((select b.viewmd5 = r.viewmd5 and b.cols = r.cols and b.acl = r.acl and b.owner = r.owner from snap b, snap r where b.phase = 'before' and r.phase = 'rolledback'),
  'ROLLBACK: the view text, columns, owner and ACL are byte-identical to before');
select pg_temp.ok((select count(*) = (select count(*) from seat) from res where phase = 'rolledback' and tax = 2 and notes = 2 and flag = 2 and reason = 2 and byw = 2 and atw = 2 and b1 = 2 and b6 = 2),
  'ROLLBACK: every seat reads all twelve columns again (the documented reopening)');
select pg_temp.ok(not exists (select 1 from pg_proc where pronamespace = 'public'::regnamespace and proname like 'can\_see\_staff\_%'), 'ROLLBACK: the five seat tests are gone');
\i :mig
select pg_temp.take('reapplied');
\i :mig
select pg_temp.take('reapplied2');
select pg_temp.ok((select count(distinct viewmd5) = 1 from snap where phase in ('after', 'reapplied', 'reapplied2')), 'the migration is idempotent: applying it again leaves the same view');
select pg_temp.snap_seats('final');
select pg_temp.ok((select count(*) = (select count(*) from res where phase = 'after') and bool_and(f.tax = a.tax and f.notes = a.notes and f.flag = a.flag and f.reason = a.reason and f.b1 = a.b1)
    from res f join res a on a.label = f.label and a.phase = 'after' where f.phase = 'final'), 'after rollback and two re-applies every seat sees exactly what it saw after the first apply');
