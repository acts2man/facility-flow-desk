-- Remove the empty duplicate staff record for Esther Tabua (created 2026-12-03, home #19).
-- Her real record (752c2f06-ec34-4185-9fe0-19beb3395254) keeps every payment, shift, ACH enrollment,
-- vendor link and login, and now carries the home #19 line. Merge approved by leadership 2026-12-16.
-- Guarded: deletes nothing if the duplicate has any row attached anywhere.

delete from public.staff_role_assignment
where id = 'a1b0416c-4b1e-4a65-ae19-73272012dbf2'
  and staff_id = '1a9bafc3-cf4b-4061-939d-1dcae88d4535';

delete from public.staff s
where s.id = '1a9bafc3-cf4b-4061-939d-1dcae88d4535'
  and s.first_name = 'Esther' and s.last_name = 'Tabua'
  and not exists (select 1 from public.staff_role_assignment where staff_id = s.id)
  and not exists (select 1 from public.contractor_payment where staff_id = s.id)
  and not exists (select 1 from public.disbursement_entry where staff_id = s.id)
  and not exists (select 1 from public.schedule_assignment where staff_id = s.id)
  and not exists (select 1 from public.timecard where staff_id = s.id)
  and not exists (select 1 from public.timesheet_link where staff_id = s.id)
  and not exists (select 1 from public.staff_llc_ach_enrollment where staff_id = s.id)
  and not exists (select 1 from public.staff_sensitive_document where staff_id = s.id)
  and not exists (select 1 from public.staff_payroll_adjustment where staff_id = s.id)
  and not exists (select 1 from public.staff_loan where staff_id = s.id)
  and not exists (select 1 from public.vendor where staff_id = s.id)
  and not exists (select 1 from public.admin_personnel where staff_id = s.id)
  and not exists (select 1 from public.admin_cert_person where staff_id = s.id)
  and not exists (select 1 from public.facility_association where staff_id = s.id)
  and not exists (select 1 from public.time_off where staff_id = s.id);
