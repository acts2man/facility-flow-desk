-- Company offices as records (owner request 2026-12-22): Sacramento Senior Care's main office (7000 Franklin Blvd Ste 140,
-- LLC-0013) and Sacramento Senior Placement's office (Ste 145, LLC-0014) get a `facility` row each, facility_type 'office', so
-- the care-home page's Operations (utilities, insurance, services, maintenance, associations), Documents, Taxes and Company
-- Filings tabs can hold their records. Additive only: two inserts, no schema change, no grant or policy change.
-- An office has no rooms, beds, residents or billing; every care-home list filters facility_type = 'main', and the shared
-- pickers / report scopes now list 'office' beside bed_lease and room_and_board as "not an operating home".
-- Guarded: a company's office is inserted only when that LLC exists and has no office row yet, so re-running does nothing.
insert into public.facility (name, display_name, address, llc_id, facility_type, status, home_number)
select v.name, v.name, v.address, v.llc_id, 'office', 'active', null
from (values
  ('Sacramento Senior Care - Main Office',  '7000 Franklin Blvd, Suite 140, Sacramento, CA 95823', 'LLC-0013'),
  ('Sacramento Senior Placement - Office',  '7000 Franklin Blvd, Suite 145, Sacramento, CA 95823', 'LLC-0014')
) as v(name, address, llc_id)
where exists (select 1 from public.llc l where l.llc_id = v.llc_id)
  and not exists (select 1 from public.facility f where f.llc_id = v.llc_id and f.facility_type = 'office');
