-- Rollback for 20261203120000_overseer_portal_database_locks.sql. Not a migration (kept outside supabase/migrations on purpose).
do $r$
declare t text;
begin
  foreach t in array array['resident_note','assignment','medication','medication_log','resident_document','resident_alert','resident_health_flag','resident_hold_event','resident_billing_flag','insurance_policy'] loop
    execute format('drop policy if exists %I on public.%I', t || '_overseer_home_lock', t);
  end loop;
end $r$;
drop policy if exists resident_overseer_home_lock on public.resident;
drop policy if exists room_overseer_home_lock on public.room;
drop policy if exists bed_overseer_home_lock on public.bed;
drop policy if exists accounting_invoice_overseer_lock on public.accounting_invoice;
drop policy if exists care_home_file_overseer_lock on public.care_home_file;
-- Put the nine-column view back exactly as it was before the lock (same columns, same order, no row filter), BEFORE the helper it calls is dropped.
create or replace view public.billing_profile_operational as
  select bp.id, bp.resident_id, bp.status, bp.billing_active, bp.billing_type, bp.start_date, bp.recoup_start_date, bp.recoup_override, bp.is_soft_deleted
  from public.billing_profile bp;
drop function if exists public.overseer_home_room_ok(uuid);
drop function if exists public.overseer_home_facility_ok(uuid);
drop function if exists public.overseer_lock_applies();
