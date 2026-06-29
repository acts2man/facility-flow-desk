CREATE OR REPLACE FUNCTION public.apply_hold_adjustment(p_period_start date, p_period_end date, p_days integer, p_hold_events jsonb, p_hold_adjustment_type text, p_daily_rate numeric)
 RETURNS jsonb
 LANGUAGE plpgsql
 STABLE
AS $function$
declare
  v_base numeric := round(p_daily_rate * p_days, 2);
  v_segS date := p_period_start;
  v_segE date := p_period_end + 1;                 -- exclusive boundary (date)
  v_segS_ms double precision := extract(epoch from v_segS::timestamp) * 1000;
  v_segE_ms double precision := extract(epoch from v_segE::timestamp) * 1000;
  v_day_ms double precision := 86400000;
  h jsonb;
  v_overlap jsonb := '[]'::jsonb;
  v_hs_ms double precision; v_he_ms double precision;
  v_billable int; v_hS date; v_hE date; v_hds date; v_hde date; v_mid int;
  v_base_ms double precision := p_days::double precision * 86400000;   -- FIX: double, no int overflow
  v_adj_ms double precision; v_cs double precision; v_ce double precision;
  v_t1 double precision; v_t2 double precision;
  v_adj_days numeric; v_amt numeric; v_was boolean;
begin
  if p_hold_adjustment_type is null or p_hold_adjustment_type = 'none' then
    return jsonb_build_object('adjusted_amount', v_base, 'adjusted_days', p_days, 'was_adjusted', false, 'notes', null);
  end if;

  for h in select * from jsonb_array_elements(coalesce(p_hold_events, '[]'::jsonb)) loop
    if p_hold_adjustment_type = 'hospitalization_only'
       and (h->>'hold_reason') not in ('admitted_hospital','discharged_snf') then
      continue;
    end if;
    v_hs_ms := extract(epoch from (h->>'hold_start')::timestamp) * 1000;
    v_he_ms := case when h->>'hold_end' is not null
                    then extract(epoch from (h->>'hold_end')::timestamp) * 1000
                    else extract(epoch from now()) * 1000 end;
    if v_hs_ms < v_segE_ms and v_he_ms > v_segS_ms then
      v_overlap := v_overlap || h;
    end if;
  end loop;

  if jsonb_array_length(v_overlap) = 0 then
    return jsonb_build_object('adjusted_amount', v_base, 'adjusted_days', p_days, 'was_adjusted', false, 'notes', null);
  end if;

  if p_hold_adjustment_type = 'recuperative_rules' then
    v_billable := p_days;
    for h in select * from jsonb_array_elements(v_overlap) loop
      v_hS := left(h->>'hold_start', 10)::date;
      v_hE := case when h->>'hold_end' is not null then left(h->>'hold_end', 10)::date else null end;
      v_hds := greatest(v_hS, v_segS);
      v_hde := case when v_hE is not null then least(v_hE, v_segE) else v_segE end;
      if v_hds <= v_hde then
        if (v_hds + 1) <= v_hde then
          v_mid := (v_hde - v_hds) - 1;
          v_billable := v_billable - greatest(0, v_mid);
        end if;
      end if;
    end loop;
    v_adj_days := greatest(0, v_billable);
    v_amt := round(p_daily_rate * v_adj_days, 2);
    v_was := abs(v_amt - v_base) > 0.01;
    return jsonb_build_object('adjusted_amount', v_amt, 'adjusted_days', v_adj_days, 'was_adjusted', v_was,
      'notes', case when v_was then 'Recuperative rules: first and return days billed, middle days $0.' else null end);
  end if;

  if p_hold_adjustment_type = 'long_term_rules' then
    v_adj_ms := v_base_ms;
    for h in select * from jsonb_array_elements(v_overlap) loop
      v_hs_ms := extract(epoch from (h->>'hold_start')::timestamp) * 1000;
      v_he_ms := case when h->>'hold_end' is not null
                      then extract(epoch from (h->>'hold_end')::timestamp) * 1000
                      else extract(epoch from now()) * 1000 end;
      v_cs := greatest(v_hs_ms, v_segS_ms);
      v_ce := least(v_he_ms, v_segE_ms);
      v_t1 := v_hs_ms + 15 * v_day_ms;
      v_t2 := v_hs_ms + 31 * v_day_ms;
      v_adj_ms := v_adj_ms - greatest(0, least(v_t2, v_ce) - greatest(v_t1, v_cs)) * 0.5;
      v_adj_ms := v_adj_ms - greatest(0, v_ce - greatest(v_t2, v_cs));
    end loop;
    v_adj_days := round((greatest(0, v_adj_ms / v_day_ms))::numeric, 2);
    v_amt := round(p_daily_rate * v_adj_days, 2);
    v_was := abs(v_amt - v_base) > 0.01;
    return jsonb_build_object('adjusted_amount', v_amt, 'adjusted_days', v_adj_days, 'was_adjusted', v_was,
      'notes', case when v_was then 'Long-term rules: 100% d0-15, 50% d15-31, $0 after d31.' else null end);
  end if;

  if p_hold_adjustment_type = 'hospitalization_only' then
    v_adj_ms := 0;
    for h in select * from jsonb_array_elements(v_overlap) loop
      v_hs_ms := extract(epoch from (h->>'hold_start')::timestamp) * 1000;
      v_he_ms := case when h->>'hold_end' is not null
                      then extract(epoch from (h->>'hold_end')::timestamp) * 1000
                      else extract(epoch from now()) * 1000 end;
      v_cs := greatest(v_hs_ms, v_segS_ms);
      v_ce := least(v_he_ms, v_segE_ms);
      if v_cs < v_ce then v_adj_ms := v_adj_ms + (v_ce - v_cs); end if;
    end loop;
    v_adj_ms := greatest(0, v_base_ms - v_adj_ms);
    v_adj_days := round((v_adj_ms / v_day_ms)::numeric, 2);
    v_amt := round(p_daily_rate * v_adj_days, 2);
    v_was := abs(v_amt - v_base) > 0.01;
    return jsonb_build_object('adjusted_amount', v_amt, 'adjusted_days', v_adj_days, 'was_adjusted', v_was,
      'notes', case when v_was then 'Hospitalization hold applied — billing paused for admitted/SNF days.' else null end);
  end if;

  if p_hold_adjustment_type = 'manual_override' then
    return jsonb_build_object('adjusted_amount', v_base, 'adjusted_days', p_days, 'was_adjusted', false,
      'notes', 'Manual override: hold event present — review required.');
  end if;

  return jsonb_build_object('adjusted_amount', v_base, 'adjusted_days', p_days, 'was_adjusted', false, 'notes', null);
end; $function$
