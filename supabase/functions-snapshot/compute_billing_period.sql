CREATE OR REPLACE FUNCTION public.compute_billing_period(p_invoice_date date, p_freq text, p_is_reverse boolean)
 RETURNS jsonb
 LANGUAGE plpgsql
 IMMUTABLE
AS $function$
declare v_d int := extract(day from p_invoice_date)::int;
        v_m int := extract(month from p_invoice_date)::int;
        v_y int := extract(year from p_invoice_date)::int;
        v_nm int; v_ny int; v_ld int; v_ps date; v_pe date;
begin
  if not p_is_reverse then
    if p_freq = 'semi_monthly' then
      if v_d <= 15 then
        v_ld := extract(day from (make_date(v_y,v_m,1) + interval '1 month - 1 day'))::int;
        v_ps := make_date(v_y,v_m,16); v_pe := make_date(v_y,v_m,v_ld);
      else
        v_nm := v_m+1; v_ny := v_y; if v_nm>12 then v_nm:=1; v_ny:=v_ny+1; end if;
        v_ps := make_date(v_ny,v_nm,1); v_pe := make_date(v_ny,v_nm,15);
      end if;
    else  -- monthly forward: bill next month, full month
      v_nm := v_m+1; v_ny := v_y; if v_nm>12 then v_nm:=1; v_ny:=v_ny+1; end if;
      v_ld := extract(day from (make_date(v_ny,v_nm,1) + interval '1 month - 1 day'))::int;
      v_ps := make_date(v_ny,v_nm,1); v_pe := make_date(v_ny,v_nm,v_ld);
    end if;
  else  -- reverse (arrears): invoice date is the last day of the period
    v_pe := p_invoice_date;
    if p_freq = 'semi_monthly' then
      v_ps := case when v_d <= 15 then make_date(v_y,v_m,1) else make_date(v_y,v_m,16) end;
    else
      v_ps := make_date(v_y,v_m,1);
    end if;
  end if;
  return jsonb_build_object('period_start', to_char(v_ps,'YYYY-MM-DD'), 'period_end', to_char(v_pe,'YYYY-MM-DD'));
end; $function$
