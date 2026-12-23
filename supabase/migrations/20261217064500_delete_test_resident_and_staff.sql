-- Remove two test records the owner asked to delete (2026-12-16):
--   resident 8b4c6ea1-5702-4daf-ad2f-5bf0cebb3f77  "TEST - DELETE ME"
--   staff    e34bd937-690b-4ad2-9198-1ba88230e0dc  "ZZ TEST – CPR reminder (delete)"
--
-- Guarded data migration. Every delete names exact ids. Each part is a no-op
-- (with a NOTICE) when its record is already gone, has a different name, or has
-- real data attached: an assignment, a stay, a billing profile, an invoice, a
-- payment, a timecard, a contractor payment, a role row, a schedule row, a loan.
--
-- Read on live 2026-12-17 before writing this:
--   resident: status pending, no assignment, no bed/room/home, no billing,
--             no invoice or payment. Attached: 2 resident_document rows
--             (an ACH/credit card form and a Cheema packet, both test uploads)
--             and the Cheema packet's resident_locked_object row.
--             Bed availability and occupancy are unaffected (no bed was ever held).
--   staff:    no role row, no timecard, no payment. Attached: one care_home_file
--             (test CPR card), 8 system_alert CPR reminders and their 8 tasks
--             (task_event / task_comment cascade with the task).
-- Log rows (audit_log, sensitive_doc_access_log) are kept as history.
-- Stored files under the resident's storage folder are not touched here.

do $$
declare
  c_res   constant uuid := '8b4c6ea1-5702-4daf-ad2f-5bf0cebb3f77';
  c_staff constant uuid := 'e34bd937-690b-4ad2-9198-1ba88230e0dc';
  c_file  constant uuid := 'd71a5223-08e5-4f32-8585-aa4cf0c01615';
  v_n int;
begin
  ------------------------------------------------------------------ resident
  if not exists (select 1 from public.resident
                 where id = c_res and first_name || ' ' || coalesce(last_name, '') ilike 'TEST%DELETE ME%') then
    raise notice 'test resident not found (or renamed): skipped';
  elsif exists (select 1 from public.assignment where resident_id = c_res)
     or exists (select 1 from public.resident_stay where resident_id = c_res)
     or exists (select 1 from public.billing_profile where resident_id = c_res)
     or exists (select 1 from public.accounting_invoice where resident_id = c_res)
     or exists (select 1 from public.accounting_payment where resident_id = c_res)
     or exists (select 1 from public.resident where id = c_res
                and (assigned_bed_id is not null or assigned_room_id is not null or assigned_facility_id is not null))
     or exists (select 1 from public.resident r join public.resident_document d on d.id = r.sba_revised_document_id
                where d.resident_id = c_res and r.id <> c_res) then
    raise notice 'test resident has real data attached: skipped';
  else
    delete from public.resident_locked_object
     where document_id in (select id from public.resident_document where resident_id = c_res);
    delete from public.resident_document where resident_id = c_res;
    delete from public.resident where id = c_res;
    get diagnostics v_n = row_count;
    raise notice 'test resident deleted: %', v_n;
  end if;

  ------------------------------------------------------------------ staff
  if not exists (select 1 from public.staff
                 where id = c_staff and first_name || ' ' || coalesce(last_name, '') ilike 'ZZ TEST%') then
    raise notice 'test staff not found (or renamed): skipped';
  elsif exists (select 1 from public.staff_role_assignment where staff_id = c_staff)
     or exists (select 1 from public.timecard where staff_id = c_staff)
     or exists (select 1 from public.contractor_payment where staff_id = c_staff)
     or exists (select 1 from public.schedule_assignment where staff_id = c_staff)
     or exists (select 1 from public.staff_loan where staff_id = c_staff)
     or exists (select 1 from public.vendor where staff_id = c_staff) then
    raise notice 'test staff has real data attached: skipped';
  else
    -- the CPR reminder alerts for the test card, and the tasks made from them
    create temp table _zz_alert on commit drop as
      select id, task_id from public.system_alert
       where context_key like 'cpr_renewal:' || c_file::text || ':%';
    delete from public.system_alert where id in (select id from _zz_alert);
    delete from public.task
     where id in (select task_id from _zz_alert where task_id is not null)
       and title like '%ZZ TEST – CPR reminder (delete)%';
    get diagnostics v_n = row_count;
    raise notice 'test CPR tasks deleted: %', v_n;
    delete from public.care_home_file
     where id = c_file and primary_entity_id::text = c_staff::text;
    delete from public.staff where id = c_staff;
    get diagnostics v_n = row_count;
    raise notice 'test staff deleted: %', v_n;
  end if;
end $$;
