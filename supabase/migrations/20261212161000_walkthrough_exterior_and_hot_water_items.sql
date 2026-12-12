-- Walkthrough: an Exterior section and the hot-water check split in two. EVERY NEW ITEM IS INSERTED INACTIVE.
-- Nothing an overseer sees changes when this runs: walkthrough_items_list() lists only active items, and every existing item
-- keeps its row, its active flag and its answers. P21 (the old single hot-water item) stays ACTIVE until the swap statement is run
-- by hand (supabase/manual/walkthrough_hot_water_swap.sql). The Exterior items come on with supabase/manual/walkthrough_exterior_on.sql.
-- Rollback: supabase/rollbacks/20261212161000_rollback_walkthrough_exterior_and_hot_water_items.sql (outside migrations on purpose).
--
-- What it changes:
--   1. widens CHECK walkthrough_item_section_check by ONE value, 'exterior' (a wider list, so every existing row still passes).
--   2. inserts 13 rows, active = false: P21K and P21B (hot water, kitchen and bathrooms) and X01..X11 (Exterior).
--      on conflict (code) do nothing, so re-running it can never switch a row off again after the owner has turned it on.
-- It does not touch: any existing walkthrough_item row, walkthrough_answer, task, any function, the photo values of P18/P21/P22/P33/P34/P39/P40.
--
-- Citations: this repository's convention (see the seed migration) is that check_text ends with "Unchecked against official text."
-- or says "House standard.". The Title 22 text could not be read while this was written, so NO new Title 22 number is invented:
--   the two water items repeat the citation P21 already carries, and every Exterior item says "House standard." and sits in the bucket
--   the owner proposal below gives it. Add a citation to check_text once it has been read against the official text.
-- Photos: new Maintenance-category items are 'required_if_problem' (the same pattern as P18/P33/P34/P40), the hot-water items are
--   'required' like P21 (owner rule for P21), the rest are 'optional'.
-- P21B asks once per bathroom: per_resident = true, so the screen offers one row per bathroom (the row name is typed, 60 characters).

alter table public.walkthrough_item drop constraint if exists walkthrough_item_section_check;
alter table public.walkthrough_item add constraint walkthrough_item_section_check
  check (section = any (array['physical_plant', 'forms', 'resident_care', 'resident_check', 'room_sheet', 'exterior']));

insert into public.walkthrough_item
  (code, section, section_label, sort, label, category, ask_urgent, photo_requirement, find_it_first, per_resident, force_urgent, bucket, looks_like, check_text, then_text, active)
values
  ('P21K', 'physical_plant', 'Physical Plant', 211, 'Hot water at the kitchen sink: between 105 and 120 degrees', 'maintenance', true, 'required', false, false, true, 'health_safety',
   'Water feels too hot or too cold.',
   'Run the kitchen hot tap for a minute and read it with a thermometer. Rule: 22 CCR 87303(e)(2). Unchecked against official text.',
   'Photo of the thermometer display. Above 120 or below 105: urgent. 105 to 120: Met.', false),
  ('P21B', 'physical_plant', 'Physical Plant', 212, 'Hot water at each bathroom: between 105 and 120 degrees (one row for each bathroom)', 'maintenance', true, 'required', false, true, true, 'health_safety',
   'Water feels too hot or too cold.',
   'Add a row for each bathroom (type a short name such as Hall bath). Run its hot tap for a minute and read it with a thermometer. Rule: 22 CCR 87303(e)(2). Unchecked against official text.',
   'Photo of the thermometer display. Above 120 or below 105: urgent. 105 to 120: Met.', false),
  ('X01', 'exterior', 'Exterior', 810, 'Window screens are in place with no tears or holes', 'maintenance', false, 'required_if_problem', false, false, false, 'other',
   'Missing, torn or bent screens.', 'Walk the outside of the home and look at every window. House standard.', 'Photo of the window. Repair task to Maintenance.', false),
  ('X02', 'exterior', 'Exterior', 820, 'Gutters and roof edge are secure, clear and not sagging', 'maintenance', false, 'required_if_problem', false, false, false, 'other',
   'Sagging or loose gutter, shingles at the edge, water stains on the wall.', 'Look up along the whole roof edge from the ground. Do not climb. House standard.', 'Photo. Repair task to Maintenance.', false),
  ('X03', 'exterior', 'Exterior', 830, 'Walkways, steps and handrails are safe: even, clear, no loose boards, handrails firm', 'maintenance', true, 'required_if_problem', false, false, false, 'health_safety',
   'Cracks, lifted pavers, loose rail, clutter, wet or slick spots.', 'Walk every path and step a resident would use. Shake each handrail. House standard.', 'Photo. Repair task to Maintenance. Ask Unsafe right now? if someone could trip or fall today.', false),
  ('X04', 'exterior', 'Exterior', 840, 'Driveway and parking area are clear, with no large holes or oil leaks, and an ambulance can get in', 'maintenance', false, 'required_if_problem', false, false, false, 'other',
   'Potholes, cars blocking the way, standing water, oil pools.', 'Look at the whole driveway and the curb in front of the home. House standard.', 'Photo. Repair task to Maintenance.', false),
  ('X05', 'exterior', 'Exterior', 850, 'Fence and gate are in good repair and the gate latches', 'maintenance', true, 'required_if_problem', false, false, false, 'health_safety',
   'Broken boards, gaps, a gate that does not latch or stays open.', 'Walk the fence line and test the gate latch. House standard.', 'Photo. Repair task to Maintenance. Ask Unsafe right now? if a resident could walk out unseen.', false),
  ('X06', 'exterior', 'Exterior', 860, 'Exterior lights work (front door, paths, back door)', 'maintenance', false, 'required_if_problem', false, false, false, 'health_safety',
   'Dark bulb, dark path, light on a timer that is wrong.', 'Check at dusk if you can, or switch each light on and off. House standard.', 'Photo. Bulb or repair task to Maintenance.', false),
  ('X07', 'exterior', 'Exterior', 870, 'House number is clearly visible from the street', 'maintenance', false, 'required_if_problem', false, false, false, 'other',
   'Number missing, faded, covered by a plant or too small.', 'Stand at the curb and read the number. House standard.', 'Photo from the street. Task to Maintenance.', false),
  ('X08', 'exterior', 'Exterior', 880, 'Trash area is clean, lids closed, no overflow or smell, bins away from doors and windows', 'cleaning', false, 'optional', false, false, false, 'other',
   'Overflowing bins, open lids, smell, flies.', 'Look at every bin and the ground around it. House standard.', 'Photo. Task to Cleaning.', false),
  ('X09', 'exterior', 'Exterior', 890, 'Yard has no hazards: holes, tools, standing water, sharp or poisonous plants, broken furniture', 'safety', true, 'optional', false, false, false, 'health_safety',
   'Anything a resident could trip on, cut on or eat.', 'Walk the whole yard, front and back. House standard.', 'Photo. Task to Safety. Ask Unsafe right now? if a hazard is where residents walk or sit.', false),
  ('X10', 'exterior', 'Exterior', 900, 'Exterior doors open freely and lock properly, and every exit can be opened from inside', 'maintenance', true, 'required_if_problem', false, false, false, 'health_safety',
   'Sticking door, broken lock, blocked exit, chain or key needed to get out.', 'Open and close every outside door and test its lock. House standard.', 'Photo. Repair task to Maintenance. Ask Unsafe right now? if an exit is blocked.', false),
  ('X11', 'exterior', 'Exterior', 910, 'Ramps are safe: solid, non-slip, clear and with rails (if the home has a ramp)', 'maintenance', true, 'required_if_problem', false, false, false, 'health_safety',
   'Loose boards, worn grip, moss or ice, no rail, clutter at the top or bottom.', 'Walk up and down the ramp and shake the rails. Answer N/A if the home has no ramp. House standard.', 'Photo. Repair task to Maintenance. Ask Unsafe right now? if a wheelchair could slip or tip.', false)
on conflict (code) do nothing;

do $chk$
declare n integer;
begin
  select count(*) into n from public.walkthrough_item
   where code in ('P21K', 'P21B', 'X01', 'X02', 'X03', 'X04', 'X05', 'X06', 'X07', 'X08', 'X09', 'X10', 'X11');
  if n <> 13 then
    raise exception 'walkthrough exterior / hot water items: expected 13 new rows to exist, found %', n;
  end if;
end $chk$;
