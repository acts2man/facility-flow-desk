-- Home #27 (Legacy Senior Care II): record the people on the state's facility
-- roster notice dated 2026-12-03 as associations in the CRM.
-- The home had no facility_association rows. Adds only; nothing is removed.
-- Staff are matched by staff id. People the state still lists whose staff record is
-- inactive are recorded as still associated (the state still lists them) with a
-- note that they should come off. Writes facility_association only: no task,
-- alert or email is created (the table has only an updated_at trigger).
insert into public.facility_association
  (facility_id, staff_id, person_name, association_role, status, notes)
select
  '4530c7c8-bda0-4245-aa5d-d2f5d448a8bf'::uuid,
  s.id,
  null,
  case s.id
    when 'fd8dddf4-ea4c-480b-8ada-8cac368a7c62'::uuid then 'licensee'
    when '0482fc73-d219-4f2e-b7b2-02219ca3eecf'::uuid then 'overseer_administrator'
    else 'other' end,
  'active',
  case when s.status = 'inactive'
    then 'Listed on the state facility roster dated 2026-12-03. Staff record is inactive: should be taken off the state roster.'
    else 'Listed on the state facility roster dated 2026-12-03.' end
from public.staff s
where s.id in (
  '0482fc73-d219-4f2e-b7b2-02219ca3eecf','c2f20676-b9f9-4696-82db-d80dcd45bd79','8cde07f8-bfa8-4a62-8bb6-6c459253af7c',
  'cbab2621-f5a4-49ba-863e-bdd8eec9f48a','e71e466c-c2b5-44b2-9b29-7ebb0f2dc843','422c7f7c-aef4-47dd-88c5-69e988b5f226',
  'c54d6a46-3c33-4933-87b4-d1d04a1c0d1e','cabeee14-097d-4b70-bd96-b7fef369c86c','c00842fd-da4c-4226-bb8f-e686ad3ed028',
  'c1628215-88ef-4e8a-b3d5-9e5cfcf61bab','84927249-cebb-4c5c-bcbd-e35cadf1ea67','d142b99d-a62b-4364-91f6-335313fea0f0',
  '58893c82-90c8-43d0-95b0-1badcb6c02d9','229d6c1a-eeb3-44d1-b14d-bc1656c00854','ab23d9b3-dc24-4d99-b8e6-19e7143a3594',
  '2aa01516-bdcb-4bef-835f-1894fc0ac9df','733a13fa-cf74-4d31-8c1c-e1635c357f40','b33041cf-aeed-4873-933d-60530080ab89',
  'cbafe1b8-1807-4721-9fd0-44d98f130b0a','8afd0654-9209-43ff-bc49-9f058ef9187b','482e8009-9d8e-4ccf-bf34-5e3103b2359d',
  'fd8dddf4-ea4c-480b-8ada-8cac368a7c62','075cff85-8182-40d0-bcdd-0551af8d549d','fd9254bf-3390-42ba-ae54-0d91f736d6e5',
  'd4e44722-7b10-47ba-aaf2-769416345b28','ce969342-de33-4e7d-af98-815c09734202','023ab710-77bd-4880-9de7-d7d215b55193',
  '2abb2621-8f6e-4748-941f-7f78ea2af43f','7f9bf6aa-cf03-4086-9215-49b504c59436','f541af7d-5707-4ece-9fc9-d44b80787854',
  'cc271663-ffcd-4b6e-9bd9-e504316b75f7','905ba8e4-0f98-4659-849e-59d1377add70'
)
and not exists (
  select 1 from public.facility_association a
  where a.facility_id = '4530c7c8-bda0-4245-aa5d-d2f5d448a8bf'::uuid and a.staff_id = s.id
);
