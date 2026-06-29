CREATE OR REPLACE FUNCTION public.compute_admission_catchup(p_start_date date, p_next_invoice_date date, p_rate_type text, p_rate_amount numeric, p_recurring_frequency text DEFAULT 'monthly'::text, p_billing_period_direction text DEFAULT 'forward'::text, p_activation_mode text DEFAULT NULL::text, p_move_in_proration_allowed boolean DEFAULT NULL::boolean, p_has_prior_catchup boolean DEFAULT false, p_today date DEFAULT NULL::date, p_alias_name text DEFAULT 'Payer'::text)
 RETURNS jsonb
 LANGUAGE plpgsql
 STABLE
AS $function$
declare
  v_today date := coalesce(p_today, (now() at time zone 'America/Los_Angeles')::date);
  v_freq text := coalesce(p_recurring_frequency, 'monthly');
  v_is_reverse boolean := (p_billing_period_direction = 'reverse');
  v_eff date; v_safety int := 0;
  v_next_period_start date; v_catchup_end date;
  v_monthly_rate numeric;
  v_cursor date; v_seg_year int; v_seg_month int; v_seg_month_last int;
  v_seg_month_end date; v_seg_end date; v_seg_days int; v_seg_amount numeric;
  v_segments jsonb := '[]'::jsonb;
  v_total_days int := 0; v_sum_precise numeric := 0; v_amount numeric; v_notes text;
begin
  -- Guards (verbatim order from source)
  if p_activation_mode = 'existing_resident_import' then
    return jsonb_build_object('has_catchup', false, 'reason', 'existing_resident_import'); end if;
  if p_move_in_proration_allowed is false then
    return jsonb_build_object('has_catchup', false, 'reason', 'move_in_proration_allowed=false on alias'); end if;
  if p_start_date is null then
    return jsonb_build_object('has_catchup', false, 'reason', 'no start_date'); end if;
  if p_start_date > v_today then
    return jsonb_build_object('has_catchup', false, 'reason', 'start_date is in the future'); end if;
  if p_next_invoice_date is null then
    return jsonb_build_object('has_catchup', false, 'reason', 'no next_invoice_date'); end if;
  if p_has_prior_catchup then
    return jsonb_build_object('has_catchup', false, 'reason', 'prior admission catch-up exists'); end if;

  -- Advance stale next_invoice_date forward until strictly after today.
  v_eff := p_next_invoice_date;
  while v_eff <= v_today and v_safety < 24 loop
    v_eff := advance_anchor(v_eff, v_freq);
    v_safety := v_safety + 1;
  end loop;
  if v_safety >= 24 then
    return jsonb_build_object('has_catchup', false, 'reason', 'next_invoice_date advance loop exceeded safety bound'); end if;

  -- Catch-up ends the day before the next standard period starts.
  v_next_period_start := billing_period_start(v_eff, v_freq, v_is_reverse);
  v_catchup_end := v_next_period_start - 1;
  if v_catchup_end < p_start_date then
    return jsonb_build_object('has_catchup', false, 'reason', 'catch-up window is empty (next_period_start <= start_date)'); end if;

  -- Monthly-equivalent rate (daily alias synthesizes ×30, legacy path).
  v_monthly_rate := case when p_rate_type = 'monthly'
                         then coalesce(p_rate_amount, 0)
                         else coalesce(p_rate_amount, 0) * 30 end;

  -- Walk month-boundary segments; each uses its own month's day count.
  v_cursor := p_start_date;
  while v_cursor <= v_catchup_end loop
    v_seg_year  := extract(year from v_cursor)::int;
    v_seg_month := extract(month from v_cursor)::int;
    v_seg_month_last := extract(day from (make_date(v_seg_year, v_seg_month, 1) + interval '1 month - 1 day'))::int;
    v_seg_month_end  := make_date(v_seg_year, v_seg_month, v_seg_month_last);
    v_seg_end   := least(v_seg_month_end, v_catchup_end);
    v_seg_days  := (v_seg_end - v_cursor) + 1;
    v_seg_amount := (v_seg_days::numeric * v_monthly_rate) / v_seg_month_last;  -- FULL PRECISION
    v_segments := v_segments || jsonb_build_object(
      'start', to_char(v_cursor,'YYYY-MM-DD'), 'end', to_char(v_seg_end,'YYYY-MM-DD'),
      'days', v_seg_days, 'days_in_month', v_seg_month_last,
      'monthly_rate', v_monthly_rate, 'seg_amount', v_seg_amount);
    v_total_days  := v_total_days + v_seg_days;
    v_sum_precise := v_sum_precise + v_seg_amount;
    v_cursor := v_seg_end + 1;
  end loop;

  v_amount := round(v_sum_precise, 2);  -- ROUND ONCE at the end
  v_notes := 'Prorated admission invoice — ' || coalesce(p_alias_name,'Payer')
             || ' | ' || to_char(p_start_date,'YYYY-MM-DD') || ' to ' || to_char(v_catchup_end,'YYYY-MM-DD')
             || ' | ' || v_total_days || 'd';

  return jsonb_build_object(
    'has_catchup', true,
    'period_start', to_char(p_start_date,'YYYY-MM-DD'),
    'period_end', to_char(v_catchup_end,'YYYY-MM-DD'),
    'days', v_total_days, 'amount', v_amount, 'segments', v_segments,
    'notes', v_notes, 'invoice_type', 'prorated_admission',
    'next_invoice_date', to_char(v_eff,'YYYY-MM-DD'));
end; $function$
