-- Medication: prescription / pharmacy fields for the LIC 622, plus fields for the dose types a hospital discharge list uses.
--
-- WHAT THIS DOES
--   Adds OPTIONAL columns to public.medication. NULL means "unknown" for every one of them. No policy, grant, function, trigger,
--   index or row is touched; a column add with no default rewrites nothing, and the DEFAULTs are set AFTER the add so rows that
--   already exist stay NULL (unknown) instead of being stamped.
--
--   Prescription / LIC 622:   prescription_number, refills, pharmacy, date_filled, expiration_date (current fill only: a refill
--                             overwrites), quantity, control_custody, administration_times, instructions, prn, prn_indication
--   Discharge-list dose types: sliding_scale_meals, sliding_scale_bedtime (separate scales, free text), days_of_week (certain
--                             weekdays only, 1 = Monday .. 7 = Sunday; NULL = every day), duration_note ("21 days, refill by
--                             primary doctor"), is_supply (a supply such as test strips, not a drug), change_status
--                             (new / changed / unchanged, as on the discharge list)
--   Needs a call:             needs_clarification + clarification_note. A line that contradicts itself (for example "0.5 tab" in
--                             the dose but "take 1 tablet" in the directions) is flagged for a person to call the prescriber or
--                             pharmacy. Software never decides which reading is right.
--
-- WHO CAN READ / WRITE THEM
--   Exactly the logins that can read and write the rest of a medication row; no policy or column grant is touched, so a new
--   column inherits the table's privileges.
-- ROLLBACK: supabase/rollbacks/20270103170000_rollback_medication_fields_forms.sql (outside supabase/migrations on purpose).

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
  add column if not exists prn_indication       text,
  add column if not exists sliding_scale_meals   text,
  add column if not exists sliding_scale_bedtime text,
  add column if not exists days_of_week         smallint[],
  add column if not exists duration_note        text,
  add column if not exists is_supply            boolean,
  add column if not exists change_status        text,
  add column if not exists needs_clarification  boolean,
  add column if not exists clarification_note   text,
  add column if not exists bottle_start_date    date,
  add column if not exists days_supply          smallint;

alter table public.medication alter column administration_times set default '{}';
alter table public.medication alter column prn                  set default false;
alter table public.medication alter column is_supply            set default false;
alter table public.medication alter column needs_clarification  set default false;

-- Every constraint lets NULL through (unknown) and is written so a NULL cannot slip past it.
alter table public.medication drop constraint if exists medication_refills_nonneg_check;
alter table public.medication add  constraint medication_refills_nonneg_check check (refills is null or refills >= 0);

alter table public.medication drop constraint if exists medication_days_supply_check;
alter table public.medication add  constraint medication_days_supply_check check (days_supply is null or days_supply between 1 and 1000);

alter table public.medication drop constraint if exists medication_instructions_len_check;
alter table public.medication add  constraint medication_instructions_len_check check (instructions is null or char_length(instructions) <= 1000);

alter table public.medication drop constraint if exists medication_prn_indication_only_when_prn_check;
alter table public.medication add  constraint medication_prn_indication_only_when_prn_check check (prn_indication is null or coalesce(prn, false));

alter table public.medication drop constraint if exists medication_administration_times_no_null_check;
alter table public.medication add  constraint medication_administration_times_no_null_check
  check (administration_times is null or array_position(administration_times, null) is null);

alter table public.medication drop constraint if exists medication_sliding_scale_len_check;
alter table public.medication add  constraint medication_sliding_scale_len_check
  check ((sliding_scale_meals is null or char_length(sliding_scale_meals) <= 1000)
     and (sliding_scale_bedtime is null or char_length(sliding_scale_bedtime) <= 1000));

alter table public.medication drop constraint if exists medication_days_of_week_check;
alter table public.medication add  constraint medication_days_of_week_check
  check (days_of_week is null or (cardinality(days_of_week) between 1 and 7
         and days_of_week <@ array[1,2,3,4,5,6,7]::smallint[]
         and array_position(days_of_week, null) is null));

alter table public.medication drop constraint if exists medication_duration_note_len_check;
alter table public.medication add  constraint medication_duration_note_len_check check (duration_note is null or char_length(duration_note) <= 300);

alter table public.medication drop constraint if exists medication_change_status_check;
alter table public.medication add  constraint medication_change_status_check check (change_status is null or change_status in ('new', 'changed', 'unchanged'));

alter table public.medication drop constraint if exists medication_clarification_note_check;
alter table public.medication add  constraint medication_clarification_note_check
  check (clarification_note is null or (coalesce(needs_clarification, false) and char_length(clarification_note) <= 500));

comment on column public.medication.prescription_number   is 'Rx number as printed on the label. NULL = unknown.';
comment on column public.medication.refills               is 'Refills remaining, whole number >= 0. NULL = unknown.';
comment on column public.medication.pharmacy              is 'Dispensing pharmacy. NULL = unknown.';
comment on column public.medication.date_filled           is 'Date of the CURRENT fill. A refill overwrites it; there is no fill history. NULL = unknown.';
comment on column public.medication.expiration_date       is 'Expiration date of the CURRENT fill. A refill overwrites it. NULL = unknown.';
comment on column public.medication.quantity              is 'Quantity dispensed, as written on the label (free text). NULL = unknown.';
comment on column public.medication.control_custody       is 'Controlled-substance custody note. NULL = unknown.';
comment on column public.medication.administration_times  is 'Scheduled times of day (no time zone). NULL = unknown; {} = none scheduled.';
comment on column public.medication.instructions          is 'Administration instructions, at most 1000 characters.';
comment on column public.medication.prn                   is 'true = as-needed (PRN). NULL = unknown (rows from before this column existed).';
comment on column public.medication.prn_indication        is 'Why a PRN medication may be given. Allowed only when prn is true.';
comment on column public.medication.sliding_scale_meals   is 'Sliding-scale (blood sugar to units) text for the with-meals coverage, as written by the prescriber. At most 1000 characters.';
comment on column public.medication.sliding_scale_bedtime is 'Sliding-scale text for the bedtime coverage (a separate scale from the meals one). At most 1000 characters.';
comment on column public.medication.days_of_week          is 'Only these weekdays, 1 = Monday .. 7 = Sunday. NULL = every day.';
comment on column public.medication.duration_note         is 'How long to give it / who refills, as written (e.g. "21 days, refill by primary doctor"). At most 300 characters.';
comment on column public.medication.is_supply             is 'true = a supply (test strips, pen needles), not a drug. NULL = unknown.';
comment on column public.medication.change_status         is 'Status on the discharge list: new, changed or unchanged. NULL = not from a discharge list.';
comment on column public.medication.needs_clarification   is 'true = the line contradicts itself or is unclear; a person must call the prescriber or pharmacy. Software never resolves it.';
comment on column public.medication.clarification_note    is 'What to ask the prescriber or pharmacy. Only while needs_clarification is true. At most 500 characters.';
