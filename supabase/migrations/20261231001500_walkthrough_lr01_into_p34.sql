-- Walkthrough: fold LR01 into P34 (owner question 2026-12-29, decided 2026-12-30).
--
-- LR01 "Furniture and fixtures are in good repair (couches, TV, tables, lamps, blinds and curtains)" and P34 "All furniture
-- and fixtures are in good repair (check all common areas including living room, ...)" sit in the same Living Room section and
-- check the same thing. P34 is the stricter of the two (health and safety bucket, asks whether it is urgent, photo of each
-- problem, repair task to Maintenance) and covers the living room already. Both have photo setting required_if_problem, so no
-- required photo is lost. LR01's examples move into P34's "what it looks like" line so nothing it named is lost either.
-- LR01 is turned off (active = false), never deleted: old answers keep pointing at it. No function names LR01 (read live
-- 2026-12-30). Same pattern as LR08 in 20261230190500.

update public.walkthrough_item
   set looks_like = 'Wobbly chairs, broken fixtures, loose handles. In the living room: worn or broken couches, TV, tables, lamps, blinds or curtains.',
       updated_at = now()
 where code = 'P34';

update public.walkthrough_item set active = false, updated_at = now() where code = 'LR01' and active;

do $chk$
begin
  if exists (select 1 from public.walkthrough_item where code = 'LR01' and active) then
    raise exception 'LR01 fold: LR01 is still active';
  end if;
  if not exists (select 1 from public.walkthrough_item where code = 'P34' and active
                   and photo_requirement = 'required_if_problem' and looks_like like '%blinds or curtains%') then
    raise exception 'LR01 fold: P34 is not active with the living room examples';
  end if;
end
$chk$;
