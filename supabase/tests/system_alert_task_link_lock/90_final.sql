do $fin$ declare v_pass int; v_fail int; v_txt text; st text;
begin
  select count(*) filter (where line like 'PASS %'), count(*) filter (where line like 'FAIL %') into v_pass, v_fail from pg_temp.rep;
  v_txt := 'SYSTEM-ALERT PROOF FINISHED (rolled back, nothing persisted): ' || v_pass || ' PASS, ' || v_fail || ' FAIL' || E'\n'
    || coalesce((select string_agg(line, E'\n' order by ord) from pg_temp.rep), '') || E'\n'
    || coalesce((select string_agg(E'\n=== ' || stage || E' ===\n' || pg_temp.matrix(stage), E'\n' order by stage) from (select distinct stage from pg_temp.pr_t) s), '')
    || E'\nEND OF REPORT';
  raise exception using errcode = 'P0777', message = v_txt;
end $fin$;
