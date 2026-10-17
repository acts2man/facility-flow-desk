-- ROLLBACK for 20261013171758_transportation_rides_phase1.sql
--
-- NOT A MIGRATION. Kept here so an undo is ready. To use it (CLAUDE.md §0A —
-- schema changes reach production only by merging a migration file):
--   1. Copy this file to supabase/migrations/<current UTC yyyymmddhhmmss>_transportation_phase1_rollback.sql
--      (version must be later than max(version) in the live ledger).
--   2. Open a PR, merge it. The Supabase "Deploy to production" applies it.
--   Never paste it into the SQL editor or apply it through the MCP.
--
-- ONLY valid while the Phase 3 migration (20261013194221) is NOT live. If it
-- is, roll that back first (drop trigger trg_transport_ride_pni_sync and
-- function transport_ride_pni_sync) — its trigger reads these columns.
--
-- WHAT IS LOST: every ride's driver / category / hours / mileage / totals /
-- payer fields, the driver rate table (and any rate edits), and the
-- vendor "W-9 on file" checkbox. Appointments themselves (date, time,
-- destination, MotiveCare / PCS fields) are untouched.
-- Vendors created for written-in "Other" drivers are NOT deleted (they are
-- ordinary vendor rows and may already have payments). List them with:
--   select id, display_name, created_at from vendor
--    where notes = 'Created automatically for a write-in transportation driver.';

drop trigger if exists trg_transport_ride_before_write on public.resident_transportation;
drop function if exists public.transport_ride_before_write();
drop function if exists public.transport_ride_llc(uuid, date);
drop function if exists public.transport_ride_calc_total(numeric, numeric, boolean, numeric, numeric, numeric, numeric);

alter table public.resident_transportation
  drop constraint if exists resident_transportation_category_check,
  drop constraint if exists resident_transportation_other_subtype_check,
  drop constraint if exists resident_transportation_other_subtype_text_check,
  drop constraint if exists resident_transportation_who_pays_check,
  drop constraint if exists resident_transportation_resident_pay_method_check,
  drop constraint if exists resident_transportation_extra_mileage_check,
  drop constraint if exists resident_transportation_amounts_check,
  drop constraint if exists resident_transportation_payable_needs_driver_check;

drop index if exists public.resident_transportation_pni_transaction_uidx;
drop index if exists public.resident_transportation_contractor_payment_idx;
drop index if exists public.resident_transportation_payout_idx;

alter table public.resident_transportation
  drop column if exists ride_total,
  drop column if exists payout_status,
  drop column if exists appointment_category,
  drop column if exists other_subtype,
  drop column if exists other_subtype_text,
  drop column if exists driver_id,
  drop column if exists driver_other_name,
  drop column if exists driver_other_rate,
  drop column if exists vendor_id,
  drop column if exists llc_id,
  drop column if exists extra_mileage,
  drop column if exists extra_mileage_amount,
  drop column if exists total_hours,
  drop column if exists wheelchair,
  drop column if exists calculated_total,
  drop column if exists override_total,
  drop column if exists rate_snapshot,
  drop column if exists who_pays,
  drop column if exists resident_pay_method,
  drop column if exists pni_transaction_id,
  drop column if exists contractor_payment_id,
  drop column if exists destination_address,
  drop column if exists destination_phone;

drop trigger if exists trg_transport_driver_touch on public.transport_driver;
drop function if exists public.transport_driver_touch();
drop table if exists public.transport_driver;
drop function if exists public.transport_find_or_create_vendor(text, text);

alter table public.vendor drop column if exists w9_on_file;

notify pgrst, 'reload schema';
