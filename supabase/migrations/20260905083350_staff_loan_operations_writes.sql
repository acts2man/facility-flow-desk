-- Recovered from supabase_migrations.schema_migrations. Already applied in production. Do not edit.
CREATE OR REPLACE FUNCTION public.assert_loan_write_access()
RETURNS void
LANGUAGE plpgsql STABLE
SET search_path TO 'public'
AS $alwa$
begin
  if not public.has_finance_access() then
    raise exception 'Not authorized to change worker loans' using errcode = '42501';
  end if;
end;
$alwa$;

GRANT EXECUTE ON FUNCTION public.assert_loan_write_access() TO authenticated, service_role;

CREATE OR REPLACE FUNCTION public.staff_loan_create(
  p_staff_id           uuid,
  p_llc_id             text,
  p_principal          numeric,
  p_installment_amount numeric,
  p_total_installments int,
  p_advanced_on        date    DEFAULT NULL,
  p_advance_method     text    DEFAULT NULL,
  p_advance_reference  text    DEFAULT NULL,
  p_first_period_start date    DEFAULT NULL,
  p_first_period_end   date    DEFAULT NULL,
  p_description        text    DEFAULT NULL,
  p_notes              text    DEFAULT NULL
)
RETURNS jsonb
LANGUAGE plpgsql SECURITY DEFINER
SET search_path TO 'public'
AS $slc$
declare v_id uuid; v_llc_name text; v_worker text;
begin
  perform public.assert_loan_write_access();

  select btrim(coalesce(s.first_name,'') || ' ' || coalesce(s.last_name,''))
    into v_worker from staff s where s.id = p_staff_id;
  if v_worker is null then
    return jsonb_build_object('ok', false, 'error', 'That worker no longer exists.');
  end if;

  if p_llc_id is null or btrim(p_llc_id) = '' then
    return jsonb_build_object('ok', false, 'error',
      'Say which company advanced the money. The repayment comes back to it.');
  end if;
  select l.name into v_llc_name from llc l where l.llc_id = p_llc_id;
  if v_llc_name is null then
    return jsonb_build_object('ok', false, 'error', 'That lending company was not found.');
  end if;

  if coalesce(p_principal, 0) <= 0 then
    return jsonb_build_object('ok', false, 'error', 'The amount advanced must be more than zero.');
  end if;
  if coalesce(p_installment_amount, 0) <= 0 then
    return jsonb_build_object('ok', false, 'error', 'The installment amount must be more than zero.');
  end if;
  if coalesce(p_total_installments, 0) < 1 then
    return jsonb_build_object('ok', false, 'error', 'A loan needs at least one installment.');
  end if;
  if p_installment_amount > p_principal then
    return jsonb_build_object('ok', false, 'error',
      'The installment is larger than the amount advanced.');
  end if;
  if (p_first_period_start is null) <> (p_first_period_end is null) then
    return jsonb_build_object('ok', false, 'error',
      'A first pay period needs both a start and an end date.');
  end if;
  if p_first_period_start is not null and not exists (
        select 1 from pay_period pp
         where pp.period_start = p_first_period_start and pp.period_end = p_first_period_end) then
    return jsonb_build_object('ok', false, 'error',
      'That is not a pay period on the calendar.');
  end if;
  if p_advance_method is not null
     and p_advance_method not in ('check','ach','zelle','cash','other') then
    return jsonb_build_object('ok', false, 'error', 'That is not a payment method this system records.');
  end if;

  insert into staff_loan (
    staff_id, llc_id, description, original_principal, installment_amount,
    total_installments, installments_paid, balance_remaining, status, notes,
    advanced_on, advance_method, advance_reference,
    first_period_start, first_period_end, created_by)
  values (
    p_staff_id, p_llc_id, nullif(btrim(coalesce(p_description,'')), ''),
    p_principal, p_installment_amount, p_total_installments, 0, p_principal,
    'active', nullif(btrim(coalesce(p_notes,'')), ''),
    p_advanced_on, p_advance_method, nullif(btrim(coalesce(p_advance_reference,'')), ''),
    p_first_period_start, p_first_period_end, auth.uid())
  returning id into v_id;

  insert into staff_loan_event (loan_id, event_type, actor_id, amount, to_value, details)
  values (v_id, 'created', auth.uid(), p_principal, 'active',
          jsonb_build_object('llc_id', p_llc_id, 'llc_name', v_llc_name,
                             'installment_amount', p_installment_amount,
                             'total_installments', p_total_installments,
                             'advanced_on', p_advanced_on,
                             'advance_method', p_advance_method,
                             'first_period_start', p_first_period_start));

  return jsonb_build_object('ok', true, 'loan_id', v_id, 'worker', v_worker,
                            'llc_name', v_llc_name, 'balance_remaining', p_principal);
end;
$slc$;

CREATE OR REPLACE FUNCTION public.staff_loan_pause(p_loan_id uuid, p_reason text)
RETURNS jsonb
LANGUAGE plpgsql SECURITY DEFINER
SET search_path TO 'public'
AS $slp$
declare v staff_loan%ROWTYPE;
begin
  perform public.assert_loan_write_access();
  select * into v from staff_loan where id = p_loan_id for update;
  if not found then return jsonb_build_object('ok', false, 'error', 'That loan no longer exists.'); end if;
  if v.status <> 'active' then
    return jsonb_build_object('ok', false, 'error',
      format('That loan is %s, so there is nothing to pause.', v.status));
  end if;
  if nullif(btrim(coalesce(p_reason,'')), '') is null then
    return jsonb_build_object('ok', false, 'error', 'Say why the loan is being paused.');
  end if;

  update staff_loan
     set status = 'paused', paused_at = now(), paused_by = auth.uid(),
         pause_reason = btrim(p_reason), updated_at = now()
   where id = p_loan_id;

  insert into staff_loan_event (loan_id, event_type, actor_id, from_value, to_value, reason)
  values (p_loan_id, 'paused', auth.uid(), 'active', 'paused', btrim(p_reason));

  return jsonb_build_object('ok', true, 'loan_id', p_loan_id, 'status', 'paused');
end;
$slp$;

CREATE OR REPLACE FUNCTION public.staff_loan_resume(p_loan_id uuid, p_note text DEFAULT NULL)
RETURNS jsonb
LANGUAGE plpgsql SECURITY DEFINER
SET search_path TO 'public'
AS $slr$
declare v staff_loan%ROWTYPE;
begin
  perform public.assert_loan_write_access();
  select * into v from staff_loan where id = p_loan_id for update;
  if not found then return jsonb_build_object('ok', false, 'error', 'That loan no longer exists.'); end if;
  if v.status <> 'paused' then
    return jsonb_build_object('ok', false, 'error',
      format('That loan is %s, not paused.', v.status));
  end if;
  if v.balance_remaining <= 0 then
    return jsonb_build_object('ok', false, 'error',
      'Nothing is left owing on that loan, so resuming deductions would take money that is not owed.');
  end if;

  update staff_loan
     set status = 'active', paused_at = null, paused_by = null, pause_reason = null,
         updated_at = now()
   where id = p_loan_id;

  insert into staff_loan_event (loan_id, event_type, actor_id, from_value, to_value, reason)
  values (p_loan_id, 'resumed', auth.uid(), 'paused', 'active',
          nullif(btrim(coalesce(p_note,'')), ''));

  return jsonb_build_object('ok', true, 'loan_id', p_loan_id, 'status', 'active');
end;
$slr$;

CREATE OR REPLACE FUNCTION public.staff_loan_set_installment(
  p_loan_id uuid, p_new_amount numeric, p_reason text DEFAULT NULL)
RETURNS jsonb
LANGUAGE plpgsql SECURITY DEFINER
SET search_path TO 'public'
AS $slsi$
declare v staff_loan%ROWTYPE;
begin
  perform public.assert_loan_write_access();
  select * into v from staff_loan where id = p_loan_id for update;
  if not found then return jsonb_build_object('ok', false, 'error', 'That loan no longer exists.'); end if;
  if v.status not in ('active','paused') then
    return jsonb_build_object('ok', false, 'error',
      format('That loan is %s - there are no future deductions to change.', v.status));
  end if;
  if coalesce(p_new_amount, 0) <= 0 then
    return jsonb_build_object('ok', false, 'error', 'The installment amount must be more than zero.');
  end if;
  if p_new_amount > v.balance_remaining then
    return jsonb_build_object('ok', false, 'error',
      format('That installment ($%s) is more than the balance ($%s).',
             to_char(p_new_amount, 'FM999999990.00'),
             to_char(v.balance_remaining, 'FM999999990.00')));
  end if;
  if p_new_amount = v.installment_amount then
    return jsonb_build_object('ok', false, 'error', 'That is already the installment amount.');
  end if;

  update staff_loan
     set installment_amount = p_new_amount, updated_at = now()
   where id = p_loan_id;

  insert into staff_loan_event (loan_id, event_type, actor_id, amount, from_value, to_value, reason, details)
  values (p_loan_id, 'installment_changed', auth.uid(), p_new_amount,
          to_char(v.installment_amount, 'FM999999990.00'),
          to_char(p_new_amount, 'FM999999990.00'),
          nullif(btrim(coalesce(p_reason,'')), ''),
          jsonb_build_object('applies_from', 'the next pay period not already deducted',
                             'installments_already_taken',
                             (select count(*) from staff_loan_installment i where i.loan_id = p_loan_id)));

  return jsonb_build_object('ok', true, 'loan_id', p_loan_id,
                            'installment_amount', p_new_amount,
                            'previous_installment_amount', v.installment_amount);
end;
$slsi$;

CREATE OR REPLACE FUNCTION public.staff_loan_record_cash_payment(
  p_loan_id   uuid,
  p_amount    numeric,
  p_paid_on   date,
  p_method    text DEFAULT 'cash',
  p_reference text DEFAULT NULL,
  p_note      text DEFAULT NULL)
RETURNS jsonb
LANGUAGE plpgsql SECURITY DEFINER
SET search_path TO 'public'
AS $slcp$
declare v staff_loan%ROWTYPE; v_new_balance numeric; v_status text; v_payment_id uuid;
begin
  perform public.assert_loan_write_access();
  select * into v from staff_loan where id = p_loan_id for update;
  if not found then return jsonb_build_object('ok', false, 'error', 'That loan no longer exists.'); end if;
  if v.status = 'written_off' then
    return jsonb_build_object('ok', false, 'error',
      'That loan was written off. Recording a repayment against it would contradict the write-off.');
  end if;
  if coalesce(p_amount, 0) <= 0 then
    return jsonb_build_object('ok', false, 'error', 'The payment must be more than zero.');
  end if;
  if p_amount > v.balance_remaining then
    return jsonb_build_object('ok', false, 'error',
      format('That payment ($%s) is more than the balance ($%s).',
             to_char(p_amount, 'FM999999990.00'),
             to_char(v.balance_remaining, 'FM999999990.00')));
  end if;
  if p_paid_on is null then
    return jsonb_build_object('ok', false, 'error', 'Say what date the money came in.');
  end if;
  if p_paid_on > (now() at time zone 'America/Los_Angeles')::date then
    return jsonb_build_object('ok', false, 'error', 'That date is in the future.');
  end if;
  if p_method is not null and p_method not in ('check','ach','zelle','cash','other') then
    return jsonb_build_object('ok', false, 'error', 'That is not a payment method this system records.');
  end if;

  v_new_balance := v.balance_remaining - p_amount;
  v_status := case when v_new_balance = 0 then 'paid' else v.status end;

  insert into staff_loan_payment (loan_id, amount, kind, counts_toward_balance,
                                  paid_on, method, reference, deducted_via, note, recorded_by)
  values (p_loan_id, p_amount, 'outside_cash', true, p_paid_on,
          coalesce(p_method, 'cash'), nullif(btrim(coalesce(p_reference,'')), ''),
          'Paid directly by the worker', nullif(btrim(coalesce(p_note,'')), ''), auth.uid())
  returning id into v_payment_id;

  update staff_loan
     set balance_remaining = v_new_balance, status = v_status, updated_at = now()
   where id = p_loan_id;

  insert into staff_loan_event (loan_id, event_type, actor_id, amount, from_value, to_value, reason, details)
  values (p_loan_id, 'cash_payment_recorded', auth.uid(), p_amount,
          to_char(v.balance_remaining, 'FM999999990.00'),
          to_char(v_new_balance, 'FM999999990.00'),
          nullif(btrim(coalesce(p_note,'')), ''),
          jsonb_build_object('payment_id', v_payment_id, 'paid_on', p_paid_on,
                             'method', coalesce(p_method,'cash'), 'reference', p_reference));

  return jsonb_build_object('ok', true, 'loan_id', p_loan_id, 'payment_id', v_payment_id,
                            'balance_remaining', v_new_balance, 'status', v_status);
end;
$slcp$;

CREATE OR REPLACE FUNCTION public.staff_loan_write_off(p_loan_id uuid, p_reason text)
RETURNS jsonb
LANGUAGE plpgsql SECURITY DEFINER
SET search_path TO 'public'
AS $slwo$
declare v staff_loan%ROWTYPE;
begin
  perform public.assert_loan_write_access();
  select * into v from staff_loan where id = p_loan_id for update;
  if not found then return jsonb_build_object('ok', false, 'error', 'That loan no longer exists.'); end if;
  if v.status = 'written_off' then
    return jsonb_build_object('ok', false, 'error', 'That loan has already been written off.');
  end if;
  if v.balance_remaining <= 0 then
    return jsonb_build_object('ok', false, 'error',
      'Nothing is owed on that loan, so there is nothing to write off.');
  end if;
  if nullif(btrim(coalesce(p_reason,'')), '') is null then
    return jsonb_build_object('ok', false, 'error', 'A write-off needs a reason.');
  end if;

  update staff_loan
     set status = 'written_off',
         written_off_amount = v.balance_remaining,
         balance_remaining = 0,
         written_off_at = now(), written_off_by = auth.uid(),
         write_off_reason = btrim(p_reason),
         updated_at = now()
   where id = p_loan_id;

  insert into staff_loan_event (loan_id, event_type, actor_id, amount, from_value, to_value, reason)
  values (p_loan_id, 'written_off', auth.uid(), v.balance_remaining, v.status, 'written_off', btrim(p_reason));

  return jsonb_build_object('ok', true, 'loan_id', p_loan_id, 'status', 'written_off',
                            'written_off_amount', v.balance_remaining);
end;
$slwo$;

GRANT EXECUTE ON FUNCTION public.staff_loan_create(uuid, text, numeric, numeric, int, date, text, text, date, date, text, text) TO authenticated, service_role;
GRANT EXECUTE ON FUNCTION public.staff_loan_pause(uuid, text)                      TO authenticated, service_role;
GRANT EXECUTE ON FUNCTION public.staff_loan_resume(uuid, text)                     TO authenticated, service_role;
GRANT EXECUTE ON FUNCTION public.staff_loan_set_installment(uuid, numeric, text)   TO authenticated, service_role;
GRANT EXECUTE ON FUNCTION public.staff_loan_record_cash_payment(uuid, numeric, date, text, text, text) TO authenticated, service_role;
GRANT EXECUTE ON FUNCTION public.staff_loan_write_off(uuid, text)                  TO authenticated, service_role;

NOTIFY pgrst, 'reload schema';
