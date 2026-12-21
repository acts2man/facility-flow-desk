-- Merge the duplicate staff record for S.S. (805c176f-..., inactive caregiver, created 2026-07-09)
-- into her real record S.N. (84927249-..., active, home #20). Same person, merge requested by leadership 2026-12-21.
-- Read on live 2026-12-21: the duplicate holds no pay, timecard, shift, link, bank, document, vendor or login row.
-- Its only attached row is one inactive caregiver role line (home #23); it is MOVED to the real record so the
-- history is kept. The real record already carries the old name as an alias; the alias step below is a no-op then.
-- Guarded: the staff row is deleted only if nothing at all is still attached to it.

-- 1. Keep the old name searchable on the real record (adds only missing aliases).
update public.staff s
set aka_names = (
  select array_agg(distinct a) from unnest(coalesce(s.aka_names, '{}') || array['Sera Sesenabaravi','Sesenabaravi','Sera']) a
)
where s.id = '84927249-cebb-4c5c-bcbd-e35cadf1ea67'
  and not (coalesce(s.aka_names, '{}') @> array['Sera Sesenabaravi','Sesenabaravi','Sera']);

-- 2. Move the one inactive role line to the real record. It was the duplicate's primary line; the real record
--    already has a primary line (unique uq_staff_primary_assignment), so it moves as non-primary.
update public.staff_role_assignment
set staff_id = '84927249-cebb-4c5c-bcbd-e35cadf1ea67', is_primary = false
where id = '5db1bcad-1dc3-49ae-b065-52fb8a610d51'
  and staff_id = '805c176f-c4cb-49b8-9b2d-62695d1ac7d4'
  and exists (select 1 from public.staff where id = '84927249-cebb-4c5c-bcbd-e35cadf1ea67');

-- 3. Remove the now-empty duplicate.
delete from public.staff s
where s.id = '805c176f-c4cb-49b8-9b2d-62695d1ac7d4'
  and s.first_name = 'Sera' and s.last_name = 'Sesenabaravi'
  and exists (select 1 from public.staff where id = '84927249-cebb-4c5c-bcbd-e35cadf1ea67')
  and not exists (select 1 from public.staff_role_assignment where staff_id = s.id)
  and not exists (select 1 from public.contractor_payment where staff_id = s.id)
  and not exists (select 1 from public.disbursement_entry where staff_id = s.id)
  and not exists (select 1 from public.schedule_assignment where staff_id = s.id)
  and not exists (select 1 from public.schedule_name_map where staff_id = s.id)
  and not exists (select 1 from public.timecard where staff_id = s.id)
  and not exists (select 1 from public.timesheet_link where staff_id = s.id)
  and not exists (select 1 from public.timesheet_recap where staff_id = s.id)
  and not exists (select 1 from public.staff_llc_ach_enrollment where staff_id = s.id)
  and not exists (select 1 from public.staff_sensitive_document where staff_id = s.id)
  and not exists (select 1 from public.staff_payroll_adjustment where staff_id = s.id)
  and not exists (select 1 from public.staff_loan where staff_id = s.id)
  and not exists (select 1 from public.staff_loan_installment where staff_id = s.id)
  and not exists (select 1 from public.payout_import_hold where staff_id = s.id)
  and not exists (select 1 from public.payroll_import_detail_2024_2026 where staff_id = s.id)
  and not exists (select 1 from public.vendor where staff_id = s.id)
  and not exists (select 1 from public.admin_personnel where staff_id = s.id)
  and not exists (select 1 from public.admin_cert_person where staff_id = s.id)
  and not exists (select 1 from public.facility_association where staff_id = s.id)
  and not exists (select 1 from public.time_off where staff_id = s.id)
  and not exists (select 1 from public.overage_request where staff_id = s.id)
  and not exists (select 1 from public.service_day_shortfall where staff_id = s.id)
  and not exists (select 1 from public.email_delivery_event where staff_id = s.id)
  and not exists (select 1 from public.staff where payout_deposit_holder_staff_id = s.id);
