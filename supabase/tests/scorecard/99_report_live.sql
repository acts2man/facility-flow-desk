-- Always ends the batch in RAISE EXCEPTION so nothing persists. The message is the compact report.
do $rep$ declare v text; begin
  select 'PASS=' || count(*) filter (where ok) || ' FAIL=' || count(*) filter (where not ok) || E'\n' ||
         coalesce(string_agg(msg, E'\n' order by n) filter (where not ok), 'no failures') into v from tres;
  raise exception 'SCORECARD PROOF (rolled back): %', v;
end $rep$;
