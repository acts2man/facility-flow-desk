-- Transportation revamp, Phase 4: payout preview + Record Payment for drivers.
--
-- WHAT THIS ADDS
--   1. transport_payout_period(date) — the pay period a ride falls in, when
--      its preview opens and when it is paid. ONE place for the rule
--      (src/lib/transportPayouts.js mirrors it; a test pins the two):
--        rides on the 1st–15th  → preview opens the 16th, paid the 20th
--        rides on the 16th–end  → preview opens the 1st of next month, paid the 5th
--      Payout dates follow the APPOINTMENT date only.
--   2. transport_ride_facility(resident, date, llc) — the home a ride is
--      booked to: the placement on the appointment date (Assignment → Bed →
--      Room → Facility) inside the paying LLC.
--   3. record_transport_payout(...) — Record Payment for one driver at one
--      LLC. Pays a VENDOR directly (Gina Walker and Compass are not staff;
--      record_contractor_payment requires a staff member). It writes, in one
--      transaction, exactly what the existing payout paths write:
--        • check_register  (check_type 'contractor', outstanding) with one
--          allocation line per home and category — the line the bank-rec
--          matcher clears against and replays onto the bank line, which is
--          what puts the cost on that home's P&L;
--        • contractor_payment (payment_type 'transportation', source
--          'payments_ui', taxable_1099) linked to it — the 1099 ledger, the
--          vendor's / staff member's payout history;
--        • resident_transportation.contractor_payment_id on every ride paid.
--      Category per ride (owner decision 2026-10-14):
--        LLC pays (absorbed)           → 240 Transportation (expense)
--        Resident/RP, backbilled (PNI) → 960 Reimbursable - Resident (non-expense;
--                                        the resident repays it through PNI)
--      The amount must equal the selected rides' total. Gated by
--      can_run_payout(), the same seats as Payout Runs / Payments.
--   4. Voiding the payment releases its rides back to unpaid — from Payments
--      (void_contractor_payment) or from the Check Register (a register void
--      now also voids a TRANSPORTATION ledger row; the existing cascade only
--      covered Payout Run checks).
--   5. get_reserve_targets: transportation is no longer counted in the payroll
--      component. It is counted once, from the coded bank line in category
--      240 (opex). Before this, a transportation payout with a home would have
--      been counted twice. Measured on live 2026-10-13: $0 difference today
--      (no transportation payout carried a home), so this changes no current
--      number. The rest of the function is copied unchanged from
--      20260911064139_reserve_targets_bank_history_fallback.sql.
--
-- No existing row is changed by this migration.

-- ── 1. pay period ───────────────────────────────────────────────────────────
create or replace function public.transport_payout_period(p_date date)
returns table (period_start date, period_end date, available_on date, pay_on date)
language sql immutable
as $$
  select
    case when extract(day from p_date) <= 15 then date_trunc('month', p_date)::date
         else date_trunc('month', p_date)::date + 15 end,
    case when extract(day from p_date) <= 15 then date_trunc('month', p_date)::date + 14
         else (date_trunc('month', p_date) + interval '1 month - 1 day')::date end,
    case when extract(day from p_date) <= 15 then date_trunc('month', p_date)::date + 15
         else (date_trunc('month', p_date) + interval '1 month')::date end,
    case when extract(day from p_date) <= 15 then date_trunc('month', p_date)::date + 19
         else (date_trunc('month', p_date) + interval '1 month')::date + 4 end
  where p_date is not null;
$$;

grant execute on function public.transport_payout_period(date) to authenticated;

-- ── 2. the home a ride is booked to ─────────────────────────────────────────
create or replace function public.transport_ride_facility(p_resident_id uuid, p_date date, p_llc_id text)
returns uuid
language sql stable security definer
set search_path to 'public'
as $$
  select f.id
    from public.assignment a
    join public.bed b      on b.id = a.bed_id
    join public.room r     on r.id = b.room_id
    join public.facility f on f.id = r.facility_id
   where a.resident_id = p_resident_id
     and f.llc_id = p_llc_id
     and (p_date is null or a.start_date <= p_date)
   order by (p_date is not null and (a.end_date is null or a.end_date >= p_date)) desc,
            a.start_date desc nulls last, a.created_at desc
   limit 1;
$$;

grant execute on function public.transport_ride_facility(uuid, date, text) to authenticated;

-- ── 3. Record Payment ───────────────────────────────────────────────────────
create or replace function public.record_transport_payout(
  p_llc_id          text,
  p_vendor_id       uuid,
  p_ride_ids        uuid[],
  p_pay_date        date,
  p_amount          numeric,
  p_method          text,
  p_reference       text,
  p_bank_account_id uuid    default null,
  p_period_start    date    default null,
  p_period_end      date    default null,
  p_notes           text    default null,
  p_dry_run         boolean default true
) returns jsonb
language plpgsql
security definer
set search_path to 'public'
as $$
declare
  v_ids        uuid[];
  v_n          int;
  v_bad        record;
  v_total      numeric;
  v_cat_llc    uuid;
  v_cat_pni    uuid;
  v_alloc      jsonb;
  v_bank_id    uuid;
  v_reference  text;
  v_vendor     public.vendor%rowtype;
  v_vendor_nm  text;
  v_facilities uuid[];
  v_header_cat uuid;
  v_memo       text;
  v_actor      text;
  v_cr_id      uuid;
  v_cp_id      uuid;
  v_pstart     date;
  v_pend       date;
  v_warnings   jsonb := '[]'::jsonb;
begin
  if not public.can_run_payout() then
    raise exception 'Not authorized to record transportation payouts' using errcode = '42501';
  end if;

  -- ── inputs ──
  if nullif(btrim(coalesce(p_llc_id, '')), '') is null then
    return jsonb_build_object('ok', false, 'error', 'Choose the LLC the payment comes from.');
  end if;
  if p_vendor_id is null then
    return jsonb_build_object('ok', false, 'error', 'This driver has no vendor record, so the payment can''t be recorded.');
  end if;
  if p_pay_date is null then
    return jsonb_build_object('ok', false, 'error', 'Enter the payment date.');
  end if;
  if p_method is null or p_method not in ('check', 'ach', 'zelle') then
    return jsonb_build_object('ok', false, 'error', 'Payment method must be check, ACH or Zelle.');
  end if;
  select coalesce(array_agg(distinct x), '{}') into v_ids from unnest(coalesce(p_ride_ids, '{}')) x where x is not null;
  v_n := coalesce(array_length(v_ids, 1), 0);
  if v_n = 0 then
    return jsonb_build_object('ok', false, 'error', 'Select at least one ride.');
  end if;

  select * into v_vendor from public.vendor where id = p_vendor_id;
  if not found then
    return jsonb_build_object('ok', false, 'error', 'That vendor no longer exists.');
  end if;
  v_vendor_nm := coalesce(nullif(btrim(v_vendor.display_name), ''), v_vendor.name);

  -- ── rides: lock, then every one must be payable here ──
  perform 1 from public.resident_transportation where id = any(v_ids) for update;

  if (select count(*) from public.resident_transportation where id = any(v_ids)) <> v_n then
    return jsonb_build_object('ok', false, 'error', 'One or more selected rides no longer exist. Refresh and try again.');
  end if;

  select r.id, r.appointment_date, r.payout_status, r.vendor_id, r.llc_id, r.ride_total,
         coalesce(nullif(btrim(coalesce(res.first_name, '') || ' ' || coalesce(res.last_name, '')), ''), 'a resident') as res_name
    into v_bad
    from public.resident_transportation r
    left join public.resident res on res.id = r.resident_id
   where r.id = any(v_ids)
     and (r.payout_status is distinct from 'unpaid'
          or r.vendor_id is distinct from p_vendor_id
          or r.llc_id is distinct from p_llc_id
          or coalesce(r.ride_total, 0) <= 0)
   order by r.appointment_date
   limit 1;
  if found then
    return jsonb_build_object('ok', false, 'error', format(
      'The %s ride for %s can''t be paid here: %s.',
      to_char(v_bad.appointment_date, 'Mon FMDD'), v_bad.res_name,
      case
        when v_bad.payout_status = 'paid' then 'it is already paid'
        when v_bad.payout_status = 'payer_not_set' then 'its payer is not set'
        when v_bad.payout_status = 'excluded' then 'it is not paid by the LLC (MotiveCare, paid directly, or cancelled)'
        when v_bad.vendor_id is distinct from p_vendor_id then 'it is for a different driver'
        when v_bad.llc_id is distinct from p_llc_id then 'it belongs to a different LLC'
        else 'it has no total'
      end));
  end if;

  select round(sum(ride_total), 2) into v_total from public.resident_transportation where id = any(v_ids);
  if round(coalesce(p_amount, -1), 2) <> v_total then
    return jsonb_build_object('ok', false, 'error', format(
      'The amount ($%s) must equal the selected rides'' total ($%s). Change the ride totals or the selection first.',
      to_char(coalesce(p_amount, 0), 'FM999999990.00'), to_char(v_total, 'FM999999990.00')));
  end if;

  -- ── categories (by code; names can be edited, codes are the books' keys) ──
  select id into v_cat_llc from public.expense_category where code = '240' and coalesce(active, true) order by created_at limit 1;
  select id into v_cat_pni from public.expense_category where code = '960' and coalesce(active, true) order by created_at limit 1;
  if v_cat_llc is null or v_cat_pni is null then
    return jsonb_build_object('ok', false, 'error', 'Expense category 240 (Transportation) or 960 (Reimbursable - Resident) is missing or inactive.');
  end if;

  -- ── every ride needs a home inside this LLC (the P&L line is per home) ──
  select r.appointment_date,
         coalesce(nullif(btrim(coalesce(res.first_name, '') || ' ' || coalesce(res.last_name, '')), ''), 'a resident') as res_name
    into v_bad
    from public.resident_transportation r
    left join public.resident res on res.id = r.resident_id
   where r.id = any(v_ids)
     and public.transport_ride_facility(r.resident_id, r.appointment_date, p_llc_id) is null
   limit 1;
  if found then
    return jsonb_build_object('ok', false, 'error', format(
      'No home in this LLC was found for %s on %s, so the cost can''t be put on a home''s books. Check the resident''s placement.',
      v_bad.res_name, to_char(v_bad.appointment_date, 'Mon FMDD')));
  end if;

  -- ── allocation lines: LLC rides per home (240); backbilled per home+resident (960) ──
  with lines as (
    select public.transport_ride_facility(r.resident_id, r.appointment_date, p_llc_id) as facility_id,
           case when r.who_pays = 'llc' then v_cat_llc else v_cat_pni end as category_id,
           case when r.who_pays = 'llc' then null else r.resident_id end as resident_id,
           r.who_pays,
           r.ride_total
      from public.resident_transportation r
     where r.id = any(v_ids)
  )
  select jsonb_agg(jsonb_build_object(
           'facility_id',         facility_id,
           'expense_category_id', category_id,
           'resident_id',         resident_id,
           'staff_id',            null,
           'amount',              amount,
           'notes',               note)
         order by facility_id, category_id, resident_id),
         array_agg(distinct facility_id)
    into v_alloc, v_facilities
    from (select facility_id, category_id, resident_id,
                 round(sum(ride_total), 2) as amount,
                 case when min(who_pays) = 'llc'
                      then format('Transportation - %s ride%s', count(*), case when count(*) = 1 then '' else 's' end)
                      else format('Transportation backbilled to resident (PNI) - %s ride%s', count(*), case when count(*) = 1 then '' else 's' end)
                 end as note
            from lines
           group by facility_id, category_id, resident_id) g;

  v_header_cat := case when exists (select 1 from public.resident_transportation where id = any(v_ids) and who_pays = 'llc')
                       then v_cat_llc else v_cat_pni end;

  -- ── bank account: the LLC's, chosen or the only active one ──
  v_bank_id := coalesce(p_bank_account_id, public.payout_default_bank_account(p_llc_id));
  if v_bank_id is null then
    return jsonb_build_object('ok', false, 'error', 'Choose the bank account the payment leaves from.');
  end if;
  if not exists (select 1 from public.bank_account where id = v_bank_id and llc_id = p_llc_id) then
    return jsonb_build_object('ok', false, 'error', 'That bank account does not belong to this LLC.');
  end if;

  -- ── reference: a check needs its number; ACH/Zelle without one get a placeholder ──
  v_reference := nullif(btrim(coalesce(p_reference, '')), '');
  if v_reference is null and p_method = 'check' then
    return jsonb_build_object('ok', false, 'error', 'A check needs its check number.');
  end if;
  if p_method = 'check' and exists (
       select 1 from public.check_register cr
        where cr.bank_account_id = v_bank_id and btrim(cr.check_number) = v_reference and cr.status <> 'void') then
    return jsonb_build_object('ok', false, 'error', format(
      'Check number %s is already recorded on that bank account. Void the existing entry first, or use a different number.', v_reference));
  end if;

  select min(appointment_date), max(appointment_date) into v_pstart, v_pend
    from public.resident_transportation where id = any(v_ids);
  v_pstart := coalesce(p_period_start, v_pstart);
  v_pend   := coalesce(p_period_end, v_pend);

  -- W-9 / 1099 warnings never block the payment. vendor_1099_payment_warnings()
  -- is defined by the Phase 5 migration (20261016123527, same PR); plpgsql
  -- resolves it when this runs, not when it is created.
  v_warnings := v_warnings || public.vendor_1099_payment_warnings(p_vendor_id, p_pay_date, v_total);

  if p_dry_run then
    return jsonb_build_object('ok', true, 'dry_run', true, 'amount', v_total, 'ride_count', v_n,
      'allocations', v_alloc, 'bank_account_id', v_bank_id, 'period_start', v_pstart, 'period_end', v_pend,
      'warnings', v_warnings);
  end if;

  if v_reference is null then
    v_reference := 'NOREF-' || left(replace(gen_random_uuid()::text, '-', ''), 8);
    v_warnings := v_warnings || to_jsonb('No reference given - recorded as a placeholder.'::text);
  end if;

  v_memo := format('Transportation - %s - %s to %s (%s ride%s)', v_vendor_nm,
                   to_char(v_pstart, 'MM/DD/YYYY'), to_char(v_pend, 'MM/DD/YYYY'), v_n, case when v_n = 1 then '' else 's' end);
  if nullif(btrim(coalesce(p_notes, '')), '') is not null then
    v_memo := v_memo || ' - ' || btrim(p_notes);
  end if;

  select coalesce(nullif(btrim(up.display_name), ''), up.email) into v_actor
    from public.user_profile up where up.id = auth.uid();

  insert into public.check_register
    (check_number, bank_account_id, llc_id, vendor_id, category_id, amount, check_date,
     memo, status, method, allocations, check_type, created_by_user_id)
  values
    (v_reference, v_bank_id, p_llc_id, p_vendor_id, v_header_cat, v_total, p_pay_date,
     v_memo, 'outstanding', public.payments_ui_register_method(p_method), v_alloc, 'contractor', auth.uid())
  returning id into v_cr_id;

  insert into public.contractor_payment
    (staff_id, vendor_id, llc_id, facility_id, period_start, period_end, pay_date,
     method, reference, bank_account_id, gross, adjustments_total, loan_deduction, net_amount,
     payment_type, taxable_1099, check_register_id, status, source, notes, entered_by)
  values
    (v_vendor.staff_id, p_vendor_id, p_llc_id,
     case when coalesce(array_length(v_facilities, 1), 0) = 1 then v_facilities[1] end,
     v_pstart, v_pend, p_pay_date,
     p_method, v_reference, v_bank_id, v_total, 0, 0, v_total,
     'transportation', true, v_cr_id, 'recorded', 'payments_ui', v_memo, coalesce(v_actor, 'transportation payouts'))
  returning id into v_cp_id;

  update public.resident_transportation set contractor_payment_id = v_cp_id where id = any(v_ids);

  return jsonb_build_object('ok', true, 'dry_run', false, 'amount', v_total, 'ride_count', v_n,
    'contractor_payment_id', v_cp_id, 'check_register_id', v_cr_id, 'reference', v_reference,
    'allocations', v_alloc, 'warnings', v_warnings);
end $$;

revoke all on function public.record_transport_payout(text, uuid, uuid[], date, numeric, text, text, uuid, date, date, text, boolean) from public, anon;
grant execute on function public.record_transport_payout(text, uuid, uuid[], date, numeric, text, text, uuid, date, date, text, boolean) to authenticated;

-- ── 4. a voided payment releases its rides ──────────────────────────────────
create or replace function public.tg_contractor_payment_release_transport_rides()
returns trigger
language plpgsql
security definer
set search_path to 'public'
as $$
begin
  if new.status = 'voided' and coalesce(old.status, '') <> 'voided' then
    update public.resident_transportation
       set contractor_payment_id = null
     where contractor_payment_id = new.id;
  end if;
  return new;
end $$;

revoke all on function public.tg_contractor_payment_release_transport_rides() from public, anon, authenticated;

drop trigger if exists trg_contractor_payment_release_transport_rides on public.contractor_payment;
create trigger trg_contractor_payment_release_transport_rides
  after update of status on public.contractor_payment
  for each row execute function public.tg_contractor_payment_release_transport_rides();

-- A void typed on /check-register must land too. The existing register →
-- ledger cascade (tg_check_register_void_cascade) only covers Payout Run checks
-- (disbursement_entry_id set), so voiding a Payments-UI check there leaves its
-- ledger row 'recorded'. For TRANSPORTATION payouts only, void the ledger row
-- here as well — which, through the trigger above, releases the rides. Other
-- payment types are left exactly as they are.
create or replace function public.tg_check_register_void_transport_payout()
returns trigger
language plpgsql
security definer
set search_path to 'public'
as $$
begin
  if new.status = 'void' and coalesce(old.status, '') <> 'void' then
    update public.contractor_payment
       set status = 'voided',
           notes  = btrim(coalesce(notes, '') || ' — VOIDED: ' || coalesce(new.voided_reason, 'voided on the check register'))
     where check_register_id = new.id
       and payment_type = 'transportation'
       and status <> 'voided';
  end if;
  return new;
end $$;

revoke all on function public.tg_check_register_void_transport_payout() from public, anon, authenticated;

drop trigger if exists trg_check_register_void_transport_payout on public.check_register;
create trigger trg_check_register_void_transport_payout
  after update of status on public.check_register
  for each row execute function public.tg_check_register_void_transport_payout();

-- ── 5. reserve planner: transportation counted once (opex, category 240) ───
create or replace function public.get_reserve_targets(
  p_as_of date default (now() at time zone 'America/Los_Angeles')::date,
  p_trailing_months integer default 3
)
returns jsonb
language sql
stable
security invoker
set search_path = public
as $$
with params as (
  select date_trunc('month', p_as_of)::date            as cur_month_start,
         greatest(coalesce(p_trailing_months, 3), 1)    as tm
),
cur as (
  select (extract(year from cur_month_start)*12 + extract(month from cur_month_start))::int as cur_idx,
         tm
  from params
),
operating as (
  select f.id, f.name, f.home_number, f.llc_id
  from facility f
  where exists (select 1 from contractor_payment cp where cp.facility_id = f.id)
     or exists (select 1 from facility_lease fl where fl.facility_id = f.id)
     or exists (select 1 from facility_utility_account fu where fu.facility_id = f.id)
     or exists (select 1 from transaction_allocation ta where ta.facility_id = f.id)
),
payroll as (
  select cp.facility_id,
         count(distinct date_trunc('month', cp.pay_date))                                  as months,
         sum(cp.net_amount) / nullif(count(distinct date_trunc('month', cp.pay_date)),0)   as monthly
  from contractor_payment cp, cur
  where cp.facility_id is not null
    -- Transportation is counted once, from its coded bank line (category 240,
    -- opex). Counting contractor_payment 'transportation' here as well double
    -- counted it, and would have counted backbilled rides (category 960, repaid
    -- by the resident) as a cost.
    and cp.payment_type = 'contractor_payout'
    and (cur.cur_idx - (extract(year from cp.pay_date)*12 + extract(month from cp.pay_date))) between 1 and cur.tm
  group by cp.facility_id
),
rent as (
  select fl.facility_id, max(coalesce(fl.total_monthly_rent, fl.monthly_rent)) as monthly
  from facility_lease fl
  where coalesce(fl.status,'active') <> 'inactive'
  group by fl.facility_id
),
insurance as (
  select p.facility_id, sum(p.premium_total) / 12.0 as monthly
  from facility_insurance_policy p
  where coalesce(p.is_active, true) and p.premium_total is not null
  group by p.facility_id
),
utilities as (
  select u.facility_id,
         sum(u.typical_amount)                                              as monthly,
         count(*)                                                           as n_accounts,
         count(*) filter (where u.typical_amount is null)                   as n_null_amount
  from facility_utility_account u
  where coalesce(u.status,'active') <> 'inactive'
  group by u.facility_id
),
rent_fallback as (
  select ta.facility_id,
         count(distinct date_trunc('month', bt.transaction_date))                                as months,
         sum(ta.amount) / nullif(count(distinct date_trunc('month', bt.transaction_date)),0)     as monthly
  from transaction_allocation ta
  join bank_transaction bt on bt.id = ta.bank_transaction_id
  join expense_category ec on ec.id = ta.expense_category_id
  cross join cur
  where ec.code = '510'
    and (cur.cur_idx - (extract(year from bt.transaction_date)*12 + extract(month from bt.transaction_date))) between 1 and cur.tm
  group by ta.facility_id
),
insurance_fallback as (
  select ta.facility_id,
         count(distinct date_trunc('month', bt.transaction_date))                                as months,
         sum(ta.amount) / nullif(count(distinct date_trunc('month', bt.transaction_date)),0)     as monthly
  from transaction_allocation ta
  join bank_transaction bt on bt.id = ta.bank_transaction_id
  join expense_category ec on ec.id = ta.expense_category_id
  cross join cur
  where ec.code = '500'
    and (cur.cur_idx - (extract(year from bt.transaction_date)*12 + extract(month from bt.transaction_date))) between 1 and cur.tm
  group by ta.facility_id
),
utilities_fallback as (
  select ta.facility_id,
         count(distinct date_trunc('month', bt.transaction_date))                                as months,
         sum(ta.amount) / nullif(count(distinct date_trunc('month', bt.transaction_date)),0)     as monthly
  from transaction_allocation ta
  join bank_transaction bt on bt.id = ta.bank_transaction_id
  join expense_category ec on ec.id = ta.expense_category_id
  cross join cur
  where ec.code = '200'
    and (cur.cur_idx - (extract(year from bt.transaction_date)*12 + extract(month from bt.transaction_date))) between 1 and cur.tm
  group by ta.facility_id
),
opex_cat as (
  select ta.facility_id,
         ec.id as cat_id,
         coalesce(ec.reserve_smoothing_months, cur.tm)                      as win,
         sum(ta.amount)                                                     as total,
         count(distinct date_trunc('month', bt.transaction_date))          as months_present
  from transaction_allocation ta
  join bank_transaction bt on bt.id = ta.bank_transaction_id
  join expense_category ec on ec.id = ta.expense_category_id
  cross join cur
  where ec.reserve_class = 'reserve'
    and ec.cost_scope = 'facility'
    and ec.code not in ('200','500','510','320','260')
    and (cur.cur_idx - (extract(year from bt.transaction_date)*12 + extract(month from bt.transaction_date)))
        between 1 and coalesce(ec.reserve_smoothing_months, cur.tm)
  group by ta.facility_id, ec.id, coalesce(ec.reserve_smoothing_months, cur.tm)
),
opex as (
  select facility_id,
         sum(total / win)                        as monthly,
         max(months_present)                     as months_present
  from opex_cat
  group by facility_id
),
home as (
  select o.id as facility_id, o.name, o.home_number, o.llc_id,
         pr.monthly   as payroll_amt,   pr.months as payroll_months,
         rt.monthly   as rent_amt,      rf.monthly as rent_fallback_amt,
         ins.monthly  as insurance_amt, insf.monthly as insurance_fallback_amt,
         ut.monthly   as utilities_amt, ut.n_accounts as util_accts, ut.n_null_amount as util_nulls,
                                          utf.monthly as utilities_fallback_amt,
         ox.monthly   as opex_amt,      ox.months_present as opex_months
  from operating o
  left join payroll            pr   on pr.facility_id   = o.id
  left join rent                rt   on rt.facility_id    = o.id
  left join rent_fallback       rf   on rf.facility_id    = o.id
  left join insurance           ins  on ins.facility_id   = o.id
  left join insurance_fallback  insf on insf.facility_id  = o.id
  left join utilities           ut   on ut.facility_id    = o.id
  left join utilities_fallback  utf  on utf.facility_id   = o.id
  left join opex                ox   on ox.facility_id    = o.id
),
home_status as (
  select h.*, cur.tm,
    coalesce(h.rent_amt, h.rent_fallback_amt)                                   as rent_final,
    coalesce(h.insurance_amt, h.insurance_fallback_amt)                        as insurance_final,
    case when h.util_accts is not null and h.util_nulls = 0 then h.utilities_amt
         else h.utilities_fallback_amt end                                      as utilities_final,
    case when h.payroll_amt is null then 'missing'
         when h.payroll_months < cur.tm then 'partial' else 'ok' end          as payroll_status,
    case when h.rent_amt is not null then 'ok'
         when h.rent_fallback_amt is not null then 'bank_history'
         else 'missing' end                                                    as rent_status,
    case when h.insurance_amt is not null then 'ok'
         when h.insurance_fallback_amt is not null then 'bank_history'
         else 'missing' end                                                    as insurance_status,
    case when h.util_accts is not null and h.util_nulls = 0 then 'ok'
         when h.utilities_fallback_amt is not null then 'bank_history'
         else 'missing' end                                                    as utilities_status,
    case when h.opex_amt is null then 'missing'
         when h.opex_months < cur.tm then 'partial' else 'ok' end             as opex_status
  from home h cross join cur
),
home_calc as (
  select hs.*,
    ( coalesce(hs.payroll_amt,0) + coalesce(hs.rent_final,0) + coalesce(hs.insurance_final,0)
      + coalesce(hs.utilities_final,0) + coalesce(hs.opex_amt,0) )               as monthly_sum,
    ( (hs.payroll_amt is not null)::int + (hs.rent_final is not null)::int
      + (hs.insurance_final is not null)::int + (hs.utilities_final is not null)::int
      + (hs.opex_amt is not null)::int )                                       as present_count,
    ( array_remove(array[
        case when hs.payroll_status   = 'missing' then 'payroll'   end,
        case when hs.rent_status      = 'missing' then 'rent'      end,
        case when hs.insurance_status = 'missing' then 'insurance' end,
        case when hs.utilities_status = 'missing' then 'utilities' end,
        case when hs.opex_status      = 'missing' then 'opex'      end
      ], null) )                                                               as missing
  from home_status hs
),
home_json as (
  select hc.llc_id, hc.facility_id,
    jsonb_build_object(
      'facility_id', hc.facility_id,
      'facility_name', hc.name,
      'home_number', hc.home_number,
      'llc_id', hc.llc_id,
      'components', jsonb_build_object(
        'payroll',   jsonb_build_object('amount', round(hc.payroll_amt,2),   'status', hc.payroll_status,   'months', hc.payroll_months),
        'rent',      jsonb_build_object('amount', round(hc.rent_final,2),      'status', hc.rent_status),
        'insurance', jsonb_build_object('amount', round(hc.insurance_final,2), 'status', hc.insurance_status),
        'utilities', jsonb_build_object('amount', round(hc.utilities_final,2), 'status', hc.utilities_status),
        'opex',      jsonb_build_object('amount', round(hc.opex_amt,2),      'status', hc.opex_status, 'months', hc.opex_months)
      ),
      'monthly_reserve', case when hc.present_count = 0 then null else round(hc.monthly_sum,2) end,
      'reserve_target',  case when hc.present_count = 0 then null else round(hc.monthly_sum * 3,2) end,
      'is_complete', (array_length(hc.missing,1) is null),
      'missing', to_jsonb(hc.missing)
    ) as j
  from home_calc hc
),
corp_opex as (
  select f.llc_id,
         sum(ta.amount) / cur.tm as monthly
  from transaction_allocation ta
  join bank_transaction bt on bt.id = ta.bank_transaction_id
  join expense_category ec on ec.id = ta.expense_category_id
  join facility f on f.id = ta.facility_id
  cross join cur
  where ec.reserve_class = 'reserve' and ec.cost_scope = 'corporate'
    and (cur.cur_idx - (extract(year from bt.transaction_date)*12 + extract(month from bt.transaction_date))) between 1 and cur.tm
  group by f.llc_id, cur.tm
),
bed_lease as (
  select f.llc_id,
         count(distinct date_trunc('month', b.month))                          as months,
         sum(b.owed) / nullif(count(distinct date_trunc('month', b.month)),0)  as monthly
  from bed_lease_monthly_owed b
  join facility f on f.id = b.facility_id
  cross join cur
  where (cur.cur_idx - (extract(year from b.month)*12 + extract(month from b.month))) between 1 and cur.tm
  group by f.llc_id
),
cash_latest as (
  select distinct on (bsb.bank_account_id)
         ba.llc_id, bsb.bank_account_id, bsb.closing_balance, bsb.period_end
  from bank_statement_balance bsb
  join bank_account ba on ba.id = bsb.bank_account_id
  where bsb.closing_balance is not null
  order by bsb.bank_account_id, bsb.period_end desc
),
llc_cash as (
  select llc_id, sum(closing_balance) as cash, max(period_end) as as_of
  from cash_latest group by llc_id
),
llc_home_roll as (
  select hc.llc_id,
         sum(hc.monthly_sum) filter (where hc.present_count > 0)  as facility_monthly,
         count(*)                                                 as n_homes,
         count(*) filter (where array_length(hc.missing,1) is not null) as n_incomplete
  from home_calc hc
  group by hc.llc_id
),
llc_ids as (
  select llc_id from llc_home_roll
  union select llc_id from corp_opex
  union select llc_id from bed_lease
),
llc_json as (
  select jsonb_build_object(
    'llc_id', li.llc_id,
    'llc_name', l.name,
    'facility_monthly', round(coalesce(hr.facility_monthly,0),2),
    'homes', coalesce(hr.n_homes,0),
    'homes_incomplete', coalesce(hr.n_incomplete,0),
    'corporate_monthly', round(coalesce(co.monthly,0),2),
    'bed_lease', jsonb_build_object('amount', round(bl.monthly,2), 'status',
                   case when bl.monthly is null then 'n/a' else 'ok' end),
    'monthly_reserve', round(coalesce(hr.facility_monthly,0) + coalesce(co.monthly,0) + coalesce(bl.monthly,0), 2),
    'reserve_target',  round((coalesce(hr.facility_monthly,0) + coalesce(co.monthly,0) + coalesce(bl.monthly,0)) * 3, 2),
    'is_complete', coalesce(hr.n_incomplete,0) = 0,
    'cash', case when lc.cash is null
                 then jsonb_build_object('present', false)
                 else jsonb_build_object('present', true, 'closing_balance', round(lc.cash,2), 'as_of', lc.as_of) end,
    'coverage_ratio', case
        when lc.cash is null then null
        when (coalesce(hr.facility_monthly,0)+coalesce(co.monthly,0)+coalesce(bl.monthly,0)) = 0 then null
        else round(lc.cash / ((coalesce(hr.facility_monthly,0)+coalesce(co.monthly,0)+coalesce(bl.monthly,0)) * 3), 3) end
  ) as j
  from llc_ids li
  left join llc_home_roll hr on hr.llc_id = li.llc_id
  left join corp_opex co on co.llc_id = li.llc_id
  left join bed_lease bl on bl.llc_id = li.llc_id
  left join llc_cash lc on lc.llc_id = li.llc_id
  left join llc l on l.llc_id = li.llc_id
)
select jsonb_build_object(
  'as_of', p_as_of,
  'trailing_months', (select tm from params),
  'generated_at', now(),
  'facilities', coalesce((select jsonb_agg(j order by (j->>'facility_name')) from home_json), '[]'::jsonb),
  'llcs', coalesce((select jsonb_agg(j order by (j->>'llc_id')) from llc_json), '[]'::jsonb)
);
$$;

grant execute on function public.get_reserve_targets(date, integer) to authenticated;
