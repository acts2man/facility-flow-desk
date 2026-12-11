-- Rollback for 20261211143000_walkthrough_photo_item_values.
-- Kept OUTSIDE supabase/migrations on purpose: it is never applied by a deploy.
--
-- Puts the seven rows back to 'optional' and nothing else. It refuses unless it updated exactly 7 rows and the table then
-- holds no non-optional item at all (which is where live was before that migration: all 64 items 'optional',
-- read on 2026-12-11).
--
-- Run this BEFORE the rollback of 20261211141500 (that one refuses while any row still holds 'required_if_problem').

do $rb$
declare n integer; left_over text;
begin
  update public.walkthrough_item set photo_requirement = 'optional'
   where code in ('P18', 'P21', 'P22', 'P33', 'P34', 'P39', 'P40');
  get diagnostics n = row_count;
  if n <> 7 then
    raise exception 'rollback of the walkthrough photo item values: expected to update exactly 7 rows, updated %', n;
  end if;

  select string_agg(code || '=' || photo_requirement, ',' order by code) into left_over
    from public.walkthrough_item where photo_requirement <> 'optional';
  if left_over is not null then
    raise exception 'rollback of the walkthrough photo item values: some item is still not optional - %. Decide what to do with it by hand.', left_over;
  end if;
end $rb$;
