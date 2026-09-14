CREATE OR REPLACE FUNCTION public.advance_next_invoice_date(p_invoice_date date, p_freq text, p_is_reverse boolean, p_anchor_date date DEFAULT NULL)
 RETURNS date
 LANGUAGE plpgsql
 IMMUTABLE
AS $function$
declare v_d int := extract(day from p_invoice_date)::int;
        v_m int := extract(month from p_invoice_date)::int;
        v_y int := extract(year from p_invoice_date)::int;
        v_nm int; v_ny int; v_ld int;
begin
  if p_freq = '30_day' then
    return p_invoice_date + 30;
  end if;

  if not p_is_reverse then
    if p_freq = 'semi_monthly' then
      if v_d <= 15 then
        return make_date(v_y,v_m,1) + (v_d + 14);          -- = new Date(y,m-1,d+15)
      end if;
      v_nm := v_m+1; v_ny := v_y; if v_nm>12 then v_nm:=1; v_ny:=v_ny+1; end if;
      return make_date(v_ny,v_nm, v_d - 15);
    end if;
    v_nm := v_m+1; v_ny := v_y; if v_nm>12 then v_nm:=1; v_ny:=v_ny+1; end if;  -- monthly fwd
    v_ld := extract(day from (make_date(v_ny,v_nm,1) + interval '1 month - 1 day'))::int;
    return make_date(v_ny,v_nm, least(v_d, v_ld));
  end if;
  -- reverse
  if p_freq = 'semi_monthly' then
    if v_d = 15 then
      v_ld := extract(day from (make_date(v_y,v_m,1) + interval '1 month - 1 day'))::int;
      return make_date(v_y,v_m,v_ld);
    end if;
    v_nm := v_m+1; v_ny := v_y; if v_nm>12 then v_nm:=1; v_ny:=v_ny+1; end if;
    return make_date(v_ny,v_nm,15);
  end if;
  v_nm := v_m+1; v_ny := v_y; if v_nm>12 then v_nm:=1; v_ny:=v_ny+1; end if;   -- monthly rev
  v_ld := extract(day from (make_date(v_ny,v_nm,1) + interval '1 month - 1 day'))::int;
  return make_date(v_ny,v_nm,v_ld);
end; $function$
