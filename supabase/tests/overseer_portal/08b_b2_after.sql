-- B2 PROOF, part 2 (runs right AFTER migration 20261203150000). Repeats the ten-seat measurement and compares it, then runs the NAMED overseer tests
-- with real roles: overseer A on her own resident, overseer B, leadership (exec), staff who is not an overseer (rsc), an outsider (caregiver).
-- Always ends in RAISE EXCEPTION (rolled back). Expected codes: S = worked (>=1 row), 0 = ran, 0 rows, 42501 = refused by row security.
do $go$
declare
  uA uuid; uB uuid; ok boolean; c text; s text; same int := 0; diff int := 0; lines text := ''; difflines text := ''; r record;
  hid_type text; vis_present boolean; pass int := 0; fail int := 0; out text := '';
begin
  perform pg_temp.rd_measure('after');
  select uid into uA from lu where label = 'A'; select uid into uB from lu where label = 'B';

  -- named tests; t(name, expected-description, passed boolean, detail)
  -- 1. the retag attack on a HIDDEN row of her own resident: the row is invisible to her, so it must change nothing
  c := pg_temp.rd_cell(uA, pg_temp.rd_upd_sql('hid1', 'document_type = ''lic_601'''));
  select document_type into hid_type from public.resident_document where id::text = pg_temp.rd_id('hid1');
  insert into b2t (name, result, detail) values ('overseer_retag_attack_hidden_row_changes_nothing', case when c in ('0', '42501') and hid_type = 'rate_justification' then 'PASS' else 'FAIL' end, 'A update code=' || c || '; row type afterwards=' || coalesce(hid_type, 'null') || ' (0 = the row is invisible to her, 42501 = refused)');
  -- 2. the same attack on a VISIBLE row (retag lic_601 -> lic_602): refused with 42501
  c := pg_temp.rd_cell(uA, pg_temp.rd_upd_sql('vis1', 'document_type = ''lic_602'''));
  insert into b2t (name, result, detail) values ('overseer_retag_attack_visible_row_refused_42501', case when c = '42501' then 'PASS' else 'FAIL' end, 'A update code=' || c);
  -- 3. retag a visible row INTO the PIN-locked type
  c := pg_temp.rd_cell(uA, pg_temp.rd_upd_sql('vis1', 'document_type = ''ach_cc_form'', file_url = null'));
  insert into b2t (name, result, detail) values ('overseer_retag_into_pin_locked_refused_42501', case when c = '42501' then 'PASS' else 'FAIL' end, 'A update code=' || c);
  -- 4. insert for her own resident
  c := pg_temp.rd_cell(uA, pg_temp.rd_ins_sql('vis1'));
  insert into b2t (name, result, detail) values ('overseer_insert_own_resident_refused_42501', case when c = '42501' then 'PASS' else 'FAIL' end, 'A insert code=' || c);
  -- 5. delete a visible row / a hidden row of her own resident
  c := pg_temp.rd_cell(uA, pg_temp.rd_del_sql('vis1'));
  insert into b2t (name, result, detail) values ('overseer_delete_visible_row_changes_nothing', case when c in ('0', '42501') then 'PASS' else 'FAIL' end, 'A delete code=' || c);
  c := pg_temp.rd_cell(uA, pg_temp.rd_del_sql('hid1'));
  insert into b2t (name, result, detail) values ('overseer_delete_hidden_row_changes_nothing', case when c in ('0', '42501') then 'PASS' else 'FAIL' end, 'A delete code=' || c);
  -- 6. what A reads: only the visible-type row of her resident; nothing of B's resident
  s := pg_temp.rd_seen(uA, array['vis1']); c := pg_temp.rd_seen(uA, array['hid1', 'pin1']); lines := pg_temp.rd_seen(uA, array['vis2', 'hid2']);
  insert into b2t (name, result, detail) values ('overseer_reads_visible_type_of_own_resident_only', case when s = '1' and c = '0' and lines = '0' then 'PASS' else 'FAIL' end, 'A sees vis1=' || s || ' (expect 1), hid1+pin1=' || c || ' (expect 0), other home=' || lines || ' (expect 0)');
  lines := '';
  -- 7. A against the other home's resident
  c := pg_temp.rd_cell(uA, pg_temp.rd_ins_sql('vis2'));
  insert into b2t (name, result, detail) values ('overseer_A_insert_other_home_refused_42501', case when c = '42501' then 'PASS' else 'FAIL' end, 'A insert code=' || c);
  c := pg_temp.rd_cell(uA, pg_temp.rd_upd_sql('vis2', 'document_type = ''lic_602'''));
  insert into b2t (name, result, detail) values ('overseer_A_update_other_home_changes_nothing', case when c in ('0', '42501') then 'PASS' else 'FAIL' end, 'A update code=' || c);
  -- 8. overseer B, mirrored
  s := pg_temp.rd_seen(uB, array['vis2']); c := pg_temp.rd_seen(uB, array['hid2']); hid_type := pg_temp.rd_seen(uB, array['vis1', 'hid1', 'pin1']);
  insert into b2t (name, result, detail) values ('overseer_B_reads_visible_type_of_own_resident_only', case when s = '1' and c = '0' and hid_type = '0' then 'PASS' else 'FAIL' end, 'B sees vis2=' || s || ' (expect 1), hid2=' || c || ' (expect 0), A''s residents=' || hid_type || ' (expect 0)');
  c := pg_temp.rd_cell(uB, pg_temp.rd_upd_sql('vis2', 'document_type = ''lic_602'''));
  insert into b2t (name, result, detail) values ('overseer_B_retag_visible_row_refused_42501', case when c = '42501' then 'PASS' else 'FAIL' end, 'B update code=' || c);
  c := pg_temp.rd_cell(uB, pg_temp.rd_ins_sql('vis1'));
  insert into b2t (name, result, detail) values ('overseer_B_insert_A_home_refused_42501', case when c = '42501' then 'PASS' else 'FAIL' end, 'B insert code=' || c);
  -- 9. nothing the overseers tried changed any probe row
  select count(*) into same from public.resident_document d join b2ids i on i.v = d.id::text where i.k in ('hid1','vis1','pin1','hid2','vis2');
  select count(*) into diff from public.resident_document d join b2ids i on i.v = d.id::text
    where (i.k = 'hid1' and d.document_type <> 'rate_justification') or (i.k = 'hid2' and d.document_type <> 'rate_justification')
       or (i.k in ('vis1', 'vis2') and d.document_type <> 'lic_601') or (i.k = 'pin1' and d.document_type <> 'ach_cc_form');
  insert into b2t (name, result, detail) values ('probe_rows_unchanged_after_every_overseer_attempt', case when same = 5 and diff = 0 then 'PASS' else 'FAIL' end, same || ' of 5 rows present, ' || diff || ' with a changed type');
  same := 0; diff := 0;

  -- 10. existing roles unchanged: every non-overseer seat, before vs after B2
  for r in select b.seat, b.cells bc, a.cells ac from b2g b join b2g a on a.seat = b.seat and a.phase = 'after' where b.phase = 'before' order by b.seat loop
    lines := lines || format('%-10s %s  %s%s', r.seat, case when r.bc = r.ac then 'IDENTICAL' else 'DIFFERENT' end, r.ac, E'\n');
    if r.bc = r.ac then same := same + 1; else diff := diff + 1; difflines := difflines || format('DIFF seat %s%s   before: %s%s   after:  %s%s', r.seat, E'\n', r.bc, E'\n', r.ac, E'\n'); end if;
  end loop;
  insert into b2t (name, result, detail) values ('existing_roles_resident_document_access_unchanged', case when diff = 0 and same = 10 then 'PASS' else 'FAIL' end, same || ' of 10 non-overseer seats identical before and after B2, ' || diff || ' different');

  select count(*) filter (where result = 'PASS'), count(*) filter (where result = 'FAIL') into pass, fail from b2t;
  select string_agg(format('%s: %s  (%s)', result, name, detail), E'\n' order by ord) into out from b2t;
  raise exception E'B2 PROOF (rolled back). % PASS, % FAIL\n\n%\n\nNON-OVERSEER SEATS, before vs after B2 (cells: seen=probe rows visible out of 5; ins/upd/del = S worked, 0 no row, SQLSTATE = refused):\n%\n%',
    pass, fail, out, lines, coalesce(nullif(difflines, ''), 'No differing seat.');
end $go$;
