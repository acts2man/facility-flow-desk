-- Puts medication_log back to what it was before 20270104163000 (an overseer could write a dose log through the API).
drop policy if exists medication_log_overseer_no_insert on public.medication_log;
drop policy if exists medication_log_overseer_no_update on public.medication_log;
