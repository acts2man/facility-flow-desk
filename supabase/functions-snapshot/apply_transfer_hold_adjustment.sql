CREATE OR REPLACE FUNCTION public.apply_transfer_hold_adjustment(p_period_start date, p_period_end date, p_holds jsonb, p_pause_type text, p_daily numeric)
 RETURNS jsonb
 LANGUAGE plpgsql
 STABLE
AS $function$
declare
  v_total int := (p_period_end - p_period_start) + 1;
  v_res jsonb;
begin
  if p_pause_type not in ('recuperative_rules','long_term_rules') then
    return jsonb_build_object('amount', round(p_daily * v_total, 2), 'billable_days', v_total, 'adjusted', false);
  end if;
  -- single canonical hold engine so transfer & recurring can never diverge again
  v_res := apply_hold_adjustment(p_period_start, p_period_end, v_total, p_holds, p_pause_type, p_daily);
  return jsonb_build_object(
    'amount',        round((v_res->>'adjusted_amount')::numeric, 2),
    'billable_days', (v_res->>'adjusted_days')::numeric,
    'adjusted',      (v_res->>'was_adjusted')::boolean
  );
end; $function$
