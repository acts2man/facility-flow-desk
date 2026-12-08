-- Rollback for the P21 hot water urgency change. Not a migration (kept outside supabase/migrations on purpose).
-- Puts P21 back to what the walkthrough seed wrote: the old hint text and force_urgent = false. Touches no other row.
-- Answers already saved keep the urgent flag they were given; this only changes what happens to new answers.
do $p21_rollback$
declare
  n integer;
begin
  update public.walkthrough_item
     set then_text    = 'Photo of the thermometer display. Above 120: urgent. Below 105: Maintenance task, not urgent. 105 to 120: Met.',
         force_urgent = false
   where code = 'P21';
  get diagnostics n = row_count;
  if n <> 1 then
    raise exception 'P21 rollback: expected to update exactly 1 walkthrough_item row, updated %', n;
  end if;
end $p21_rollback$;
