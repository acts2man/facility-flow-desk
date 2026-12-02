-- PART 1 TAIL + SWEEP TEST report (rolled back). Prints the lines of the walkthrough run from 'A updates her own MAR task status' to the end
-- (the section the first combined answer lost to the tool's length cut), then the sweep test. PASS lines are shortened.
do $r$
declare tail text; sw text;
begin
  select string_agg(case when l like 'PASS%' then left(l, 62) else left(l, 230) end, E'\n' order by i) into tail
    from unnest(string_to_array((select v from tt where k = 'res1'), E'\n')) with ordinality as x(l, i)
   where i >= (select min(i2) from unnest(string_to_array((select v from tt where k = 'res1'), E'\n')) with ordinality as y(l2, i2) where l2 like 'A updates her own MAR task status%');
  select v into sw from tt where k = 'sweep';
  raise exception E'PART 1 TAIL (rolled back)\n%\n\nSWEEP TEST (rolled back)\n%', tail, sw;
end $r$;
