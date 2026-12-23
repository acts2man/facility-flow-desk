-- Walkthrough wording (owner decision 2026-12-18, phone redesign).
-- Overseer screens say "caregiver", never "staff"; the toxins section title
-- uses "&" so it fits on a phone. Labels only: codes, sections (keys), sort,
-- photo rules and every past answer are unchanged. Re-running is a no-op.

update public.walkthrough_item
   set label = 'Is the caregiver engaging / interacting with the residents daily?'
 where code = 'C13';

update public.walkthrough_item
   set label = 'Are there any residents who need to be turned or rotated? Is the caregiver following a schedule?'
 where code = 'C06';

update public.walkthrough_item
   set label = 'Caregiver room is locked',
       section_label = 'Caregiver Room'
 where code = 'SR01';

update public.walkthrough_item
   set section_label = 'Caregiver Room'
 where section = 'staff_room';

update public.walkthrough_item
   set label = replace(label, 'the staff on duty that day', 'the caregivers on duty that day')
 where code = 'F02';

update public.walkthrough_item
   set section_label = 'Toxins, Chemicals, Hygiene Products & Medications locked'
 where section = 'toxins';
