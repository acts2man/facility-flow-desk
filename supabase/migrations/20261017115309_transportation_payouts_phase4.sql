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
--   6. Protections (owner decision 2026-10-16, after an independent review):
--      • Only record_transport_payout and the void/restore triggers may set or
--        clear resident_transportation.contractor_payment_id. Any other
--        insert/update that touches it is refused (42501), whoever runs it.
--        The functions open a transaction-local flag (app.transport_payout_link)
--        around their own ride update and close it again right after.
--      • A paid ride's payee (vendor_id) can't change.
--      • contractor_payment.transport_ride_ids records which rides a payout
--        paid (set only by record_transport_payout). For those payouts only:
--          - voiding the payment also voids its check (no orphaned outstanding
--            check), and voiding the check voids the payment; both release
--            the rides;
--          - restoring (un-voiding) the check or the payment restores both and
--            re-marks the rides paid — refused if any ride was paid again,
--            changed payee/LLC, is no longer payable, or no longer adds up to
--            the payment;
--          - neither the payment nor its check can be deleted (void instead;
--            the voided rows stay as the history);
--          - amount, payee, LLC, type, dates, bank account and coding can't be
--            edited on the payment or its check, live or voided (check
--            number and memo still can).
--      • A paid ride keeps the payee it was paid to even if its driver is
--        later relinked to another vendor.
--        Payments without transport_ride_ids (e.g. ones typed by hand) are
--        left exactly as before.
--      • Concurrent payouts can't record the same check number twice on one
--        bank account (transaction advisory lock around the duplicate check).
--   6b. Third review (owner decisions 2026-10-17):
--      • A ride's PNI charge link (pni_transaction_id) is set and cleared only
--        by the PNI sync trigger: any insert/update that supplies or changes it
--        is refused (42501), except the database clearing it because the charge
--        row itself was deleted. On a paid ride it can't change at all, not
--        even by the sync (trigger trg_transport_ride_zz_paid_charge_lock,
--        named to run after trg_transport_ride_pni_sync).
--      • contractor_payment.transport_ride_snapshot records, per ride, what was
--        paid (resident, payer, pay method, LLC, date, amount, payee). A restore
--        is refused unless every ride still matches it AND the coding rebuilt
--        from the rides now (transport_payout_allocations) matches the check's.
--      • A ride dated after today (Pacific) can't be paid. The payout's period
--        is always the rides' first and last dates; p_period_start/p_period_end
--        are ignored (kept only so existing callers don't break).
--   6c. Fourth review (owner decisions 2026-10-17):
--      • A voided (or deleted) PNI charge counts as "no charge". The PNI sync
--        (transport_ride_pni_sync, replaced in section 4c) never creates,
--        replaces or voids the charge of a ride that is paid before or after
--        the write: a paid ride whose charge was voided keeps pointing at it,
--        and a charge on a sent statement is left as it is. So a notes edit
--        and voiding the payout (Payments or Check Register) still work. An
--        unsent live charge is still updated in place (its link doesn't move).
--        The paid-ride charge-link lock above is unchanged.
--      • A ride with no date can't be paid: record_transport_payout refuses
--        it, and the ride guard refuses linking any undated ride to a payment.
--   6d. Fifth review (owner decisions 2026-10-17):
--      • A voided, removed or written-off (waived) charge stays "no charge"
--        after the ride's payout is voided: the sync doesn't re-create it on
--        the next write (notes, amount, restore, paying again), so the
--        resident is never billed for that ride again. Rides never paid keep
--        the Phase 3 behaviour; switching the payer away and back still makes
--        a fresh charge. The paid-ride charge-link lock is unchanged.
--      • CHECK resident_transportation_paid_needs_date_check: a paid ride must
--        have a date, whether or not a trigger runs.
--   6e. Sixth review (owner decisions 2026-10-17):
--      • A PNI charge a ride points at can't be hard-deleted (DELETE or
--        TRUNCATE), whether the ride is paid or not and whether the charge is
--        live or voided. Void it or write it off instead. Rows no ride points
--        at (deposits, other purchases) are unaffected.
--      • The sync never creates a new charge for a ride whose charge was
--        voided, removed or written off, paid or never paid. Switching the
--        payer away and back keeps the link to that settled charge, so it
--        doesn't re-bill either. Two cases still make a new charge: a LIVE
--        charge the sync removes because the payer changed (then changed
--        back), and a live charge on a sent statement that the sync voids and
--        replaces because the ride changed.
--      • A ride payout's check or payment can't be voided once the check has
--        cleared or is matched to a bank line (the money has left the bank).
--      • A ride payout's facility_id, period_start, period_end, method and
--        reference can't be edited, and its check only takes the statuses
--        outstanding, cleared and void.
--   7. The PNI charge description names the PAYEE (the vendor the payout goes
--      to), the same name the payout memo uses, so the two can't disagree.
--
-- No existing row is changed by this migration.

-- A ride with no date can't be paid, even by a write no trigger sees (fifth
-- review). Live had no paid ride and no undated ride when this was written.
alter table public.resident_transportation
  drop constraint if exists resident_transportation_paid_needs_date_check;
alter table public.resident_transportation
  add constraint resident_transportation_paid_needs_date_check
  check (contractor_payment_id is null or appointment_date is not null);

alter table public.contractor_payment
  add column if not exists transport_ride_ids uuid[];

alter table public.contractor_payment
  add column if not exists transport_ride_snapshot jsonb;

comment on column public.contractor_payment.transport_ride_snapshot is
  'Per ride paid by this transportation payout: {ride_id: {resident_id, who_pays, resident_pay_method, llc_id, appointment_date, ride_total, vendor_id}} at payment time. Set only by record_transport_payout(); never changed. A restore after a void is refused unless every ride still matches.';

comment on column public.contractor_payment.transport_ride_ids is
  'Rides this transportation payout paid. Set only by record_transport_payout(); NULL on every other payment. Used to re-mark the rides if the payout is restored after a void, and to switch on the payout protections.';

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

-- ── 2b. coding lines for a set of rides ─────────────────────────────────────
-- One line per home and category: LLC-paid rides → 240 per home, backbilled
-- rides → 960 per home + resident. Used when paying AND when restoring, so a
-- restore can check the check's coding against the rides as they are now.
-- NULL when a category is missing or a ride has no home in the LLC.
create or replace function public.transport_payout_allocations(p_ids uuid[], p_llc_id text)
returns jsonb
language plpgsql
stable
security definer
set search_path to 'public'
as $$
declare
  v_cat_llc uuid;
  v_cat_pni uuid;
  v_out     jsonb;
begin
  select id into v_cat_llc from public.expense_category where code = '240' and coalesce(active, true) order by created_at limit 1;
  select id into v_cat_pni from public.expense_category where code = '960' and coalesce(active, true) order by created_at limit 1;
  if v_cat_llc is null or v_cat_pni is null then
    return null;
  end if;
  if exists (select 1 from public.resident_transportation r
              where r.id = any(p_ids)
                and public.transport_ride_facility(r.resident_id, r.appointment_date, p_llc_id) is null) then
    return null;
  end if;
  with lines as (
    select public.transport_ride_facility(r.resident_id, r.appointment_date, p_llc_id) as facility_id,
           case when r.who_pays = 'llc' then v_cat_llc else v_cat_pni end as category_id,
           case when r.who_pays = 'llc' then null else r.resident_id end as resident_id,
           r.who_pays,
           r.ride_total
      from public.resident_transportation r
     where r.id = any(p_ids)
  )
  select jsonb_agg(jsonb_build_object(
           'facility_id',         facility_id,
           'expense_category_id', category_id,
           'resident_id',         resident_id,
           'staff_id',            null,
           'amount',              amount,
           'notes',               note)
         order by facility_id, category_id, resident_id)
    into v_out
    from (select facility_id, category_id, resident_id,
                 round(sum(ride_total), 2) as amount,
                 case when min(who_pays) = 'llc'
                      then format('Transportation - %s ride%s', count(*), case when count(*) = 1 then '' else 's' end)
                      else format('Transportation backbilled to resident (PNI) - %s ride%s', count(*), case when count(*) = 1 then '' else 's' end)
                 end as note
            from lines
           group by facility_id, category_id, resident_id) g;
  return v_out;
end $$;

revoke all on function public.transport_payout_allocations(uuid[], text) from public, anon, authenticated;

-- What a ride looked like when it was paid; compared again on restore.
create or replace function public.transport_ride_paid_state(r public.resident_transportation)
returns jsonb language sql immutable as $$
  select jsonb_build_object(
    'resident_id',         r.resident_id,
    'who_pays',            r.who_pays,
    'resident_pay_method', r.resident_pay_method,
    'llc_id',              r.llc_id,
    'appointment_date',    r.appointment_date,
    'ride_total',          r.ride_total,
    'vendor_id',           r.vendor_id);
$$;

revoke all on function public.transport_ride_paid_state(public.resident_transportation) from public, anon, authenticated;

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

  -- A ride needs its date to be paid (the future check below skips NULLs).
  select coalesce(nullif(btrim(coalesce(res.first_name, '') || ' ' || coalesce(res.last_name, '')), ''), 'a resident') as res_name
    into v_bad
    from public.resident_transportation r
    left join public.resident res on res.id = r.resident_id
   where r.id = any(v_ids)
     and r.appointment_date is null
   limit 1;
  if found then
    return jsonb_build_object('ok', false, 'error', format(
      'A ride for %s has no date, so it can''t be paid. Add the ride''s date first.', v_bad.res_name));
  end if;

  -- A ride is paid only once it has happened (Pacific calendar date).
  select r.appointment_date,
         coalesce(nullif(btrim(coalesce(res.first_name, '') || ' ' || coalesce(res.last_name, '')), ''), 'a resident') as res_name
    into v_bad
    from public.resident_transportation r
    left join public.resident res on res.id = r.resident_id
   where r.id = any(v_ids)
     and r.appointment_date > (now() at time zone 'America/Los_Angeles')::date
   order by r.appointment_date
   limit 1;
  if found then
    return jsonb_build_object('ok', false, 'error', format(
      'The %s ride for %s hasn''t happened yet, so it can''t be paid. It can be paid from that date on.',
      to_char(v_bad.appointment_date, 'Mon FMDD, YYYY'), v_bad.res_name));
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

  -- ── allocation lines (shared with the restore check) ──
  v_alloc := public.transport_payout_allocations(v_ids, p_llc_id);
  select array_agg(distinct (e->>'facility_id')::uuid) into v_facilities
    from jsonb_array_elements(v_alloc) e;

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
  -- Serialise payouts using the same check number on the same account, so two
  -- at once can't both pass the duplicate check below.
  perform pg_advisory_xact_lock(hashtext('transport_payout_check:' || v_bank_id::text || ':' || lower(v_reference)))
    where v_reference is not null;
  if p_method = 'check' and exists (
       select 1 from public.check_register cr
        where cr.bank_account_id = v_bank_id and btrim(cr.check_number) = v_reference and cr.status <> 'void') then
    return jsonb_build_object('ok', false, 'error', format(
      'Check number %s is already recorded on that bank account. Void the existing entry first, or use a different number.', v_reference));
  end if;

  select min(appointment_date), max(appointment_date) into v_pstart, v_pend
    from public.resident_transportation where id = any(v_ids);
  -- The period is the rides' first and last dates. p_period_start/p_period_end
  -- are accepted for older callers and ignored.

  -- W-9 / 1099 warnings never block the payment. vendor_1099_payment_warnings()
  -- is defined by the Phase 5 migration (20261017115311, same PR); plpgsql
  -- resolves it when this runs, not when it is created.
  v_warnings := v_warnings || public.vendor_1099_payment_warnings(p_vendor_id, p_pay_date, v_total);

  if p_dry_run then
    return jsonb_build_object('ok', true, 'dry_run', true, 'amount', v_total, 'ride_count', v_n,
      'allocations', v_alloc, 'bank_account_id', v_bank_id, 'period_start', v_pstart, 'period_end', v_pend,
      'warnings', v_warnings, 'payee_name', v_vendor_nm);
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

  perform set_config('app.transport_payout_link', 'on', true);
  insert into public.contractor_payment
    (staff_id, vendor_id, llc_id, facility_id, period_start, period_end, pay_date,
     method, reference, bank_account_id, gross, adjustments_total, loan_deduction, net_amount,
     payment_type, taxable_1099, check_register_id, status, source, notes, entered_by, transport_ride_ids,
     transport_ride_snapshot)
  values
    (v_vendor.staff_id, p_vendor_id, p_llc_id,
     case when coalesce(array_length(v_facilities, 1), 0) = 1 then v_facilities[1] end,
     v_pstart, v_pend, p_pay_date,
     p_method, v_reference, v_bank_id, v_total, 0, 0, v_total,
     'transportation', true, v_cr_id, 'recorded', 'payments_ui', v_memo, coalesce(v_actor, 'transportation payouts'), v_ids,
     (select jsonb_object_agg(r.id::text, public.transport_ride_paid_state(r))
        from public.resident_transportation r where r.id = any(v_ids)))
  returning id into v_cp_id;

  update public.resident_transportation set contractor_payment_id = v_cp_id where id = any(v_ids);
  perform set_config('app.transport_payout_link', 'off', true);

  return jsonb_build_object('ok', true, 'dry_run', false, 'amount', v_total, 'ride_count', v_n,
    'contractor_payment_id', v_cp_id, 'check_register_id', v_cr_id, 'reference', v_reference,
    'allocations', v_alloc, 'warnings', v_warnings, 'payee_name', v_vendor_nm);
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
    perform set_config('app.transport_payout_link', 'on', true);
    update public.resident_transportation
       set contractor_payment_id = null
     where contractor_payment_id = new.id;
    perform set_config('app.transport_payout_link', 'off', true);
    -- A ride payout's check goes with it: no orphaned outstanding check.
    if new.transport_ride_ids is not null and new.check_register_id is not null then
      update public.check_register
         set status = 'void',
             voided_at = coalesce(voided_at, now()),
             voided_reason = coalesce(voided_reason, 'Transportation payout voided')
       where id = new.check_register_id
         and status <> 'void';
    end if;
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
  -- Ride payouts only (transport_ride_ids set). Payments typed by hand keep
  -- the behaviour they had before this migration.
  if new.status = 'void' and coalesce(old.status, '') <> 'void' then
    update public.contractor_payment
       set status = 'voided',
           notes  = btrim(coalesce(notes, '') || ' — VOIDED: ' || coalesce(new.voided_reason, 'voided on the check register'))
     where check_register_id = new.id
       and transport_ride_ids is not null
       and status <> 'voided';
  elsif old.status = 'void' and coalesce(new.status, '') <> 'void' then
    -- Restored on the Check Register: restore the payment too. Its guard
    -- re-marks the rides, or refuses (and so undoes this restore).
    update public.contractor_payment
       set status = 'recorded',
           notes  = btrim(coalesce(notes, '') || ' — RESTORED on the check register')
     where check_register_id = new.id
       and transport_ride_ids is not null
       and status = 'voided';
  end if;
  return new;
end $$;

revoke all on function public.tg_check_register_void_transport_payout() from public, anon, authenticated;

drop trigger if exists trg_check_register_void_transport_payout on public.check_register;
create trigger trg_check_register_void_transport_payout
  after update of status on public.check_register
  for each row execute function public.tg_check_register_void_transport_payout();

-- ── 4b. protections ──────────────────────────────────────────────────────────
-- Rides: only the payout functions may link or unlink a payment.
create or replace function public.tg_transport_ride_payout_guard()
returns trigger
language plpgsql
set search_path to 'public'
as $$
begin
  if (tg_op = 'INSERT' and new.contractor_payment_id is not null)
     or (tg_op = 'UPDATE' and new.contractor_payment_id is distinct from old.contractor_payment_id) then
    if coalesce(current_setting('app.transport_payout_link', true), '') <> 'on' then
      raise exception 'A ride is marked paid or unpaid only by recording or voiding its driver payout (Transportation Payouts / Check Register).'
        using errcode = '42501';
    end if;
    if new.contractor_payment_id is not null and new.appointment_date is null then
      raise exception 'A ride with no date can''t be paid. Add the ride''s date first.'
        using errcode = '23514';
    end if;
  end if;
  -- The PNI charge link belongs to the PNI sync trigger (it runs after this
  -- one and sets/clears the link itself). A client may not supply or change
  -- it: clearing it made the sync create a second charge; pointing it at
  -- another resident's charge made the sync rewrite that charge. The one
  -- exception is the database clearing it because the charge row was deleted
  -- (ON DELETE SET NULL).
  if (tg_op = 'INSERT' and new.pni_transaction_id is not null)
     or (tg_op = 'UPDATE' and new.pni_transaction_id is distinct from old.pni_transaction_id
         and not (new.pni_transaction_id is null
                  and not exists (select 1 from public.pni_transaction t where t.id = old.pni_transaction_id))) then
    raise exception 'A ride''s PNI charge is set only by the system (when the payer is Resident/RP with backbill). Change the payer instead.'
      using errcode = '42501';
  end if;

  -- A paid ride keeps the payee it was paid to. trg_transport_ride_before_write
  -- re-stamps vendor_id from the driver's CURRENT vendor on every write, so
  -- after a driver is relinked to another vendor, linking/paying, unlinking or
  -- editing a paid ride would otherwise move it (and its PNI description) to
  -- the new vendor while the payment names the old one. Keep the stored one
  -- whenever the ride is paid before or after this write; record_transport_payout
  -- pays rides by their stored vendor_id.
  if tg_op = 'UPDATE'
     and (old.contractor_payment_id is not null or new.contractor_payment_id is not null)
     and new.vendor_id is distinct from old.vendor_id then
    new.vendor_id := old.vendor_id;
  end if;
  return new;
end $$;

revoke all on function public.tg_transport_ride_payout_guard() from public, anon, authenticated;

-- Fires after trg_transport_ride_before_write (which settles vendor_id) and
-- before trg_transport_ride_pni_sync (BEFORE triggers run in name order).
drop trigger if exists trg_transport_ride_payout_guard on public.resident_transportation;
create trigger trg_transport_ride_payout_guard
  before insert or update on public.resident_transportation
  for each row execute function public.tg_transport_ride_payout_guard();

-- After the PNI sync has run: a paid ride's charge link can't change at all,
-- not even by the sync (no replacing or removing the charge of a paid ride).
-- "zz" keeps it after trg_transport_ride_pni_sync (BEFORE triggers run in
-- name order).
create or replace function public.tg_transport_ride_paid_charge_lock()
returns trigger
language plpgsql
set search_path to 'public'
as $$
begin
  if (old.contractor_payment_id is not null or new.contractor_payment_id is not null)
     and new.pni_transaction_id is distinct from old.pni_transaction_id then
    raise exception 'This ride''s driver payout is recorded, so its PNI charge can''t be replaced or removed. Void the payment first.'
      using errcode = '23514';
  end if;
  return new;
end $$;

revoke all on function public.tg_transport_ride_paid_charge_lock() from public, anon, authenticated;

drop trigger if exists trg_transport_ride_zz_paid_charge_lock on public.resident_transportation;
create trigger trg_transport_ride_zz_paid_charge_lock
  before update on public.resident_transportation
  for each row execute function public.tg_transport_ride_paid_charge_lock();

-- A ride's PNI charge is never hard-deleted (sixth review). pni_transaction has
-- no row-level security, so any signed-in login could DELETE the row; the
-- ride's link was then cleared (ON DELETE SET NULL) and the sync billed the
-- resident again, even for a ride already on a sent statement. Void or write
-- off instead. Rows no ride points at are left alone.
create or replace function public.tg_pni_transaction_ride_charge_no_delete()
returns trigger
language plpgsql
security definer
set search_path to 'public'
as $$
begin
  if tg_op = 'TRUNCATE' then
    if exists (select 1 from public.resident_transportation where pni_transaction_id is not null) then
      raise exception 'PNI charges that belong to transportation rides can''t be deleted. Void them or write them off instead.'
        using errcode = '23514';
    end if;
    return null;
  end if;
  if exists (select 1 from public.resident_transportation r where r.pni_transaction_id = old.id) then
    raise exception 'This PNI charge belongs to a transportation ride, so it can''t be deleted. Void it or write it off instead.'
      using errcode = '23514';
  end if;
  return old;
end $$;

revoke all on function public.tg_pni_transaction_ride_charge_no_delete() from public, anon, authenticated;

drop trigger if exists trg_pni_transaction_ride_charge_no_delete on public.pni_transaction;
create trigger trg_pni_transaction_ride_charge_no_delete
  before delete on public.pni_transaction
  for each row execute function public.tg_pni_transaction_ride_charge_no_delete();

drop trigger if exists trg_pni_transaction_ride_charge_no_truncate on public.pni_transaction;
create trigger trg_pni_transaction_ride_charge_no_truncate
  before truncate on public.pni_transaction
  for each statement execute function public.tg_pni_transaction_ride_charge_no_delete();

-- Ride payouts (transport_ride_ids set): no amount/payee/date edits (live or
-- voided), never deleted, and a restore re-marks the rides or is refused.
create or replace function public.tg_contractor_payment_transport_guard()
returns trigger
language plpgsql
security definer
set search_path to 'public'
as $$
declare
  v_ids   uuid[];
  v_n     int;
  v_ok    int;
  v_sum   numeric;
begin
  if tg_op = 'INSERT' then
    if (new.transport_ride_ids is not null or new.transport_ride_snapshot is not null)
       and coalesce(current_setting('app.transport_payout_link', true), '') <> 'on' then
      raise exception 'transport_ride_ids is set only by record_transport_payout.' using errcode = '42501';
    end if;
    return new;
  end if;

  -- Never deleted, voided or not: a deleted payout would leave its check to be
  -- restored with nothing behind it (orphaned / double payment).
  if tg_op = 'DELETE' then
    if old.transport_ride_ids is not null then
      raise exception 'This transportation payout paid rides, so it can''t be deleted. Void it instead; the voided record stays as the history.'
        using errcode = '23514';
    end if;
    return old;
  end if;

  if old.transport_ride_ids is null then
    if new.transport_ride_ids is not null or new.transport_ride_snapshot is distinct from old.transport_ride_snapshot then
      raise exception 'transport_ride_ids is set only by record_transport_payout.' using errcode = '42501';
    end if;
    return new;
  end if;

  if new.transport_ride_ids is distinct from old.transport_ride_ids
     or new.transport_ride_snapshot is distinct from old.transport_ride_snapshot then
    raise exception 'The rides a transportation payout paid can''t be changed.' using errcode = '23514';
  end if;

  -- What was paid, to whom, from where and when can't change — live OR voided
  -- (an edit while voided would otherwise ride along with a restore).
  if    (new.net_amount        is distinct from old.net_amount
       or new.gross             is distinct from old.gross
       or new.adjustments_total is distinct from old.adjustments_total
       or new.loan_deduction    is distinct from old.loan_deduction
       or new.vendor_id         is distinct from old.vendor_id
       or new.staff_id          is distinct from old.staff_id
       or new.llc_id            is distinct from old.llc_id
       or new.payment_type      is distinct from old.payment_type
       or new.taxable_1099      is distinct from old.taxable_1099
       or new.check_register_id is distinct from old.check_register_id
       or new.pay_date          is distinct from old.pay_date
       or new.bank_account_id   is distinct from old.bank_account_id
       or new.facility_id       is distinct from old.facility_id
       or new.period_start      is distinct from old.period_start
       or new.period_end        is distinct from old.period_end
       or new.method            is distinct from old.method
       or new.reference         is distinct from old.reference) then
    raise exception 'This transportation payout is tied to the rides it paid, so its amount, payee, LLC, home, dates, method, reference and check can''t be edited (voided or not). Void it and record the rides again.'
      using errcode = '23514';
  end if;

  -- No void once its check has cleared or is matched to a bank line: the
  -- money has left the bank, and voiding would free the rides to be paid
  -- again (sixth review).
  if new.status = 'voided' and old.status is distinct from 'voided'
     and (old.status = 'cleared'
          or exists (select 1 from public.check_register c
                      where c.id = old.check_register_id
                        and (c.status = 'cleared' or c.matched_bank_transaction_id is not null or c.matched_at is not null))) then
    raise exception 'This transportation payout''s check has cleared the bank or is matched to a bank line, so the money really went out and the payout can''t be voided. If the driver was paid by mistake or overpaid, record the correction as a separate entry instead (for example the driver''s refund). If the bank match itself is wrong, have accounting undo the match first, then void.'
      using errcode = '23514';
  end if;

  -- Restore after a void: the check must be live and every ride must still be
  -- payable by this payment, for exactly its amount.
  if old.status = 'voided' and new.status <> 'voided' then
    if new.check_register_id is not null
       and exists (select 1 from public.check_register where id = new.check_register_id and status = 'void') then
      raise exception 'Restore this payout''s check on the Check Register; the payout is restored with it.'
        using errcode = '23514';
    end if;
    v_ids := new.transport_ride_ids;
    v_n := coalesce(array_length(v_ids, 1), 0);
    perform 1 from public.resident_transportation where id = any(v_ids) for update;
    if new.transport_ride_snapshot is null then
      raise exception 'This payout has no record of what it paid, so it can''t be restored. Record a new payment instead.'
        using errcode = '23514';
    end if;
    -- Every ride: still unpaid and exactly as it was when paid (resident,
    -- payer, pay method, LLC, date, amount, payee).
    select count(*), coalesce(sum(r.ride_total), 0) into v_ok, v_sum
      from public.resident_transportation r
     where r.id = any(v_ids)
       and r.contractor_payment_id is null
       and r.payout_status = 'unpaid'
       and r.vendor_id = new.vendor_id
       and r.llc_id = new.llc_id
       and public.transport_ride_paid_state(r) = new.transport_ride_snapshot -> r.id::text;
    if v_n = 0 or v_ok <> v_n then
      raise exception 'This payout can''t be restored: % of its % ride(s) were paid again or changed since (resident, payer, LLC, date, amount or driver). Record a new payment instead.',
        v_n - v_ok, v_n using errcode = '23514';
    end if;
    if round(v_sum, 2) <> round(new.net_amount, 2) then
      raise exception 'This payout can''t be restored: its rides now total %, not %. Record a new payment instead.',
        to_char(v_sum, 'FM$999,999,990.00'), to_char(new.net_amount, 'FM$999,999,990.00') using errcode = '23514';
    end if;
    -- The check's coding must still be what the rides give now (a home change
    -- for the ride date moves the cost to another home's books).
    if new.check_register_id is not null
       and public.transport_alloc_key(public.transport_payout_allocations(v_ids, new.llc_id))
           is distinct from public.transport_alloc_key((select c.allocations from public.check_register c where c.id = new.check_register_id)) then
      raise exception 'This payout can''t be restored: its check''s coding no longer matches the rides (a resident''s home or the payer changed). Record a new payment instead.'
        using errcode = '23514';
    end if;
    perform set_config('app.transport_payout_link', 'on', true);
    update public.resident_transportation set contractor_payment_id = new.id where id = any(v_ids);
    perform set_config('app.transport_payout_link', 'off', true);
  end if;
  return new;
end $$;

revoke all on function public.tg_contractor_payment_transport_guard() from public, anon, authenticated;

drop trigger if exists trg_contractor_payment_transport_guard on public.contractor_payment;
create trigger trg_contractor_payment_transport_guard
  before insert or update or delete on public.contractor_payment
  for each row execute function public.tg_contractor_payment_transport_guard();

-- The content of a check's coding lines (home, category, resident, amount),
-- order- and format-independent: the Check Register edit dialog re-sends the
-- lines with extra keys (staff_id, notes) and that must not count as a change.
create or replace function public.transport_alloc_key(p jsonb)
returns text language sql immutable as $$
  select coalesce(string_agg(k, ',' order by k), '')
    from (select concat_ws('|', e->>'facility_id', e->>'expense_category_id',
                           coalesce(nullif(e->>'resident_id', ''), '-'),
                           round(coalesce(nullif(e->>'amount', ''), '0')::numeric, 2)::text) k
            from jsonb_array_elements(case when jsonb_typeof(p) = 'array' then p else '[]'::jsonb end) e) x;
$$;

-- Their checks: no amount/coding/payee/date edits (live or void), never
-- deleted, and a restore goes through the payout's checks above.
create or replace function public.tg_check_register_transport_guard()
returns trigger
language plpgsql
security definer
set search_path to 'public'
as $$
declare
  v_cp public.contractor_payment%rowtype;
begin
  select * into v_cp from public.contractor_payment
   where check_register_id = old.id and transport_ride_ids is not null
   order by (status <> 'voided') desc
   limit 1;
  if not found then
    return case when tg_op = 'DELETE' then old else new end;
  end if;

  if tg_op = 'DELETE' then
    raise exception 'This check paid transportation rides, so it can''t be deleted. Void it instead; the voided check stays as the history.'
      using errcode = '23514';
  end if;

  -- Live OR void: an edit made while void would otherwise ride along with a
  -- restore (or be made in the same statement as the restore).
  if    (new.amount      is distinct from old.amount
       or public.transport_alloc_key(new.allocations) is distinct from public.transport_alloc_key(old.allocations)
       or new.vendor_id   is distinct from old.vendor_id
       or new.llc_id      is distinct from old.llc_id
       or new.check_type  is distinct from old.check_type
       or (new.category_id is distinct from old.category_id
           and not exists (select 1 from jsonb_array_elements(coalesce(new.allocations, '[]'::jsonb)) e
                            where e->>'expense_category_id' = new.category_id::text))
       or new.check_date  is distinct from old.check_date
       or new.bank_account_id is distinct from old.bank_account_id) then
    raise exception 'This check paid transportation rides, so its amount, coding, payee, LLC, date and bank account can''t be edited (voided or not). Void it and record the rides again.'
      using errcode = '23514';
  end if;

  -- Only the statuses live uses (sixth review).
  if new.status is distinct from old.status
     and coalesce(new.status, '') not in ('outstanding', 'cleared', 'void') then
    raise exception 'A check''s status must be outstanding, cleared or void.'
      using errcode = '23514';
  end if;

  -- No void once it has cleared or is matched to a bank line (sixth review).
  if new.status = 'void' and old.status is distinct from 'void'
     and (old.status = 'cleared' or old.matched_bank_transaction_id is not null or old.matched_at is not null) then
    raise exception 'This check paid transportation rides and has cleared the bank or is matched to a bank line, so the money really went out and it can''t be voided. If the driver was paid by mistake or overpaid, record the correction as a separate entry instead (for example the driver''s refund). If the bank match itself is wrong, have accounting undo the match first, then void.'
      using errcode = '23514';
  end if;
  return new;
end $$;

revoke all on function public.tg_check_register_transport_guard() from public, anon, authenticated;

drop trigger if exists trg_check_register_transport_guard on public.check_register;
create trigger trg_check_register_transport_guard
  before update or delete on public.check_register
  for each row execute function public.tg_check_register_transport_guard();

-- PNI charge description names the payee — the vendor the payout goes to —
-- so it reads the same as the payout memo. (Before: the driver's label, which
-- for Compass differs from the vendor on file.)
create or replace function public.transport_ride_pni_description(r public.resident_transportation)
returns text language sql stable security definer set search_path to 'public' as $$
  select 'Transportation – '
      || public.transport_ride_category_label(r.appointment_category, r.other_subtype, r.other_subtype_text)
      || ' – '
      || coalesce(
           nullif(btrim(coalesce(v.display_name, '')), ''), nullif(btrim(coalesce(v.name, '')), ''),
           case when d.is_write_in then nullif(btrim(coalesce(r.driver_other_name, '')), '') else d.display_name end,
           'Driver')
    from (select 1) one
    left join public.vendor v on v.id = r.vendor_id
    left join public.transport_driver d on d.id = r.driver_id;
$$;

revoke all on function public.transport_ride_pni_description(public.resident_transportation) from public, anon;

-- ── 4c. PNI sync: a paid ride's charge is settled (fourth review) ───────────
-- Same function as the Phase 3 migration (20261013194221, live text), with one
-- change: when the ride is paid before or after the write, the sync never
-- creates, replaces or voids its charge. A voided (or deleted) charge counts
-- as "no charge", and a charge on a sent statement is left as it is. Before
-- this, voiding a paid ride's charge in the PNI ledger (or renaming the payee
-- while the charge sat on a sent statement) made the next write to the ride,
-- including voiding its payout, try to create a replacement charge, which
-- trg_transport_ride_zz_paid_charge_lock refuses: the ride and its payout got
-- stuck. An unsent live charge is still updated in place (link unchanged).
create or replace function public.transport_ride_pni_sync()
returns trigger
language plpgsql
security definer
set search_path to 'public'
as $$
declare
  v_total      numeric;
  v_should     boolean;
  v_desc       text;
  v_charge     public.pni_transaction%rowtype;
  v_live       boolean := false;
  v_on_sent    boolean;
  v_llc        text;
  v_res_name   text;
  v_actor      text;
  v_result     jsonb;
  v_paid       boolean := false;
  v_settled    boolean := false;
begin
  select coalesce(nullif(btrim(up.email), ''), 'system:transportation')
    into v_actor from public.user_profile up where up.id = auth.uid();
  v_actor := coalesce(v_actor, 'system:transportation');

  -- ── DELETE ──
  if tg_op = 'DELETE' then
    if old.contractor_payment_id is not null then
      raise exception 'This ride''s driver payout is already recorded, so it can''t be deleted. Void the payment first.'
        using errcode = '23514';
    end if;
    if old.pni_transaction_id is not null then
      v_result := public.pni_transaction_void_or_delete(old.pni_transaction_id, 'delete', null, v_actor);
      if coalesce((v_result->>'must_void')::boolean, false) then
        perform public.pni_transaction_void_or_delete(old.pni_transaction_id, 'void',
          'Transportation ride deleted', v_actor);
      end if;
    end if;
    return old;
  end if;

  -- ── paid-ride lock ──
  if tg_op = 'UPDATE' and old.contractor_payment_id is not null
     and new.contractor_payment_id is not distinct from old.contractor_payment_id
     and (new.who_pays             is distinct from old.who_pays
       or new.resident_pay_method  is distinct from old.resident_pay_method
       or new.driver_id            is distinct from old.driver_id
       or new.driver_other_name    is distinct from old.driver_other_name
       or new.driver_other_rate    is distinct from old.driver_other_rate
       or new.total_hours          is distinct from old.total_hours
       or new.wheelchair           is distinct from old.wheelchair
       or new.extra_mileage_amount is distinct from old.extra_mileage_amount
       or new.override_total       is distinct from old.override_total
       or new.llc_id               is distinct from old.llc_id
       or new.appointment_date     is distinct from old.appointment_date
       or (new.status = 'cancelled' and old.status is distinct from 'cancelled')) then
    raise exception 'This ride''s driver payout is already recorded, so its payer, driver, amount, date and status can''t change. Void the payment first.'
      using errcode = '23514';
  end if;

  -- Paid before or after this write (linking and unlinking count too): the
  -- charge is settled. Never create, replace or void it; a voided/deleted
  -- charge counts as "no charge" (fourth review, 2026-10-17).
  v_paid := tg_op = 'UPDATE'
            and (old.contractor_payment_id is not null or new.contractor_payment_id is not null);

  v_total  := coalesce(new.override_total, new.calculated_total);
  -- coalesce: a NULL payer must read as "no charge", never as unknown.
  v_should := coalesce(new.who_pays = 'resident_rp'
          and new.resident_pay_method = 'backbill'
          and coalesce(new.status, 'scheduled') <> 'cancelled'
          and coalesce(v_total, 0) > 0, false);

  if new.pni_transaction_id is not null then
    select * into v_charge from public.pni_transaction where id = new.pni_transaction_id;
    v_live := found and v_charge.voided_at is null and v_charge.deleted_at is null;
    -- Voided, removed or written off before this write: settled for good
    -- (sixth review). The ride keeps pointing at it and never gets a new one.
    v_settled := not v_live or v_charge.written_off_at is not null or v_charge.reimbursable = false;
  end if;

  -- ── should NOT have a charge ──
  if not v_should then
    if v_paid or v_settled then
      return new;   -- leave a paid ride's / a settled charge and its link alone
    end if;
    if v_live then
      v_result := public.pni_transaction_void_or_delete(v_charge.id, 'delete', null, v_actor);
      if coalesce((v_result->>'must_void')::boolean, false) then
        perform public.pni_transaction_void_or_delete(v_charge.id, 'void',
          'Transportation ride no longer backbilled to the resident', v_actor);
      end if;
    end if;
    new.pni_transaction_id := null;
    return new;
  end if;

  -- ── SHOULD have a charge ──
  v_desc := public.transport_ride_pni_description(new);

  -- Voided, removed or written off: leave it exactly as it is, no new charge.
  if v_settled then
    return new;
  end if;

  if v_live then
    if v_charge.amount is distinct from v_total
       or v_charge.transaction_date is distinct from new.appointment_date
       or v_charge.description is distinct from v_desc then
      v_on_sent := exists (
        select 1 from public.pni_statement s
         where s.sent_at is not null and v_charge.id::text = any (s.transaction_ids::text[]));
      if not v_on_sent then
        update public.pni_transaction
           set amount = v_total, transaction_date = new.appointment_date,
               description = v_desc, updated_at = now()
         where id = v_charge.id;
        return new;
      end if;
      -- On a sent statement: void and re-create below — but never for a paid
      -- ride (its charge stays as it is).
      if v_paid then
        return new;
      end if;
      perform public.pni_transaction_void_or_delete(v_charge.id, 'void',
        'Transportation ride changed after the statement was sent; replaced', v_actor);
    else
      return new;   -- nothing changed
    end if;
  end if;

  -- A paid ride never gets a new charge. A charge voided, removed or written
  -- off before this write already returned above (sixth review); only one the
  -- sync itself just voided (sent statement) is replaced here.
  if v_paid then
    return new;
  end if;

  -- Create (first time, or replacing the one the sync just voided).
  select nullif(btrim(coalesce(r.llc_id, '')), ''),
         nullif(btrim(coalesce(r.first_name, '') || ' ' || coalesce(r.last_name, '')), '')
    into v_llc, v_res_name
    from public.resident r where r.id = new.resident_id;
  if v_llc is null then
    raise exception '% has no LLC on their resident record, so the PNI charge for this ride can''t be created. Set the resident''s LLC first, then choose the payer again.',
      coalesce(v_res_name, 'This resident') using errcode = '23514';
  end if;

  insert into public.pni_transaction
    (resident_id, llc_id, txn_type, amount, transaction_date, description, reimbursable, notes, created_by_email)
  values
    (new.resident_id, v_llc, 'purchase', v_total, new.appointment_date, v_desc, true,
     'Created automatically from a backbilled transportation ride.', v_actor)
  returning id into new.pni_transaction_id;

  return new;
end $$;

revoke all on function public.transport_ride_pni_sync() from public, anon, authenticated;

-- Payee names for the payout screen (vendor RLS is finance-only; the payout
-- seats need the name the check is written to).
create or replace function public.transport_payee_names(p_vendor_ids uuid[])
returns table (vendor_id uuid, payee_name text)
language plpgsql stable security definer
set search_path to 'public'
as $$
begin
  if not (public.can_run_payout() or public.has_finance_access()) then
    raise exception 'Not authorized' using errcode = '42501';
  end if;
  return query
    select v.id, coalesce(nullif(btrim(v.display_name), ''), v.name)
      from public.vendor v where v.id = any(coalesce(p_vendor_ids, '{}'));
end $$;

revoke all on function public.transport_payee_names(uuid[]) from public, anon;
grant execute on function public.transport_payee_names(uuid[]) to authenticated;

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
