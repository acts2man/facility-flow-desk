-- PR B WRITE GRID, part 2 (runs right AFTER migration 3). Same function, same data; then compares every cell and STORES the report in gridreport (printed by 07b).
do $g$ begin perform pg_temp.grid_run('after'); end $g$;

do $r$
declare r record; same int := 0; diff int := 0; lines text := ''; difflines text := ''; tl text; rowsum text := '';
begin
  select string_agg(ord || '=' || tbl, ' ' order by ord) into tl from gtables;
  for r in select b.seat, b.cmd, b.codes bc, a.codes ac, b.odd bo, a.odd ao from gr b join gr a on a.seat = b.seat and a.cmd = b.cmd and a.phase = 'after'
           where b.phase = 'before' order by b.seat, b.cmd loop
    lines := lines || format('%-10s %-6s before %s  after %s  %s%s', r.seat, r.cmd, r.bc, r.ac, case when r.bc = r.ac then 'IDENTICAL' else 'DIFFERENT' end, E'\n');
    for i in 1..16 loop
      if substr(r.bc, i, 1) = substr(r.ac, i, 1) then same := same + 1; else diff := diff + 1;
        difflines := difflines || format('DIFF seat %s %s table #%s: %s -> %s%s', r.seat, r.cmd, i, substr(r.bc, i, 1), substr(r.ac, i, 1), E'\n'); end if;
    end loop;
  end loop;
  select string_agg(ord || ' ' || tbl || ': ' || (select count(*) from gr g where g.phase = 'before' and substr(g.codes, ord, 1) = '-')::text || ' cells had no row', E'\n' order by ord) into rowsum
    from gtables where exists (select 1 from gr g where g.phase = 'before' and substr(g.codes, ord, 1) = '-');
  insert into gridreport values (format(E'PR B WRITE GRID (rolled back). Tables, in column order: %s\nLegend: S worked, 0 ran with 0 rows, X refused 42501, u unique, n not-null, f foreign key, c check, ? other, - no row to test\n\nSEAT x COMMAND (10 seats x 3 commands x 16 tables = 480 cells):\n%s\nCELLS compared: %s  identical: %s  DIFFERENT: %s\n%s\nTABLES WITH NO ROW TO TEST (cells shown as -):\n%s\nOTHER ERRORS (?), by seat/cmd, before: %s',
    tl, lines, same + diff, same, diff, coalesce(nullif(difflines, ''), 'No differing cell.' || E'\n'), coalesce(rowsum, 'none'),
    (select coalesce(string_agg(seat || '/' || cmd || ': ' || odd, ' | '), 'none') from gr where phase = 'before' and odd <> '')));
end $r$;
