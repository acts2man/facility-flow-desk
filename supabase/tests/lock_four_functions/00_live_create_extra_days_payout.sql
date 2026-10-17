CREATE OR REPLACE FUNCTION public.create_extra_days_payout(p_staff_id uuid, p_llc_id text, p_days numeric, p_note text, p_period_start date, p_period_end date, p_created_by text DEFAULT NULL::text, p_service_date date DEFAULT NULL::date)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
declare
  v_rate numeric; v_fac uuid; v_name text; v_amount numeric;
  v_adj_id uuid; v_batch_exists boolean; v_next_end date;
begin
  if p_days is null or p_days <= 0 then
    return jsonb_build_object('ok', false, 'error', 'Days must be greater than zero.');
  end if;
  if p_days > 14 then
    return jsonb_build_object('ok', false, 'error', 'More than 14 days is not a payout - check with the office.');
  end if;
  if coalesce(btrim(p_note), '') = '' then
    return jsonb_build_object('ok', false, 'error', 'A note explaining the payout is required.');
  end if;
  if p_llc_id is null then
    return jsonb_build_object('ok', false, 'error', 'An LLC is required.');
  end if;

  if p_service_date is not null
     and (p_service_date < p_period_start or p_service_date > p_period_end) then
    return jsonb_build_object('ok', false, 'error',
      'That day (' || to_char(p_service_date, 'MM/DD/YYYY') || ') is outside the pay period '
      || to_char(p_period_start, 'MM/DD') || ' - ' || to_char(p_period_end, 'MM/DD/YYYY')
      || '. Pick a day inside the period, or change the period.');
  end if;

  select s.first_name || ' ' || s.last_name into v_name from staff s where s.id = p_staff_id;
  if v_name is null then
    return jsonb_build_object('ok', false, 'error', 'Caregiver not found.');
  end if;

  select coalesce(sra.pay_rate, s.pay_rate), f.id into v_rate, v_fac
    from staff s
    join schedule_assignment sa on sa.staff_id = s.id
    join facility f on f.id = sa.facility_id and f.llc_id = p_llc_id
    left join staff_role_assignment sra
           on sra.staff_id = s.id and sra.facility_id = f.id and sra.status = 'active'
   where s.id = p_staff_id order by sa.service_date desc limit 1;

  if v_rate is null then
    select coalesce(sra.pay_rate, s.pay_rate), sra.facility_id into v_rate, v_fac
      from staff s
      left join staff_role_assignment sra on sra.staff_id = s.id and sra.status = 'active'
      left join facility f on f.id = sra.facility_id and f.llc_id = p_llc_id
     where s.id = p_staff_id and f.id is not null limit 1;
  end if;

  if coalesce(v_rate, 0) <= 0 then
    return jsonb_build_object('ok', false, 'error',
      'No pay rate on file for ' || v_name || ' at this LLC. The office needs to set it first.');
  end if;

  v_amount := round(v_rate * p_days, 2);

  insert into staff_payroll_adjustment
    (staff_id, llc_id, adjustment_type, amount, days_count, description,
     period_start, period_end, applied, approved_by, service_date)
  values
    (p_staff_id, p_llc_id, 'addition', v_amount, p_days,
     'Extra Days Payout - ' || fmt_days(p_days) || ' day'
       || case when p_days = 1 then '' else 's' end || '. ' || btrim(p_note),
     p_period_start, p_period_end, false, p_created_by, p_service_date)
  returning id into v_adj_id;

  select exists (select 1 from disbursement_batch b
     where b.llc_id = p_llc_id and b.period_start = p_period_start
       and b.period_end = p_period_end and coalesce(b.status,'') <> 'void')
    into v_batch_exists;

  select min(pp.period_end) into v_next_end
    from pay_period pp where pp.period_start > p_period_end;

  return jsonb_build_object(
    'ok', true, 'adjustment_id', v_adj_id, 'staff', v_name,
    'days', p_days, 'llc_id', p_llc_id, 'already_batched', v_batch_exists,
    'service_date', p_service_date,
    'lands_on_period_end', case when v_batch_exists then v_next_end else p_period_end end,
    'message', case when v_batch_exists
      then 'This LLC has already been paid for that period. The payout will land on the period ending '
           || to_char(v_next_end,'Mon FMDD') || '. Tell ' || split_part(v_name,' ',1)
           || ', or run an off-cycle payment.'
      else 'This will pay on the period ending ' || to_char(p_period_end,'Mon FMDD') || '.' end);
end; $function$;
