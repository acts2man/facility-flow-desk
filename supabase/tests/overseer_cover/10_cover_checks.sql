-- Overseer cover proof (local): the checks. select cover_t.run_all(); then read cover_t.out. Needs 05_cover_helpers.sql, the medication proof's battery,
-- the S2 matrix and the 'before' snapshot already taken, and the cover migration (or a mutant of it) applied.
create or replace function cover_t.run_all() returns void language plpgsql as $$
declare
  A uuid := cover_t.uid('overseerA'); B uuid := cover_t.uid('overseerB'); PA uuid := cover_t.uid('padmin');
  OVAB constant text := 'r4 ok ok X n1 n1 n1 n1 X X r3 ok ok X X n1 n1 X X X X - X X ok X X';
  v text; n int; r record; j jsonb; id1 uuid; i uuid; t0 date := cover_t.today(); lbl text;
  noh uuid := '00000000-0000-0000-0000-00000000e099';
begin
  delete from cover_t.out; perform cover_t.clear();

  ---------------- A. no cover row: nothing changes for anyone ----------------
  perform rbac_t.run_state('S3_no_rows');
  perform cover_t.ck('A', 'no cover row: all 27 seats x 27 cases identical to before the migration', cover_t.ndiff('S2_with_pr_c', 'S3_no_rows') = 0,
    'cells differing: ' || cover_t.ndiff('S2_with_pr_c', 'S3_no_rows') || ' seats: ' || cover_t.diff_seats('S2_with_pr_c', 'S3_no_rows'));
  select string_agg(l, E'\n') into v from rbac_t.check_expected('S3_no_rows') l;
  perform cover_t.ck('A', 'no cover row: the medication rules'' own expectations still hold', v like '% 0 mismatches%', v);

  ---------------- B. an overseer covering an overseer ----------------
  id1 := cover_t.ins('overseerA', 'overseerB', -1, 3);
  perform rbac_t.run_state('S4_B_covers_A');
  perform cover_t.ck('B', 'B covers A: only seat overseerB changes', cover_t.diff_seats('S3_no_rows', 'S4_B_covers_A') = 'overseerB', cover_t.diff_seats('S3_no_rows', 'S4_B_covers_A'));
  perform cover_t.ck('B', 'B covers A: B gets exactly her own home + A''s (read, insert, update; never delete)', cover_t.tokens('S4_B_covers_A', 'overseerB') = OVAB, cover_t.tokens('S4_B_covers_A', 'overseerB'));
  perform cover_t.ck('B', 'B covers A: the out overseer A is unchanged', cover_t.ndiff('S3_no_rows', 'S4_B_covers_A', 'overseerA') = 0);
  perform cover_t.clear();
  perform cover_t.ins('overseerB', 'overseerA', -1, 3);
  perform rbac_t.run_state('S4b_A_covers_B');
  perform cover_t.ck('B', 'A covers B: only seat overseerA changes, to the same two-home set', cover_t.diff_seats('S3_no_rows', 'S4b_A_covers_B') = 'overseerA' and cover_t.tokens('S4b_A_covers_B', 'overseerA') = OVAB, cover_t.tokens('S4b_A_covers_B', 'overseerA'));
  perform cover_t.clear();

  ---------------- B2. the four other places a covering overseer is let in (the funnel, the lock helper, schedule scope, her screens' home list) ----------------
  perform cover_t.clear();
  perform cover_t.ck('B2', 'no cover: B is not let into A''s home by the funnel, the lock helper or the schedule scope',
    cover_t.expr('overseerB', 'public.overseer__home_ok(''00000000-0000-0000-0000-0000000000f1'')') = 'false'
    and cover_t.expr('overseerB', 'public.overseer__home_ok(''00000000-0000-0000-0000-0000000000f2'')') = 'true'
    and cover_t.expr('overseerB', 'public.overseer_home_facility_ok(''00000000-0000-0000-0000-0000000000f1'')') = 'false'
    and cover_t.expr('overseerB', 'public.overseer_schedule_homes()') = '{00000000-0000-0000-0000-0000000000f2}');
  perform cover_t.ck('B2', 'no cover: my_access lists only her own home', cover_t.expr('overseerB', 'jsonb_array_length((public.overseer_portal_my_access()) -> ''homes'')') = '1');
  perform cover_t.ins('overseerA', 'overseerB', -1, 3);
  perform cover_t.ck('B2', 'B covers A: home_ok and the lock helper say yes for A''s home and still yes for her own, and no for an unknown home',
    cover_t.expr('overseerB', 'public.overseer__home_ok(''00000000-0000-0000-0000-0000000000f1'')') = 'true'
    and cover_t.expr('overseerB', 'public.overseer__home_ok(''00000000-0000-0000-0000-0000000000f2'')') = 'true'
    and cover_t.expr('overseerB', 'public.overseer__home_ok(''00000000-0000-0000-0000-0000000000f9'')') = 'false'
    and cover_t.expr('overseerB', 'public.overseer_home_facility_ok(''00000000-0000-0000-0000-0000000000f1'')') = 'true');
  perform cover_t.ck('B2', 'B covers A: schedule scope holds both homes', (select string_agg(x::text, ',' order by x) from unnest(cover_t.expr('overseerB', 'public.overseer_schedule_homes()')::uuid[]) x) = '00000000-0000-0000-0000-0000000000f1,00000000-0000-0000-0000-0000000000f2');
  perform cover_t.ck('B2', 'B covers A: my_access lists both homes', cover_t.expr('overseerB', 'jsonb_array_length((public.overseer_portal_my_access()) -> ''homes'')') = '2');
  perform cover_t.ck('B2', 'A (out) still has only her own home on every one of those', cover_t.expr('overseerA', 'public.overseer_schedule_homes()') = '{00000000-0000-0000-0000-0000000000f1}'
    and cover_t.expr('overseerA', 'jsonb_array_length((public.overseer_portal_my_access()) -> ''homes'')') = '1' and cover_t.expr('overseerA', 'public.overseer__home_ok(''00000000-0000-0000-0000-0000000000f2'')') = 'false');
  perform cover_t.clear();
  perform cover_t.ins('overseerA', 'teamlead', -1, 3);
  perform cover_t.ck('B2', 'a Team Lead covering A gets nothing from the funnel (not an overseer); her my_access list is the leader list, same as without cover',
    cover_t.expr('teamlead', 'public.overseer__home_ok(''00000000-0000-0000-0000-0000000000f1'')') = 'false'
    and cover_t.expr('teamlead', 'public.overseer_schedule_homes()') = '{}'
    and cover_t.expr('teamlead', 'jsonb_array_length((public.overseer_portal_my_access()) -> ''homes'')') = '2');
  perform cover_t.clear();

  ---------------- C. a Team Lead, Home Director or executive covering gets NOTHING new from the home path ----------------
  perform cover_t.ins('overseerA', 'teamlead', -1, 3); perform cover_t.ins('overseerA', 'homedir', -1, 3);
  perform cover_t.ins('overseerA', 'padmin', -1, 3); perform cover_t.ins('overseerA', 'exec', -1, 3); perform cover_t.ins('overseerA', 'appmgr', -1, 3);
  perform rbac_t.run_state('S5_leaders_cover_A');
  perform cover_t.ck('C', 'Team Lead / Home Director / executives covering A: no cell changes for any seat', cover_t.ndiff('S3_no_rows', 'S5_leaders_cover_A') = 0, cover_t.diff_seats('S3_no_rows', 'S5_leaders_cover_A'));
  perform cover_t.ck('C', 'their cover_homes() is empty', (select bool_and(cover_t.helper_homes(l, 'overseer__cover_homes') = '') from unnest(array['teamlead','homedir','padmin','exec','appmgr']) l));
  perform cover_t.clear();

  ---------------- D. the dates ----------------
  perform cover_t.ins('overseerA', 'overseerB', 1, 4);   perform rbac_t.run_state('S6_starts_tomorrow');
  perform cover_t.ck('D', 'window starts tomorrow: no access today', cover_t.ndiff('S3_no_rows', 'S6_starts_tomorrow') = 0); perform cover_t.clear();
  perform cover_t.ins('overseerA', 'overseerB', -6, -1); perform rbac_t.run_state('S7_ended_yesterday');
  perform cover_t.ck('D', 'window ended yesterday: no access', cover_t.ndiff('S3_no_rows', 'S7_ended_yesterday') = 0); perform cover_t.clear();
  perform cover_t.ins('overseerA', 'overseerB', 0, 3);   perform rbac_t.run_state('S8_starts_today');
  perform cover_t.ck('D', 'window starts today: access today', cover_t.tokens('S8_starts_today', 'overseerB') = OVAB); perform cover_t.clear();
  perform cover_t.ins('overseerA', 'overseerB', -3, 0);  perform rbac_t.run_state('S9_ends_today');
  perform cover_t.ck('D', 'window ends today (end date is inclusive): access today', cover_t.tokens('S9_ends_today', 'overseerB') = OVAB); perform cover_t.clear();
  perform cover_t.ins('overseerA', 'overseerB', -3, 3, true); perform rbac_t.run_state('S10_cancelled');
  perform cover_t.ck('D', 'cancelled window: no access', cover_t.ndiff('S3_no_rows', 'S10_cancelled') = 0); perform cover_t.clear();

  ---------------- E. the people change while a window is open ----------------
  perform cover_t.ins('overseerA', 'overseerB', -1, 3);
  update public.user_profile set is_active = false where id = A;
  perform cover_t.ck('E', 'covered overseer deactivated: cover stops at once', cover_t.helper_homes('overseerB', 'overseer__cover_homes') = '');
  update public.user_profile set is_active = true where id = A;
  perform cover_t.ck('E', '... and returns when she is active again (nothing was written)', cover_t.helper_homes('overseerB', 'overseer__cover_homes') <> '');
  update public.user_profile set is_active = false where id = B;
  perform cover_t.ck('E', 'covering overseer deactivated: no cover homes (her own home row is read exactly as before, so work_homes = her own home only)', cover_t.helper_homes('overseerB', 'overseer__cover_homes') = '' and cover_t.helper_homes('overseerB', 'overseer__work_homes') = cover_t.helper_homes('overseerB', 'overseer__my_homes'));
  update public.user_profile set is_active = true where id = B;
  update public.functional_assignment set assigned_role = 'caregiver' where lower(user_email) = 'overseera@t.test';
  perform cover_t.ck('E', 'covered person no longer holds a home_overseer role row: nothing', cover_t.helper_homes('overseerB', 'overseer__cover_homes') = '');
  update public.functional_assignment set assigned_role = 'home_overseer' where lower(user_email) = 'overseera@t.test';
  update public.functional_assignment set assigned_role = 'compliance_manager' where lower(user_email) = 'overseerb@t.test';
  perform cover_t.ck('E', 'covering person no longer an overseer (now a Team Lead): the home path gives nothing', cover_t.helper_homes('overseerB', 'overseer__cover_homes') = '');
  update public.functional_assignment set assigned_role = 'home_overseer' where lower(user_email) = 'overseerb@t.test';
  update public.user_facility_access set facility_id = '00000000-0000-0000-0000-0000000000f2' where lower(user_email) = 'overseera@t.test';
  perform cover_t.ck('E', 'her homes are read live: when A''s home row moves, the cover moves with it (no copied list)', cover_t.helper_homes('overseerB', 'overseer__cover_homes') = '00000000-0000-0000-0000-0000000000f2');
  update public.user_facility_access set facility_id = '00000000-0000-0000-0000-0000000000f1' where lower(user_email) = 'overseera@t.test';
  perform cover_t.ck('E', 'restored: B again covers A''s home f1', cover_t.helper_homes('overseerB', 'overseer__cover_homes') = '00000000-0000-0000-0000-0000000000f1');
  -- not transitive: C covers B, B covers A -> C gets B's OWN home (f2) and not A's (f1)
  insert into public.user_profile (id, email, role, is_active) values ('00000000-0000-0000-0000-00000000e098', 'ovc@t.test', 'user', true);
  insert into public.functional_assignment (user_email, assigned_role) values ('ovc@t.test', 'home_overseer');
  insert into public.overseer_cover (covered_user_id, covering_user_id, starts_on, ends_on) values (B, '00000000-0000-0000-0000-00000000e098', t0 - 1, t0 + 3);
  perform set_config('request.jwt.claims', json_build_object('sub', '00000000-0000-0000-0000-00000000e098')::text, true);
  select coalesce(string_agg(h::text, ',' order by h), '') into v from public.overseer__cover_homes() h;
  perform set_config('request.jwt.claims', '', true);
  perform cover_t.ck('E', 'the cover is NOT transitive: C covering B (who covers A) gets only B''s own home', v = '00000000-0000-0000-0000-0000000000f2', v);
  delete from public.overseer_cover; delete from public.functional_assignment where lower(user_email) = 'ovc@t.test'; delete from public.user_profile where id = '00000000-0000-0000-0000-00000000e098';
  perform cover_t.clear();

  ---------------- F. what must not move ----------------
  perform cover_t.snapshot('after');
  for r in select b.k, b.v bv, a.v av from cover_t.snap b join cover_t.snap a on a.k = b.k and a.tag = 'after' where b.tag = 'before' loop
    perform cover_t.ck('F', 'unchanged by the migration: ' || r.k, r.bv is not distinct from r.av, coalesce(r.bv, 'null') || ' -> ' || coalesce(r.av, 'null'));
  end loop;
  perform cover_t.ck('F', 'the before / after snapshots compare the same number of items', (select count(*) from cover_t.snap where tag = 'before') = (select count(*) from cover_t.snap where tag = 'after'));

  ---------------- G. the helpers agree with the originals, and who may call what ----------------
  foreach lbl in array array['overseerA', 'overseerB', 'overseer_inactive', 'overseer_multi'] loop
    perform cover_t.ck('G', 'overseer__own_homes_of(uid) = overseer__my_homes() for ' || lbl,
      (select coalesce(string_agg(h::text, ',' order by h), '') from public.overseer__own_homes_of(cover_t.uid(lbl)) h) = cover_t.helper_homes(lbl, 'overseer__my_homes'));
  end loop;
  perform cover_t.ck('G', 'signed-in roles cannot run the three helpers', not (has_function_privilege('authenticated', 'public.overseer__own_homes_of(uuid)', 'execute')
      or has_function_privilege('authenticated', 'public.overseer__cover_homes()', 'execute') or has_function_privilege('authenticated', 'public.overseer__work_homes()', 'execute')
      or has_function_privilege('anon', 'public.overseer__own_homes_of(uuid)', 'execute') or has_function_privilege('anon', 'public.overseer__cover_homes()', 'execute')
      or has_function_privilege('anon', 'public.overseer__work_homes()', 'execute')));
  perform cover_t.ck('G', 'overseer__home_ok is still not executable by signed-in roles', not has_function_privilege('authenticated', 'public.overseer__home_ok(uuid)', 'execute'));
  perform cover_t.ck('G', 'set / end: authenticated yes, anon no', has_function_privilege('authenticated', 'public.overseer_cover_set(uuid,uuid,date,date,text,boolean)', 'execute')
      and has_function_privilege('authenticated', 'public.overseer_cover_end(uuid,boolean)', 'execute')
      and not has_function_privilege('anon', 'public.overseer_cover_set(uuid,uuid,date,date,text,boolean)', 'execute') and not has_function_privilege('anon', 'public.overseer_cover_end(uuid,boolean)', 'execute'));
  perform cover_t.ck('G', 'table: authenticated may only read; anon nothing; row security on', has_table_privilege('authenticated', 'public.overseer_cover', 'select')
      and not has_table_privilege('authenticated', 'public.overseer_cover', 'insert') and not has_table_privilege('authenticated', 'public.overseer_cover', 'update')
      and not has_table_privilege('authenticated', 'public.overseer_cover', 'delete') and not has_table_privilege('authenticated', 'public.overseer_cover', 'truncate')
      and not has_table_privilege('anon', 'public.overseer_cover', 'select') and (select relrowsecurity from pg_class where oid = 'public.overseer_cover'::regclass));

  ---------------- H. set / end ----------------
  perform cover_t.ck('H', 'the five edited bodies are the live bodies plus the one substitution (md5 of body with work_homes put back = live md5)',
    (select bool_and(m) from (values
      ((select md5(replace(prosrc, 'overseer__work_homes', 'overseer__my_homes')) from pg_proc where pronamespace = 'public'::regnamespace and proname = 'overseer__home_ok') = '337b1c9091422201227c9788e95609ab'),
      ((select md5(replace(prosrc, 'overseer__work_homes', 'overseer__my_homes')) from pg_proc where pronamespace = 'public'::regnamespace and proname = 'overseer_can_access_resident') = '30f97486ca020213710e172240179468'),
      ((select md5(replace(prosrc, 'overseer__work_homes', 'overseer__my_homes')) from pg_proc where pronamespace = 'public'::regnamespace and proname = 'overseer_portal_my_access') = '0c41679d8eeeb8397f5dfb7bbf6a2c79'),
      ((select md5(replace(prosrc, 'overseer__work_homes', 'overseer__my_homes')) from pg_proc where pronamespace = 'public'::regnamespace and proname = 'overseer_schedule_homes') = '4deb571573cc0772ac63b376bb3d9dec'),
      ((select md5(replace(prosrc, 'overseer__work_homes', 'overseer__my_homes')) from pg_proc where pronamespace = 'public'::regnamespace and proname = 'overseer_today') = 'c62fd833e93dc6eeadcd98a21245cdc1')) x(m)),
    'overseer_today here is the REPO body (md5 c62fd833...); the live body is checked in the live proof');
  perform cover_t.ck('H', 'overseer_today now asks work_homes exactly once and my_homes nowhere',
    (select (length(prosrc) - length(replace(prosrc, 'overseer__work_homes', ''))) / length('overseer__work_homes') = 1 and position('overseer__my_homes' in prosrc) = 0 from pg_proc where pronamespace = 'public'::regnamespace and proname = 'overseer_today'));

  -- who may call
  for lbl in select unnest(array['exec', 'appmgr', 'homedir', 'teamlead', 'overseerA', 'overseerB', 'caregiverA', 'placement', 'acctmgr', 'nofunc', 'inactive', 'anon', 'service_role']) loop
    perform cover_t.ck('H', 'set refused (42501) for ' || lbl, cover_t.q(lbl, format('select public.overseer_cover_set(%L,%L,%L,%L,%L,false)::text', A, B, t0 + 1, t0 + 3, 'x')) = 'ERR:42501');
    perform cover_t.ck('H', 'end refused (42501) for ' || lbl, cover_t.q(lbl, format('select public.overseer_cover_end(%L,false)::text', gen_random_uuid())) = 'ERR:42501');
  end loop;
  perform cover_t.ck('H', 'the executive (platform admin) is allowed to ask: dry run answers ok', (cover_t.q('padmin', format('select public.overseer_cover_set(%L,%L,%L,%L)::text', A, B, t0 + 1, t0 + 3))::jsonb ->> 'ok') = 'true');

  -- dry run is the default and writes nothing
  v := cover_t.q('padmin', format('select public.overseer_cover_set(%L,%L,%L,%L,%L)::text', A, B, t0 + 1, t0 + 5, 'trip'));
  perform cover_t.ck('H', 'dry run by default: says dry_run, writes no row anywhere', (v::jsonb ->> 'dry_run') = 'true' and (select count(*) from public.overseer_cover) = 0 and (select count(*) from public.user_coverage) = 0, v);

  -- refusals (each is a sentence, not an error)
  for r in select * from (values
    ('end date missing',        format('select public.overseer_cover_set(%L,%L,%L,null,null,false)::text', A, B, t0 + 1), 'end date'),
    ('start in the past',       format('select public.overseer_cover_set(%L,%L,%L,%L,null,false)::text', A, B, t0 - 1, t0 + 2), 'past'),
    ('end before start',        format('select public.overseer_cover_set(%L,%L,%L,%L,null,false)::text', A, B, t0 + 5, t0 + 4), 'before'),
    ('31 days',                 format('select public.overseer_cover_set(%L,%L,%L,%L,null,false)::text', A, B, t0 + 1, t0 + 31), '30 days'),
    ('self cover',              format('select public.overseer_cover_set(%L,%L,%L,%L,null,false)::text', A, A, t0 + 1, t0 + 3), 'themselves'),
    ('covered not an overseer', format('select public.overseer_cover_set(%L,%L,%L,%L,null,false)::text', cover_t.uid('teamlead'), B, t0 + 1, t0 + 3), 'Administrator Overseer'),
    ('covered inactive',        format('select public.overseer_cover_set(%L,%L,%L,%L,null,false)::text', cover_t.uid('overseer_inactive'), B, t0 + 1, t0 + 3), 'Administrator Overseer'),
    ('covering a placement agent', format('select public.overseer_cover_set(%L,%L,%L,%L,null,false)::text', A, cover_t.uid('placement'), t0 + 1, t0 + 3), 'Cover can be'),
    ('covering an accounting manager', format('select public.overseer_cover_set(%L,%L,%L,%L,null,false)::text', A, cover_t.uid('acctmgr'), t0 + 1, t0 + 3), 'Cover can be'),
    ('covering a caregiver',    format('select public.overseer_cover_set(%L,%L,%L,%L,null,false)::text', A, cover_t.uid('caregiverA'), t0 + 1, t0 + 3), 'Cover can be'),
    ('covering a home admin',   format('select public.overseer_cover_set(%L,%L,%L,%L,null,false)::text', A, cover_t.uid('homeadminA'), t0 + 1, t0 + 3), 'Cover can be'),
    ('covering no functional role', format('select public.overseer_cover_set(%L,%L,%L,%L,null,false)::text', A, cover_t.uid('nofunc'), t0 + 1, t0 + 3), 'Cover can be'),
    ('covering inactive login', format('select public.overseer_cover_set(%L,%L,%L,%L,null,false)::text', A, cover_t.uid('inactive'), t0 + 1, t0 + 3), 'active login'),
    ('note too long',           format('select public.overseer_cover_set(%L,%L,%L,%L,%L,false)::text', A, B, t0 + 1, t0 + 3, repeat('x', 501)), 'too long'),
    ('nobody picked',           format('select public.overseer_cover_set(null,%L,%L,%L,null,false)::text', B, t0 + 1, t0 + 3), 'Pick')) t(nm, q, frag) loop
    v := cover_t.q('padmin', r.q);
    perform cover_t.ck('H', 'refused as a sentence: ' || r.nm, v not like 'ERR:%' and (v::jsonb ->> 'ok') = 'false' and (v::jsonb ->> 'error') like '%' || r.frag || '%', v);
  end loop;
  perform cover_t.ck('H', 'nothing was written by any refusal', (select count(*) from public.overseer_cover) = 0 and (select count(*) from public.user_coverage) = 0);

  -- an overseer with no home on file
  insert into public.user_profile (id, email, role, is_active) values (noh, 'ovnohome@t.test', 'user', true);
  insert into public.functional_assignment (user_email, assigned_role) values ('ovnohome@t.test', 'home_overseer');
  v := cover_t.q('padmin', format('select public.overseer_cover_set(%L,%L,%L,%L,null,false)::text', noh, B, t0 + 1, t0 + 3));
  perform cover_t.ck('H', 'covered overseer with no active home: refused, nothing to cover', (v::jsonb ->> 'ok') = 'false' and (v::jsonb ->> 'error') like '%no active home%', v);
  delete from public.functional_assignment where lower(user_email) = 'ovnohome@t.test'; delete from public.user_profile where id = noh;

  -- exactly 30 days is allowed; a real run writes both rows with the same dates
  v := cover_t.q('padmin', format('select public.overseer_cover_set(%L,%L,%L,%L,%L,false)::text', A, B, t0 + 1, t0 + 30, 'trip'));
  perform cover_t.ck('H', '30 days exactly: allowed, real run ok', (v::jsonb ->> 'ok') = 'true' and (v::jsonb ->> 'dry_run') = 'false', v);
  select c.* into r from public.overseer_cover c limit 1;
  perform cover_t.ck('H', 'real run wrote one overseer_cover row (dates, people, note, creator) and linked one user_coverage row with the same dates',
    (select count(*) from public.overseer_cover) = 1 and r.starts_on = t0 + 1 and r.ends_on = t0 + 30 and r.covered_user_id = A and r.covering_user_id = B and r.note = 'trip' and r.created_by = PA
    and (select count(*) from public.user_coverage u where u.id = r.user_coverage_id and u.covered_user_id = A and u.covering_user_id = B and u.starts_on = t0 + 1 and u.ends_on = t0 + 30 and u.created_by = PA) = 1);
  v := cover_t.q('padmin', format('select public.overseer_cover_set(%L,%L,%L,%L,null,false)::text', A, B, t0 + 10, t0 + 12));
  perform cover_t.ck('H', 'an overlapping window for the same pair is refused', (v::jsonb ->> 'ok') = 'false' and (v::jsonb ->> 'error') like '%overlaps%', v);
  v := cover_t.q('padmin', format('select public.overseer_cover_set(%L,%L,%L,%L,null,false)::text', A, cover_t.uid('teamlead'), t0 + 1, t0 + 3));
  perform cover_t.ck('H', 'a different covering person for the same overseer is fine (two covers may overlap)', (v::jsonb ->> 'ok') = 'true', v);

  -- end early
  select c.id into i from public.overseer_cover c where c.covering_user_id = B;
  v := cover_t.q('padmin', format('select public.overseer_cover_end(%L)::text', i));
  perform cover_t.ck('H', 'end: dry run by default, writes nothing', (v::jsonb ->> 'dry_run') = 'true' and (select cancelled_at is null from public.overseer_cover where id = i), v);
  v := cover_t.q('padmin', format('select public.overseer_cover_end(%L,false)::text', i));
  select c.cancelled_at, c.cancelled_by, u.starts_on us, u.ends_on ue into r from public.overseer_cover c join public.user_coverage u on u.id = c.user_coverage_id where c.id = i;
  perform cover_t.ck('H', 'end: row cancelled (who, when) and the task-queue window closed as of yesterday', (v::jsonb ->> 'ok') = 'true' and r.cancelled_at is not null and r.cancelled_by = PA and r.ue = t0 - 1 and r.us <= r.ue, v);
  v := cover_t.q('padmin', format('select public.overseer_cover_end(%L,false)::text', i));
  perform cover_t.ck('H', 'end: ending twice is refused', (v::jsonb ->> 'ok') = 'false' and (v::jsonb ->> 'error') like '%already ended%', v);
  perform cover_t.ck('H', 'after ending, B has no cover homes', cover_t.helper_homes('overseerB', 'overseer__cover_homes') = '');
  i := cover_t.ins('overseerA', 'overseerB', -9, -2);
  v := cover_t.q('padmin', format('select public.overseer_cover_end(%L,false)::text', i));
  perform cover_t.ck('H', 'end: a window that has already run out is refused', (v::jsonb ->> 'ok') = 'false' and (v::jsonb ->> 'error') like '%run out%', v);
  v := cover_t.q('padmin', format('select public.overseer_cover_end(%L,false)::text', gen_random_uuid()));
  perform cover_t.ck('H', 'end: an unknown id is a sentence', (v::jsonb ->> 'error') like '%No such%', v);

  -- table: nobody writes directly; who reads what
  perform cover_t.clear();
  perform cover_t.ins('overseerA', 'overseerB', 1, 3); perform cover_t.ins('overseerB', 'teamlead', 1, 3);
  perform cover_t.ck('H', 'direct insert by a signed-in login is refused (even the executive)', cover_t.q('padmin', format('insert into public.overseer_cover (covered_user_id, covering_user_id, starts_on, ends_on) values (%L,%L,%L,%L)', A, B, t0, t0 + 2)) like 'ERR:42501');
  perform cover_t.ck('H', 'direct update / delete by a signed-in login is refused', cover_t.q('padmin', 'update public.overseer_cover set ends_on = ends_on + 1') like 'ERR:42501' and cover_t.q('padmin', 'delete from public.overseer_cover') like 'ERR:42501');
  perform cover_t.ck('H', 'executive reads every row', cover_t.q('padmin', 'select count(*)::text from public.overseer_cover') = '2');
  perform cover_t.ck('H', 'a person reads only rows she is in (B: 2, A: 1, teamlead: 1, caregiver: 0, placement: 0)',
    cover_t.q('overseerB', 'select count(*)::text from public.overseer_cover') = '2' and cover_t.q('overseerA', 'select count(*)::text from public.overseer_cover') = '1'
    and cover_t.q('teamlead', 'select count(*)::text from public.overseer_cover') = '1' and cover_t.q('caregiverA', 'select count(*)::text from public.overseer_cover') = '0'
    and cover_t.q('placement', 'select count(*)::text from public.overseer_cover') = '0');
  perform cover_t.ck('H', 'anon cannot read', cover_t.q('anon', 'select count(*)::text from public.overseer_cover') = 'ERR:42501');
  perform cover_t.clear();
  begin insert into public.overseer_cover (covered_user_id, covering_user_id, starts_on, ends_on) values (A, B, t0, t0 + 30); perform cover_t.ck('H', 'table constraint: 31 days refused', false); exception when check_violation then perform cover_t.ck('H', 'table constraint: 31 days refused', true); end;
  begin insert into public.overseer_cover (covered_user_id, covering_user_id, starts_on, ends_on) values (A, B, t0, null); perform cover_t.ck('H', 'table constraint: end date required', false); exception when not_null_violation then perform cover_t.ck('H', 'table constraint: end date required', true); end;
  begin insert into public.overseer_cover (covered_user_id, covering_user_id, starts_on, ends_on) values (A, A, t0, t0 + 1); perform cover_t.ck('H', 'table constraint: no self cover', false); exception when check_violation then perform cover_t.ck('H', 'table constraint: no self cover', true); end;
  perform cover_t.clear();
end $$;
