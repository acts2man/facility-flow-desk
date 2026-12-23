-- Transportation payouts: "Correct this payout" (Troy, 2026-12-01, option A).
--
-- WHY. Once a transportation payout is recorded its rides, payment and check are
-- locked together, so a wrong driver-pay amount could only be fixed by voiding the
-- whole payout and recording it again.
--
-- WHAT. public.correct_transport_payout(payment, ride_pay, reason, dry_run default true)
-- changes the DRIVER PAY on one or more of the payout's rides and, in the same
-- transaction, the payment's amount (gross / net), its saved ride snapshot, the check
-- register entry's amount and expense coding, and a dated note on both. All or nothing.
--   * Payroll seats only (can_run_payout()), a typed reason is required, and the dry
--     run (default) returns every ride's before / after and both totals.
--   * Refused when the payout is voided or cleared, when its check is void, cleared or
--     matched to a bank line (the money really moved: record a separate correcting
--     entry), for a ride that is not on the payout, and for a pay of $0 or less (take
--     a ride off a payout by voiding it and recording again).
--   * The resident charge (ride_total) and the PNI charge are never touched.
--   * The payout's rides, payee, LLC, date, method and reference never change.
--
-- HOW THE LOCKS ALLOW IT. The four guards below are the live bodies with one change
-- each: while the transaction-local flag app.transport_payout_correct is 'on' they
-- let ONLY driver_pay_amount (ride), gross / net_amount / transport_ride_snapshot
-- (payment) and amount / allocations (check) change. Only correct_transport_payout
-- sets the flag (same pattern as app.transport_payout_link). Everything else in each
-- guard is unchanged.

-- ── tg_contractor_payment_transport_guard (20261215181500 body + flag) ──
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
  v_fix   boolean := coalesce(current_setting('app.transport_payout_correct', true), '') = 'on';  -- correct_transport_payout only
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
     or (not v_fix and new.transport_ride_snapshot is distinct from old.transport_ride_snapshot) then
    raise exception 'The rides a transportation payout paid can''t be changed.' using errcode = '23514';
  end if;

  -- What was paid, to whom, from where and when can't change — live OR voided
  -- (an edit while voided would otherwise ride along with a restore).
  if    ((not v_fix and new.net_amount is distinct from old.net_amount)
       or (not v_fix and new.gross        is distinct from old.gross)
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

-- ── tg_transport_ride_paid_price_lock (20261215181500 body + flag) ──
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
       or (new.driver_pay_amount   is distinct from old.driver_pay_amount and not (coalesce(current_setting('app.transport_payout_correct', true), '') = 'on'))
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

-- ── transport_ride_pni_sync (20261215181500 body + flag) ──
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
       or (new.driver_pay_amount   is distinct from old.driver_pay_amount and not (coalesce(current_setting('app.transport_payout_correct', true), '') = 'on'))
       or new.llc_id               is distinct from old.llc_id
       or new.appointment_date     is distinct from old.appointment_date
       or (new.status = 'cancelled' and old.status is distinct from 'cancelled')) then
    raise exception 'This ride''s driver payout is already recorded, so its payer, driver, amount, date and status can''t change. Void the payment first.'
      using errcode = '23514';
  end if;

  -- correct_transport_payout changes only driver pay, never the resident charge:
  -- leave the PNI charge exactly as it is.
  if tg_op = 'UPDATE' and coalesce(current_setting('app.transport_payout_correct', true), '') = 'on' then
    return new;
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

-- ── tg_check_register_transport_guard (live body + flag) ──
create or replace function public.tg_check_register_transport_guard()
 returns trigger
 language plpgsql
 security definer
 set search_path to 'public'
as $function$
declare
  v_cp public.contractor_payment%rowtype;
  v_fix boolean := coalesce(current_setting('app.transport_payout_correct', true), '') = 'on';  -- correct_transport_payout only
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
  if    ((not v_fix and new.amount is distinct from old.amount)
       or (not v_fix and public.transport_alloc_key(new.allocations) is distinct from public.transport_alloc_key(old.allocations))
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
end $function$;

-- ── correct_transport_payout ──
create or replace function public.correct_transport_payout(
  p_payment_id uuid,
  p_ride_pay   jsonb,
  p_reason     text,
  p_dry_run    boolean default true
) returns jsonb
language plpgsql
security definer
set search_path to 'public'
as $$
declare
  v_cp      public.contractor_payment%rowtype;
  v_cr      public.check_register%rowtype;
  v_reason  text := btrim(coalesce(p_reason, ''));
  v_key     text;
  v_val     jsonb;
  v_new     numeric;
  v_old_tot numeric;
  v_new_tot numeric;
  v_rides   jsonb;
  v_changed int;
  v_alloc   jsonb;
  v_old_alloc jsonb;
  v_actor   text;
  v_stamp   text;
begin
  if not public.can_run_payout() then
    raise exception 'Not authorized to correct transportation payouts' using errcode = '42501';
  end if;
  if length(v_reason) < 5 then
    return jsonb_build_object('ok', false, 'error', 'Type the reason for the correction (at least 5 characters).');
  end if;
  if p_ride_pay is null or jsonb_typeof(p_ride_pay) <> 'object' or p_ride_pay = '{}'::jsonb then
    return jsonb_build_object('ok', false, 'error', 'Enter the corrected driver pay for at least one ride.');
  end if;

  select * into v_cp from public.contractor_payment where id = p_payment_id for update;
  if not found or v_cp.payment_type is distinct from 'transportation' or v_cp.transport_ride_ids is null then
    return jsonb_build_object('ok', false, 'error', 'That is not a transportation payout with a ride list.');
  end if;
  if v_cp.status is distinct from 'recorded' then
    return jsonb_build_object('ok', false, 'error', format('This payout is %s, so it can''t be corrected.', coalesce(v_cp.status, 'not recorded')));
  end if;
  if coalesce(v_cp.adjustments_total, 0) <> 0 or coalesce(v_cp.loan_deduction, 0) <> 0
     or round(coalesce(v_cp.gross, 0), 2) <> round(coalesce(v_cp.net_amount, 0), 2) then
    return jsonb_build_object('ok', false, 'error',
      'This payout has adjustments or a deduction, so it can''t be corrected automatically. Void it and record the rides again.');
  end if;
  if v_cp.check_register_id is not null then
    select * into v_cr from public.check_register where id = v_cp.check_register_id for update;
    if found and (v_cr.status in ('cleared', 'void') or v_cr.matched_bank_transaction_id is not null or v_cr.matched_at is not null) then
      return jsonb_build_object('ok', false, 'error',
        'This payout''s check has cleared the bank, is matched to a bank line or is void, so the money really moved and the payout can''t be corrected here. Record the correction as a separate entry instead (for example the driver''s refund or an extra payment).');
    end if;
  end if;

  perform 1 from public.resident_transportation where id = any(v_cp.transport_ride_ids) for update;

  for v_key, v_val in select key, value from jsonb_each(p_ride_pay) loop
    if not (v_key = any (select x::text from unnest(v_cp.transport_ride_ids) x)) then
      return jsonb_build_object('ok', false, 'error', 'A ride in the correction is not on this payout.');
    end if;
    if jsonb_typeof(v_val) <> 'number' then
      return jsonb_build_object('ok', false, 'error', 'Each corrected driver pay must be a number.');
    end if;
    v_new := (v_val #>> '{}')::numeric;
    if v_new <= 0 or v_new <> round(v_new, 2) or v_new > 100000 then
      return jsonb_build_object('ok', false, 'error',
        'Each corrected driver pay must be more than $0 with at most 2 decimals. To take a ride off a payout, void the payout and record it again.');
    end if;
  end loop;

  select round(coalesce(sum(r.payout_amount), 0), 2),
         round(coalesce(sum(coalesce((p_ride_pay ->> r.id::text)::numeric, r.payout_amount)), 0), 2),
         count(*) filter (where p_ride_pay ? r.id::text and (p_ride_pay ->> r.id::text)::numeric is distinct from r.payout_amount),
         jsonb_agg(jsonb_build_object(
           'ride_id', r.id,
           'appointment_date', r.appointment_date,
           'resident_name', coalesce(nullif(btrim(coalesce(res.first_name, '') || ' ' || coalesce(res.last_name, '')), ''), 'Resident'),
           'resident_charge', r.ride_total,
           'before', r.payout_amount,
           'after', coalesce((p_ride_pay ->> r.id::text)::numeric, r.payout_amount))
           order by r.appointment_date, r.id)
    into v_old_tot, v_new_tot, v_changed, v_rides
    from public.resident_transportation r
    left join public.resident res on res.id = r.resident_id
   where r.id = any(v_cp.transport_ride_ids);

  if v_old_tot is distinct from round(v_cp.net_amount, 2) then
    return jsonb_build_object('ok', false, 'error', format(
      'This payout''s rides add up to $%s but the payment is $%s, so it can''t be corrected automatically. Ask accounting to look at it.',
      to_char(v_old_tot, 'FM999999990.00'), to_char(v_cp.net_amount, 'FM999999990.00')));
  end if;
  if v_changed = 0 then
    return jsonb_build_object('ok', false, 'error', 'Nothing to change: the amounts entered are the same as what was paid.');
  end if;

  -- The check's coding after the correction, worked out inside a subtransaction that
  -- is always rolled back, so the preview shows it and a Save can't fail on it later.
  if v_cp.check_register_id is not null then
    v_old_alloc := v_cr.allocations;
    begin
      perform set_config('app.transport_payout_correct', 'on', true);
      update public.resident_transportation r
         set driver_pay_amount = (p_ride_pay ->> r.id::text)::numeric
       where r.id = any(v_cp.transport_ride_ids)
         and p_ride_pay ? r.id::text
         and (p_ride_pay ->> r.id::text)::numeric is distinct from r.payout_amount;
      v_alloc := public.transport_payout_allocations(v_cp.transport_ride_ids, v_cp.llc_id);
      raise exception using errcode = 'P0001', message = 'correct_transport_payout:preview';
    exception when raise_exception then
      if sqlerrm <> 'correct_transport_payout:preview' then raise; end if;
    end;
    if v_alloc is null then
      return jsonb_build_object('ok', false, 'error',
        'The corrected coding could not be worked out for these rides (check each resident''s placement on the ride date).');
    end if;
  end if;

  if p_dry_run then
    return jsonb_build_object('ok', true, 'dry_run', true, 'payment_id', v_cp.id,
      'before_total', v_old_tot, 'after_total', v_new_tot, 'difference', v_new_tot - v_old_tot,
      'rides', v_rides, 'has_check', v_cp.check_register_id is not null,
      'coding_before', v_old_alloc, 'coding_after', v_alloc);
  end if;

  select coalesce(nullif(btrim(up.display_name), ''), up.email) into v_actor
    from public.user_profile up where up.id = public.effective_actor_uuid(auth.uid());
  v_stamp := format('Corrected %s by %s: $%s -> $%s. Reason: %s',
    to_char((now() at time zone 'America/Los_Angeles')::date, 'MM/DD/YYYY'), coalesce(v_actor, 'payroll'),
    to_char(v_old_tot, 'FM999999990.00'), to_char(v_new_tot, 'FM999999990.00'), v_reason);

  perform set_config('app.transport_payout_correct', 'on', true);

  update public.resident_transportation r
     set driver_pay_amount = (p_ride_pay ->> r.id::text)::numeric
   where r.id = any(v_cp.transport_ride_ids)
     and p_ride_pay ? r.id::text
     and (p_ride_pay ->> r.id::text)::numeric is distinct from r.payout_amount;

  update public.contractor_payment
     set gross = v_new_tot,
         net_amount = v_new_tot,
         transport_ride_snapshot = (select jsonb_object_agg(r.id::text, public.transport_ride_paid_state(r))
                                      from public.resident_transportation r where r.id = any(v_cp.transport_ride_ids)),
         notes = concat_ws(E'\n', nullif(notes, ''), v_stamp)
   where id = v_cp.id;

  if v_cp.check_register_id is not null then
    v_alloc := public.transport_payout_allocations(v_cp.transport_ride_ids, v_cp.llc_id);
    if v_alloc is null then
      raise exception 'The corrected coding could not be worked out for these rides. Nothing was changed.' using errcode = '23514';
    end if;
    update public.check_register
       set amount = v_new_tot,
           allocations = v_alloc,
           memo = concat_ws(' - ', nullif(memo, ''), v_stamp)
     where id = v_cp.check_register_id;
  end if;

  perform set_config('app.transport_payout_correct', 'off', true);

  -- Read back: the payment, the rides and the check must agree.
  if (select round(sum(payout_amount), 2) from public.resident_transportation where id = any(v_cp.transport_ride_ids)) <> v_new_tot
     or (select round(net_amount, 2) from public.contractor_payment where id = v_cp.id) <> v_new_tot
     or (v_cp.check_register_id is not null
         and (select round(amount, 2) from public.check_register where id = v_cp.check_register_id) <> v_new_tot) then
    raise exception 'The corrected payout did not add up after saving. Nothing was changed.' using errcode = '23514';
  end if;

  return jsonb_build_object('ok', true, 'dry_run', false, 'payment_id', v_cp.id,
    'before_total', v_old_tot, 'after_total', v_new_tot, 'difference', v_new_tot - v_old_tot,
    'rides', v_rides, 'has_check', v_cp.check_register_id is not null, 'note', v_stamp,
    'coding_before', v_old_alloc, 'coding_after', v_alloc);
end $$;

revoke all on function public.correct_transport_payout(uuid, jsonb, text, boolean) from public, anon;
grant execute on function public.correct_transport_payout(uuid, jsonb, text, boolean) to authenticated, service_role;
