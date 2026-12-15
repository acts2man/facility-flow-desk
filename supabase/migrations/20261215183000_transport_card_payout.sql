-- Transportation payouts: pay by company credit / debit card.
--
-- WHY. Drivers are sometimes paid with a company card (Lux Mobility by Square card,
-- and the like), and the Record payment dialog offered only Check, ACH, Zelle.
--
-- WHAT. record_transport_payout accepts p_method = 'card' with p_reference = the card's
-- last 4 digits (exactly 4 digits; nothing more of a card number is ever stored).
-- A card payout:
--   * marks the rides paid and keeps the payout history, like any other method;
--   * writes the contractor_payment with method 'other', reference 'Card ending NNNN',
--     no bank account and NO check_register row (no money is recorded leaving a CRM
--     bank account; the card statement line is coded when it posts);
--   * is taxable_1099 = false: the card processor reports it on a 1099-K, so it stays
--     out of the 1099-NEC total (owner decision 2026-12-01; Zelle still counts).
-- Every other method behaves exactly as before. The body is the one from
-- 20261215181500 with only the card branches added. Void works as for any payout
-- (void_contractor_payment skips the register when there is none).
-- Who can call it: unchanged (can_run_payout(); PUBLIC / anon revoked).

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
  v_card       boolean := false;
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
  if p_method is null or p_method not in ('check', 'ach', 'zelle', 'card') then
    return jsonb_build_object('ok', false, 'error', 'Payment method must be check, ACH, Zelle or card.');
  end if;
  -- CARD (added 2026-12-15): paid with a company credit/debit card (Square, Stripe and the
  -- like). Only the card's last 4 digits are kept. No bank account, no check register
  -- row (no money is recorded leaving a CRM bank account) and NOT 1099-NEC: the card
  -- processor reports it (owner decision 2026-12-01).
  v_card := p_method = 'card';
  if v_card and coalesce(btrim(p_reference), '') !~ '^[0-9]{4}$' then
    return jsonb_build_object('ok', false, 'error', 'Enter the last 4 digits of the card.');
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

  -- ── bank account: the PAYING company's, chosen or the only active one (not for a card) ──
  if not v_card then
  v_bank_id := coalesce(p_bank_account_id, public.payout_default_bank_account(p_llc_id));
  if v_bank_id is null then
    return jsonb_build_object('ok', false, 'error', 'Choose the bank account the payment leaves from.');
  end if;
  if not exists (select 1 from public.bank_account where id = v_bank_id and llc_id = p_llc_id) then
    return jsonb_build_object('ok', false, 'error', 'That bank account does not belong to this LLC.');
  end if;
  end if;

  -- ── reference: a check needs its number; ACH/Zelle without one get a placeholder ──
  v_reference := case when v_card then 'Card ending ' || btrim(p_reference)
                      else nullif(btrim(coalesce(p_reference, '')), '') end;
  if v_reference is null and p_method = 'check' then
    return jsonb_build_object('ok', false, 'error', 'A check needs its check number.');
  end if;
  -- Serialise payouts using the same check number on the same account, so two
  -- at once can't both pass the duplicate check below.
  perform pg_advisory_xact_lock(hashtext('transport_payout_check:' || v_bank_id::text || ':' || lower(v_reference)))
    where v_reference is not null and not v_card;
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
  if v_card then
    v_warnings := v_warnings || to_jsonb('Paid by card: no bank account is charged in the CRM and it does not count toward the 1099-NEC (the card processor reports it). Code the card statement line to 240 / 960 when it posts.'::text);
  else
    v_warnings := v_warnings || public.vendor_1099_payment_warnings(p_vendor_id, p_pay_date, v_total);
  end if;

  if p_dry_run then
    return jsonb_build_object('ok', true, 'dry_run', true, 'amount', v_total, 'ride_count', v_n,
      'allocations', v_alloc, 'bank_account_id', v_bank_id, 'period_start', v_pstart, 'period_end', v_pend,
      'warnings', v_warnings, 'payee_name', v_vendor_nm, 'paid_by_card', v_card);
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

  if v_card then
    v_memo := v_memo || ' - paid by card (' || v_reference || '), not 1099-NEC';
  else
  insert into public.check_register
    (check_number, bank_account_id, llc_id, vendor_id, category_id, amount, check_date,
     memo, status, method, allocations, check_type, created_by_user_id)
  values
    (v_reference, v_bank_id, p_llc_id, p_vendor_id, v_header_cat, v_total, p_pay_date,
     v_memo, 'outstanding', public.payments_ui_register_method(p_method), v_alloc, 'contractor', auth.uid())
  returning id into v_cr_id;
  end if;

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
     case when v_card then 'other' else p_method end, v_reference, v_bank_id, v_total, 0, 0, v_total,
     'transportation', not v_card, v_cr_id, 'recorded', 'payments_ui', v_memo, coalesce(v_actor, 'transportation payouts'), v_ids,
     (select jsonb_object_agg(r.id::text, public.transport_ride_paid_state(r))
        from public.resident_transportation r where r.id = any(v_ids)))
  returning id into v_cp_id;

  update public.resident_transportation set contractor_payment_id = v_cp_id where id = any(v_ids);
  perform set_config('app.transport_payout_link', 'off', true);

  return jsonb_build_object('ok', true, 'dry_run', false, 'amount', v_total, 'ride_count', v_n,
    'contractor_payment_id', v_cp_id, 'check_register_id', v_cr_id, 'reference', v_reference,
    'allocations', v_alloc, 'warnings', v_warnings, 'payee_name', v_vendor_nm, 'paid_by_card', v_card);
end $$;

revoke all on function public.record_transport_payout(text, uuid, uuid[], date, numeric, text, text, uuid, date, date, text, boolean) from public, anon;
