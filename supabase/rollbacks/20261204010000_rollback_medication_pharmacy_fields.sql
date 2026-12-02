-- Rollback for 20261204010000 (medication pharmacy fields). NOT in supabase/migrations on purpose: a merge must never apply it.
-- Removes exactly the 11 columns and the 4 constraints the migration added. It changes no other column, row, policy or grant.
-- DESTRUCTIVE for the new columns: whatever people typed into them is lost. Export first, e.g.
--   select id, prescription_number, refills, pharmacy, date_filled, expiration_date, quantity, control_custody,
--          administration_times, instructions, prn, prn_indication from public.medication
--    where coalesce(prescription_number, pharmacy, quantity, control_custody, instructions, prn_indication) is not null
--       or refills is not null or date_filled is not null or expiration_date is not null
--       or cardinality(administration_times) > 0 or prn is not null;
-- Roll the SCREEN back first (or at the same time): the Add and Edit forms send these columns, and a save would fail without them.
-- Idempotent.
alter table public.medication drop constraint if exists medication_refills_nonneg_check;
alter table public.medication drop constraint if exists medication_instructions_len_check;
alter table public.medication drop constraint if exists medication_prn_indication_only_when_prn_check;
alter table public.medication drop constraint if exists medication_administration_times_no_null_check;

alter table public.medication
  drop column if exists prescription_number,
  drop column if exists refills,
  drop column if exists pharmacy,
  drop column if exists date_filled,
  drop column if exists expiration_date,
  drop column if exists quantity,
  drop column if exists control_custody,
  drop column if exists administration_times,
  drop column if exists instructions,
  drop column if exists prn,
  drop column if exists prn_indication;
