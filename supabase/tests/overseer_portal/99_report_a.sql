-- FINAL REPORT of the PR A re-run (the last file; always raises). Failing lines in full, counts of passing lines, key evidence, and the sweep lines.
-- The full per-line text is in the temp table tt (keys res1, sweep).
do $r$
declare kk text; cnt int; pass_n int; bad text; key text; out text := ''; sweep text;
begin
  foreach kk in array array['res1','sweep'] loop
    select count(*) filter (where x like 'PASS%'), count(*) into pass_n, cnt from unnest(string_to_array((select v from tt where tt.k = kk), E'\n')) x;
    select string_agg(x, E'\n') into bad from unnest(string_to_array((select v from tt where tt.k = kk), E'\n')) x
      where x like 'FAIL%' or x like 'MISMATCH%' or x like 'CHECK%' or x like '%MISMATCH%';
    out := out || format(E'%s: %s lines, %s PASS, failing lines: %s\n', kk, cnt, pass_n, coalesce(E'\n' || bad, 'none'));
  end loop;
  select string_agg(left(x, 150), E'\n' order by i) into key from unnest(string_to_array((select v from tt where k = 'res1'), E'\n')) with ordinality t(x, i)
   where x ~ '^(READABLE|MAR audit|AUDIT|caregiver can read|compliance_manager can read|failed audit|300 caregiver|audit rows|escalation|unacknowledged|walkthrough tasks|submit again|answers rows|submit:)';
  out := out || E'\n-- walkthrough / migration 2 / MAR audit (res1)\n' || coalesce(key, '') || E'\n';
  select v into sweep from tt where k = 'sweep';
  raise exception E'REPORT PR A (rolled back)\n%\n-- SWEEP TEST (res: sweep)\n%', out, sweep;
end $r$;
