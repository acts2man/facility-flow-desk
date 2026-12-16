do $fin$ declare v_pass int; v_fail int; v_txt text;
begin
  select count(*) filter (where line like 'PASS %'), count(*) filter (where line like 'FAIL %') into v_pass, v_fail from pg_temp.rep;
  v_txt := 'OVERSEER-COVER LIVE PROOF FINISHED (rolled back, nothing persisted): ' || v_pass || ' PASS, ' || v_fail || ' FAIL' || E'\n'
    || coalesce((select string_agg(line, E'\n' order by ord) from pg_temp.rep where line not like 'PASS %'), '') || E'\n--- passes ---\n'
    || coalesce((select string_agg(left(line, 90), E'\n' order by ord) from pg_temp.rep where line like 'PASS %'), '') || E'\nEND OF REPORT';
  raise exception using errcode = 'P0777', message = v_txt;
end $fin$;
