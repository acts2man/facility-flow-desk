-- Correct the AMOUNT of a recorded contractor payment by ADDING approved days
-- and/or unapplied adjustments to it, and a default pay date for Record Payment.
--
-- WHY. 2026-12-14: Abounding Peace payments for 11/28-12/11 were recorded at
-- about 8:15 AM. The 12/11 time reports were approved at 8:19 AM, four minutes
-- AFTER recording, so each payment left that day out. The bank ACH batch was then
-- adjusted to include 12/11, so the CRM stopped matching the bank. There was ONE
-- ACH per worker, so the CRM must show ONE payment each. The Edit dialog
-- (edit_contractor_payment) deliberately cannot change an amount, and the only
-- other fix was void + re-record, which puts every settled day back to "payable
-- again" and makes a second payment row.
--
-- WHAT THIS ADDS (no table or column change):
--   public.contractor_payment_correct_block(payment_id)           -- internal: the one "may not be corrected" rule
--   public.get_contractor_payment_correction_context(payment_id)  -- read: can it be corrected, and what could be added
--   public.correct_contractor_payment_amount(payment_id, timecard_ids, adjustment_ids,
--                                            reason, dry_run default true)
--   public.payout_default_pay_date(period_start, period_end)       -- read: the payout day for a pay period
--
-- WHAT A CORRECTION CHANGES, ALL IN ONE TRANSACTION:
--   contractor_payment : days, rate, gross, adjustments_total, net_amount,
--                        covered_timecard_ids, applied_adjustment_ids, notes
--   timecard           : status approved -> paid, contractor_payment_id (the existing
--                        stamp trigger sets it when covered_timecard_ids changes)
--   staff_payroll_adjustment : applied = true
--   check_register     : amount, and the amount inside its single coding line
-- WHAT IT NEVER CHANGES: worker, paying company, home, pay period, method, reference,
--   pay date, bank account, status. It NEVER LOWERS an amount (lowering stays void +
--   re-record) and takes NO amount parameter: the amount is computed here from the
--   approved days and the pay rate (payout_rate_at_home, the rule the Payout Preview
--   uses), so a screen cannot ask for a number.
--
-- RULES (all enforced HERE, not only in the form):
--   * can_run_payout() seats only (same gate as record / void / edit).
--   * A typed reason is required; it is stamped onto the payment's notes with the date
--     and who made it. The actor goes through effective_actor_uuid() (standing
--     attribution rule), and falls back to 'System' when nobody is signed in.
--   * Refused when the payment is voided, cleared, its check is cleared / matched to a
--     bank line, it is in a disbursement batch, it is a placement or transportation
--     payment, a bank backfill, or was not recorded from the Payments screen
--     (source 'payments_ui'). Same wording and same helper as the Edit dialog, plus
--     the extra conditions above.
--   * Every day added must be: this worker's, inside this payment's pay period, status
--     approved, a regular paid day, not already paid, under THIS payment's paying
--     company, with a pay rate. Every adjustment must be this worker's, unapplied,
--     under this paying company.
--   * dry_run defaults to TRUE and rolls back inside the function (same PAYUI pattern as
--     record_contractor_payment / void_contractor_payment / edit_contractor_payment).
--
-- Other readers of a payment's amount, checked 2026-12-14 against live, all read
-- contractor_payment.net_amount / check_register.amount directly, so they follow
-- without a change: form_1099_report_rows, get_staff_1099_totals,
-- get_staff_payment_history, get_contractor_payments, get_reserve_targets (read
-- only). v_unbacked_paid_timecard needs the timecard stamped with this payment, which
-- is done. v_payout_summary does NOT read contractor_payment (cash payments and
-- disbursement batches only). The 1099 auto-flag trigger re-runs on the net_amount
-- change and is idempotent.
--
-- SCHEMA DELIVERY: this file reaches production only by merging to main (CLAUDE.md
-- section 0A). It must NOT be applied with apply_migration.

-- ---------------------------------------------------------------------------
-- Internal: the single definition of "this payment's amount may not be corrected".
-- NULL = it may be corrected, else the sentence to show.
-- ---------------------------------------------------------------------------
create or replace function public.contractor_payment_correct_block(p_payment_id uuid)
returns text
language plpgsql
stable
security definer
set search_path to 'public'
as $$
declare
  v_pay   contractor_payment%rowtype;
  v_block text;
begin
  select * into v_pay from contractor_payment where id = p_payment_id;
  if not found then
    return 'That payment no longer exists.';
  end if;

  -- The same refusals as the Edit dialog: voided, cleared, placement, transportation,
  -- bank backfill, no register row, check cleared or matched, disbursement batch.
  v_block := public.contractor_payment_edit_block(p_payment_id);
  if v_block is not null then
    return v_block;
  end if;

  if v_pay.source is distinct from 'payments_ui' then
    return 'Only a payment recorded from the Payments screen can have its amount corrected here.';
  end if;
  if v_pay.payment_type is distinct from 'contractor_payout' then
    return 'Only a regular caregiver payout can have days added to it. Void it and record it again instead.';
  end if;
  if v_pay.staff_id is null or v_pay.period_start is null or v_pay.period_end is null then
    return 'This payment has no worker or pay period on it, so days cannot be added to it.';
  end if;
  if exists (select 1 from disbursement_entry de where de.contractor_payment_id = v_pay.id) then
    return 'This payment belongs to a disbursement batch, so its amount cannot be corrected here.';
  end if;

  return null;
end $$;

revoke all on function public.contractor_payment_correct_block(uuid) from public, anon, authenticated;

-- ---------------------------------------------------------------------------
-- Read: what the "Correct amount" dialog needs before it opens.
-- ---------------------------------------------------------------------------
create or replace function public.get_contractor_payment_correction_context(p_payment_id uuid)
returns jsonb
language plpgsql
stable
security definer
set search_path to 'public'
as $$
declare
  v_pay    contractor_payment%rowtype;
  v_block  text;
  v_worker text;
  v_tcs    jsonb;
  v_adjs   jsonb;
begin
  if not public.can_run_payout() then
    raise exception 'Not authorized to correct contractor payments';
  end if;

  select * into v_pay from contractor_payment where id = p_payment_id;
  if not found then
    return jsonb_build_object('ok', false, 'error', 'That payment no longer exists.');
  end if;

  v_block := public.contractor_payment_correct_block(p_payment_id);

  select nullif(btrim(coalesce(s.first_name, '') || ' ' || coalesce(s.last_name, '')), '')
    into v_worker from staff s where s.id = v_pay.staff_id;

  if v_block is null then
    -- Approved, unpaid, regular days this worker has in this payment's period and
    -- under this payment's paying company: what could be added.
    select coalesce(jsonb_agg(jsonb_build_object(
             'id', t.id,
             'work_date', t.work_date,
             'home', f.name,
             'pay_days', t.pay_days,
             'rate', er.pay_rate,
             'amount', case when er.pay_rate is null then null else round(t.pay_days * er.pay_rate, 2) end,
             'addable', er.pay_rate is not null) order by t.work_date, f.name), '[]'::jsonb)
      into v_tcs
      from timecard t
      join facility f on f.id = t.facility_id
      join staff st   on st.id = t.staff_id
      left join public.payout_rate_at_home() er on er.staff_id = t.staff_id and er.facility_id = t.facility_id
     where t.staff_id = v_pay.staff_id
       and t.work_date between v_pay.period_start and v_pay.period_end
       and t.status = 'approved'
       and t.contractor_payment_id is null
       and coalesce(t.is_time_off, false) = false
       and coalesce(t.pay_code, 'regular') = 'regular'
       and coalesce(st.payout_llc_override, f.llc_id) = v_pay.llc_id;

    select coalesce(jsonb_agg(jsonb_build_object(
             'id', a.id,
             'description', a.description,
             'adjustment_type', a.adjustment_type,
             'amount', a.amount,
             'signed_amount', case when a.adjustment_type = 'deduction' then -abs(a.amount) else abs(a.amount) end,
             'service_date', a.service_date,
             'period_start', a.period_start,
             'period_end', a.period_end) order by a.period_start, a.service_date nulls last, a.created_at), '[]'::jsonb)
      into v_adjs
      from staff_payroll_adjustment a
     where a.staff_id = v_pay.staff_id
       and not a.applied
       and a.llc_id = v_pay.llc_id;
  end if;

  return jsonb_build_object(
    'ok', true,
    'correctable', v_block is null,
    'blocked_reason', v_block,
    'worker', v_worker,
    'llc_id', v_pay.llc_id,
    'llc_name', public.payout_llc_label(v_pay.llc_id),
    'method', v_pay.method,
    'reference', v_pay.reference,
    'pay_date', v_pay.pay_date,
    'period_start', v_pay.period_start,
    'period_end', v_pay.period_end,
    'days', v_pay.days,
    'gross', v_pay.gross,
    'adjustments_total', v_pay.adjustments_total,
    'loan_deduction', v_pay.loan_deduction,
    'net_amount', v_pay.net_amount,
    'timecards', coalesce(v_tcs, '[]'::jsonb),
    'adjustments', coalesce(v_adjs, '[]'::jsonb));
end $$;

revoke all on function public.get_contractor_payment_correction_context(uuid) from public, anon;
grant execute on function public.get_contractor_payment_correction_context(uuid) to authenticated, service_role;

-- ---------------------------------------------------------------------------
-- Write: add approved days and/or unapplied adjustments to ONE recorded payment.
-- ---------------------------------------------------------------------------
create or replace function public.correct_contractor_payment_amount(
  p_payment_id     uuid,
  p_timecard_ids   uuid[],
  p_adjustment_ids uuid[],
  p_reason         text,
  p_dry_run        boolean default true)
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
  v_tc_ids     uuid[] := coalesce(p_timecard_ids, '{}');
  v_adj_ids    uuid[] := coalesce(p_adjustment_ids, '{}');
  v_bad        text;
  v_worker     text;
  v_actor      text;
  v_today      date := (now() at time zone 'America/Los_Angeles')::date;
  v_add_days   numeric := 0;
  v_add_gross  numeric := 0;
  v_add_adj    numeric := 0;
  v_new_days   numeric;
  v_new_gross  numeric;
  v_new_adj    numeric;
  v_new_net    numeric;
  v_new_rate   numeric;
  v_alloc      jsonb;
  v_tc_marked  int := 0;
  v_adj_marked int := 0;
  v_dates      text;
  v_summary    text;
  v_tc_lines   jsonb;
  v_adj_lines  jsonb;
  v_warnings   jsonb := '[]'::jsonb;
  v_result     jsonb;
begin
  if not public.can_run_payout() then
    raise exception 'Not authorized to correct contractor payments';
  end if;

  v_reason := nullif(btrim(coalesce(p_reason, '')), '');
  if v_reason is null then
    return jsonb_build_object('ok', false,
      'error', 'A correction needs a typed reason: it is the only record of why this payment changed.');
  end if;

  select * into v_pay from contractor_payment where id = p_payment_id for update;
  if not found then
    return jsonb_build_object('ok', false, 'error', 'That payment no longer exists.');
  end if;
  if v_pay.check_register_id is not null then
    select * into v_chk from check_register where id = v_pay.check_register_id for update;
  end if;

  v_block := public.contractor_payment_correct_block(p_payment_id);
  if v_block is not null then
    return jsonb_build_object('ok', false, 'error', v_block);
  end if;

  -- Dedupe, and require something to add.
  select coalesce(array_agg(distinct x), '{}') into v_tc_ids from unnest(v_tc_ids) x;
  select coalesce(array_agg(distinct x), '{}') into v_adj_ids from unnest(v_adj_ids) x;
  if coalesce(array_length(v_tc_ids, 1), 0) = 0 and coalesce(array_length(v_adj_ids, 1), 0) = 0 then
    return jsonb_build_object('ok', false, 'error', 'Pick at least one approved day or adjustment to add.');
  end if;

  select nullif(btrim(coalesce(s.first_name, '') || ' ' || coalesce(s.last_name, '')), '')
    into v_worker from staff s where s.id = v_pay.staff_id;

  -- The coding line on the check must be the single line recording writes, so its
  -- amount can follow the payment. Anything else was split by hand: refuse.
  v_alloc := v_chk.allocations;
  if v_alloc is not null and not (
       jsonb_typeof(v_alloc) = 'array'
       and jsonb_array_length(v_alloc) = 1
       and round(coalesce((v_alloc -> 0 ->> 'amount')::numeric, -1), 2) = round(v_pay.net_amount, 2)) then
    return jsonb_build_object('ok', false,
      'error', 'This payment''s check is coded in a way that does not match its amount (for example split across homes), so it cannot be corrected here. Void it and record it again.');
  end if;

  -- ── Days ──────────────────────────────────────────────────────────────────
  if coalesce(array_length(v_tc_ids, 1), 0) > 0 then
    perform 1 from timecard where id = any(v_tc_ids) for update;

    select string_agg(msg, '; ' order by msg) into v_bad
      from (
        select case
                 when t.id is null then format('time report %s no longer exists', x.tid)
                 when t.staff_id <> v_pay.staff_id then
                   format('the %s report belongs to a different worker', to_char(t.work_date, 'MM/DD'))
                 when t.status = 'paid' or t.contractor_payment_id is not null then
                   format('%s was already paid', to_char(t.work_date, 'MM/DD'))
                 when t.status <> 'approved' then
                   format('%s is %s, not approved yet', to_char(t.work_date, 'MM/DD'), coalesce(t.status, 'unknown'))
                 when t.work_date < v_pay.period_start or t.work_date > v_pay.period_end then
                   format('%s is outside this payment''s pay period', to_char(t.work_date, 'MM/DD'))
                 when coalesce(t.is_time_off, false) or coalesce(t.pay_code, 'regular') <> 'regular' then
                   format('%s is not a regular paid day', to_char(t.work_date, 'MM/DD'))
                 when coalesce(st.payout_llc_override, f.llc_id) is distinct from v_pay.llc_id then
                   format('%s is paid by a different company', to_char(t.work_date, 'MM/DD'))
                 when er.pay_rate is null then
                   format('%s has no pay rate on file', to_char(t.work_date, 'MM/DD'))
               end as msg
          from unnest(v_tc_ids) as x(tid)
          left join timecard t on t.id = x.tid
          left join facility f on f.id = t.facility_id
          left join staff st on st.id = t.staff_id
          left join public.payout_rate_at_home() er on er.staff_id = t.staff_id and er.facility_id = t.facility_id
      ) b
     where msg is not null;
    if v_bad is not null then
      return jsonb_build_object('ok', false, 'error', 'Cannot add those days: ' || v_bad || '.');
    end if;

    select coalesce(sum(t.pay_days), 0),
           coalesce(sum(round(t.pay_days * er.pay_rate, 2)), 0),
           jsonb_agg(jsonb_build_object(
             'id', t.id, 'work_date', t.work_date, 'home', f.name, 'pay_days', t.pay_days,
             'rate', er.pay_rate, 'amount', round(t.pay_days * er.pay_rate, 2)) order by t.work_date, f.name),
           string_agg(to_char(t.work_date, 'MM/DD'), ', ' order by t.work_date)
      into v_add_days, v_add_gross, v_tc_lines, v_dates
      from timecard t
      join facility f on f.id = t.facility_id
      join public.payout_rate_at_home() er on er.staff_id = t.staff_id and er.facility_id = t.facility_id
     where t.id = any(v_tc_ids);

    if exists (select 1 from timecard t where t.id = any(v_tc_ids) and t.pay_days is distinct from 1) then
      v_warnings := v_warnings || to_jsonb(
        'One of the days is not a full day (half day or more than one). The Payout Preview grid counts every report as one day, so its total can differ from this one.'::text);
    end if;
  end if;

  -- ── Adjustments ───────────────────────────────────────────────────────────
  if coalesce(array_length(v_adj_ids, 1), 0) > 0 then
    perform 1 from staff_payroll_adjustment where id = any(v_adj_ids) for update;

    select string_agg(msg, '; ' order by msg) into v_bad
      from (
        select case
                 when a.id is null then format('adjustment %s no longer exists', x.aid)
                 when a.staff_id <> v_pay.staff_id then
                   format('adjustment "%s" belongs to a different worker', a.description)
                 when a.applied then
                   format('"%s" was already applied', a.description)
                 when a.llc_id is distinct from v_pay.llc_id then
                   format('"%s" belongs to a different paying company', a.description)
               end as msg
          from unnest(v_adj_ids) as x(aid)
          left join staff_payroll_adjustment a on a.id = x.aid
      ) b
     where msg is not null;
    if v_bad is not null then
      return jsonb_build_object('ok', false, 'error', 'Cannot add those adjustments: ' || v_bad || '.');
    end if;

    select coalesce(sum(case when a.adjustment_type = 'deduction' then -abs(a.amount) else abs(a.amount) end), 0),
           jsonb_agg(jsonb_build_object(
             'id', a.id, 'description', a.description, 'adjustment_type', a.adjustment_type,
             'signed_amount', case when a.adjustment_type = 'deduction' then -abs(a.amount) else abs(a.amount) end)
             order by a.created_at)
      into v_add_adj, v_adj_lines
      from staff_payroll_adjustment a where a.id = any(v_adj_ids);
  end if;

  -- ── The new totals (same arithmetic as record_contractor_payment) ──────────
  v_new_days  := coalesce(v_pay.days, 0) + v_add_days;
  v_new_gross := coalesce(v_pay.gross, 0) + v_add_gross;
  v_new_adj   := coalesce(v_pay.adjustments_total, 0) + v_add_adj;
  v_new_net   := v_new_gross + v_new_adj - coalesce(v_pay.loan_deduction, 0);
  v_new_rate  := case when v_new_days > 0 then round(v_new_gross / v_new_days, 2) end;

  if v_new_net <= v_pay.net_amount then
    return jsonb_build_object('ok', false,
      'error', format('That would not raise the payment (%s -> %s). A correction only adds; to lower a payment, void it and record it again.',
                      to_char(v_pay.net_amount, 'FM$999,999,990.00'), to_char(v_new_net, 'FM$999,999,990.00')));
  end if;

  -- Who: a person's NAME (display name, else first + last), never an email address.
  -- The standing attribution rule maps the owner's login to the Executive Director seat.
  select coalesce(nullif(btrim(up.display_name), ''),
                  nullif(btrim(coalesce(up.first_name, '') || ' ' || coalesce(up.last_name, '')), ''),
                  up.email)
    into v_actor from user_profile up where up.id = public.effective_actor_uuid(auth.uid());
  v_actor := coalesce(v_actor, 'System');

  v_summary := format('%s: %s days %s -> %s days %s%s',
    coalesce(v_worker, 'Worker'),
    trim(trailing '.' from trim(trailing '0' from to_char(coalesce(v_pay.days, 0), 'FM999990.00'))),
    to_char(v_pay.net_amount, 'FM$999,999,990.00'),
    trim(trailing '.' from trim(trailing '0' from to_char(v_new_days, 'FM999990.00'))),
    to_char(v_new_net, 'FM$999,999,990.00'),
    case when v_dates is not null then ', adds ' || v_dates else '' end
      || case when coalesce(array_length(v_adj_ids, 1), 0) > 0
              then ', plus ' || array_length(v_adj_ids, 1) || ' adjustment(s)' else '' end);

  begin
    update contractor_payment
       set days                   = v_new_days,
           rate                   = v_new_rate,
           gross                  = v_new_gross,
           adjustments_total      = v_new_adj,
           net_amount             = v_new_net,
           covered_timecard_ids   = case when coalesce(array_length(v_tc_ids, 1), 0) > 0
                                         then coalesce(covered_timecard_ids, '{}') || v_tc_ids
                                         else covered_timecard_ids end,
           applied_adjustment_ids = case when coalesce(array_length(v_adj_ids, 1), 0) > 0
                                         then coalesce(applied_adjustment_ids, '{}') || v_adj_ids
                                         else applied_adjustment_ids end,
           notes = btrim(coalesce(notes, '')
                         || ' - CORRECTED ' || to_char(v_today, 'MM/DD/YYYY') || ' by ' || v_actor
                         || ': ' || v_summary || '. Reason: ' || v_reason)
     where id = p_payment_id;
    -- The stamp trigger (AFTER UPDATE OF covered_timecard_ids) has now linked the added
    -- days to this payment, which the paid-requires-payment trigger needs.

    if coalesce(array_length(v_tc_ids, 1), 0) > 0 then
      update timecard set status = 'paid' where id = any(v_tc_ids) and status = 'approved';
      get diagnostics v_tc_marked = row_count;
      if v_tc_marked <> array_length(v_tc_ids, 1) then
        raise exception 'Only % of % days could be marked paid; nothing was changed.', v_tc_marked, array_length(v_tc_ids, 1);
      end if;
    end if;

    if coalesce(array_length(v_adj_ids, 1), 0) > 0 then
      update staff_payroll_adjustment set applied = true, applied_at = now()
       where id = any(v_adj_ids) and not applied;
      get diagnostics v_adj_marked = row_count;
      if v_adj_marked <> array_length(v_adj_ids, 1) then
        raise exception 'Only % of % adjustments could be applied; nothing was changed.', v_adj_marked, array_length(v_adj_ids, 1);
      end if;
    end if;

    update check_register
       set amount      = v_new_net,
           allocations = case when v_alloc is null then null
                              else jsonb_build_array(jsonb_set(v_alloc -> 0, '{amount}', to_jsonb(v_new_net))) end,
           updated_at  = now()
     where id = v_chk.id;

    -- Belt and braces: the pieces must agree before anything can be committed.
    if (select cp.net_amount from contractor_payment cp where cp.id = p_payment_id)
         is distinct from (select cr.amount from check_register cr where cr.id = v_chk.id) then
      raise exception 'The payment and its check disagree after the correction; nothing was changed.';
    end if;
    if exists (select 1 from timecard t
                where t.id = any(v_tc_ids)
                  and (t.status <> 'paid' or t.contractor_payment_id is distinct from p_payment_id)) then
      raise exception 'An added day was not linked to this payment; nothing was changed.';
    end if;

    v_result := jsonb_build_object(
      'ok', true,
      'dry_run', p_dry_run,
      'action', case when p_dry_run then 'would correct' else 'corrected' end,
      'payment_id', p_payment_id,
      'check_register_id', v_chk.id,
      'worker', v_worker,
      'llc_id', v_pay.llc_id,
      'llc_name', public.payout_llc_label(v_pay.llc_id),
      'method', v_pay.method,
      'reference', v_pay.reference,
      'summary', v_summary,
      'before', jsonb_build_object('days', v_pay.days, 'gross', v_pay.gross,
                                   'adjustments_total', v_pay.adjustments_total, 'net_amount', v_pay.net_amount),
      'after',  jsonb_build_object('days', v_new_days, 'gross', v_new_gross,
                                   'adjustments_total', v_new_adj, 'net_amount', v_new_net),
      'added_days', v_add_days,
      'added_gross', v_add_gross,
      'added_adjustments', v_add_adj,
      'added_timecards', coalesce(v_tc_lines, '[]'::jsonb),
      'added_adjustment_lines', coalesce(v_adj_lines, '[]'::jsonb),
      'timecards_marked_paid', v_tc_marked,
      'adjustments_applied', v_adj_marked,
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

revoke all on function public.correct_contractor_payment_amount(uuid, uuid[], uuid[], text, boolean) from public, anon;
grant execute on function public.correct_contractor_payment_amount(uuid, uuid[], uuid[], text, boolean) to authenticated, service_role;

-- ---------------------------------------------------------------------------
-- Read: the payout day for a pay period, for the Record Payment pay-date default.
--
-- The payout day is pay_period.pay_date (the date the payout screens and the
-- check-list job already use). If it falls on a weekend or a US federal banking
-- holiday, the day BEFORE that is used, stepping back until a business day
-- (owner rule 2026-12-14). The user can still change the date in the dialog.
-- found = false when no pay period matches (the dialog then keeps today's date).
-- ---------------------------------------------------------------------------
create or replace function public.payout_default_pay_date(p_period_start date, p_period_end date)
returns jsonb
language plpgsql
stable
security definer
set search_path to 'public'
as $$
declare
  v_sched  date;
  v_date   date;
  v_hol    text;
  v_moved  boolean := false;
  v_n      int := 0;
begin
  if not public.can_run_payout() then
    raise exception 'Not authorized to read payout dates';
  end if;

  select pp.pay_date into v_sched
    from pay_period pp
   where pp.period_start = p_period_start and pp.period_end = p_period_end
   limit 1;
  if v_sched is null then
    return jsonb_build_object('ok', true, 'found', false);
  end if;

  v_date := v_sched;
  while (extract(isodow from v_date) >= 6 or public.is_us_federal_banking_holiday(v_date)) and v_n < 10 loop
    v_date := v_date - 1;
    v_moved := true;
    v_n := v_n + 1;
  end loop;

  v_hol := public.us_federal_banking_holiday_name(v_sched);

  return jsonb_build_object(
    'ok', true,
    'found', true,
    'scheduled_pay_date', v_sched,
    'pay_date', v_date,
    'moved_back', v_moved,
    'why', case
             when not v_moved then null
             when v_hol is not null then v_hol
             when extract(isodow from v_sched) >= 6 then 'weekend'
             else 'weekend or bank holiday' end);
end $$;

revoke all on function public.payout_default_pay_date(date, date) from public, anon;
grant execute on function public.payout_default_pay_date(date, date) to authenticated, service_role;

notify pgrst, 'reload schema';
