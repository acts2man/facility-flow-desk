-- Rollback for 20270103170000 (medication fields for forms). NOT in supabase/migrations on purpose: a merge must never apply it.
-- DESTRUCTIVE for the new columns: whatever people typed into them is lost. Export first. Roll the SCREEN back first: the Add and
-- Edit forms send these columns, and a save that names one would fail without it. Idempotent.
alter table public.medication drop constraint if exists medication_days_supply_check;
alter table public.medication drop constraint if exists medication_refills_nonneg_check;
alter table public.medication drop constraint if exists medication_instructions_len_check;
alter table public.medication drop constraint if exists medication_prn_indication_only_when_prn_check;
alter table public.medication drop constraint if exists medication_administration_times_no_null_check;
alter table public.medication drop constraint if exists medication_sliding_scale_len_check;
alter table public.medication drop constraint if exists medication_days_of_week_check;
alter table public.medication drop constraint if exists medication_duration_note_len_check;
alter table public.medication drop constraint if exists medication_change_status_check;
alter table public.medication drop constraint if exists medication_clarification_note_check;
alter table public.medication
  drop column if exists bottle_start_date, drop column if exists days_supply, drop column if exists prescription_number, drop column if exists refills, drop column if exists pharmacy,
  drop column if exists date_filled, drop column if exists expiration_date, drop column if exists quantity,
  drop column if exists control_custody, drop column if exists administration_times, drop column if exists instructions,
  drop column if exists prn, drop column if exists prn_indication, drop column if exists sliding_scale_meals,
  drop column if exists sliding_scale_bedtime, drop column if exists days_of_week, drop column if exists duration_note,
  drop column if exists is_supply, drop column if exists change_status, drop column if exists needs_clarification,
  drop column if exists clarification_note;
