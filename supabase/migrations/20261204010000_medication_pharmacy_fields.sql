-- Medication: prescription, pharmacy and administration-time fields (Step 1 of 3 toward a printable LIC 622 and MAR).
--
-- WHAT THIS DOES
--   Adds 11 OPTIONAL columns to public.medication. NULL means "unknown" for every one of them. Nothing here changes a policy, a grant,
--   a function, a trigger, an index or a row: a column add with no default rewrites nothing, and the two DEFAULTs are set AFTER the add
--   so rows that already exist stay NULL (unknown) instead of being stamped "not PRN" / "no times".
--
--   prescription_number  text
--   refills              smallint  (>= 0)
--   pharmacy             text
--   date_filled          date      keeps only the CURRENT value: a refill overwrites it (no history table)
--   expiration_date      date      keeps only the CURRENT value: a refill overwrites it
--   quantity             text
--   control_custody      text
--   administration_times time[]    default '{}' for NEW rows; no NULL elements
--   instructions         text      capped at 1000 characters
--   prn                  boolean   default false for NEW rows
--   prn_indication       text      only allowed when prn is true
--
-- WHO CAN READ / WRITE THEM
--   Exactly the same logins as the rest of the row. Row security on public.medication is row-level; no column grants exist (checked in
--   the medication access migration of 2026-12-04), so a new column inherits the table's privileges. This migration touches neither.
--
-- ROLLBACK: supabase/rollbacks/20261204010000_rollback_medication_pharmacy_fields.sql (outside supabase/migrations on purpose).
-- ORDER: this stamp is the newest on purpose. Merge it AFTER the overseer portal (PR A) and the medication access policies (PR C).

alter table public.medication
  add column if not exists prescription_number  text,
  add column if not exists refills              smallint,
  add column if not exists pharmacy             text,
  add column if not exists date_filled          date,
  add column if not exists expiration_date      date,
  add column if not exists quantity             text,
  add column if not exists control_custody      text,
  add column if not exists administration_times time[],
  add column if not exists instructions         text,
  add column if not exists prn                  boolean,
  add column if not exists prn_indication       text;

-- Defaults for rows created from now on. Existing rows keep NULL (unknown).
alter table public.medication alter column administration_times set default '{}';
alter table public.medication alter column prn                  set default false;

-- Constraints. Each one lets NULL through (unknown) and is written so a NULL cannot slip past it.
alter table public.medication drop constraint if exists medication_refills_nonneg_check;
alter table public.medication add  constraint medication_refills_nonneg_check
  check (refills is null or refills >= 0);

alter table public.medication drop constraint if exists medication_instructions_len_check;
alter table public.medication add  constraint medication_instructions_len_check
  check (instructions is null or char_length(instructions) <= 1000);

-- coalesce(prn, false): with prn NULL the bare test "prn = true" is NULL, and a CHECK treats NULL as a pass.
alter table public.medication drop constraint if exists medication_prn_indication_only_when_prn_check;
alter table public.medication add  constraint medication_prn_indication_only_when_prn_check
  check (prn_indication is null or coalesce(prn, false));

-- array_position(arr, NULL) finds a NULL element; an array with no NULL element returns NULL here.
alter table public.medication drop constraint if exists medication_administration_times_no_null_check;
alter table public.medication add  constraint medication_administration_times_no_null_check
  check (administration_times is null or array_position(administration_times, null) is null);

comment on column public.medication.prescription_number  is 'Rx number as printed on the label. NULL = unknown.';
comment on column public.medication.refills              is 'Refills remaining, whole number >= 0. NULL = unknown.';
comment on column public.medication.pharmacy             is 'Dispensing pharmacy. NULL = unknown.';
comment on column public.medication.date_filled          is 'Date of the CURRENT fill. A refill overwrites it; there is no fill history. NULL = unknown.';
comment on column public.medication.expiration_date      is 'Expiration date of the CURRENT fill. A refill overwrites it. NULL = unknown.';
comment on column public.medication.quantity             is 'Quantity dispensed, as written on the label (free text, e.g. "30 tablets"). NULL = unknown.';
comment on column public.medication.control_custody      is 'Controlled-substance custody note (where it is kept / who holds the count). NULL = unknown.';
comment on column public.medication.administration_times is 'Scheduled administration times of day (no time zone). NULL = unknown; {} = none scheduled. Never holds a NULL element.';
comment on column public.medication.instructions         is 'Administration instructions, at most 1000 characters. NULL = none recorded.';
comment on column public.medication.prn                  is 'true = as-needed (PRN). NULL = unknown (rows from before this column existed). New rows default to false.';
comment on column public.medication.prn_indication       is 'Why a PRN medication may be given. Allowed only when prn is true.';
