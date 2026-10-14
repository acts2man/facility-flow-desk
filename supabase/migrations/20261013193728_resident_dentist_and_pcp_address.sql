-- Dentist block + PCP address on the resident record.
--
-- Additive only: five nullable text columns, no defaults, no backfill, no
-- constraint, no trigger. Existing rows are untouched. Phone is free text,
-- exactly like current_pcp_phone (no format CHECK exists on that column).
--
--   pcp_address       the PCP's address (single text box), for drivers
--   dentist_name      dentist / practice name
--   dentist_address   single text box
--   dentist_phone     same free-text format as current_pcp_phone
--   dentist_notes     optional one-line note
--
-- The Transportation ride form copies these onto the ride
-- (resident_transportation.destination / destination_address /
-- destination_phone) when the ride is saved, so a later change here never
-- rewrites where a past ride went.
alter table public.resident
  add column if not exists pcp_address     text,
  add column if not exists dentist_name    text,
  add column if not exists dentist_address text,
  add column if not exists dentist_phone   text,
  add column if not exists dentist_notes   text;
