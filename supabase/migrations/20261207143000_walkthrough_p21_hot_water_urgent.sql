-- Walkthrough item P21 (hot water): urgent when ABOVE 120 or BELOW 105. 105 to 120 is Met.
-- Owner decision 2026-12-07. Before this, only "above 120" was urgent and "below 105" was a plain Maintenance task.
--
-- Data only: one row of public.walkthrough_item (code = 'P21'), two columns, nothing else.
--   then_text    the hint the overseer reads after choosing Needs attention or Not met.
--   force_urgent true. The existing trigger trg_walkthrough_answer_force_urgent (migration walkthrough_item_force_urgent)
--                then sets urgent = true on every Needs attention or Not met answer to P21, whatever the client sent.
--                A Met or N/A answer is never made urgent. ask_urgent is already true, so the checkbox still shows.
-- No schema change, no function change, no other row. The seed migration is left as it was (a test pins it byte for byte).
-- Re-running is safe: it writes the same two values again. It fails loudly (rolls the deploy back) if P21 is not exactly one row.
-- Rollback: supabase/rollbacks/ (outside migrations on purpose).

do $p21$
declare
  n integer;
begin
  update public.walkthrough_item
     set then_text    = 'Photo of the thermometer display. Above 120 or below 105: urgent. 105 to 120: Met.',
         force_urgent = true
   where code = 'P21';
  get diagnostics n = row_count;
  if n <> 1 then
    raise exception 'P21 hot water: expected to update exactly 1 walkthrough_item row, updated %', n;
  end if;
end $p21$;
