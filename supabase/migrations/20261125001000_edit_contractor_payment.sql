-- Edit HOW a recorded contractor payment was paid, without voiding it.
--
-- WHY. 2026-11-24: Tevita Wainiqolo's 10/31-11/13 payout was recorded as two ACH
-- payments (WF-111626-S $320 from Sacramento Senior Living, WF-111626-LL $640 from
-- Loving Legacy), but no bank transfer ever went out; two live checks (#1410, #1221)
-- were written instead. The only fix the Payments screen offered was Void, and a
-- void is the wrong tool for this: it puts every day the payment settled back to
-- "approved, payable again", which says the worker is owed money he has in fact
-- been paid. What changed is the METHOD (and its reference / date / bank account),
-- not the money.
--
-- WHAT THIS ADDS (two functions, no table or column change):
--   public.get_contractor_payment_edit_context(payment_id)  -- read: can it be edited, and why not
--   public.edit_contractor_payment(payment_id, method, reference, pay_date,
--                                  bank_account_id, reason, dry_run default true)
--
-- WHAT IT CHANGES, ALL IN ONE TRANSACTION, on the payment AND its check-register row:
--   method, reference (= check number), pay date (= check date), bank account.
-- WHAT IT NEVER CHANGES: amount, worker, vendor, paying company, home, period,
--   the timecards / adjustments / loan installment the payment settled, taxable_1099,
--   status. A change to any of those is a void + re-record, as before.
--
-- RULES (all enforced HERE, not only in the form):
--   * can_run_payout() seats only (same gate as record / void).
--   * A typed reason is required; it is stamped onto the payment's notes with the date
--     and who made the edit. The actor goes through effective_actor_uuid() (standing
--     attribution rule: the owner's login is recorded as the Executive Director seat).
--   * Refused when the payment is voided, cleared, or its check is cleared / matched to
--     a bank line (the money really moved under the old identity), when it has no
--     check-register row, when it paid a placement payout or transportation rides
--     (their own guards own those), or when it came from a bank backfill (those rows
--     record what the bank showed and must not be rewritten from a screen).
--   * A check number is typed, never suggested; a check number already used on that
--     bank account by a live check-register row is refused (same rule as recording).
--   * The bank account must belong to the payment's paying company.
--   * dry_run defaults to TRUE and rolls back inside the function (same PAYUI pattern
--     as record_contractor_payment / void_contractor_payment).
--
-- SCHEMA DELIVERY: this file reaches production only by merging to main (CLAUDE.md
-- section 0A). It must NOT be applied with apply_migration.

-- ---------------------------------------------------------------------------
-- Internal helper: the single definition of "this payment may not be edited".
-- Returns NULL when it may be edited, else the sentence to show. Not callable by
-- clients; the two public functions below run as owner and call it.
-- ---------------------------------------------------------------------------
create or replace function public.contractor_payment_edit_block(p_payment_id uuid)
returns text
language plpgsql
stable
security definer
set search_path to 'public'
as $$
declare
  v_pay contractor_payment%rowtype;
  v_chk check_register%rowtype;
begin
  select * into v_pay from contractor_payment where id = p_payment_id;
  if not found then
    return 'That payment no longer exists.';
  end if;

  if v_pay.status = 'voided' then
    return 'This payment is voided, so it cannot be edited.';
  end if;
  if v_pay.status = 'cleared' then
    return 'This payment has cleared the bank, so how it was paid cannot be edited.';
  end if;

  if v_pay.payment_type = 'placement_commission'
     or exists (select 1 from placement_payout_payment ppp where ppp.contractor_payment_id = v_pay.id) then
    return 'This payment paid a placement payout. Change it on the Placement Payouts screen.';
  end if;
  if v_pay.transport_ride_ids is not null then
    return 'This payment paid transportation rides. Change it on the Transportation Payouts screen.';
  end if;

  if v_pay.source in ('check_register_backfill', 'disbursement_backfill') then
    return 'This payment was created from bank records, so it shows what the bank reported and cannot be edited here.';
  end if;

  if v_pay.check_register_id is null then
    return 'This payment has no check-register row, so it cannot be edited here.';
  end if;
  select * into v_chk from check_register where id = v_pay.check_register_id;
  if not found then
    return 'This payment has no check-register row, so it cannot be edited here.';
  end if;
  if v_chk.status = 'void' then
    return 'This payment''s check-register row is voided, so it cannot be edited.';
  end if;
  if v_chk.status = 'cleared' or v_chk.matched_bank_transaction_id is not null or v_chk.matched_at is not null then
    return 'This payment''s check has cleared the bank or is matched to a bank line, so the money really went out under that method and it cannot be edited. Have accounting undo the bank match first if it is wrong.';
  end if;
  if v_chk.disbursement_entry_id is not null then
    return 'This payment belongs to a disbursement batch, so it cannot be edited here.';
  end if;

  return null;
end $$;

revoke all on function public.contractor_payment_edit_block(uuid) from public, anon, authenticated;

-- ---------------------------------------------------------------------------
-- Read: what the Edit dialog needs before it opens.
-- ---------------------------------------------------------------------------
create or replace function public.get_contractor_payment_edit_context(p_payment_id uuid)
returns jsonb
language plpgsql
stable
security definer
set search_path to 'public'
as $$
declare
  v_pay   contractor_payment%rowtype;
  v_block text;
begin
  if not public.can_run_payout() then
    raise exception 'Not authorized to edit contractor payments';
  end if;

  select * into v_pay from contractor_payment where id = p_payment_id;
  if not found then
    return jsonb_build_object('ok', false, 'error', 'That payment no longer exists.');
  end if;

  v_block := public.contractor_payment_edit_block(p_payment_id);

  return jsonb_build_object(
    'ok', true,
    'editable', v_block is null,
    'blocked_reason', v_block,
    'llc_id', v_pay.llc_id,
    'method', v_pay.method,
    'reference', v_pay.reference,
    'pay_date', v_pay.pay_date,
    'bank_account_id', v_pay.bank_account_id,
    'net_amount', v_pay.net_amount,
    'check_register_id', v_pay.check_register_id);
end $$;

revoke all on function public.get_contractor_payment_edit_context(uuid) from public, anon;
grant execute on function public.get_contractor_payment_edit_context(uuid) to authenticated, service_role;

-- ---------------------------------------------------------------------------
-- Write: change how one payment was paid.
-- ---------------------------------------------------------------------------
create or replace function public.edit_contractor_payment(
  p_payment_id      uuid,
  p_method          text,
  p_reference       text,
  p_pay_date        date,
  p_bank_account_id uuid,
  p_reason          text,
  p_dry_run         boolean default true)
returns jsonb
language plpgsql
security definer
set search_path to 'public'
as $$
declare
  v_pay        contractor_payment%rowtype;
  v_chk        check_register%rowtype;
  v_block      text;
  v_reason     text;
  v_method     text;
  v_ref        text;
  v_date       date;
  v_bank       uuid;
  v_today      date := (now() at time zone 'America/Los_Angeles')::date;
  v_actor      text;
  v_old_desc   text;
  v_new_desc   text;
  v_warnings   jsonb := '[]'::jsonb;
  v_enroll_ids uuid[];
  v_result     jsonb;
begin
  if not public.can_run_payout() then
    raise exception 'Not authorized to edit contractor payments';
  end if;

  v_reason := nullif(btrim(coalesce(p_reason, '')), '');
  if v_reason is null then
    return jsonb_build_object('ok', false,
      'error', 'An edit needs a typed reason: it is the only record of why this payment was changed.');
  end if;

  select * into v_pay from contractor_payment where id = p_payment_id for update;
  if not found then
    return jsonb_build_object('ok', false, 'error', 'That payment no longer exists.');
  end if;
  if v_pay.check_register_id is not null then
    select * into v_chk from check_register where id = v_pay.check_register_id for update;
  end if;

  v_block := public.contractor_payment_edit_block(p_payment_id);
  if v_block is not null then
    return jsonb_build_object('ok', false, 'error', v_block);
  end if;

  v_method := p_method;
  if v_method is null or v_method not in ('ach', 'check', 'zelle', 'cash', 'other') then
    return jsonb_build_object('ok', false,
      'error', format('Unknown payment method %s. Use ACH, check, Zelle, cash or other.', coalesce(v_method, '(blank)')));
  end if;

  v_ref := nullif(btrim(coalesce(p_reference, '')), '');
  if v_ref is null and v_method = 'check' then
    return jsonb_build_object('ok', false, 'error', 'A check needs its check number.');
  end if;
  if v_ref is null and v_method = 'ach' then
    return jsonb_build_object('ok', false, 'error', 'An ACH payment needs its reference or trace number.');
  end if;
  -- Other methods may carry no reference. The ledger column is NOT NULL on the
  -- register side (check_number), so use the same placeholder recording uses.
  if v_ref is null then
    v_ref := 'NOREF-' || left(replace(gen_random_uuid()::text, '-', ''), 8);
    v_warnings := v_warnings || to_jsonb('No payment reference given - recorded under a placeholder.'::text);
  end if;

  v_date := coalesce(p_pay_date, v_pay.pay_date);
  if v_date is null then
    return jsonb_build_object('ok', false, 'error', 'A payment needs a pay date.');
  end if;

  if p_bank_account_id is not null
     and not exists (select 1 from bank_account ba where ba.id = p_bank_account_id and ba.llc_id = v_pay.llc_id) then
    return jsonb_build_object('ok', false,
      'error', format('That bank account does not belong to %s.', public.payout_llc_label(v_pay.llc_id)));
  end if;
  v_bank := coalesce(p_bank_account_id, v_pay.bank_account_id);

  -- A date in a different calendar year would move this payment between 1099 years
  -- (the 1099 readers and vendor_1099_auto_flag bucket by year). An edit must not
  -- change a 1099 total, so that is a void + re-record, not an edit.
  if extract(year from v_date) <> extract(year from v_pay.pay_date) then
    return jsonb_build_object('ok', false,
      'error', 'That date is in a different year than the original payment, which would move it to another 1099 year. Void it and record it again instead.');
  end if;

  -- Serialize edits that claim the same check number on the same bank account
  -- (there is no unique index; this is the same lock record_placement_payout takes).
  if v_method = 'check' and v_bank is not null then
    perform pg_advisory_xact_lock(hashtext('placement_payout_check:' || v_bank::text || ':' || lower(v_ref)));
  end if;

  if v_method = 'check' and v_bank is not null and exists (
       select 1 from check_register cr
        where cr.bank_account_id = v_bank
          and btrim(cr.check_number) = v_ref
          and cr.status <> 'void'
          and cr.id <> v_chk.id) then
    return jsonb_build_object('ok', false,
      'error', format('Check number %s is already recorded on that bank account. Void the existing entry first, or use a different number.', v_ref));
  end if;

  if v_method is not distinct from v_pay.method
     and v_ref is not distinct from v_pay.reference
     and v_date is not distinct from v_pay.pay_date
     and v_bank is not distinct from v_pay.bank_account_id then
    return jsonb_build_object('ok', false, 'error', 'Nothing to change: those are already the saved values.');
  end if;

  if v_bank is null then
    v_warnings := v_warnings || to_jsonb(
      ('No bank account on this payment - it will not reconcile against a statement.')::text);
  end if;
  if v_date > v_today then
    v_warnings := v_warnings || to_jsonb(
      ('The pay date is in the future (' || to_char(v_date, 'MM/DD/YYYY') || ').')::text);
  end if;
  if v_method = 'check' and v_ref !~ '^[0-9]+$' then
    v_warnings := v_warnings || to_jsonb(
      ('That check number has letters or symbols in it. Check numbers are normally digits only - confirm it matches the check.')::text);
  end if;

  select coalesce(nullif(btrim(up.display_name), ''), up.email)
    into v_actor from user_profile up where up.id = public.effective_actor_uuid(auth.uid());
  v_actor := coalesce(v_actor, 'System');

  v_old_desc := case v_pay.method when 'ach' then 'ACH' when 'check' then 'Check' when 'zelle' then 'Zelle'
                                  when 'cash' then 'Cash' else 'Other' end
                || ' ' || coalesce(v_pay.reference, '(no reference)');
  v_new_desc := case v_method when 'ach' then 'ACH' when 'check' then 'Check' when 'zelle' then 'Zelle'
                              when 'cash' then 'Cash' else 'Other' end
                || ' ' || v_ref;

  -- An ACH payment can have been what marked this worker "enrolled" at this company
  -- (tg_contractor_payment_infer_ach_enrollment writes a marker into the enrolment's
  -- notes). If this edit takes the payment OUT of ACH, say so on the enrolment so a
  -- person reviews it. The status is NOT changed here: other evidence may stand behind it.
  if v_pay.method = 'ach' and v_method <> 'ach' then
    select array_agg(e.id) into v_enroll_ids
      from staff_llc_ach_enrollment e
     where e.staff_id = v_pay.staff_id
       and e.llc_id = v_pay.llc_id
       and position('[ach-inferred payment=' || v_pay.id::text || ' ' in coalesce(e.notes, '')) > 0;
    if v_enroll_ids is not null then
      -- The note itself is written inside the rollback block below, so a dry run
      -- previews this warning without writing it.
      v_warnings := v_warnings || to_jsonb(
        ('This ACH payment is what marked the worker as enrolled for ACH at ' || public.payout_llc_label(v_pay.llc_id)
         || '. A review note was added to the enrolment; its status was not changed.')::text);
    end if;
  end if;

  begin
    if v_enroll_ids is not null then
      update staff_llc_ach_enrollment
         set notes = concat_ws(E'\n', nullif(btrim(coalesce(notes, '')), ''),
               format('REVIEW %s: payment %s, which this enrolment was inferred from, was changed from ACH to %s by %s. Confirm this worker really is enrolled for ACH at this company.',
                      to_char(v_today, 'MM/DD/YYYY'), coalesce(v_pay.reference, v_pay.id::text), v_new_desc, v_actor)),
             updated_at = now()
       where id = any(v_enroll_ids);
    end if;

    update check_register
       set check_number    = v_ref,
           method          = public.payments_ui_register_method(v_method),
           check_date      = v_date,
           bank_account_id = v_bank,
           updated_at      = now()
     where id = v_chk.id;

    update contractor_payment
       set method          = v_method,
           reference       = v_ref,
           pay_date        = v_date,
           bank_account_id = v_bank,
           notes           = btrim(coalesce(notes, '')
                             || ' - EDITED ' || to_char(v_today, 'MM/DD/YYYY') || ' by ' || v_actor
                             || ': ' || v_old_desc || ' -> ' || v_new_desc
                             || case when v_date is distinct from v_pay.pay_date
                                     then ', pay date ' || to_char(v_pay.pay_date, 'MM/DD/YYYY') || ' -> ' || to_char(v_date, 'MM/DD/YYYY')
                                     else '' end
                             || '. Reason: ' || v_reason)
     where id = p_payment_id;

    v_result := jsonb_build_object(
      'ok', true,
      'dry_run', p_dry_run,
      'action', case when p_dry_run then 'would edit' else 'edited' end,
      'payment_id', p_payment_id,
      'check_register_id', v_chk.id,
      'net_amount', v_pay.net_amount,
      'llc_id', v_pay.llc_id,
      'llc_name', public.payout_llc_label(v_pay.llc_id),
      'before', jsonb_build_object('method', v_pay.method, 'reference', v_pay.reference,
                                   'pay_date', v_pay.pay_date, 'bank_account_id', v_pay.bank_account_id),
      'after',  jsonb_build_object('method', v_method, 'reference', v_ref,
                                   'pay_date', v_date, 'bank_account_id', v_bank),
      'reason', v_reason,
      'actor', v_actor,
      'warnings', v_warnings);

    if p_dry_run then
      raise exception using errcode = 'PAYUI', message = 'dry_run_rollback';
    end if;
  exception
    when sqlstate 'PAYUI' then
      null;
  end;

  return v_result;
end $$;

revoke all on function public.edit_contractor_payment(uuid, text, text, date, uuid, text, boolean) from public, anon;
grant execute on function public.edit_contractor_payment(uuid, text, text, date, uuid, text, boolean) to authenticated, service_role;

notify pgrst, 'reload schema';
