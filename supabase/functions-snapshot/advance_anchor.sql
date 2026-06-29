CREATE OR REPLACE FUNCTION public.advance_anchor(p_anchor date, p_freq text)
 RETURNS date
 LANGUAGE plpgsql
 IMMUTABLE
AS $function$
declare v_d int := extract(day from p_anchor)::int;
        v_m int := extract(month from p_anchor)::int;
        v_y int := extract(year from p_anchor)::int;
        v_nm int; v_ny int; v_last int;
begin
  if p_freq = 'semi_monthly' then
    if v_d <= 15 then return make_date(v_y, v_m, 16); end if;
    v_nm := v_m + 1; v_ny := v_y;
    if v_nm > 12 then v_nm := 1; v_ny := v_ny + 1; end if;
    return make_date(v_ny, v_nm, 1);
  end if;
  -- monthly: bump month, clamp day to that month's length
  v_nm := v_m + 1; v_ny := v_y;
  if v_nm > 12 then v_nm := 1; v_ny := v_ny + 1; end if;
  v_last := extract(day from (make_date(v_ny, v_nm, 1) + interval '1 month - 1 day'))::int;
  return make_date(v_ny, v_nm, least(v_d, v_last));
end; $function$
