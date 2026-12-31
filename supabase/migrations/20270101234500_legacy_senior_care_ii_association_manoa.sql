-- Home #27: add the one roster person missed by 20270101183700. The state's roster
-- (notice dated 2026-12-03) lists him under a longer form of his name; the owner
-- confirmed the staff record is the same person. Adds one row, no task / alert / email.
insert into public.facility_association
  (facility_id, staff_id, person_name, association_role, status, notes)
select '4530c7c8-bda0-4245-aa5d-d2f5d448a8bf'::uuid, s.id, null, 'other', 'active',
  'Listed on the state facility roster dated 2026-12-03.'
from public.staff s
where s.id = '3d1d9baa-d053-4219-a622-4bfeb2942b75'::uuid
and not exists (select 1 from public.facility_association a
  where a.facility_id = '4530c7c8-bda0-4245-aa5d-d2f5d448a8bf'::uuid and a.staff_id = s.id);
