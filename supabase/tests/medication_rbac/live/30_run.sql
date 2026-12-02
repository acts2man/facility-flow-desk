-- LIVE DRY RUN, part 3 of 4: the run. Always ends in ONE planned error (SQLSTATE P0777) whose text starts
--   "MEDICATION-RBAC LIVE DRY RUN FINISHED CORRECTLY (rolled back, nothing persisted)".
-- This text does NOT raise the error itself: it stores the report in rbac_report and the bootstrap raises it (a short error context).
-- Any other ending means something stopped it; every ending rolls the whole batch back (see the commit guard in part 0).
do $run$
declare
  pool_ids uuid[]; pool_em text[]; npool int; nlogin int; npass int; i int; p int; nrun int; rec record;
  f1 uuid; f2 uuid; hn1 text; hn2 text; r1 uuid; r2 uuid; r3 uuid; r3_kind text;
  rep text := ''; v text; q text; rq text; qs int; qe int; p15 int; ln int;
begin
  -- A. Read-only: who to borrow, which two homes, which residents. (The 7 logins with no functional role are NOT in the pool.)
  select array_agg(id order by created_at, id), array_agg(email order by created_at, id) into pool_ids, pool_em from (
    select up.id, up.email, up.created_at from public.user_profile up
     where coalesce(up.is_active, false) and up.email is not null and up.role is distinct from 'admin' and up.id <> '41e48971-5109-4b7f-b81c-02177f6cf06a'
       and exists (select 1 from public.functional_assignment f where lower(f.user_email) = lower(up.email) and f.assigned_role is not null)
       and not exists (select 1 from public.functional_assignment f where lower(f.user_email) = lower(up.email) and f.assigned_role = 'app_manager')) s;
  npool := coalesce(cardinality(pool_ids), 0);
  if npool < 5 then raise exception 'MEDICATION-RBAC STOP: only % borrowable logins', npool; end if;

  select facility_id, home_number into f1, hn1 from (
    select distinct rm.facility_id, f.home_number from public.resident r join public.assignment a on a.resident_id = r.id and a.status = 'active'
      join public.bed b on b.id = a.bed_id join public.room rm on rm.id = b.room_id
      join public.facility f on f.id = rm.facility_id and f.facility_type = 'main' and f.status = 'active' and f.home_number ~ '^\d+$'
     where r.status = 'active' and coalesce(r.is_soft_deleted, false) = false) h order by home_number::int asc limit 1;
  select facility_id, home_number into f2, hn2 from (
    select distinct rm.facility_id, f.home_number from public.resident r join public.assignment a on a.resident_id = r.id and a.status = 'active'
      join public.bed b on b.id = a.bed_id join public.room rm on rm.id = b.room_id
      join public.facility f on f.id = rm.facility_id and f.facility_type = 'main' and f.status = 'active' and f.home_number ~ '^\d+$'
     where r.status = 'active' and coalesce(r.is_soft_deleted, false) = false) h order by home_number::int desc limit 1;
  if f1 is null or f2 is null or f1 = f2 then raise exception 'MEDICATION-RBAC STOP: could not find two different real homes with an active resident'; end if;
  select r.id into r1 from public.resident r join public.assignment a on a.resident_id = r.id and a.status = 'active' join public.bed b on b.id = a.bed_id join public.room rm on rm.id = b.room_id
   where rm.facility_id = f1 and r.status = 'active' and coalesce(r.is_soft_deleted, false) = false order by r.id limit 1;
  select r.id into r2 from public.resident r join public.assignment a on a.resident_id = r.id and a.status = 'active' join public.bed b on b.id = a.bed_id join public.room rm on rm.id = b.room_id
   where rm.facility_id = f2 and r.status = 'active' and coalesce(r.is_soft_deleted, false) = false order by r.id limit 1;
  -- r3: a REAL resident with no active assignment (any status), else a random id (medication.resident_id has no foreign key)
  select r.id into r3 from public.resident r where not exists (select 1 from public.assignment a where a.resident_id = r.id and a.status = 'active') order by r.id limit 1;
  r3_kind := case when r3 is null then 'random id (no real unplaced resident found)' else 'real resident with no active assignment' end;
  if r3 is null then r3 := gen_random_uuid(); end if;
  if r1 is null or r2 is null then raise exception 'MEDICATION-RBAC STOP: no active resident found in the two homes'; end if;

  insert into rbac_t.meta values ('f1', f1::text), ('f2', f2::text), ('r1', r1::text), ('r2', r2::text), ('r3', r3::text),
    ('m1', gen_random_uuid()::text), ('m2', gen_random_uuid()::text), ('m3', gen_random_uuid()::text),
    ('l1', gen_random_uuid()::text), ('l2', gen_random_uuid()::text), ('lo', gen_random_uuid()::text), ('orphan_med', gen_random_uuid()::text);
  for i in 1..npool loop insert into rbac_t.pool values (i, pool_ids[i], pool_em[i]); end loop;

  -- B. The 20 seats: 18 borrowed-login seats (relabelled inside the transaction), plus anon and service_role (database roles, no login).
  insert into rbac_t.seat (ord, label, dbrole, prim, adds, note) values
    (1,  'exec',         'authenticated', 'executive_director',            null,                                                   'edit'),
    (2,  'appmgr',       'authenticated', 'app_manager',                   null,                                                   'edit'),
    (3,  'homedir',      'authenticated', 'home_director',                 null,                                                   'edit'),
    (4,  'teamlead',     'authenticated', 'compliance_manager',            null,                                                   'edit (Team Lead)'),
    (5,  'rsc',          'authenticated', 'resident_services_coordinator', null,                                                   'edit'),
    (6,  'office',       'authenticated', 'office_manager',                null,                                                   'edit'),
    (7,  'overseerA',    'authenticated', 'home_overseer',                 null,                                                   'edit, her home only (real home ' || hn1 || ')'),
    (8,  'overseerB',    'authenticated', 'home_overseer',                 null,                                                   'edit, her home only (real home ' || hn2 || ')'),
    (9,  'homeadmin',    'authenticated', 'home_admin',                    null,                                                   'view only'),
    (10, 'caregiver',    'authenticated', 'caregiver',                     null,                                                   'view only'),
    (11, 'placement',    'authenticated', 'placement_agent',               null,                                                   'no access'),
    (12, 'acctmgr',      'authenticated', 'accounting_manager',            null,                                                   'no access'),
    (13, 'it',           'authenticated', 'it_department',                 null,                                                   'no access'),
    (14, 'nofunc',       'authenticated', null,                            null,                                                   'no functional role: no access'),
    (15, 'borrow_view',  'authenticated', 'placement_agent',               '["caregiver"]'::jsonb,                                 'borrowed view-only seat'),
    (16, 'borrow_edit',  'authenticated', 'accounting_manager',            '["placement_agent","resident_services_coordinator"]'::jsonb, 'edit via additional RSC (mirrors the live login)'),
    (17, 'mixed',        'authenticated', 'home_admin',                    '["compliance_manager"]'::jsonb,                        'view primary + edit additional: highest wins'),
    (18, 'legacy',       'authenticated', 'care_home_staff',               null,                                                   'legacy token: no access'),
    (19, 'anon',         'anon',          null,                            null,                                                   'signed out'),
    (20, 'service_role', 'service_role',  null,                            null,                                                   'edge functions');
  select count(*) into nlogin from rbac_t.seat where dbrole = 'authenticated';
  npass := ceil(nlogin::numeric / npool)::int;
  -- login seat number i (0-based) goes to pass i / npool + 1 and borrows pool login (i mod npool) + 1. anon and service_role ride along in pass 1.
  update rbac_t.seat s set pass = ((q.rn - 1) / npool) + 1, uid = pool_ids[((q.rn - 1) % npool) + 1], email = pool_em[((q.rn - 1) % npool) + 1]
    from (select ord, row_number() over (order by ord) rn from rbac_t.seat where dbrole = 'authenticated') q where s.ord = q.ord;
  update rbac_t.seat set pass = 1 where dbrole <> 'authenticated';
  insert into pf_echo (k, v) values ('pool size / login seats / passes', npool || ' / ' || nlogin || ' / ' || npass),
    ('homes used (home numbers, not names)', hn1 || ' and ' || hn2), ('unplaced resident r3', r3_kind);

  -- C. The test rows. Three medications and three log rows (one an ORPHAN, like the real one) on REAL resident ids. No trigger exists on these tables yet.
  insert into public.medication (id, resident_id, medication_name, dosage, frequency, route, status) values
    (rbac_t.m('m1')::uuid, r1, 'rbac-test-r1', '5mg', 'daily', 'oral', 'active'),
    (rbac_t.m('m2')::uuid, r2, 'rbac-test-r2', '5mg', 'daily', 'oral', 'active'),
    (rbac_t.m('m3')::uuid, r3, 'rbac-test-r3', '5mg', 'daily', 'oral', 'active');
  insert into public.medication_log (id, medication_id, resident_id, status) values
    (rbac_t.m('l1')::uuid, rbac_t.m('m1')::uuid, r1, 'given'),
    (rbac_t.m('l2')::uuid, rbac_t.m('m2')::uuid, r2, 'given'),
    (rbac_t.m('lo')::uuid, rbac_t.m('orphan_med')::uuid, r1, 'given');

  insert into pf_echo (k, v) values
    ('REAL functional_assignment rows of the borrowed logins, before any change (removed inside the transaction, restored by the rollback)', (select count(*) from public.functional_assignment where lower(user_email) in (select lower(email) from rbac_t.pool))::text),
    ('REAL user_facility_access rows of the borrowed logins, before any change', (select count(*) from public.user_facility_access where user_id in (select uid from rbac_t.pool) or lower(coalesce(user_email, '')) in (select lower(email) from rbac_t.pool))::text),
    ('user_profile rows written', '0 (never touched)');

  -- D. State S0 = production as it is right now: relabel each pass's logins, run every seat.
  for p in 1..npass loop
    v := rbac_t.relabel(array(select label from rbac_t.seat where pass = p));
    nrun := rbac_t.run_state('S0_live_today', p);
    perform rbac_t.check_deadline('after S0 pass ' || p);
  end loop;
  perform rbac_t.check_deadline('before the DDL');

  -- E. The DDL: five overseer fragments cut from the real files, then my migration, each re-hashed right before it runs.
  for rec in select * from rbac_texts where kind = 'ddl' order by ord loop
    if md5(rec.body) <> rec.want_md5 or encode(sha256(convert_to(rec.body, 'UTF8')), 'hex') <> rec.want_sha256 then
      raise exception 'MEDICATION-RBAC STOP: HASH MISMATCH at execution time for % (nothing from it was executed)', rec.k; end if;
    execute rec.body;
    insert into pf_echo (k, v) values ('executed ' || rec.k, 'hash re-checked, ok');
  end loop;

  -- F. State S2 = after the overseer fragments and my migration.
  for p in 1..npass loop
    v := rbac_t.relabel(array(select label from rbac_t.seat where pass = p));
    nrun := rbac_t.run_state('S2_with_pr_c', p);
    perform rbac_t.check_deadline('after S2 pass ' || p);
  end loop;

  -- G. MAR audit re-check (needs the exec and overseer A seats at the same time).
  update rbac_t.seat set uid = pool_ids[1], email = pool_em[1] where label = 'exec';
  update rbac_t.seat set uid = pool_ids[2], email = pool_em[2] where label = 'overseerA';
  v := rbac_t.relabel(array['exec', 'overseerA']);

  perform rbac_t.check_deadline('before the report');
  -- H. The report. Stored here, raised by the bootstrap. Order: the answers first (changes, S2, audit, catalogue), the context last.
  insert into pf_echo (k, v) values ('elapsed seconds since the batch started', round(extract(epoch from clock_timestamp() - (select t0 from pg_temp.batch_clock)), 1)::text);
  -- the end markers also appear inside this very code, so they are searched from the END of the delivered text (reverse + strpos)
  q := current_query(); rq := reverse(q); ln := length(q);
  qs := strpos(q, '-- LIVE DRY RUN, part 0 of 4');
  qe := ln - strpos(rq, reverse('end $boot$;')) - length('end $boot$;') + 2 + length('end $boot$;') - 1;
  p15 := ln - strpos(rq, reverse('-- LIVE DRY RUN, part 1.5 of 4')) - length('-- LIVE DRY RUN, part 1.5 of 4') + 2;
  insert into pf_echo (k, v) values
    ('delivered WHOLE', format('%s chars, md5 %s', ln, md5(q))),
    ('delivered CORE (first marker .. end of bootstrap)', case when qs > 0 and qe > qs then format('%s chars, md5 %s', qe - qs + 1, md5(substr(q, qs, qe - qs + 1))) else 'markers not found' end),
    ('delivered chars BEFORE the core / first 100', format('%s / %s', greatest(qs - 1, 0), replace(left(q, least(greatest(qs - 1, 0), 100)), E'\n', '~'))),
    ('delivered chars AFTER the core / first 100', format('%s / %s', greatest(ln - qe, 0), replace(left(substr(q, qe + 1), 100), E'\n', '~'))),
    ('delivered PART 0 md5 (= 00_guard.sql)', case when qs > 0 then md5(substr(q, qs, strpos(q, 'create temp table rbac_texts') - qs)) else 'n/a' end),
    ('delivered BOOTSTRAP md5 (= 05_bootstrap.sql minus last newline)', case when p15 > 0 and qe > p15 then md5(substr(q, p15, qe - p15 + 1)) else 'n/a' end);
  rep := E'MEDICATION-RBAC LIVE DRY RUN FINISHED CORRECTLY (rolled back, nothing persisted)\n';
  rep := rep || E'\n== 1. CHANGES S0 -> S2 (CHG = at least one case in that table/command differs)\n' || array_to_string(array(select * from rbac_t.totals('S0_live_today', 'S2_with_pr_c')), E'\n')
              || E'\n' || array_to_string(array(select * from rbac_t.grid('S0_live_today', 'S2_with_pr_c')), E'\n');
  rep := rep || E'\n\n== 2. MATRIX S2_with_pr_c (after the overseer fragments and my migration)\n' || array_to_string(array(select * from rbac_t.matrix('S2_with_pr_c')), E'\n')
              || E'\ncases: ' || rbac_t.legend() || E'\ncells: rN = N rows seen, ok = insert allowed, nK = K rows touched, X = refused 42501';
  rep := rep || E'\n\n== 3. MAR AUDIT RE-CHECK (S2)\n' || array_to_string(array(select * from rbac_t.audit_check()), E'\n');
  rep := rep || E'\n\n== 4. CATALOGUE IN S2\n';
  for rec in select c.relname || ' | ' || p.polname || ' | ' || case p.polcmd when 'r' then 'SELECT' when 'a' then 'INSERT' when 'w' then 'UPDATE' when 'd' then 'DELETE' else 'ALL' end
                  || ' | ' || case when p.polpermissive then 'permissive' else 'RESTRICTIVE' end as l
           from pg_policy p join pg_class c on c.oid = p.polrelid where p.polrelid in ('public.medication'::regclass, 'public.medication_log'::regclass) order by 1 loop
    rep := rep || rec.l || E'\n';
  end loop;
  rep := rep || format(E'authenticated privileges: medication=%s medication_log=%s ; delete allowed? medication=%s medication_log=%s ; anon select? %s\n',
      (select string_agg(pr, ',' order by pr) from unnest(array['SELECT', 'INSERT', 'UPDATE', 'DELETE']) pr where has_table_privilege('authenticated', 'public.medication', pr)),
      (select string_agg(pr, ',' order by pr) from unnest(array['SELECT', 'INSERT', 'UPDATE', 'DELETE']) pr where has_table_privilege('authenticated', 'public.medication_log', pr)),
      has_table_privilege('authenticated', 'public.medication', 'DELETE'), has_table_privilege('authenticated', 'public.medication_log', 'DELETE'),
      has_table_privilege('anon', 'public.medication', 'SELECT') or has_table_privilege('anon', 'public.medication_log', 'SELECT'));
  rep := rep || format(E'medication_access_level() executable by: anon=%s authenticated=%s service_role=%s public=%s\n',
      has_function_privilege('anon', 'public.medication_access_level()', 'EXECUTE'), has_function_privilege('authenticated', 'public.medication_access_level()', 'EXECUTE'),
      has_function_privilege('service_role', 'public.medication_access_level()', 'EXECUTE'), has_function_privilege('public', 'public.medication_access_level()', 'EXECUTE'));
  rep := rep || E'\n== 5. MATRIX S0_live_today (production as it is now; same cases and legend as section 2)\n' || array_to_string(array(select * from rbac_t.matrix('S0_live_today')), E'\n');
  rep := rep || E'\n\n== 6. PRE-FLIGHT, HASHES AND THE DELIVERED TEXT\n';
  for rec in select * from pf_echo order by ord loop rep := rep || rec.k || ': ' || rec.v || E'\n'; end loop;
  rep := rep || E'\n== 7. WHAT THE SETUP WROTE, SUMMED OVER ALL 7 RELABELS (3 passes x 2 states + the audit seats; all rolled back)\n';
  for rec in select what, sum(n) s, min(ord) mo from rbac_t.log group by what order by min(ord) loop rep := rep || rec.what || ': ' || rec.s || E'\n'; end loop;
  rep := rep || E'\nEND OF REPORT. If you can read this line, the planned error ran and the whole batch was rolled back.';
  insert into rbac_report values (rep);
end $run$;
