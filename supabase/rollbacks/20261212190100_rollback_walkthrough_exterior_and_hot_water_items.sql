-- Rollback for 20261212190100_walkthrough_exterior_and_hot_water_items.
-- Kept OUTSIDE supabase/migrations on purpose: it is never applied by a deploy.
--
-- Removes the 13 new items and puts the section CHECK back to its five values. It REFUSES, changing nothing, when any answer already
-- points at one of the 13 items (that means the items were turned on and used: do not delete answers, switch the items off instead:
--   update public.walkthrough_item set active = false where code in (...)). It also refuses if P21 is not active, because deleting
-- the new water items while P21 is off would leave the home with no hot-water check.

do $rb$
declare n_ans integer; n_del integer; p21_on boolean;
begin
  select count(*) into n_ans from public.walkthrough_answer a join public.walkthrough_item i on i.id = a.item_id
   where i.code in ('P21K', 'P21B', 'X01', 'X02', 'X03', 'X04', 'X05', 'X06', 'X07', 'X08', 'X09', 'X10', 'X11');
  if n_ans > 0 then
    raise exception 'rollback refused: % answer(s) already use the new walkthrough items. Switch the items off (active = false) instead of deleting them.', n_ans;
  end if;
  select active into p21_on from public.walkthrough_item where code = 'P21';
  if p21_on is distinct from true then
    raise exception 'rollback refused: P21 is not active. Switch P21 back on before removing the new hot-water items.';
  end if;
  delete from public.walkthrough_item
   where code in ('P21K', 'P21B', 'X01', 'X02', 'X03', 'X04', 'X05', 'X06', 'X07', 'X08', 'X09', 'X10', 'X11');
  get diagnostics n_del = row_count;
  if n_del <> 13 then
    raise exception 'rollback: expected to delete exactly 13 rows, deleted %', n_del;
  end if;
  alter table public.walkthrough_item drop constraint if exists walkthrough_item_section_check;
  alter table public.walkthrough_item add constraint walkthrough_item_section_check
    check (section = any (array['physical_plant', 'forms', 'resident_care', 'resident_check', 'room_sheet']));
end $rb$;
