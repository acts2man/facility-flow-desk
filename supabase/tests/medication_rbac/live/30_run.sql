-- LIVE DRY RUN, part 3 of 4: the run. Always ends in ONE planned error (SQLSTATE P0777) whose text starts
--   "MEDICATION-RBAC LIVE DRY RUN FINISHED CORRECTLY (rolled back, nothing persisted)".
-- This text does NOT raise the error itself: it stores the report in rbac_report and the bootstrap raises it (a short error context).
-- Any other ending means something stopped it; every ending rolls the whole batch back (see the commit guard in part 0).
-- It runs AFTER the overseer portal (PR A, PR B, B2) is applied: state S0 is production as it then is; the only DDL is the medication RBAC migration.
do $run$
declare
  pool_ids uuid[]; pool_em text[]; npool int; nlogin int; npass int; i int; p int; nrun int; rec record;
  f1 uuid; f2 uuid; hn1 text; hn2 text; r1 uuid; r2 uuid; r3 uuid; r3_kind text;
  rep text := ''; v text; q text; rq text; qs int; qe int; p15 int; ln int;
begin
  perform set_config('rbac.max_case', '25', true);      -- cases 26-27 need a resident who has left; they run only on the throwaway cluster
  -- A. Read-only: who to borrow, which two homes, which residents. (The logins with no functional role are NOT in the pool.)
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
  -- r1 / r2: a real resident with exactly ONE assignment row (an active one) in home f1 / f2, so the screen's "active assignment, else latest" rule has one answer
  select r.id into r1 from public.resident r join public.assignment a on a.resident_id = r.id and a.status = 'active' join public.bed b on b.id = a.bed_id join public.room rm on rm.id = b.room_id
   where rm.facility_id = f1 and r.status = 'active' and coalesce(r.is_soft_deleted, false) = false
     and (select count(*) from public.assignment a2 where a2.resident_id = r.id) = 1 order by r.id limit 1;
  select r.id into r2 from public.resident r join public.assignment a on a.resident_id = r.id and a.status = 'active' join public.bed b on b.id = a.bed_id join public.room rm on rm.id = b.room_id
   where rm.facility_id = f2 and r.status = 'active' and coalesce(r.is_soft_deleted, false) = false
     and (select count(*) from public.assignment a2 where a2.resident_id = r.id) = 1 order by r.id limit 1;
  -- r3: a REAL resident with no assignment at all (any status), else a random id (medication.resident_id has no foreign key)
  select r.id into r3 from public.resident r where not exists (select 1 from public.assignment a where a.resident_id = r.id) order by r.id limit 1;
  r3_kind := case when r3 is null then 'random id (no real resident without an assignment found)' else 'real resident with no assignment at all' end;
  if r3 is null then r3 := gen_random_uuid(); end if;
  if r1 is null or r2 is null then raise exception 'MEDICATION-RBAC STOP: no active resident with a single assignment found in each of the two homes'; end if;

  insert into rbac_t.meta values ('f1', f1::text), ('f2', f2::text), ('r1', r1::text), ('r2', r2::text), ('r3', r3::text),
    ('m1', gen_random_uuid()::text), ('m2', gen_random_uuid()::text), ('m3', gen_random_uuid()::text), ('m4', gen_random_uuid()::text), ('m5', gen_random_uuid()::text),
    ('l1', gen_random_uuid()::text), ('l2', gen_random_uuid()::text), ('lo', gen_random_uuid()::text), ('orphan_med', gen_random_uuid()::text);
  for i in 1..npool loop insert into rbac_t.pool values (i, pool_ids[i], pool_em[i]); end loop;

  -- B. The 21 login seats (borrowed logins, relabelled inside the transaction), plus anon and service_role (database roles, no login).
  --    "home" = the home row the seat gets (user_facility_access, by email, as the screen reads it).
  insert into rbac_t.seat (ord, label, dbrole, prim, adds, home, note) values
    (1,  'exec',             'authenticated', 'executive_director',            null, null, 'edit'),
    (2,  'appmgr',           'authenticated', 'app_manager',                   null, null, 'edit'),
    (3,  'homedir',          'authenticated', 'home_director',                 null, null, 'edit'),
    (4,  'teamlead',         'authenticated', 'compliance_manager',            null, null, 'edit (Team Lead)'),
    (5,  'rsc',              'authenticated', 'resident_services_coordinator', null, null, 'edit'),
    (6,  'office',           'authenticated', 'office_manager',                null, null, 'edit'),
    (7,  'overseerA',        'authenticated', 'home_overseer',                 null, 'f1', 'overseer, her home only (real home ' || hn1 || ')'),
    (8,  'overseerB',        'authenticated', 'home_overseer',                 null, 'f2', 'overseer, her home only (real home ' || hn2 || ')'),
    (9,  'homeadminA',       'authenticated', 'home_admin',                    null, 'f1', 'add/update medications + insert logs, home ' || hn1),
    (10, 'homeadminB',       'authenticated', 'home_admin',                    null, 'f2', 'same, home ' || hn2),
    (11, 'caregiverA',       'authenticated', 'caregiver',                     null, 'f1', 'insert logs only, home ' || hn1),
    (12, 'caregiverB',       'authenticated', 'caregiver',                     null, 'f2', 'insert logs only, home ' || hn2),
    (13, 'caregiver_nohome', 'authenticated', 'caregiver',                     null, null, 'caregiver with no home row'),
    (14, 'placement',        'authenticated', 'placement_agent',               null, null, 'no access'),
    (15, 'acctmgr',          'authenticated', 'accounting_manager',            null, null, 'no access'),
    (16, 'it',               'authenticated', 'it_department',                 null, null, 'no access'),
    (17, 'nofunc',           'authenticated', null,                            null, null, 'no functional role: no access'),
    (19, 'borrow_view',      'authenticated', 'placement_agent',               '["caregiver"]'::jsonb, 'f1', 'caregiver only as an ADDITIONAL role: reads, cannot log'),
    (20, 'borrow_edit',      'authenticated', 'accounting_manager',            '["placement_agent","resident_services_coordinator"]'::jsonb, null, 'edit via additional RSC (mirrors the live login)'),
    (21, 'mixed',            'authenticated', 'home_admin',                    '["compliance_manager"]'::jsonb, null, 'home_admin primary + edit additional: highest wins'),
    (23, 'legacy',           'authenticated', 'care_home_staff',               null, 'f1', 'legacy token WITH a home row: no access'),
    (24, 'anon',             'anon',          null,                            null, null, 'signed out'),
    (25, 'service_role',     'service_role',  null,                            null, null, 'edge functions');
  select count(*) into nlogin from rbac_t.seat where dbrole = 'authenticated';
  npass := ceil(nlogin::numeric / npool)::int;
  -- login seat number i (0-based) goes to pass i / npool + 1 and borrows pool login (i mod npool) + 1. anon and service_role ride along in pass 1.
  update rbac_t.seat s set pass = ((q.rn - 1) / npool) + 1, uid = pool_ids[((q.rn - 1) % npool) + 1], email = pool_em[((q.rn - 1) % npool) + 1]
    from (select ord, row_number() over (order by ord) rn from rbac_t.seat where dbrole = 'authenticated') q where s.ord = q.ord;
  update rbac_t.seat set pass = 1 where dbrole <> 'authenticated';
  insert into pf_echo (k, v) values ('pool size / login seats / passes', npool || ' / ' || nlogin || ' / ' || npass),
    ('homes used (home numbers, not names)', hn1 || ' and ' || hn2), ('unplaced resident r3', r3_kind);

  -- C. The test rows. Five medications (m4 DISCONTINUED, m5 with a NULL status) and three log rows (one an ORPHAN, like the real orphan) on REAL resident ids.
  --    The MAR audit triggers fire on these inserts (as on any insert); the audit rows are rolled back with everything else.
  insert into public.medication (id, resident_id, medication_name, dosage, frequency, route, status) values
    (rbac_t.m('m1')::uuid, r1, 'rbac-test-r1',         '5mg', 'daily', 'oral', 'active'),
    (rbac_t.m('m2')::uuid, r2, 'rbac-test-r2',         '5mg', 'daily', 'oral', 'active'),
    (rbac_t.m('m3')::uuid, r3, 'rbac-test-r3',         '5mg', 'daily', 'oral', 'active'),
    (rbac_t.m('m4')::uuid, r1, 'rbac-test-r1-stopped', '5mg', 'daily', 'oral', 'discontinued'),
    (rbac_t.m('m5')::uuid, r1, 'rbac-test-r1-nullst',  '5mg', 'daily', 'oral', null);
  insert into public.medication_log (id, medication_id, resident_id, status) values
    (rbac_t.m('l1')::uuid, rbac_t.m('m1')::uuid, r1, 'given'),
    (rbac_t.m('l2')::uuid, rbac_t.m('m2')::uuid, r2, 'given'),
    (rbac_t.m('lo')::uuid, rbac_t.m('orphan_med')::uuid, r1, 'given');

  insert into pf_echo (k, v) values
    ('REAL functional_assignment rows of the borrowed logins, before any change (removed inside the transaction, restored by the rollback)', (select count(*) from public.functional_assignment where lower(user_email) in (select lower(email) from rbac_t.pool))::text),
    ('REAL user_facility_access rows of the borrowed logins, before any change', (select count(*) from public.user_facility_access where user_id in (select uid from rbac_t.pool) or lower(coalesce(user_email, '')) in (select lower(email) from rbac_t.pool))::text),
    ('user_profile rows written', '0 (never touched)');

  -- D. State S0 = production as it is right now (overseer portal applied, this migration not): relabel each pass's logins, run every seat.
  for p in 1..npass loop
    v := rbac_t.relabel(array(select label from rbac_t.seat where pass = p));
    nrun := rbac_t.run_state('S0_live_now', p);
    perform rbac_t.check_deadline('after S0 pass ' || p);
  end loop;
  perform rbac_t.check_deadline('before the DDL');

  -- E. The DDL: my migration, re-hashed right before it runs.
  for rec in select * from rbac_texts where kind = 'ddl' order by ord loop
    if md5(rec.body) <> rec.want_md5 or encode(sha256(convert_to(rec.body, 'UTF8')), 'hex') <> rec.want_sha256 then
      raise exception 'MEDICATION-RBAC STOP: HASH MISMATCH at execution time for % (nothing from it was executed)', rec.k; end if;
    execute rec.body;
    insert into pf_echo (k, v) values ('executed ' || rec.k, 'hash re-checked, ok');
  end loop;

  -- F. State S2 = after my migration.
  for p in 1..npass loop
    v := rbac_t.relabel(array(select label from rbac_t.seat where pass = p));
    nrun := rbac_t.run_state('S2_with_pr_c', p);
    perform rbac_t.check_deadline('after S2 pass ' || p);
  end loop;

  -- G. MAR audit re-check (needs four seats at the same time: executive, overseer A, caregiver A, home admin A).
  update rbac_t.seat set uid = pool_ids[1], email = pool_em[1] where label = 'exec';
  update rbac_t.seat set uid = pool_ids[2], email = pool_em[2] where label = 'overseerA';
  update rbac_t.seat set uid = pool_ids[3], email = pool_em[3] where label = 'caregiverA';
  update rbac_t.seat set uid = pool_ids[4], email = pool_em[4] where label = 'homeadminA';
  v := rbac_t.relabel(array['exec', 'overseerA', 'caregiverA', 'homeadminA']);

  perform rbac_t.check_deadline('before the report');
  -- H. The report. Stored here, raised by the bootstrap. Order: the answers first (expectations, changes, S2, audit, messages, catalogue), the context last.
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
  rep := rep || E'\n== 0. EXPECTATIONS (written from the rules, not copied from this run) vs the S2 matrix\n' || array_to_string(array(select * from rbac_t.check_expected('S2_with_pr_c')), E'\n');
  rep := rep || E'\n\n== 1. CHANGES S0 -> S2 (CHG = at least one case in that table/command differs)\n' || array_to_string(array(select * from rbac_t.totals('S0_live_now', 'S2_with_pr_c')), E'\n')
              || E'\n' || array_to_string(array(select * from rbac_t.grid('S0_live_now', 'S2_with_pr_c')), E'\n');
  rep := rep || E'\n\n== 2. MATRIX S2_with_pr_c (after my migration)\n' || array_to_string(array(select * from rbac_t.matrix('S2_with_pr_c')), E'\n')
              || E'\ncases: ' || rbac_t.legend() || E'\ncells: rN = N rows seen, ok = insert allowed, nK = K rows touched, X = refused 42501, B = refused 23001 (medication has logs)';
  rep := rep || E'\n\n== 3. MAR AUDIT RE-CHECK (S2)\n' || array_to_string(array(select * from rbac_t.audit_check()), E'\n');
  rep := rep || E'\n\n== 4. THE DELETE ERROR TEXT AS A SIGNED-IN LOGIN GETS IT (S2)\n';
  rep := rep || 'caregiver A deleting a medication: ' || rbac_t.as_seat('caregiverA', format('delete from public.medication where id = %L', rbac_t.m('m1'))) || E'\n';
  rep := rep || 'executive deleting a medication that has a log: ' || rbac_t.as_seat('exec', format('delete from public.medication where id = %L', rbac_t.m('m1'))) || E'\n';
  rep := rep || 'executive deleting a medication with no logs: ' || rbac_t.as_seat('exec', format('delete from public.medication where id = %L', rbac_t.m('m3'))) || E'\n';
  rep := rep || E'\n== 5. CATALOGUE IN S2\n';
  rep := rep || 'policies: ' || (select string_agg(t || ': ' || ps, ' ; ' order by t) from (
            select c.relname t, string_agg(regexp_replace(p.polname, '^medication(_log)?_', '') || case when p.polpermissive then '' else '(RESTRICTIVE)' end, ', ' order by p.polname) ps
            from pg_policy p join pg_class c on c.oid = p.polrelid where p.polrelid in ('public.medication'::regclass, 'public.medication_log'::regclass) group by c.relname) x) || E'\n';
  rep := rep || 'triggers: ' || (select string_agg(c.relname || '.' || regexp_replace(t.tgname, '^trg_(medication_log_|medication_)?', '') || case when t.tgtype & 1 = 1 then '(row)' else '(statement)' end, ', ' order by c.relname, t.tgname)
                                   from pg_trigger t join pg_class c on c.oid = t.tgrelid where not t.tgisinternal and t.tgrelid in ('public.medication'::regclass, 'public.medication_log'::regclass)) || E'\n';
  rep := rep || format(E'authenticated privileges: medication=%s medication_log=%s ; anon select? %s\n',
      (select string_agg(pr, ',' order by pr) from unnest(array['SELECT', 'INSERT', 'UPDATE', 'DELETE', 'TRUNCATE', 'REFERENCES', 'TRIGGER']) pr where has_table_privilege('authenticated', 'public.medication', pr)),
      (select string_agg(pr, ',' order by pr) from unnest(array['SELECT', 'INSERT', 'UPDATE', 'DELETE', 'TRUNCATE', 'REFERENCES', 'TRIGGER']) pr where has_table_privilege('authenticated', 'public.medication_log', pr)),
      has_table_privilege('anon', 'public.medication', 'SELECT') or has_table_privilege('anon', 'public.medication_log', 'SELECT'));
  rep := rep || 'EXECUTE (anon/authenticated/service_role/public; t=yes f=no): ' || (select string_agg(regexp_replace(f, '^public\.(medication_?)?', '') || ' ' || case when has_function_privilege('anon', f, 'EXECUTE') then 't' else 'f' end || '/'
                                  || case when has_function_privilege('authenticated', f, 'EXECUTE') then 't' else 'f' end || '/' || case when has_function_privilege('service_role', f, 'EXECUTE') then 't' else 'f' end || '/'
                                  || case when has_function_privilege('public', f, 'EXECUTE') then 't' else 'f' end, ' ; ' order by f)
              from unnest(array['public.medication_access_level()', 'public.medication_can_log(uuid)', 'public.medication_can_manage(uuid)', 'public.medication__primary_role()',
                                'public.medication__resident_home_ok(uuid)', 'public.medication__resident_left(uuid)']) f) || E'\n';
  rep := rep || E'\n== 6. MATRIX S0_live_now (production as it is now, before this migration; same cases and legend as section 2)\n' || array_to_string(array(select * from rbac_t.matrix('S0_live_now')), E'\n');
  rep := rep || E'\n\n== 7. PRE-FLIGHT, HASHES AND THE DELIVERED TEXT\n';
  for rec in select * from pf_echo order by ord loop rep := rep || rec.k || ': ' || rec.v || E'\n'; end loop;
  rep := rep || E'\n== 8. WHAT THE SETUP WROTE, SUMMED OVER ALL RELABELS (all rolled back): ' || (select string_agg(regexp_replace(what, ' \(.*\)', '') || ' ' || s, '; ' order by mo) from (select what, sum(n) s, min(ord) mo from rbac_t.log group by what) q) || E'\n';
  rep := rep || E'\nEND OF REPORT. If you can read this line, the planned error ran and the whole batch was rolled back.';
  insert into rbac_report values (rep);
end $run$;
