-- Transportation: separate "what the resident is charged" from "what we pay the driver".
--
-- WHY. One number, resident_transportation.ride_total, drove BOTH the resident's
-- PNI charge and the driver payout. A ride driven by someone we do not pay extra
-- (an in-house person such as Ratu Pio) had to carry $0 to stay off the payouts
-- screen, which also charged the resident $0; and an overseer paid $50 for a
-- ride the resident is charged $150 for could not be expressed at all.
--
-- WHAT. One new optional column, driver_pay_amount.
--   * NULL (every existing ride)  -> driver pay = ride_total, exactly as before.
--   * a number, including 0       -> that is the driver pay. ride_total stays the
--                                    resident's charge and is untouched, so the
--                                    PNI charge trigger (transport_ride_pni_sync)
--                                    is unchanged in behaviour.
--   * payout_amount (generated)   = coalesce(driver_pay_amount, ride_total). The payout
--                                    functions read it.
--   * driver_pay_amount = 0       -> payout_status 'excluded' (never on the payouts screen).
--
-- NOT CHANGED: calculated_total / override_total / ride_total, the PNI charge,
-- who_pays, any existing row's value, grants on any function (create or replace
-- keeps them), the 1099 rules (a payout is still a taxable_1099 contractor_payment
-- for exactly the driver-pay total).
--
-- RESTORE AFTER VOID stays possible for every payout recorded before this change:
-- transport_ride_paid_state only adds a key when driver_pay_amount is set.
--
-- WHO MAY SET driver_pay_amount: the same people who can already edit a ride's total
-- (override_total). It decides a payout amount, but a payout is still only recorded
-- by record_transport_payout (can_run_payout()), and once paid the column is locked.
--
-- Function bodies below are the live bodies (md5 checked against live on 2026-12-01)
-- with ONLY the marked changes.

alter table public.resident_transportation
  add column if not exists driver_pay_amount numeric(10,2);

alter table public.resident_transportation
  drop constraint if exists resident_transportation_driver_pay_amount_check;
alter table public.resident_transportation
  add constraint resident_transportation_driver_pay_amount_check
  check (driver_pay_amount is null or driver_pay_amount >= 0);

comment on column public.resident_transportation.driver_pay_amount is
  'What the driver is PAID for this ride. NULL = same as ride_total (the resident charge). 0 = no pay (in-house person), the ride never appears on the payouts screen. ride_total is always what the resident is charged.';

alter table public.resident_transportation
  add column if not exists payout_amount numeric(10,2)
  generated always as (coalesce(driver_pay_amount, override_total, calculated_total)) stored;

comment on column public.resident_transportation.payout_amount is
  'Generated: the amount a driver payout pays for this ride = coalesce(driver_pay_amount, ride_total).';

-- payout_status: an explicit $0 driver pay is never payable. Order matters: after
-- paid / cancelled / payer_not_set (a ride with no payer still shows the red warning). Everything else is as it was.
alter table public.resident_transportation
  alter column payout_status set expression as (
    case
      when contractor_payment_id is not null then 'paid'::text
      when status = 'cancelled'::text then 'excluded'::text
      when who_pays is null then 'payer_not_set'::text
      when driver_pay_amount = 0 then 'excluded'::text
      when who_pays = 'llc'::text then 'unpaid'::text
      when who_pays = 'resident_rp'::text and resident_pay_method = 'backbill'::text then 'unpaid'::text
      else 'excluded'::text
    end);

-- ── transport_ride_paid_state ──
create or replace function public.transport_ride_paid_state(r public.resident_transportation)
returns jsonb language sql immutable as $$
  select jsonb_build_object(
    'resident_id',         r.resident_id,
    'who_pays',            r.who_pays,
    'resident_pay_method', r.resident_pay_method,
    'llc_id',              r.llc_id,
    'appointment_date',    r.appointment_date,
    'ride_total',          r.ride_total,
    'vendor_id',           r.vendor_id)
  -- Only when driver pay was set explicitly, so every snapshot taken before this
  -- change still compares equal and can still be restored after a void.
  || case when r.driver_pay_amount is not null
          then jsonb_build_object('driver_pay_amount', r.driver_pay_amount)
          else '{}'::jsonb end;
$$;

-- ── transport_payout_allocations ──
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
  -- p_llc_id is the PAYING company. Every ride must be paid from it...
  if exists (select 1 from public.resident_transportation r
              where r.id = any(p_ids)
                and public.transport_ride_paying_llc(r.vendor_id, r.llc_id) is distinct from p_llc_id) then
    return null;
  end if;
  -- ...but each ride's cost line goes to a home in the ride's OWN company.
  if exists (select 1 from public.resident_transportation r
              where r.id = any(p_ids)
                and public.transport_ride_facility(r.resident_id, r.appointment_date, r.llc_id) is null) then
    return null;
  end if;
  with lines as (
    select public.transport_ride_facility(r.resident_id, r.appointment_date, r.llc_id) as facility_id,
           case when r.who_pays = 'llc' then v_cat_llc else v_cat_pni end as category_id,
           case when r.who_pays = 'llc' then null else r.resident_id end as resident_id,
           r.who_pays,
           r.payout_amount as ride_total   -- what the DRIVER is paid, not what the resident is charged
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

-- ── tg_contractor_payment_transport_guard ──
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
    -- payer, pay method, cost LLC, date, amount, payee) AND still paid from the
    -- company this payment was made from (new.llc_id = the PAYING company).
    select count(*), coalesce(sum(r.payout_amount), 0) into v_ok, v_sum
      from public.resident_transportation r
     where r.id = any(v_ids)
       and r.contractor_payment_id is null
       and r.payout_status = 'unpaid'
       and r.vendor_id = new.vendor_id
       and public.transport_ride_paying_llc(r.vendor_id, r.llc_id) = new.llc_id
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

-- ── record_transport_payout ──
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
    return jsonb_build_object('ok', false, 'error', 'Choose the company the payment comes from.');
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

  select r.id, r.appointment_date, r.payout_status, r.vendor_id, r.llc_id, r.payout_amount,
         coalesce(nullif(btrim(coalesce(res.first_name, '') || ' ' || coalesce(res.last_name, '')), ''), 'a resident') as res_name
    into v_bad
    from public.resident_transportation r
    left join public.resident res on res.id = r.resident_id
   where r.id = any(v_ids)
     and (r.payout_status is distinct from 'unpaid'
          or r.vendor_id is distinct from p_vendor_id
          or public.transport_ride_paying_llc(r.vendor_id, r.llc_id) is distinct from p_llc_id
          or coalesce(r.payout_amount, 0) <= 0)
   order by r.appointment_date
   limit 1;
  if found then
    return jsonb_build_object('ok', false, 'error', format(
      'The %s ride for %s can''t be paid here: %s.',
      to_char(v_bad.appointment_date, 'Mon FMDD'), v_bad.res_name,
      case
        when v_bad.payout_status = 'paid' then 'it is already paid'
        when v_bad.payout_status = 'payer_not_set' then 'its payer is not set'
        when v_bad.payout_status = 'excluded' then 'it is not paid by the LLC (MotiveCare, paid directly, cancelled, or no driver pay)'
        when v_bad.vendor_id is distinct from p_vendor_id then 'it is for a different driver'
        when public.transport_ride_paying_llc(v_bad.vendor_id, v_bad.llc_id) is distinct from p_llc_id then 'it is paid from a different LLC (the driver''s paying company)'
        else 'it has no driver pay amount'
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

  select round(sum(payout_amount), 2) into v_total from public.resident_transportation where id = any(v_ids);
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

  -- ── every ride needs a home inside ITS OWN company (the cost company, r.llc_id).
  --    p_llc_id is the PAYING company and can be a different one. ──
  select r.appointment_date,
         coalesce(nullif(btrim(coalesce(res.first_name, '') || ' ' || coalesce(res.last_name, '')), ''), 'a resident') as res_name
    into v_bad
    from public.resident_transportation r
    left join public.resident res on res.id = r.resident_id
   where r.id = any(v_ids)
     and public.transport_ride_facility(r.resident_id, r.appointment_date, r.llc_id) is null
   limit 1;
  if found then
    return jsonb_build_object('ok', false, 'error', format(
      'No home in the resident''s company was found for %s on %s, so the cost can''t be put on a home''s books. Check the resident''s placement.',
      v_bad.res_name, to_char(v_bad.appointment_date, 'Mon FMDD')));
  end if;

  -- ── allocation lines (shared with the restore check): one per ride's own
  --    home and category; p_llc_id (paying) is only checked, never a line's home ──
  v_alloc := public.transport_payout_allocations(v_ids, p_llc_id);
  if v_alloc is null then
    return jsonb_build_object('ok', false, 'error', 'The payment''s coding could not be worked out for these rides. Check each resident''s placement.');
  end if;
  select array_agg(distinct (e->>'facility_id')::uuid) into v_facilities
    from jsonb_array_elements(v_alloc) e;

  v_header_cat := case when exists (select 1 from public.resident_transportation where id = any(v_ids) and who_pays = 'llc')
                       then v_cat_llc else v_cat_pni end;

  -- ── bank account: the PAYING company's, chosen or the only active one ──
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
  -- is defined by the Phase 5 migration (20261021035127, same PR); plpgsql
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

-- ── transport_payout_history ──
create or replace function public.transport_payout_history(p_limit int default 300)
returns table (
  payout_id          uuid,
  pay_date           date,
  status             text,
  payee_name         text,
  paying_llc_id      text,
  paying_llc_name    text,
  method             text,
  reference          text,
  net_amount         numeric,
  period_start       date,
  period_end         date,
  source             text,
  ride_list_recorded boolean,
  ride_count         int,
  rides              jsonb
)
language plpgsql stable security definer
set search_path to 'public'
as $$
begin
  if not (public.can_run_payout() or public.has_finance_access()) then
    raise exception 'Not authorized' using errcode = '42501';
  end if;

  return query
    select cp.id,
           cp.pay_date,
           cp.status,
           coalesce(nullif(btrim(v.display_name), ''),
                    nullif(btrim(v.name), ''),
                    nullif(btrim(coalesce(st.first_name, '') || ' ' || coalesce(st.last_name, '')), ''),
                    '—'),
           cp.llc_id,
           coalesce(l.name, cp.llc_id),
           cp.method,
           cp.reference,
           cp.net_amount,
           cp.period_start,
           cp.period_end,
           cp.source,
           coalesce(jsonb_typeof(cp.transport_ride_snapshot) = 'object' and cp.transport_ride_snapshot <> '{}'::jsonb, false),
           case when jsonb_typeof(cp.transport_ride_snapshot) = 'object'
                then (select count(*)::int from jsonb_object_keys(cp.transport_ride_snapshot))
                else 0 end,
           case when jsonb_typeof(cp.transport_ride_snapshot) = 'object' then
             coalesce((
               select jsonb_agg(jsonb_build_object(
                        'ride_id',          e.key,
                        'appointment_date', e.value->>'appointment_date',
                        'resident_id',      e.value->>'resident_id',
                        'resident_name',    coalesce(nullif(btrim(coalesce(res.first_name, '') || ' ' || coalesce(res.last_name, '')), ''), 'Resident'),
                        'cost_llc_id',      e.value->>'llc_id',
                        'cost_llc_name',    coalesce(cl.name, e.value->>'llc_id'),
                        'amount',           nullif(coalesce(e.value->>'driver_pay_amount', e.value->>'ride_total'), '')::numeric,
                        'who_pays',         e.value->>'who_pays')
                      order by e.value->>'appointment_date', e.key)
                 from jsonb_each(cp.transport_ride_snapshot) e
                 left join public.resident res on res.id::text = e.value->>'resident_id'
                 left join public.llc cl on cl.llc_id = e.value->>'llc_id'
             ), '[]'::jsonb)
           else '[]'::jsonb end
      from public.contractor_payment cp
      left join public.vendor v  on v.id = cp.vendor_id
      left join public.staff  st on st.id = cp.staff_id
      left join public.llc    l  on l.llc_id = cp.llc_id
     where cp.payment_type = 'transportation'
     order by cp.pay_date desc nulls last, cp.created_at desc, cp.id
     limit least(greatest(coalesce(p_limit, 300), 1), 1000);
end $$;

-- ── tg_transport_ride_paid_price_lock ──
create or replace function public.tg_transport_ride_paid_price_lock()
returns trigger
language plpgsql
set search_path to 'public'
as $$
begin
  if old.contractor_payment_id is not null
     and (new.resident_id          is distinct from old.resident_id
       or new.calculated_total     is distinct from old.calculated_total
       or new.override_total       is distinct from old.override_total
       or new.driver_pay_amount    is distinct from old.driver_pay_amount
       or new.rate_snapshot        is distinct from old.rate_snapshot
       or new.extra_mileage        is distinct from old.extra_mileage
       or new.extra_mileage_amount is distinct from old.extra_mileage_amount
       or new.total_hours          is distinct from old.total_hours
       or new.wheelchair           is distinct from old.wheelchair
       or new.driver_id            is distinct from old.driver_id
       or new.driver_other_name    is distinct from old.driver_other_name
       or new.driver_other_rate    is distinct from old.driver_other_rate
       or new.who_pays             is distinct from old.who_pays
       or new.resident_pay_method  is distinct from old.resident_pay_method
       or new.llc_id               is distinct from old.llc_id
       or new.appointment_date     is distinct from old.appointment_date
       or (new.status = 'cancelled' and old.status is distinct from 'cancelled')) then
    raise exception 'This ride''s driver payout is already recorded, so its resident, price, payer, driver, date and status can''t change. Void the payment first.'
      using errcode = '23514';
  end if;
  return new;
end $$;

-- ── transport_ride_pni_sync ──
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
       or new.driver_pay_amount    is distinct from old.driver_pay_amount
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


-- Secure by default (CLAUDE.md 0B): these definer functions keep their existing
-- grants (create or replace preserves them); make sure no signed-out caller has any.
revoke all on function public.record_transport_payout(text, uuid, uuid[], date, numeric, text, text, uuid, date, date, text, boolean) from public, anon;
revoke all on function public.transport_payout_allocations(uuid[], text) from public, anon;
revoke all on function public.transport_payout_history(integer) from public, anon;
