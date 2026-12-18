-- Walkthrough sections follow each home's Home Setup (owner decision 2026-12-18).
-- * Hot water: P21B (one row per bathroom, photo of the thermometer) moves into Bathroom(s) and is switched on.
-- * Caregiver rooms: new SR02, one row per caregiver room ("is locked"); SR01 (one answer for the whole home) is
--   switched off so its past answers stay as they were. A home whose setup says 0 caregiver rooms gets no row and no section.
-- The screen fills the rows ("Bathroom 1", "Caregiver room 1", ...) from home_setup; nothing here reads or writes home_setup.
-- Re-running is safe (on conflict do nothing / same updates). No past answer is changed.

-- 20261217071000 meant to do this (its P21B insert hit "on conflict do nothing" because the row already existed), so the
-- values below are the ones that migration wrote down.
update public.walkthrough_item
   set section = 'bathrooms', section_label = 'Bathroom(s)', sort = 2005, active = true, ask_urgent = true, force_urgent = true,
       photo_requirement = 'required', per_resident = true, bucket = 'health_safety',
       label = 'Hot water at each bathroom: between 105 and 120 degrees (one row for each bathroom)',
       looks_like = 'Water feels too hot or too cold.',
       check_text = 'Run its hot tap for a minute and read it with a thermometer. Rule: 22 CCR 87303(e)(2). Unchecked against official text.',
       then_text = 'Photo of the thermometer display. Above 120 or below 105: urgent. 105 to 120: Met.'
 where code = 'P21B';

insert into public.walkthrough_item
  (code, section, section_label, sort, label, category, ask_urgent, photo_requirement, find_it_first, per_resident, force_urgent, bucket, looks_like, check_text, then_text, active)
values
  ('SR02', 'staff_room', 'Caregiver Room', 2501, 'Caregiver room is locked (one row for each caregiver room)', 'safety', true, 'optional', false, true, false, 'health_safety', 'Not as it should be.', 'Look at it in person. House standard.', 'Needs attention or Not met: add a note. Photo if asked. A task is created.', true)
on conflict (code) do nothing;

update public.walkthrough_item set active = false where code = 'SR01';
