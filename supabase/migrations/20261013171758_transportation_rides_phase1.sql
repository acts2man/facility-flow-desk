-- Transportation revamp, Phase 1: database only. Additive; no existing row is
-- deleted and no existing column changes meaning.
--
-- WHAT THIS ADDS
--   1. vendor.w9_on_file — the "W-9 on file" checkbox. "1099 required" is the
--      EXISTING vendor.is_1099 column (labelled "1099 reportable" on /vendors);
--      it is reused, not duplicated. Vendors that already have a W-9 uploaded
--      (w9_url) are backfilled to true.
--   2. transport_driver — the editable rate settings, one row per driver. Each
--      named driver points at their EXISTING vendor row (found by name, created
--      only when missing). "Other" is a write-in template row.
--   3. resident_transportation gains the ride columns (category, driver, hours,
--      wheelchair, extra mileage, totals, who pays, PNI link, payout link). A
--      ride IS a resident_transportation row — the Transportation tab keeps one
--      list, and MotiveCare rows stay exactly as they are.
--   4. A BEFORE trigger that (a) creates/links a vendor for a write-in driver,
--      (b) fills the paying LLC from the placement chain on the appointment
--      date, and (c) computes calculated_total from the driver's rates. Totals
--      are computed only when a pricing input changes, so editing a rate later
--      never rewrites rides already logged.
--
-- PAYOUT RECORDS: no new table. The existing 1099 ledger, contractor_payment,
-- already has every field the payout record needs (llc_id, vendor_id,
-- period_start/period_end, net_amount, pay_date, method ach/check/zelle,
-- reference, check_register_id) and already allows payment_type
-- 'transportation'. A ride links to its payment through
-- resident_transportation.contractor_payment_id, so "linked ride ids" is
-- "rides whose contractor_payment_id = this payment". Writing to the ledger is
-- what puts the money on the vendor's / staff member's payout history and on
-- get_form_1099_report — a separate table would have been a second copy of the
-- same payment (docs/PAYMENT_1099_ARCHITECTURE.md §2, §12 rule 1).
--
-- NOT HERE (later phases): the PNI-charge sync trigger (Phase 3), the Record
-- Payment RPC (Phase 4), the $2,000 auto-flag (Phase 5).

-- ── 1. vendor: W-9 on file ──────────────────────────────────────────────────
alter table public.vendor
  add column if not exists w9_on_file boolean not null default false;

comment on column public.vendor.w9_on_file is
  'W-9 on file (checkbox). Backfilled true where a W-9 was already uploaded (w9_url). "1099 required" is vendor.is_1099.';

update public.vendor
   set w9_on_file = true
 where w9_on_file = false
   and nullif(btrim(coalesce(w9_url, '')), '') is not null;

-- ── 2. transport_driver: editable rate settings ─────────────────────────────
create table if not exists public.transport_driver (
  id                           uuid primary key default gen_random_uuid(),
  driver_key                   text not null unique,
  display_name                 text not null,
  vendor_id                    uuid references public.vendor(id) on delete set null,
  is_write_in                  boolean not null default false,
  base_rate                    numeric(10,2),          -- per ride; NULL for the write-in template
  included_miles               numeric(10,2),          -- informational ("includes up to N miles from home")
  wheelchair_addon             numeric(10,2),          -- NULL = driver offers no wheelchair add-on
  included_hours               numeric(5,2) not null default 4,
  extra_half_hour_rate         numeric(10,2) not null default 25,
  active                       boolean not null default true,
  sort_order                   integer not null default 100,
  notes                        text,
  created_at                   timestamptz not null default now(),
  updated_at                   timestamptz not null default now(),
  updated_by                   uuid,
  constraint transport_driver_rates_nonneg check (
    coalesce(base_rate, 0) >= 0 and coalesce(included_miles, 0) >= 0
    and coalesce(wheelchair_addon, 0) >= 0 and included_hours >= 0 and extra_half_hour_rate >= 0),
  constraint transport_driver_write_in_no_rate check (not is_write_in or base_rate is null)
);

comment on table public.transport_driver is
  'Transportation drivers and their editable rates. One row per named driver (linked to that driver''s vendor) plus the "Other" write-in template. Rates are read when a ride is priced; a ride stores what it was priced at (rate_snapshot), so editing a rate never changes logged rides.';

alter table public.transport_driver enable row level security;

drop policy if exists transport_driver_read on public.transport_driver;
create policy transport_driver_read on public.transport_driver
  for select to authenticated using (true);

drop policy if exists transport_driver_finance_write on public.transport_driver;
create policy transport_driver_finance_write on public.transport_driver
  for all to authenticated
  using (public.has_finance_access() or public.is_role_admin())
  with check (public.has_finance_access() or public.is_role_admin());

revoke all on public.transport_driver from anon;
grant select, insert, update, delete on public.transport_driver to authenticated;

create or replace function public.transport_driver_touch()
returns trigger language plpgsql set search_path to 'public' as $$
begin
  new.updated_at := now();
  new.updated_by := coalesce(auth.uid(), new.updated_by);
  return new;
end $$;

drop trigger if exists trg_transport_driver_touch on public.transport_driver;
create trigger trg_transport_driver_touch
  before update on public.transport_driver
  for each row execute function public.transport_driver_touch();

-- Find a vendor by name (display/legal/dba/legacy, case- and space-insensitive),
-- preferring an active row, then the oldest. Creates one when none matches.
-- One vendor per real payee (PAYMENT_1099_ARCHITECTURE §12 rule 3).
-- Internal: SECURITY DEFINER because vendor is finance-only and a write-in can
-- be typed by anyone who manages transportation; not callable by clients.
create or replace function public.transport_find_or_create_vendor(p_name text, p_note text default null)
returns uuid
language plpgsql
security definer
set search_path to 'public'
as $$
declare
  v_name text := nullif(regexp_replace(btrim(coalesce(p_name, '')), '\s+', ' ', 'g'), '');
  v_id   uuid;
begin
  if v_name is null then
    return null;
  end if;

  select v.id into v_id
    from public.vendor v
   where lower(v_name) in (
           lower(regexp_replace(btrim(coalesce(v.display_name, '')), '\s+', ' ', 'g')),
           lower(regexp_replace(btrim(coalesce(v.name, '')),         '\s+', ' ', 'g')),
           lower(regexp_replace(btrim(coalesce(v.legal_name, '')),   '\s+', ' ', 'g')),
           lower(regexp_replace(btrim(coalesce(v.dba_name, '')),     '\s+', ' ', 'g')))
   order by (v.is_active is distinct from false) desc, v.created_at
   limit 1;

  if v_id is null then
    insert into public.vendor (name, display_name, is_active, is_1099, w9_on_file, notes, created_by_user_id)
    values (v_name, v_name, true, false, false,
            coalesce(p_note, 'Created automatically for transportation (driver).'), auth.uid())
    returning id into v_id;
  end if;

  return v_id;
end $$;

revoke all on function public.transport_find_or_create_vendor(text, text) from public, anon, authenticated;

-- Seed the drivers. Existing vendors are reused (Gina Walker, and Timoci
-- Nakalevu, who is already linked to his staff record); a vendor is created
-- only if one is missing. Re-running is a no-op: rows are keyed on driver_key
-- and never overwritten, so rates edited in the app survive.
--
-- COMPASS HAS TWO VENDOR ROWS LIVE (2026-10-13): "Goutham Rattu" (legal name
-- Compass Care Rides LLC, dba Compass Care Rides, ITIN on file, every Compass
-- check so far) and an empty "COMPASS CARE RIDES LLC" (no tax id, no
-- payments). The driver links to the one carrying the tax id, so payouts land
-- on the same 1099 as the money already paid. Neither row is changed here;
-- merging the duplicate is the owner's call on /vendors.
do $$
declare
  v_compass uuid;
begin
  select v.id into v_compass
    from public.vendor v
   where coalesce(v.display_name, v.name, '') ~* '^\s*compass\s+car(e)?\s+rides'
      or coalesce(v.legal_name, '')           ~* '^\s*compass\s+car(e)?\s+rides'
      or coalesce(v.dba_name, '')             ~* '^\s*compass\s+car(e)?\s+rides'
   order by (v.is_active is distinct from false) desc,
            (nullif(btrim(coalesce(v.tax_id_last4, '')), '') is not null) desc,
            v.created_at
   limit 1;
  if v_compass is null then
    v_compass := public.transport_find_or_create_vendor('Compass Car Rides LLC');
  end if;

  insert into public.transport_driver
    (driver_key, display_name, vendor_id, is_write_in, base_rate, included_miles, wheelchair_addon,
     included_hours, extra_half_hour_rate, sort_order, notes)
  values
    ('gina_walker', 'Gina Walker', public.transport_find_or_create_vendor('Gina Walker'),
     false, 100, 20, null, 4, 25, 10, '$100 per ride, includes up to 20 miles from home.'),
    ('timoci_nakalevu', 'Timoci Nakalevu (Jim)', public.transport_find_or_create_vendor('Timoci Nakalevu'),
     false, 65, null, null, 4, 25, 20, '$65 per ride.'),
    ('compass', 'Compass Care Rides LLC', v_compass,
     false, 150, null, 25, 4, 25, 30, '$150 per ride + $25 wheelchair add-on. Owner unsure of these amounts — confirm and edit.'),
    ('other', 'Other (write in)', null,
     true, null, null, null, 4, 25, 90, 'Write in the driver name and the agreed amount on each ride.')
  on conflict (driver_key) do nothing;
end $$;

-- ── 3. resident_transportation: ride columns ────────────────────────────────
alter table public.resident_transportation
  add column if not exists appointment_category  text,
  add column if not exists other_subtype         text,
  add column if not exists other_subtype_text    text,
  add column if not exists driver_id             uuid references public.transport_driver(id) on delete restrict,
  add column if not exists driver_other_name     text,
  add column if not exists driver_other_rate     numeric(10,2),
  add column if not exists vendor_id             uuid references public.vendor(id) on delete restrict,
  add column if not exists llc_id                text,
  add column if not exists extra_mileage         boolean not null default false,
  add column if not exists extra_mileage_amount  numeric(10,2),
  add column if not exists total_hours           numeric(5,2),
  add column if not exists wheelchair            boolean not null default false,
  add column if not exists calculated_total      numeric(10,2),
  add column if not exists override_total        numeric(10,2),
  add column if not exists rate_snapshot         jsonb,
  add column if not exists who_pays              text,
  add column if not exists resident_pay_method   text,
  add column if not exists pni_transaction_id    uuid references public.pni_transaction(id) on delete set null,
  add column if not exists contractor_payment_id uuid references public.contractor_payment(id) on delete set null,
  -- Where the ride goes, copied from the resident's PCP / dentist at save time
  -- (destination holds the name) so the ride stays right if the provider changes.
  add column if not exists destination_address   text,
  add column if not exists destination_phone     text;

-- The amount a ride costs: the manual override when given, else the calculated total.
alter table public.resident_transportation
  add column if not exists ride_total numeric(10,2)
    generated always as (coalesce(override_total, calculated_total)) stored;

-- payer_not_set / unpaid / paid / excluded. "Paid" wins (money already left);
-- only LLC and Resident/RP-Backbill rides are payable.
alter table public.resident_transportation
  add column if not exists payout_status text
    generated always as (
      case
        when contractor_payment_id is not null then 'paid'
        when status = 'cancelled' then 'excluded'
        when who_pays is null then 'payer_not_set'
        when who_pays = 'llc' then 'unpaid'
        when who_pays = 'resident_rp' and resident_pay_method = 'backbill' then 'unpaid'
        else 'excluded'
      end) stored;

alter table public.resident_transportation
  drop constraint if exists resident_transportation_category_check,
  drop constraint if exists resident_transportation_other_subtype_check,
  drop constraint if exists resident_transportation_other_subtype_text_check,
  drop constraint if exists resident_transportation_who_pays_check,
  drop constraint if exists resident_transportation_resident_pay_method_check,
  drop constraint if exists resident_transportation_extra_mileage_check,
  drop constraint if exists resident_transportation_amounts_check,
  drop constraint if exists resident_transportation_payable_needs_driver_check;

alter table public.resident_transportation
  add constraint resident_transportation_category_check
    check (appointment_category is null or appointment_category in ('medical', 'other')),
  -- An "Other" appointment needs a subtype; a medical one never has one.
  add constraint resident_transportation_other_subtype_check
    check ((appointment_category is distinct from 'other') = (other_subtype is null)
           and (other_subtype is null or other_subtype in ('dental', 'dmv', 'social_security', 'other'))),
  add constraint resident_transportation_other_subtype_text_check
    check (other_subtype is distinct from 'other' or nullif(btrim(coalesce(other_subtype_text, '')), '') is not null),
  add constraint resident_transportation_who_pays_check
    check (who_pays is null or who_pays in ('llc', 'resident_rp', 'motivecare')),
  -- The second question is asked only, and always, for Resident/RP.
  add constraint resident_transportation_resident_pay_method_check
    check ((who_pays is not distinct from 'resident_rp') = (resident_pay_method is not null)
           and (resident_pay_method is null or resident_pay_method in ('backbill', 'pays_company_directly'))),
  add constraint resident_transportation_extra_mileage_check
    check (extra_mileage = (extra_mileage_amount is not null)),
  add constraint resident_transportation_amounts_check
    check (coalesce(extra_mileage_amount, 0) >= 0 and coalesce(total_hours, 0) >= 0
           and coalesce(override_total, 0) >= 0 and coalesce(driver_other_rate, 0) >= 0
           and coalesce(calculated_total, 0) >= 0),
  -- A ride the LLC pays the driver for (LLC, or Resident/RP backbill) must name the driver.
  add constraint resident_transportation_payable_needs_driver_check
    check (driver_id is not null
           or not (who_pays is not distinct from 'llc'
                   or (who_pays is not distinct from 'resident_rp' and resident_pay_method is not distinct from 'backbill')));

create unique index if not exists resident_transportation_pni_transaction_uidx
  on public.resident_transportation (pni_transaction_id) where pni_transaction_id is not null;
create index if not exists resident_transportation_contractor_payment_idx
  on public.resident_transportation (contractor_payment_id) where contractor_payment_id is not null;
create index if not exists resident_transportation_payout_idx
  on public.resident_transportation (llc_id, vendor_id, appointment_date) where driver_id is not null;

comment on column public.resident_transportation.who_pays is
  'llc | resident_rp | motivecare. NULL = payer not set (the tab warns). Existing MotiveCare-broker rows were backfilled to motivecare.';
comment on column public.resident_transportation.resident_pay_method is
  'Only when who_pays = resident_rp: backbill (LLC pays the driver, resident is charged on PNI) | pays_company_directly.';
comment on column public.resident_transportation.pni_transaction_id is
  'The PNI purchase this ride charged (Resident/RP + backbill only). Never an invoice.';
comment on column public.resident_transportation.contractor_payment_id is
  'The 1099 ledger payment (contractor_payment, payment_type transportation) that paid the driver for this ride.';
comment on column public.resident_transportation.llc_id is
  'The LLC that pays the driver. Filled from Assignment → Bed → Room → Facility on the appointment date when left blank.';

-- Existing MotiveCare-broker appointments are paid by MotiveCare. Without this
-- every legacy row would show "payer not set". Only rows with no payer yet.
update public.resident_transportation
   set who_pays = 'motivecare',
       appointment_category = coalesce(appointment_category, 'medical')
 where who_pays is null
   and coalesce(transport_type, 'motivecare') = 'motivecare';

-- ── 4. pricing + LLC + write-in vendor ──────────────────────────────────────

-- Pure ride price. Base rate + wheelchair add-on (when chosen and offered)
-- + each started half hour beyond the included hours + the agreed extra
-- mileage. NULL when there is no base rate (a write-in with no amount yet).
-- src/lib/transportRidePricing.js mirrors this; a test pins the two.
create or replace function public.transport_ride_calc_total(
  p_base_rate            numeric,
  p_wheelchair_addon     numeric,
  p_wheelchair           boolean,
  p_included_hours       numeric,
  p_extra_half_hour_rate numeric,
  p_total_hours          numeric,
  p_extra_mileage_amount numeric
) returns numeric
language sql immutable
as $$
  select case when p_base_rate is null then null else round(
      p_base_rate
    + case when coalesce(p_wheelchair, false) then coalesce(p_wheelchair_addon, 0) else 0 end
    + ceil(greatest(coalesce(p_total_hours, 0) - coalesce(p_included_hours, 4), 0) * 2)
        * coalesce(p_extra_half_hour_rate, 0)
    + coalesce(p_extra_mileage_amount, 0), 2) end;
$$;

grant execute on function public.transport_ride_calc_total(numeric, numeric, boolean, numeric, numeric, numeric, numeric) to authenticated;

-- The LLC whose home the resident was in on a date: the assignment covering
-- that date, else the most recent one before it, else resident.llc_id.
create or replace function public.transport_ride_llc(p_resident_id uuid, p_date date)
returns text
language sql stable security definer
set search_path to 'public'
as $$
  select coalesce(
    (select f.llc_id
       from public.assignment a
       join public.bed b      on b.id = a.bed_id
       join public.room r     on r.id = b.room_id
       join public.facility f on f.id = r.facility_id
      where a.resident_id = p_resident_id
        and nullif(btrim(coalesce(f.llc_id, '')), '') is not null
        and (p_date is null or a.start_date <= p_date)
      order by (p_date is not null and (a.end_date is null or a.end_date >= p_date)) desc,
               a.start_date desc nulls last, a.created_at desc
      limit 1),
    (select nullif(btrim(coalesce(res.llc_id, '')), '') from public.resident res where res.id = p_resident_id));
$$;

grant execute on function public.transport_ride_llc(uuid, date) to authenticated;

create or replace function public.transport_ride_before_write()
returns trigger
language plpgsql
security definer
set search_path to 'public'
as $$
declare
  d public.transport_driver%rowtype;
  v_reprice boolean;
begin
  if new.driver_id is not null then
    select * into d from public.transport_driver where id = new.driver_id;

    if d.is_write_in then
      new.driver_other_name := nullif(regexp_replace(btrim(coalesce(new.driver_other_name, '')), '\s+', ' ', 'g'), '');
      if new.driver_other_name is null then
        raise exception 'Write in the driver''s name.' using errcode = '23514';
      end if;
      -- Re-resolve when the typed name changes; otherwise keep the link.
      if tg_op = 'INSERT' or new.vendor_id is null
         or new.driver_other_name is distinct from old.driver_other_name then
        new.vendor_id := public.transport_find_or_create_vendor(
          new.driver_other_name, 'Created automatically for a write-in transportation driver.');
      end if;
    else
      new.driver_other_name := null;
      new.driver_other_rate := null;
      new.vendor_id := d.vendor_id;
    end if;
  else
    new.driver_other_name := null;
    new.driver_other_rate := null;
    new.vendor_id := null;
  end if;

  if new.llc_id is null and new.resident_id is not null and new.driver_id is not null then
    new.llc_id := public.transport_ride_llc(new.resident_id, new.appointment_date);
  end if;

  v_reprice := tg_op = 'INSERT'
            or new.driver_id            is distinct from old.driver_id
            or new.driver_other_rate    is distinct from old.driver_other_rate
            or new.total_hours          is distinct from old.total_hours
            or new.wheelchair           is distinct from old.wheelchair
            or new.extra_mileage_amount is distinct from old.extra_mileage_amount;

  if v_reprice then
    if new.driver_id is null then
      new.calculated_total := null;
      new.rate_snapshot := null;
    else
      new.calculated_total := public.transport_ride_calc_total(
        case when d.is_write_in then new.driver_other_rate else d.base_rate end,
        d.wheelchair_addon, new.wheelchair, d.included_hours, d.extra_half_hour_rate,
        new.total_hours, new.extra_mileage_amount);
      new.rate_snapshot := jsonb_build_object(
        'driver_key', d.driver_key,
        'base_rate', case when d.is_write_in then new.driver_other_rate else d.base_rate end,
        'wheelchair_addon', d.wheelchair_addon,
        'included_hours', d.included_hours,
        'extra_half_hour_rate', d.extra_half_hour_rate,
        'included_miles', d.included_miles);
    end if;
  end if;

  return new;
end $$;

drop trigger if exists trg_transport_ride_before_write on public.resident_transportation;
create trigger trg_transport_ride_before_write
  before insert or update on public.resident_transportation
  for each row execute function public.transport_ride_before_write();
