CREATE OR REPLACE FUNCTION public.compute_next_invoice_date_from_start(p_start_date date, p_invoice_schedule text, p_billing_period_days integer DEFAULT 30)
 RETURNS date
 LANGUAGE plpgsql
 IMMUTABLE
AS $function$
declare
  d        int;
  y        int;
  m        int;
  last_day int;
  next_m   int;
  next_y   int;
begin
  -- manual / unknown / null schedule => operator must set it explicitly
  if p_start_date is null
     or p_invoice_schedule is null
     or p_invoice_schedule = 'manual' then
    return null;
  end if;

  d := extract(day  from p_start_date)::int;
  y := extract(year from p_start_date)::int;
  m := extract(month from p_start_date)::int;
  last_day := extract(day from (date_trunc('month', p_start_date) + interval '1 month - 1 day'))::int;

  if m = 12 then next_m := 1; next_y := y + 1;
  else            next_m := m + 1; next_y := y;
  end if;

  -- Kaiser/admission-anchored: start + N days
  if p_invoice_schedule = 'admission_date_anchored' then
    return p_start_date + coalesce(p_billing_period_days, 30);

  -- MC LT: last day of start month
  elsif p_invoice_schedule = 'last_day_of_month' then
    return make_date(y, m, last_day);

  -- MC Recup: day 1-15 -> 15th; day 16+ -> last day
  elsif p_invoice_schedule = '15th_and_last' then
    if d <= 15 then return make_date(y, m, 15);
    else            return make_date(y, m, last_day);
    end if;

  -- Private Pay / ASC: before 20th -> 20th this month; on/after -> 20th next month
  elsif p_invoice_schedule = '20th_of_month' then
    if d < 20 then return make_date(y, m, 20);
    else           return make_date(next_y, next_m, 20);
    end if;

  -- ILS: before 15th -> 15th this month; on/after -> 15th next month
  elsif p_invoice_schedule = '15th_of_month' then
    if d < 15 then return make_date(y, m, 15);
    else           return make_date(next_y, next_m, 15);
    end if;

  -- Alta: 1st of next month
  elsif p_invoice_schedule = '1st_of_month' then
    return make_date(next_y, next_m, 1);

  else
    return null;
  end if;
end;
$function$
