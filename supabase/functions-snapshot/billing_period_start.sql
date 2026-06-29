CREATE OR REPLACE FUNCTION public.billing_period_start(p_invoice_date date, p_freq text, p_is_reverse boolean)
 RETURNS date
 LANGUAGE plpgsql
 IMMUTABLE
AS $function$
declare v_d int := extract(day from p_invoice_date)::int;
        v_m int := extract(month from p_invoice_date)::int;
        v_y int := extract(year from p_invoice_date)::int;
        v_nm int; v_ny int;
begin
  if not p_is_reverse then
    if p_freq = 'semi_monthly' then
      if v_d <= 15 then return make_date(v_y, v_m, 16); end if;
      v_nm := v_m + 1; v_ny := v_y;
      if v_nm > 12 then v_nm := 1; v_ny := v_ny + 1; end if;
      return make_date(v_ny, v_nm, 1);
    end if;
    v_nm := v_m + 1; v_ny := v_y;           -- monthly forward: 1st of next month
    if v_nm > 12 then v_nm := 1; v_ny := v_ny + 1; end if;
    return make_date(v_ny, v_nm, 1);
  end if;
  -- reverse
  if p_freq = 'semi_monthly' then
    if v_d <= 15 then return make_date(v_y, v_m, 1); else return make_date(v_y, v_m, 16); end if;
  end if;
  return make_date(v_y, v_m, 1);
end; $function$
