-- Administrator Overseers may now add and edit medications on screen (owner decision 2027-01-01). Nobody records a dose in the
-- CRM yet: paper is the record. The live medication_log policies still let an overseer insert or change a dose log through the
-- API, so this closes exactly that. Reading is unchanged, every other role is unchanged, and public.medication is not touched.
set local lock_timeout = '3s';

drop policy if exists medication_log_overseer_no_insert on public.medication_log;
create policy medication_log_overseer_no_insert on public.medication_log
  as restrictive for insert to authenticated
  with check (not (select public.overseer_lock_applies()));

drop policy if exists medication_log_overseer_no_update on public.medication_log;
create policy medication_log_overseer_no_update on public.medication_log
  as restrictive for update to authenticated
  using (not (select public.overseer_lock_applies()))
  with check (not (select public.overseer_lock_applies()));
