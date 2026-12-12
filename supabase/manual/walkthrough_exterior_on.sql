-- ON statement: turns the 11 Exterior items on. Run by hand (owner), only after reading the item list in the PR.
-- Safe to run twice. Refuses (changes nothing) unless all 11 rows exist. It touches nothing else.
do $on$
declare n integer;
begin
  update public.walkthrough_item set active = true, updated_at = now()
   where section = 'exterior' and code in ('X01', 'X02', 'X03', 'X04', 'X05', 'X06', 'X07', 'X08', 'X09', 'X10', 'X11');
  get diagnostics n = row_count;
  if n <> 11 then
    raise exception 'exterior on: expected 11 rows, updated % - nothing was changed', n;
  end if;
end $on$;
-- To turn them back off: the same statement with active = false.
