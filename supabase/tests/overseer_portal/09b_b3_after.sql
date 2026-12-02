-- B3 PROOF, part 2 (runs right AFTER migration 20261203155000). Repeats the ten-seat measurement and compares it, then runs the NAMED overseer tests with
-- real roles: overseer A (home f1), overseer B (home f2), leadership and staff seats from the grid. Always ends in RAISE EXCEPTION (rolled back).
-- Result tags: PASS, FAIL, SKIP (the probe row could not be built, so that test was not run; SKIP is never counted as a pass).
-- Cell codes: S = worked (>= 1 row), 0 = ran, 0 rows, n/a = could not be built, otherwise the SQLSTATE (42501 = refused by row security).
do $go$
declare
  uA uuid; uB uuid; f1 uuid; f2 uuid; ch1 text; ch2 text; c text; c2 text; s text; same int := 0; diff int := 0; lines text := ''; difflines text := '';
  r record; pass int := 0; fail int := 0; skip int := 0; out text := ''; n1 bigint; n2 bigint; bed2 uuid; bed1b uuid; r1 uuid; arow text; fa_own text;
  emA text; ids text[]; missing text;
  tabs text[] := array['resident_contact','resident_transportation','resident_transportation_profile','lic602_record','lic603_record','lic625_record','resident_stay','move_history'];
  tb text; bad text;
begin
  perform pg_temp.b3_measure('after');
  perform pg_temp.b3_a_measure('after');
  select uid, email into uA, emA from lu where label = 'A'; select uid into uB from lu where label = 'B';
  select v::uuid into f1 from b3ids where k = 'f1'; select v::uuid into f2 from b3ids where k = 'f2';
  select v into ch1 from b3ids where k = 'ch1'; select v into ch2 from b3ids where k = 'ch2';

  -- ── care_home ──
  select count(*) into n1 from public.care_home where facility_id = f1; select count(*) into n2 from public.care_home where facility_id = f2;
  s := pg_temp.b3_count(uA, format('select count(*) from public.care_home where facility_id = %L', f1)); c := pg_temp.b3_count(uA, format('select count(*) from public.care_home where facility_id = %L', f2));
  insert into b3t (name, result, detail) values ('care_home_A_reads_own_home_only', case when s = n1::text and c = '0' and n1 > 0 then 'PASS' else 'FAIL' end, 'A sees own=' || s || ' (owner sees ' || n1 || '), other home=' || c || ' (expect 0)');
  c := pg_temp.b3_cell(uA, format('update public.care_home set facility_id = facility_id where facility_id = %L', f1));
  c2 := pg_temp.b3_cell(uA, format('update public.care_home set facility_id = facility_id where facility_id = %L', f2));
  insert into b3t (name, result, detail) values ('care_home_A_update_own_refused_42501_other_changes_nothing', case when c = '42501' and c2 = '0' then 'PASS' else 'FAIL' end, 'own=' || c || ' other=' || c2);
  c := pg_temp.b3_cell(uA, format('delete from public.care_home where facility_id = %L', f1)); c2 := pg_temp.b3_cell(uA, format('delete from public.care_home where facility_id = %L', f2));
  insert into b3t (name, result, detail) values ('care_home_A_delete_changes_nothing', case when c in ('0','42501') and c2 in ('0','42501') then 'PASS' else 'FAIL' end, 'own=' || c || ' other=' || c2);
  c := pg_temp.b3_cell(uA, format('insert into public.care_home select * from jsonb_populate_record(null::public.care_home, jsonb_set(jsonb_set((select to_jsonb(x) from public.care_home x where x.facility_id = %L limit 1), ''{id}'', to_jsonb(%L::text)), ''{facility_id}'', to_jsonb(%L::text)))', f1, gen_random_uuid()::text, f2));
  insert into b3t (name, result, detail) values ('care_home_A_insert_for_other_home_refused_42501', case when c = '42501' then 'PASS' else 'FAIL' end, 'insert code=' || c);

  -- ── facility ──
  s := pg_temp.b3_count(uA, 'select count(*) from public.facility'); c := pg_temp.b3_count(uA, format('select count(*) from public.facility where id = %L', f2));
  insert into b3t (name, result, detail) values ('facility_A_reads_only_her_home', case when s = '1' and c = '0' then 'PASS' else 'FAIL' end, 'A sees ' || s || ' facility rows (expect 1: her home), other home=' || c);
  c := pg_temp.b3_cell(uA, format('update public.facility set id = id where id = %L', f1)); c2 := pg_temp.b3_cell(uA, format('update public.facility set id = id where id = %L', f2));
  insert into b3t (name, result, detail) values ('facility_A_update_own_refused_42501_other_changes_nothing', case when c = '42501' and c2 = '0' then 'PASS' else 'FAIL' end, 'own=' || c || ' other=' || c2);
  c := pg_temp.b3_cell(uA, format('delete from public.facility where id = %L', f1)); c2 := pg_temp.b3_cell(uA, format('delete from public.facility where id = %L', f2));
  insert into b3t (name, result, detail) values ('facility_A_delete_changes_nothing', case when c in ('0','42501') and c2 in ('0','42501') then 'PASS' else 'FAIL' end, 'own=' || c || ' other=' || c2);
  s := pg_temp.b3_count(uB, 'select count(*) from public.facility'); c := pg_temp.b3_count(uB, format('select count(*) from public.facility where id = %L', f2));
  insert into b3t (name, result, detail) values ('facility_B_reads_only_her_home', case when s = '1' and c = '1' then 'PASS' else 'FAIL' end, 'B sees ' || s || ' rows, own=' || c);

  -- ── facility_document / facility_license / facility_licensing_visit ──
  foreach tb in array array['facility_document', 'facility_license', 'facility_licensing_visit'] loop
    select string_agg(k, ',') into missing from b3ids where k in (tb || '1', tb || '2') and v like 'NONE:%';
    if missing is not null then
      insert into b3t (name, result, detail) values (tb || '_probe_rows', 'SKIP', 'probe row could not be built (' || missing || '); this table was only compared before/after for the ten seats, which is empty-table equality');
      continue;
    end if;
    c := pg_temp.b3_count(uA, format('select count(*) from public.%I where facility_id = %L', tb, f1)); c2 := pg_temp.b3_count(uA, format('select count(*) from public.%I where facility_id = %L', tb, f2));
    if tb = 'facility_document' then
      insert into b3t (name, result, detail) values (tb || '_A_reads_own_home_only', case when c = '1' and c2 = '0' then 'PASS' else 'FAIL' end, 'own=' || c || ' (expect 1), other=' || c2 || ' (expect 0)');
    else
      insert into b3t (name, result, detail) values (tb || '_A_reads_nothing', case when c = '0' and c2 = '0' then 'PASS' else 'FAIL' end, 'own=' || c || ' other=' || c2 || ' (expect 0 and 0; this table is also closed by is_facility_licensing_access())');
    end if;
    c := pg_temp.b3_cell(uA, format('update public.%I set facility_id = facility_id where facility_id = %L', tb, f1));
    insert into b3t (name, result, detail) values (tb || '_A_update_own_home_changes_nothing', case when c in ('0','42501') then 'PASS' else 'FAIL' end, 'update code=' || c);
    c := pg_temp.b3_cell(uA, format('delete from public.%I where facility_id = %L', tb, f1));
    insert into b3t (name, result, detail) values (tb || '_A_delete_own_home_changes_nothing', case when c in ('0','42501') then 'PASS' else 'FAIL' end, 'delete code=' || c);
  end loop;

  -- ── user_facility_access: writes ──
  c := pg_temp.b3_cell(uA, format('insert into public.user_facility_access (user_id, user_email, facility_id) values (%L, %L, %L)', uA, emA, f2));
  c2 := pg_temp.b3_cell(uA, format('insert into public.user_facility_access (user_id, user_email, facility_id) values (%L, %L, %L)', uA, emA, f1));
  insert into b3t (name, result, detail) values ('user_facility_access_A_insert_refused_42501', case when c = '42501' and c2 = '42501' then 'PASS' else 'FAIL' end, 'other home=' || c || ', own home=' || c2);
  c := pg_temp.b3_cell(uA, format('update public.user_facility_access set user_id = %L where user_id = %L', uA, uB)); c2 := pg_temp.b3_cell(uA, format('delete from public.user_facility_access where user_id = %L', uB));
  insert into b3t (name, result, detail) values ('user_facility_access_A_update_and_delete_B_row_change_nothing', case when c in ('0','42501') and c2 in ('0','42501') then 'PASS' else 'FAIL' end, 'update=' || c || ' delete=' || c2);
  s := pg_temp.b3_count(uA, 'select count(*) from public.user_facility_access'); select count(*) into n1 from public.user_facility_access;
  insert into b3t (name, result, detail) values ('user_facility_access_reads_unchanged', case when s = n1::text then 'PASS' else 'FAIL' end, 'A sees ' || s || ' of ' || n1 || ' rows (reads are deliberately NOT narrowed by B3)');

  -- ── functional_assignment ──
  select count(*) into n1 from public.functional_assignment where lower(user_email) = lower(emA) or care_home_id = ch1;
  s := pg_temp.b3_count(uA, 'select count(*) from public.functional_assignment');
  insert into b3t (name, result, detail) values ('functional_assignment_A_reads_own_row_and_her_homes_staff_only', case when s = n1::text and n1 >= 2 then 'PASS' else 'FAIL' end, 'A sees ' || s || ' rows; expected own row + staff of her home''s care home = ' || n1);
  c := pg_temp.b3_count(uA, format('select count(*) from public.functional_assignment where care_home_id = %L', ch2)); c2 := pg_temp.b3_count(uA, format('select count(*) from public.functional_assignment where care_home_id = %L', ch1));
  insert into b3t (name, result, detail) values ('functional_assignment_A_other_home_staff_hidden', case when c = '0' and c2::int >= 1 then 'PASS' else 'FAIL' end, 'other home=' || c || ' (expect 0), own home=' || c2 || ' (expect >= 1)');
  c := pg_temp.b3_count(uA, format('select count(*) from public.functional_assignment where lower(user_email) = lower(%L)', emA));
  insert into b3t (name, result, detail) values ('functional_assignment_A_can_still_read_her_own_role_row', case when c = '1' then 'PASS' else 'FAIL' end, 'own row count=' || c);
  c := pg_temp.b3_cell(uA, format('update public.functional_assignment set care_home_id = care_home_id where lower(user_email) = lower(%L)', emA));
  c2 := pg_temp.b3_cell(uA, format('update public.functional_assignment set care_home_id = %L where care_home_id = %L', ch2, ch1));
  insert into b3t (name, result, detail) values ('functional_assignment_A_update_refused_42501', case when c = '42501' and c2 = '42501' then 'PASS' else 'FAIL' end, 'own row=' || c || ' home staff row=' || c2);
  c := pg_temp.b3_cell(uA, format('delete from public.functional_assignment where lower(user_email) = lower(%L) or care_home_id = %L', emA, ch1));
  c2 := pg_temp.b3_cell(uA, 'insert into public.functional_assignment (user_email, assigned_role) values (''b3probe-new@example.invalid'', ''caregiver'')');
  insert into b3t (name, result, detail) values ('functional_assignment_A_delete_changes_nothing_insert_refused', case when c in ('0','42501') and c2 = '42501' then 'PASS' else 'FAIL' end, 'delete=' || c || ' insert=' || c2);

  -- ── storage: facility-documents ──
  s := pg_temp.b3_count(uA, format('select count(*) from storage.objects where bucket_id = ''facility-documents'' and name like %L', f1::text || '/%'));
  c := pg_temp.b3_count(uA, format('select count(*) from storage.objects where bucket_id = ''facility-documents'' and name like %L', f2::text || '/%'));
  c2 := pg_temp.b3_count(uB, format('select count(*) from storage.objects where bucket_id = ''facility-documents'' and name like %L', f2::text || '/%'));
  insert into b3t (name, result, detail) values ('storage_facility_documents_A_reads_own_home_folder_only', case when s = '1' and c = '0' and c2 = '1' then 'PASS' else 'FAIL' end, 'A: own folder=' || s || ' (expect 1), other home folder=' || c || ' (expect 0); B: her own folder=' || c2 || ' (expect 1)');

  -- ── assignment ──
  select a.resident_id into r1 from public.assignment a join public.bed b on b.id = a.bed_id join public.room rm on rm.id = b.room_id join public.resident rs on rs.id = a.resident_id
    where rm.facility_id = f1 and a.status = 'active' and rs.status = 'active' order by a.id limit 1;
  select b.id into bed2 from public.bed b join public.room rm on rm.id = b.room_id where rm.facility_id = f2 order by b.id limit 1;
  select b.id into bed1b from public.bed b join public.room rm on rm.id = b.room_id where rm.facility_id = f1 and b.id not in (select bed_id from public.assignment where resident_id = r1 and bed_id is not null) order by (b.id in (select bed_id from public.assignment where bed_id is not null)), b.id limit 1;
  c := pg_temp.b3_cell(uA, format('insert into public.assignment select (jsonb_populate_record(null::public.assignment, jsonb_set(jsonb_set(to_jsonb(x), ''{id}'', to_jsonb(%L::text)), ''{bed_id}'', to_jsonb(%L::text)))).* from (select * from public.assignment where resident_id = %L and status = ''active'' limit 1) x', gen_random_uuid()::text, bed2, r1));
  insert into b3t (name, result, detail) values ('assignment_A_insert_into_other_home_bed_refused_42501', case when c = '42501' then 'PASS' else 'FAIL' end, 'insert code=' || c);
  c := pg_temp.b3_cell(uA, format('update public.assignment set bed_id = %L where resident_id = %L and status = ''active''', bed2, r1));
  insert into b3t (name, result, detail) values ('assignment_A_move_onto_other_home_bed_refused_42501', case when c = '42501' then 'PASS' else 'FAIL' end, 'update code=' || c);
  if bed1b is null then
    insert into b3t (name, result, detail) values ('assignment_A_move_within_her_home_not_blocked_by_B3', 'SKIP', 'no second bed in her home to test with');
  else
    c := pg_temp.b3_cell(uA, format('update public.assignment set bed_id = %L where resident_id = %L and status = ''active''', bed1b, r1));
    insert into b3t (name, result, detail) values ('assignment_A_move_within_her_home_not_blocked_by_B3', case when c <> '42501' then 'PASS' else 'FAIL' end, 'update code=' || c || ' (S or a constraint code is fine; 42501 would mean B3 blocked it)');
  end if;
  c := pg_temp.b3_cell(uA, format('delete from public.assignment where resident_id = %L', r1));
  insert into b3t (name, result, detail) values ('assignment_A_delete_changes_nothing', case when c in ('0','42501') then 'PASS' else 'FAIL' end, 'delete code=' || c);

  -- ── the Residents-tab tables: rows of other homes' residents, before and after ──
  bad := '';
  for r in select b.tbl, b.n bn, a.n an from b3a b join b3a a on a.tbl = b.tbl and a.phase = 'after' where b.phase = 'before' and b.tbl like 'outside_rows_with_Residents_tab:%' order by b.tbl loop
    lines := lines || format('%s: before=%s after=%s%s', r.tbl, r.bn, r.an, E'\n');
    if r.an <> '0' then bad := bad || r.tbl || '=' || r.an || ' '; end if;
  end loop;
  insert into b3t (name, result, detail) values ('residents_tab_tables_show_no_other_home_rows_after_B3', case when bad = '' then 'PASS' else 'FAIL' end,
    coalesce(nullif(bad, ''), 'all eight tables show 0 outside rows to A even with the Residents tab') || E'\n' || lines);
  lines := '';

  -- ── existing roles unchanged: every non-overseer seat, every table, before vs after ──
  for r in select b.seat as seat, count(*) filter (where b.cells = a.cells) as same_n, count(*) filter (where b.cells <> a.cells) as diff_n
           from b3g b join b3g a on a.seat = b.seat and a.tbl = b.tbl and a.phase = 'after' where b.phase = 'before' group by b.seat order by b.seat loop
    lines := lines || format('%-10s %s  (%s cells identical, %s different)%s', r.seat, case when r.diff_n = 0 then 'IDENTICAL' else 'DIFFERENT' end, r.same_n, r.diff_n, E'\n');
    if r.diff_n = 0 then same := same + 1; else diff := diff + 1; end if;
  end loop;
  for r in select b.seat, b.tbl, b.cells bc, a.cells ac from b3g b join b3g a on a.seat = b.seat and a.tbl = b.tbl and a.phase = 'after' where b.phase = 'before' and b.cells <> a.cells order by 1, 2 loop
    difflines := difflines || format('DIFF seat %s table %s%s   before: %s%s   after:  %s%s', r.seat, r.tbl, E'\n', r.bc, E'\n', r.ac, E'\n');
  end loop;
  insert into b3t (name, result, detail) values ('existing_roles_access_unchanged_on_every_B3_table', case when diff = 0 and same = 10 then 'PASS' else 'FAIL' end,
    same || ' of 10 non-overseer seats identical before and after B3 on 16 tables + the facility-documents bucket, ' || diff || ' different');

  select count(*) filter (where result = 'PASS'), count(*) filter (where result = 'FAIL'), count(*) filter (where result = 'SKIP') into pass, fail, skip from b3t;
  select string_agg(format('%s: %s  (%s)', result, name, detail), E'\n' order by ord) into out from b3t;
  raise exception E'B3 PROOF (rolled back). % PASS, % FAIL, % SKIP\n\n%\n\nNON-OVERSEER SEATS, before vs after B3:\n%\n%\n\nOVERSEER A, before -> after (counts):\n%',
    pass, fail, skip, out, lines, coalesce(nullif(difflines, ''), 'No differing seat.'),
    (select string_agg(format('%s: %s -> %s', b.tbl, b.n, a.n), E'\n' order by b.tbl) from b3a b join b3a a on a.tbl = b.tbl and a.phase = 'after' where b.phase = 'before' and b.tbl not like 'outside_rows%');
end $go$;
