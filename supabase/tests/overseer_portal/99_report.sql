-- FINAL REPORT of the combined re-run (the last file; always raises). Compact on purpose: the tool cuts long answers in the middle, so a run's
-- report shows (1) every failing line in full, (2) counts of passing lines, (3) the key evidence lines, (4) the sweep lines. The full per-line
-- text of each part is also in the temp table tt (keys res1, res2, res3, sweep) and is not shortened there.
do $r$
declare kk text; l text; cnt int; pass_n int; bad text; key text; out text := ''; sweep text; fails text := '';
begin
  foreach kk in array array['res1','res2','res3','sweep'] loop
    select count(*) filter (where x like 'PASS%'), count(*) into pass_n, cnt from unnest(string_to_array((select v from tt where tt.k = kk), E'\n')) x;
    select string_agg(x, E'\n') into bad from unnest(string_to_array((select v from tt where tt.k = kk), E'\n')) x
      where x like 'FAIL%' or x like 'MISMATCH%' or x like 'CHECK%' or x like '%MISMATCH%' or x ~ 'different: [1-9]';
    out := out || format(E'%s: %s lines, %s PASS, failing lines: %s\n', kk, cnt, pass_n, coalesce(E'\n' || bad, 'none'));
  end loop;
  -- key evidence
  select string_agg(left(x, 170), E'\n') into key from (
    select x from unnest(string_to_array((select v from tt where k = 'res2'), E'\n')) with ordinality t(x, i)
     where x ~ '^(NON-OVERSEER|A readable|B readable|residents in|A reads care_home_file|executive_director reads|care_home_file rows|100 resident)' order by i) q;
  out := out || E'\n-- locks (res2)\n' || coalesce(key, '') || E'\n';
  select string_agg(left(x, 170), E'\n' order by i) into key from unnest(string_to_array((select v from tt where k = 'res3'), E'\n')) with ordinality t(x, i)
   where x ~ '^(STORAGE|files in resident|A: files|B can read|A can list|A can read)';
  out := out || E'\n-- storage (res3)\n' || regexp_replace(coalesce(key, ''), 'can list in ', '', 'g') || E'\n';
  select string_agg(left(x, 150), E'\n' order by i) into key from unnest(string_to_array((select v from tt where k = 'res1'), E'\n')) with ordinality t(x, i)
   where x ~ '^(READABLE|MAR audit|AUDIT|caregiver can read|compliance_manager can read|failed audit|300 caregiver|audit rows|escalation|unacknowledged|walkthrough tasks|submit again|answers rows|submit:)';
  out := out || E'\n-- walkthrough / migration 2 / MAR audit (res1)\n' || coalesce(key, '') || E'\n';
  select v into sweep from tt where k = 'sweep';
  raise exception E'REPORT (rolled back)\n%\n-- SWEEP TEST (res: sweep)\n%', out, sweep;
end $r$;
