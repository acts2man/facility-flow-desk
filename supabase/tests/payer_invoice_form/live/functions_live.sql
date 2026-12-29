-- Live billing function bodies (md5-checked against production 2026-12-29 by 00_md5.sql)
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
end; $function$;

CREATE OR REPLACE FUNCTION public.compute_billing_period(p_invoice_date date, p_freq text, p_is_reverse boolean, p_anchor_date date DEFAULT NULL)
 RETURNS jsonb
 LANGUAGE plpgsql
 IMMUTABLE
AS $function$
declare v_d int := extract(day from p_invoice_date)::int;
        v_m int := extract(month from p_invoice_date)::int;
        v_y int := extract(year from p_invoice_date)::int;
        v_nm int; v_ny int; v_ld int; v_ps date; v_pe date;
        v_anchor date; v_offset int; v_k int;
begin
  if p_freq = '30_day' then
    -- Fixed 30-day cycle anchored to p_anchor_date (auth start / start_date),
    -- NOT a calendar month. Returns the window [anchor + 30*k, anchor + 30*k + 29]
    -- that p_invoice_date falls in. Works identically regardless of p_is_reverse:
    -- the window is a fixed span, not a calendar-relative one.
    v_anchor := coalesce(p_anchor_date, p_invoice_date);
    v_offset := p_invoice_date - v_anchor;
    v_k := floor(v_offset::numeric / 30);
    v_ps := v_anchor + (30 * v_k);
    v_pe := v_ps + 29;
    return jsonb_build_object('period_start', to_char(v_ps,'YYYY-MM-DD'), 'period_end', to_char(v_pe,'YYYY-MM-DD'));
  end if;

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
end; $function$;

CREATE OR REPLACE FUNCTION public.derive_usage_based_segments(p_period_start date, p_period_end date, p_assignments jsonb, p_fallback_facility_id text DEFAULT NULL::text, p_fallback_facility_name text DEFAULT NULL::text, p_fallback_llc_id text DEFAULT NULL::text)
 RETURNS jsonb
 LANGUAGE plpgsql
 IMMUTABLE
AS $function$
declare
  v_cur date := p_period_start;
  a jsonb;
  v_aS date; v_aE date; v_gap_end date; v_seg_start date; v_seg_end date;
  v_fb_id text := coalesce(p_fallback_facility_id, 'unknown');
  v_fb_name text := coalesce(p_fallback_facility_name, 'Unknown Facility');
  v_segs jsonb := '[]'::jsonb;
begin
  for a in
    select value from jsonb_array_elements(coalesce(p_assignments, '[]'::jsonb)) as value
    order by (value->>'start_date')
  loop
    v_aS := (a->>'start_date')::date;
    v_aE := case when a->>'end_date' is not null then (a->>'end_date')::date else null end;

    -- Gap fill: uncovered days before this assignment starts.
    if v_cur < v_aS and v_cur <= p_period_end then
      v_gap_end := least(v_aS - 1, p_period_end);
      if v_cur <= v_gap_end then
        v_segs := v_segs || jsonb_build_object(
          'facility_id', v_fb_id, 'facility_name', v_fb_name, 'llc_id', p_fallback_llc_id,
          'period_start', to_char(v_cur,'YYYY-MM-DD'), 'period_end', to_char(v_gap_end,'YYYY-MM-DD'),
          'days', (v_gap_end - v_cur) + 1, 'is_gap_fill', true);
        v_cur := v_aS;
      end if;
    end if;

    -- The assignment's own segment, clipped to the window.
    v_seg_start := greatest(v_aS, v_cur);
    v_seg_end   := case when v_aE is not null then least(v_aE, p_period_end) else p_period_end end;
    if v_seg_start <= p_period_end and v_seg_start <= v_seg_end then
      v_segs := v_segs || jsonb_build_object(
        'facility_id', a->>'facility_id', 'facility_name', a->>'facility_name', 'llc_id', a->>'llc_id',
        'period_start', to_char(v_seg_start,'YYYY-MM-DD'), 'period_end', to_char(v_seg_end,'YYYY-MM-DD'),
        'days', (v_seg_end - v_seg_start) + 1, 'is_gap_fill', false);
      v_cur := v_seg_end + 1;
    end if;
  end loop;

  -- Trailing gap fill.
  if v_cur <= p_period_end then
    v_segs := v_segs || jsonb_build_object(
      'facility_id', v_fb_id, 'facility_name', v_fb_name, 'llc_id', p_fallback_llc_id,
      'period_start', to_char(v_cur,'YYYY-MM-DD'), 'period_end', to_char(p_period_end,'YYYY-MM-DD'),
      'days', (p_period_end - v_cur) + 1, 'is_gap_fill', true);
  end if;

  return v_segs;
end; $function$;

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
end; $function$;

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
end; $function$;

create or replace function public.invoice_period_overlaps(
  p_profile_id uuid, p_payer_alias_id uuid, p_start date, p_end date)
returns table (invoice_id uuid, invoice_number text, period_start date, period_end date,
               total numeric, status text, invoice_type text)
language sql
stable
set search_path = public, pg_temp
as $$
  select i.id, i.number, i.period_start, i.period_end, i.total, i.status, i.invoice_type
    from public.accounting_invoice i
   where i.billing_profile_id = p_profile_id
     and (p_payer_alias_id is null or i.payer_alias_id = p_payer_alias_id)
     and coalesce(i.status, '') not in ('void', 'credit_memo')
     and i.invoice_type is distinct from 'credit_memo'
     and coalesce(i.is_soft_deleted, false) = false
     and i.period_start is not null and i.period_end is not null
     and p_start is not null and p_end is not null
     and p_start <= i.period_end and p_end >= i.period_start
   order by i.period_start, i.number;
$$;

create or replace function public.invoice_period_overlap(
  p_profile_id uuid, p_payer_alias_id uuid, p_start date, p_end date)
returns boolean
language sql
stable
set search_path = public, pg_temp
as $$
  select exists (select 1 from public.invoice_period_overlaps(p_profile_id, p_payer_alias_id, p_start, p_end));
$$;

create or replace function public.generate_discharge_final_invoice(
  p_profile_id uuid, p_period_start date, p_period_end date,
  p_discharge_status text default 'discharged', p_run_date date default null, p_discharge_date date default null)
returns jsonb
language plpgsql
as $function$
declare
  prof billing_profile%rowtype; al payer_alias%rowtype; res resident%rowtype;
  v_days int; v_dim int; v_daily numeric; v_amount numeric;
  v_fac_id uuid; v_fac_name text; v_llc text;
  v_terms int; v_due date; v_email text; v_number text; v_inv_id uuid;
  v_issue date := coalesce(p_run_date, current_date); v_reason text;
begin
  if p_period_start is null or p_period_end is null then return jsonb_build_object('created',false,'reason','period_start and period_end required'); end if;
  if p_period_start > p_period_end then return jsonb_build_object('created',false,'reason','period_start after period_end'); end if;
  select * into prof from billing_profile where id = p_profile_id;
  if not found then return jsonb_build_object('created',false,'reason','profile not found'); end if;
  select * into al from payer_alias where id = prof.payer_alias_id;
  select * into res from resident where id = prof.resident_id;
  if coalesce(al.manual_only,false) then return jsonb_build_object('created',false,'reason','manual_only payer'); end if;
  if public.invoice_period_overlap(p_profile_id, null, p_period_start, p_period_end) then
    return jsonb_build_object('created',false,'reason','period already invoiced'); end if;

  v_days := (p_period_end - p_period_start) + 1;
  v_dim  := extract(day from (date_trunc('month',p_period_end)+interval '1 month - 1 day'))::int;
  v_daily  := case when prof.rate_type='daily' then prof.rate_amount else prof.rate_amount/v_dim end;
  v_amount := case when prof.rate_type='daily' then round(prof.rate_amount*v_days,2) else round(v_daily*v_days,2) end;

  select f.id,f.name,f.llc_id into v_fac_id,v_fac_name,v_llc from facility f where f.id = res.assigned_facility_id;
  if v_fac_id is null then
    select f.id,f.name,f.llc_id into v_fac_id,v_fac_name,v_llc
    from assignment a join bed b on a.bed_id=b.id join room rm on b.room_id=rm.id join facility f on rm.facility_id=f.id
    where a.resident_id=prof.resident_id and a.start_date<=p_period_end and (a.end_date is null or a.end_date>=p_period_start)
    order by a.start_date desc limit 1; end if;
  if v_llc is null then return jsonb_build_object('created',false,'reason','cannot resolve LLC from facility'); end if;

  v_terms := coalesce(al.payment_terms_days, case prof.pay_terms when 'due_on_receipt' then 0 when 'net_10' then 10 when 'net_15' then 15
       when 'net_30' then 30 when 'net_45' then 45 when 'net_60' then 60 when 'net_90' then 90 else 30 end);
  v_due := v_issue + v_terms;
  v_email := nullif(coalesce(prof.billing_contact_email, prof.payer_email, al.invoice_email, res.responsible_party_email, ''),'');

  v_reason := case when lower(coalesce(p_discharge_status,'')) like '%deceas%' then 'Resident passed away'
                   else 'Resident discharged from facility' end;
  if p_discharge_date is not null then
    v_reason := v_reason || ' on ' || to_char(p_discharge_date,'MM/DD/YYYY');
  end if;

  v_number := claim_invoice_number(v_llc, extract(year from v_issue)::int);
  insert into accounting_invoice (llc_id, facility_id, resident_id, billing_profile_id, payer_alias_id,
    number, date, due_date, period_start, period_end, subtotal, tax, total, balance, amount_paid,
    status, invoice_type, delivery_status, delivery_email, scheduled_send_at, notes, last_edited_at)
  values (v_llc, v_fac_id, prof.resident_id, p_profile_id, prof.payer_alias_id,
    v_number, v_issue, v_due, p_period_start, p_period_end, v_amount, 0, v_amount, v_amount, 0,
    'open','standard','not_sent', v_email, null,
    format('Final invoice — %s. %s | service %s to %s (%s day(s)).', v_reason, prof.payer_name, p_period_start, p_period_end, v_days),
    now()) returning id into v_inv_id;

  insert into invoice_line_item (invoice_id, resident_id, description, charge_type, quantity, unit_price, amount, period_start, period_end)
  values (v_inv_id, prof.resident_id,
    format('%s — %s (%s to %s, %s days)', prof.payer_name, v_reason, p_period_start, p_period_end, v_days),
    'room_and_board', v_days, round(v_daily,2), v_amount, p_period_start, p_period_end);

  return jsonb_build_object('created',true,'invoice_number',v_number,'amount',v_amount,'days',v_days,
    'period_start',to_char(p_period_start,'YYYY-MM-DD'),'period_end',to_char(p_period_end,'YYYY-MM-DD'),
    'issue_date',to_char(v_issue,'YYYY-MM-DD'),'due_date',to_char(v_due,'YYYY-MM-DD'),
    'facility',v_fac_name,'llc_id',v_llc,'payer_name',prof.payer_name,'reason',v_reason);
end; $function$;

create or replace function public.generate_invoices_for_profile(p_profile_id uuid, p_run_date date default null::date)
 returns jsonb
 language plpgsql
as $function$
declare
  v_run date := coalesce(p_run_date, (now() at time zone 'America/Los_Angeles')::date);
  prof billing_profile%rowtype; al payer_alias%rowtype; res resident%rowtype;
  v_is_reverse boolean; v_freq text; v_invoice_date date; v_anchor_date date;
  v_period jsonb; v_ps date; v_pe date; v_total_days int;
  v_fac_id uuid; v_fac_name text; v_llc text;
  v_daily numeric; v_amount numeric; v_due date; v_terms int;
  v_email text; v_delivery_status text; v_sched timestamptz;
  v_number text; v_inv_id uuid; v_next date; v_disp text;
  v_assignments jsonb; v_holds jsonb; v_segments jsonb; seg jsonb;
  v_seg_ps date; v_seg_pe date; v_seg_days int; v_seg_fac uuid; v_seg_llc text; v_seg_facname text;
  v_win_ps date; v_win_pe date; v_recup_stop date;
  v_prorate boolean; v_holdtype text; v_hold jsonb; v_adjdays numeric; v_was boolean;
  v_real int := 0; v_created int := 0; v_covered int := 0; v_out jsonb := '[]'::jsonb;
  v_overlap int := 0; v_blocked jsonb := '[]'::jsonb;
begin
  select * into prof from billing_profile where id = p_profile_id;
  if not found then return jsonb_build_object('created', false, 'reason', 'profile not found'); end if;
  select * into al from payer_alias where id = prof.payer_alias_id;
  if not found then return jsonb_build_object('created', false, 'reason', 'payer_alias not found'); end if;
  select * into res from resident where id = prof.resident_id;
  if prof.status <> 'active' then
    return jsonb_build_object('created', false, 'reason', format('profile status=%s (must be active)', prof.status)); end if;

  -- Bed-lease safety net: for a bed-lease resident, SSC never bills the
  -- private-pay portion. Refuse here so any caller (recurring run, manual
  -- trigger, a script) gets the same answer and reason.
  if res.placement_type = 'bed_lease' and prof.billing_type = 'private_pay' then
    return jsonb_build_object('created', false,
      'reason', 'bed-lease resident: private-pay portion is collected by the facility, not SSC');
  end if;

  if al.canonical in ('kaiser','sutter') then
    if coalesce(prof.invoices_generated, 0) >= coalesce(prof.max_invoices, al.max_invoices, 2) then
      return jsonb_build_object('created', false, 'reason', 'LOA complete (max invoices generated)'); end if;
    return generate_loa_invoice(p_profile_id, coalesce(prof.invoices_generated, 0) + 1, v_run);
  end if;

  v_is_reverse := (al.billing_period_direction = 'reverse');
  v_freq := coalesce(prof.recurring_frequency, 'monthly');
  v_anchor_date := coalesce(prof.authorization_start_date, prof.start_date);
  v_invoice_date := prof.next_invoice_date;
  if v_invoice_date is null then return jsonb_build_object('created', false, 'reason', 'no next_invoice_date'); end if;
  v_period := compute_billing_period(v_invoice_date, v_freq, v_is_reverse, v_anchor_date);
  v_ps := (v_period->>'period_start')::date; v_pe := (v_period->>'period_end')::date;
  v_terms := coalesce(al.payment_terms_days,
    case prof.pay_terms when 'due_on_receipt' then 0 when 'net_10' then 10 when 'net_15' then 15
         when 'net_30' then 30 when 'net_45' then 45 when 'net_60' then 60 when 'net_90' then 90 else 30 end);
  v_due := v_run + v_terms;
  v_daily := case when prof.rate_type = 'daily' then prof.rate_amount else prof.rate_amount / ((v_pe - v_ps) + 1) end;

  if al.billing_type = 'calendar_based' then
    if prof.start_date is not null and prof.start_date > v_ps then
      return jsonb_build_object('created', false, 'reason', format('start_date %s after period_start %s', prof.start_date, v_ps)); end if;
    if prof.end_date is not null and prof.end_date < v_pe then
      return jsonb_build_object('created', false, 'reason', format('end_date %s before period_end %s', prof.end_date, v_pe)); end if;
    if public.invoice_period_overlap(p_profile_id, null, v_ps, v_pe) then
      v_next := advance_next_invoice_date(prof.next_invoice_date, v_freq, v_is_reverse, v_anchor_date);
      update billing_profile set next_invoice_date = v_next where id = p_profile_id;
      return jsonb_build_object('created', false, 'reason', 'period already covered — advanced next_invoice_date',
        'next_invoice_date', to_char(v_next, 'YYYY-MM-DD')); end if;

    select f.id, f.name, f.llc_id into v_fac_id, v_fac_name, v_llc
    from assignment a join bed b on a.bed_id=b.id join room rm on b.room_id=rm.id join facility f on rm.facility_id=f.id
    where a.resident_id = prof.resident_id and a.start_date <= v_ps and (a.end_date is null or a.end_date >= v_ps)
    order by a.start_date desc limit 1;
    if v_fac_id is null then return jsonb_build_object('created', false, 'reason', format('no assignment active on %s', v_ps)); end if;

    v_total_days := (v_pe - v_ps) + 1;
    v_amount := case when prof.rate_type = 'monthly' then prof.rate_amount else round(v_daily * v_total_days, 2) end;
    v_email := nullif(coalesce(prof.billing_contact_email, prof.payer_email, al.invoice_email, res.responsible_party_email, ''), '');
    if al.requires_manual_portal_upload or al.manual_only then v_delivery_status := 'portal_required'; v_email := null; v_sched := null;
    elsif v_email is not null then v_delivery_status := 'queued'; v_sched := now() + interval '15 minutes';
    else v_delivery_status := 'manual_delivery_required'; v_sched := null; end if;

    v_number := claim_invoice_number(v_llc, extract(year from v_run)::int);
    insert into accounting_invoice (llc_id, facility_id, resident_id, billing_profile_id, payer_alias_id,
      number, date, due_date, period_start, period_end, subtotal, tax, total, balance, amount_paid,
      status, invoice_type, delivery_status, delivery_email, scheduled_send_at, notes, last_edited_at)
    values (v_llc, v_fac_id, prof.resident_id, p_profile_id, prof.payer_alias_id,
      v_number, v_run, v_due, v_ps, v_pe, v_amount, 0, v_amount, v_amount, 0,
      'open', 'standard', v_delivery_status, v_email, v_sched,
      format('Auto-generated %s invoice — %s | %s to %s | Full period (%sd)', v_freq, al.alias, v_ps, v_pe, v_total_days),
      now()) returning id into v_inv_id;
    v_disp := regexp_replace(coalesce(v_fac_name, ''), '^#\d+\s*', '');
    insert into invoice_line_item (invoice_id, resident_id, description, charge_type, quantity, unit_price, amount, period_start, period_end)
    values (v_inv_id, prof.resident_id, format('%s–%s | %s | Full period (%sd)', v_ps, v_pe, v_disp, v_total_days),
      'room_and_board', v_total_days, round(v_daily, 2), v_amount, v_ps, v_pe);
    perform apply_held_cash_to_invoice(v_inv_id);
    v_next := advance_next_invoice_date(prof.next_invoice_date, v_freq, v_is_reverse, v_anchor_date);
    update billing_profile set next_invoice_date = v_next where id = p_profile_id;
    return jsonb_build_object('created', true, 'path', 'calendar_based', 'invoice_number', v_number, 'amount', v_amount,
      'period_start', to_char(v_ps,'YYYY-MM-DD'), 'period_end', to_char(v_pe,'YYYY-MM-DD'),
      'date', to_char(v_run,'YYYY-MM-DD'), 'due_date', to_char(v_due,'YYYY-MM-DD'),
      'facility', v_fac_name, 'llc_id', v_llc, 'delivery_status', v_delivery_status,
      'next_invoice_date', to_char(v_next,'YYYY-MM-DD'));
  end if;

  if al.billing_type = 'usage_based' then
    v_prorate := coalesce(al.proration_allowed, true);
    v_holdtype := coalesce(al.hold_adjustment_type, 'none');

    select coalesce(jsonb_agg(jsonb_build_object(
      'start_date', to_char(a.start_date,'YYYY-MM-DD'),
      'end_date', case when a.end_date is not null then to_char(a.end_date,'YYYY-MM-DD') else null end,
      'facility_id', f.id::text, 'facility_name', f.name, 'llc_id', f.llc_id) order by a.start_date), '[]'::jsonb)
    into v_assignments
    from assignment a join bed b on a.bed_id=b.id join room rm on b.room_id=rm.id join facility f on rm.facility_id=f.id
    where a.resident_id = prof.resident_id;

    select coalesce(jsonb_agg(jsonb_build_object(
      'hold_start', to_char(h.hold_start at time zone 'America/Los_Angeles','YYYY-MM-DD"T"HH24:MI:SS'),
      'hold_end', case when h.hold_end is not null then to_char(h.hold_end at time zone 'America/Los_Angeles','YYYY-MM-DD"T"HH24:MI:SS') else null end,
      'hold_reason', h.hold_reason)), '[]'::jsonb)
    into v_holds
    from resident_hold_event h
    where h.resident_id = prof.resident_id and h.status in ('active','returned');

    v_win_ps := greatest(v_ps, coalesce(prof.start_date, v_ps));
    v_win_pe := v_pe;

    -- The whole period ends before the profile starts: nothing here is billable, so step the date
    -- forward one period. Without this the run found zero segments, never advanced, raised nothing,
    -- and the profile was stuck on that date forever (a profile whose first date was set to the
    -- period before its start date). The roll-forward guard still checks the move.
    if v_win_ps > v_win_pe then
      v_next := advance_next_invoice_date(prof.next_invoice_date, v_freq, v_is_reverse, v_anchor_date);
      update billing_profile set next_invoice_date = v_next where id = p_profile_id;
      return jsonb_build_object('created', false, 'path', 'usage_based',
        'reason', format('period %s..%s ends before profile start %s — advanced next_invoice_date', v_ps, v_pe, prof.start_date),
        'next_invoice_date', to_char(v_next, 'YYYY-MM-DD'));
    end if;

    v_recup_stop := recuperative_stop_date(p_profile_id);
    if v_recup_stop is not null then
      if v_win_ps > v_recup_stop then
        return jsonb_build_object('created', false, 'path', 'usage_based',
          'reason', format('recuperative coverage ended %s — period %s..%s is entirely past the 90-day cap',
                           v_recup_stop, v_win_ps, v_pe),
          'recup_stop_date', to_char(v_recup_stop, 'YYYY-MM-DD'));
      end if;
      v_win_pe := least(v_win_pe, v_recup_stop);
    end if;

    v_segments := derive_usage_based_segments(v_win_ps, v_win_pe, v_assignments, null, null, null);

    for seg in select value from jsonb_array_elements(v_segments) as value loop
      if (seg->>'llc_id') is null then continue; end if;
      v_seg_ps := (seg->>'period_start')::date; v_seg_pe := (seg->>'period_end')::date;
      v_seg_days := (seg->>'days')::int; v_seg_fac := (seg->>'facility_id')::uuid;
      v_seg_llc := seg->>'llc_id'; v_seg_facname := seg->>'facility_name';
      v_real := v_real + 1;
      if exists (select 1 from accounting_invoice where billing_profile_id = p_profile_id and status <> 'void'
                 and period_start = v_seg_ps and period_end = v_seg_pe) then
        v_covered := v_covered + 1; continue;
      end if;
      if v_prorate then
        v_hold := apply_hold_adjustment(v_seg_ps, v_seg_pe, v_seg_days, v_holds, v_holdtype, v_daily);
      else
        v_hold := jsonb_build_object('adjusted_amount', round(v_daily * v_seg_days, 2), 'adjusted_days', v_seg_days, 'was_adjusted', false);
      end if;
      v_amount := (v_hold->>'adjusted_amount')::numeric;
      v_adjdays := (v_hold->>'adjusted_days')::numeric;
      v_was := (v_hold->>'was_adjusted')::boolean;
      -- OVERLAP GUARD (new): the exact-period check above only catches an identical period. A segment
      -- that shares a day with ANY other live invoice on this profile would bill those days twice.
      -- Do not create it; raise one alert; leave next_invoice_date where it is (see v_created + v_covered below).
      if public.invoice_period_overlap(p_profile_id, null, v_seg_ps, v_seg_pe) then
        v_overlap := v_overlap + 1;
        v_blocked := v_blocked || jsonb_build_object('period_start', to_char(v_seg_ps,'YYYY-MM-DD'),
          'period_end', to_char(v_seg_pe,'YYYY-MM-DD'), 'would_be_amount', v_amount,
          'alert_id', public.invoice_overlap_alert_raise(p_profile_id, prof.resident_id, v_seg_fac, v_seg_llc,
                        v_seg_ps, v_seg_pe, v_amount, 'monthly invoice', al.alias));
        continue;
      end if;
      v_email := nullif(coalesce(prof.billing_contact_email, prof.payer_email, al.invoice_email, res.responsible_party_email, ''), '');
      if al.requires_manual_portal_upload or al.manual_only then v_delivery_status := 'portal_required'; v_email := null; v_sched := null;
      elsif v_email is not null then v_delivery_status := 'queued'; v_sched := now() + interval '15 minutes';
      else v_delivery_status := 'manual_delivery_required'; v_sched := null; end if;
      v_number := claim_invoice_number(v_seg_llc, extract(year from v_run)::int);
      insert into accounting_invoice (llc_id, facility_id, resident_id, billing_profile_id, payer_alias_id,
        number, date, due_date, period_start, period_end, subtotal, tax, total, balance, amount_paid,
        status, invoice_type, delivery_status, delivery_email, scheduled_send_at, notes, last_edited_at)
      values (v_seg_llc, v_seg_fac, prof.resident_id, p_profile_id, prof.payer_alias_id,
        v_number, v_run, v_due, v_seg_ps, v_seg_pe, v_amount, 0, v_amount, v_amount, 0,
        'open', 'standard', v_delivery_status, v_email, v_sched,
        format('Auto-generated %s invoice — %s | %s to %s | %s%s', v_freq, al.alias, v_seg_ps, v_seg_pe,
               case when v_was then format('%s/%sd (hold-adj)', v_adjdays, v_seg_days) else format('%sd', v_seg_days) end,
               case when prof.rate_type='daily' then format(' @ $%s/d', to_char(v_daily,'FM999990.00')) else '' end),
        now()) returning id into v_inv_id;
      v_disp := regexp_replace(coalesce(v_seg_facname, ''), '^#\d+\s*', '');
      insert into invoice_line_item (invoice_id, resident_id, description, charge_type, quantity, unit_price, amount, period_start, period_end)
      values (v_inv_id, prof.resident_id,
        format('%s–%s | %s | %s', v_seg_ps, v_seg_pe, v_disp,
               case when v_was then format('%s/%sd (hold-adj)', v_adjdays, v_seg_days) else format('%sd', v_seg_days) end),
        'room_and_board', case when v_was then v_adjdays else v_seg_days end, round(v_daily,2), v_amount, v_seg_ps, v_seg_pe);
      perform apply_held_cash_to_invoice(v_inv_id);
      v_created := v_created + 1;
      v_out := v_out || jsonb_build_object('invoice_number', v_number, 'llc_id', v_seg_llc, 'facility', v_seg_facname,
        'period_start', to_char(v_seg_ps,'YYYY-MM-DD'), 'period_end', to_char(v_seg_pe,'YYYY-MM-DD'),
        'days', v_seg_days, 'billed_days', v_adjdays, 'amount', v_amount, 'hold_adjusted', v_was);
    end loop;

    if v_real > 0 and (v_created + v_covered) = v_real then
      v_next := advance_next_invoice_date(prof.next_invoice_date, v_freq, v_is_reverse, v_anchor_date);
      update billing_profile set next_invoice_date = v_next where id = p_profile_id;
    end if;

    return jsonb_build_object('created', v_created > 0, 'path', 'usage_based',
      'period', format('%s → %s', v_ps, v_pe), 'segments_total', v_real,
      'invoices_created', v_created, 'invoices_preexisting', v_covered,
      'invoices_overlap_skipped', v_overlap, 'overlap_blocked', v_blocked,
      'invoices', v_out, 'next_invoice_date', case when v_next is not null then to_char(v_next,'YYYY-MM-DD') else to_char(prof.next_invoice_date,'YYYY-MM-DD') end);
  end if;

  return jsonb_build_object('created', false, 'reason', format('unsupported billing_type: %s', al.billing_type));
end; $function$;

create or replace function public.billing_profile_lapse_last_owed_day(p_profile_id uuid)
 returns date
 language sql
 stable security definer
 set search_path = public, pg_temp
as $$
  -- The last day MasterCare still owes on a profile that is paused for an insurance lapse:
  -- the day before billing was paused (Pacific). NULL when the profile is not a MasterCare
  -- profile, is not paused (billing_active or recurring_enabled still on), or the resident
  -- has no lapse that paused billing. Lapses paused before 2026-12-16 have no
  -- billing_paused_at; under the rules then, billing paused when the lapse was saved.
  select (max(coalesce(e.billing_paused_at, e.created_date)) at time zone 'America/Los_Angeles')::date - 1
    from public.billing_profile bp
    join public.payer_alias pa on pa.id = bp.payer_alias_id
    join public.coverage_lapse_event e
      on e.resident_id = bp.resident_id::text
     and e.paused_billing
   where bp.id = p_profile_id
     and pa.canonical in ('mastercare_long_term', 'mastercare_recuperative')
     and not coalesce(bp.billing_active, false)
     and not coalesce(bp.recurring_enabled, false)
     and (auth.uid() is null or public.can_write_billing_data());
$$;

CREATE OR REPLACE FUNCTION public.discharge_resident(p_resident_id uuid, p_discharge_date date, p_discharge_type text DEFAULT 'discharged'::text, p_bill_through date DEFAULT NULL::date, p_reason text DEFAULT NULL::text)
 RETURNS jsonb
 LANGUAGE plpgsql
AS $function$
declare
  res resident%rowtype; prof billing_profile%rowtype; v_al payer_alias%rowtype;
  v_bill_through date; v_status text; v_last_billed date; v_period_start date;
  v_month date; v_slice_start date; v_slice_end date; v_inv jsonb;
  v_invoices jsonb := '[]'::jsonb; v_skipped jsonb := '[]'::jsonb;
  v_profiles_off int := 0; v_assign_closed int := 0; v_beds_freed int := 0;
  v_holds_closed int := 0; v_alerts_resolved int := 0; v_hold_end timestamptz;
  -- lapse pause (20261227064500): last day MasterCare still owes on a profile paused for an insurance lapse
  v_lapse_cut date; v_owed_through date;
begin
  if p_resident_id is null or p_discharge_date is null then
    return jsonb_build_object('success',false,'reason','resident_id and discharge_date required'); end if;
  select * into res from resident where id = p_resident_id;
  if not found then return jsonb_build_object('success',false,'reason','resident not found'); end if;
  v_bill_through := coalesce(p_bill_through, p_discharge_date);
  v_status := case when lower(coalesce(p_discharge_type,'')) like '%deceas%' then 'deceased' else 'discharged' end;

  for prof in select * from billing_profile where resident_id = p_resident_id and status='active' loop
    select * into v_al from payer_alias where id = prof.payer_alias_id;
    if coalesce(prof.rate_amount,0) <= 0 then
      v_skipped := v_skipped || jsonb_build_object('payer',prof.payer_name,'reason','zero-rate (Charity/Subsidy)');
    elsif coalesce(v_al.manual_only,false) then
      v_skipped := v_skipped || jsonb_build_object('payer',prof.payer_name,'reason','manual_only payer');
    elsif coalesce(v_al.billing_type,'')='calendar_based' or coalesce(v_al.prepaid,false) then
      v_skipped := v_skipped || jsonb_build_object('payer',prof.payer_name,'reason','calendar_based/prepaid — billed in advance');
    else
      select max(period_end) into v_last_billed from accounting_invoice
        where billing_profile_id=prof.id and status<>'void' and period_end is not null;
      v_period_start := coalesce(v_last_billed + 1, prof.start_date);
      if prof.start_date is not null and v_period_start < prof.start_date then v_period_start := prof.start_date; end if;
      v_lapse_cut := public.billing_profile_lapse_last_owed_day(prof.id);
      v_owed_through := case when v_lapse_cut is not null and v_lapse_cut < v_bill_through then v_lapse_cut else v_bill_through end;
      if v_lapse_cut is not null and v_period_start is not null and v_period_start > v_owed_through then
        v_skipped := v_skipped || jsonb_build_object('payer',prof.payer_name,'reason',
          format('billing paused for insurance lapse; nothing owed (MasterCare billed through %s)', to_char(v_period_start - 1,'YYYY-MM-DD')),
          'lapse_owed_through',to_char(v_lapse_cut,'YYYY-MM-DD'));
      elsif v_period_start is not null and v_period_start <= v_owed_through then
        v_month := date_trunc('month',v_period_start)::date;
        while v_month <= v_owed_through loop
          v_slice_start := greatest(v_period_start, v_month);
          v_slice_end   := least(v_owed_through, (v_month + interval '1 month - 1 day')::date);
          if v_slice_start <= v_slice_end then
            v_inv := generate_discharge_final_invoice(prof.id, v_slice_start, v_slice_end, p_discharge_type, (now() at time zone 'America/Los_Angeles')::date, p_discharge_date);
            v_invoices := v_invoices || jsonb_build_object('payer',prof.payer_name,'result',v_inv)
                          || case when v_owed_through < v_bill_through
                                  then jsonb_build_object('lapse_owed_through',to_char(v_owed_through,'YYYY-MM-DD')) else '{}'::jsonb end;
          end if;
          v_month := (v_month + interval '1 month')::date;
        end loop;
      else
        v_skipped := v_skipped || jsonb_build_object('payer',prof.payer_name,'reason','nothing unbilled through bill_through');
      end if;
    end if;
  end loop;

  update bed set status='vacant', updated_at=now()
   where id in (select bed_id from assignment where resident_id=p_resident_id and status='active');
  get diagnostics v_beds_freed = row_count;
  update assignment set end_date=p_discharge_date, status='completed', updated_at=now()
   where resident_id=p_resident_id and status='active';
  get diagnostics v_assign_closed = row_count;
  update billing_profile set billing_active=false, status='inactive', end_date=p_discharge_date
   where resident_id=p_resident_id and status='active';
  get diagnostics v_profiles_off = row_count;
  update resident set status=v_status,
                      discharge_date=p_discharge_date,
                      discharge_type=p_discharge_type,
                      discharge_reason=p_reason
   where id=p_resident_id;

  -- ADDED: close any open hold. Last covered day = discharge date, end of day Pacific.
  v_hold_end := ((p_discharge_date + 1)::timestamp at time zone 'America/Los_Angeles') - interval '1 second';
  update resident_hold_event h
     set status     = 'closed',
         hold_end   = greatest(v_hold_end, h.hold_start),
         return_notes = concat_ws(' | ', nullif(h.return_notes,''),
                        'Auto-closed by discharge ('||v_status||') effective '||to_char(p_discharge_date,'YYYY-MM-DD')),
         updated_at = now()
   where h.resident_id = p_resident_id
     and h.status = 'active';
  get diagnostics v_holds_closed = row_count;

  -- ADDED: resolve any open alerts for this resident.
  update system_alert
     set resolved_at    = now(),
         resolved_by    = 'auto_discharge',
         resolved_notes = 'Auto-resolved: resident '||v_status||' effective '||to_char(p_discharge_date,'YYYY-MM-DD'),
         updated_at     = now()
   where resident_id = p_resident_id
     and resolved_at is null;
  get diagnostics v_alerts_resolved = row_count;

  return jsonb_build_object('success',true,'resident_id',p_resident_id,
    'discharge_date',to_char(p_discharge_date,'YYYY-MM-DD'),'bill_through',to_char(v_bill_through,'YYYY-MM-DD'),
    'status_set',v_status,'reason',p_reason,'assignments_closed',v_assign_closed,
    'beds_freed',v_beds_freed,'profiles_deactivated',v_profiles_off,
    'holds_closed',v_holds_closed,'alerts_resolved',v_alerts_resolved,
    'invoices',v_invoices,'skipped',v_skipped);
end; $function$;

CREATE OR REPLACE FUNCTION public.generate_transfer_final_invoice(p_resident_id uuid, p_old_facility_id uuid, p_transfer_date date, p_issue_date date DEFAULT CURRENT_DATE)
 RETURNS jsonb
 LANGUAGE plpgsql
AS $function$
declare
  res resident%rowtype; v_old_llc text; v_old_name text; v_new_name text; v_new_addr text;
  v_assign_start date; v_last_day date := p_transfer_date - 1;
  prof billing_profile%rowtype; al payer_alias%rowtype;
  v_cycle date; v_ps date; v_pe date; v_dim int; v_daily numeric;
  v_holds jsonb; v_hold jsonb; v_amount numeric; v_bd numeric; v_adj boolean;
  v_terms int; v_due date; v_email text; v_number text; v_inv_id uuid;
  v_gen jsonb := '[]'::jsonb; v_skip jsonb := '[]'::jsonb;
  -- overlap guard (new)
  v_mode text := public.transfer_invoice_delivery_mode();
  v_overlaps int := 0; v_alert_id uuid; v_blockers jsonb; v_blockers_txt text; v_msg text; v_msgs text := '';
  -- lapse pause (20261227064500): a profile paused for an insurance lapse is billed for its unbilled days
  -- at the old home through the last owed day, one invoice per month; every other profile is unchanged.
  v_lapse_cut date; v_last_billed date; v_ps0 date; v_pe0 date; v_next date;
begin
  select * into res from resident where id = p_resident_id;
  if not found then return jsonb_build_object('error','resident not found'); end if;
  select name, llc_id into v_old_name, v_old_llc from facility where id = p_old_facility_id;
  if v_old_llc is null then return jsonb_build_object('error','old facility not found or has no LLC'); end if;

  select regexp_replace(f.name,'^#\d+\s*',''), f.address into v_new_name, v_new_addr
  from assignment a join bed b on a.bed_id=b.id join room rm on b.room_id=rm.id join facility f on rm.facility_id=f.id
  where a.resident_id = p_resident_id and a.status='active' and f.id <> p_old_facility_id
  order by a.start_date desc limit 1;

  select min(a.start_date) into v_assign_start
  from assignment a join bed b on a.bed_id=b.id join room rm on b.room_id=rm.id
  where a.resident_id = p_resident_id and rm.facility_id = p_old_facility_id;
  if v_assign_start is null then
    return jsonb_build_object('success',true,'message','no prior assignment at old facility','invoices_generated',0); end if;

  select coalesce(jsonb_agg(jsonb_build_object(
    'hold_start', to_char(h.hold_start,'YYYY-MM-DD"T"HH24:MI:SSOF'),
    'hold_end', case when h.hold_end is not null then to_char(h.hold_end,'YYYY-MM-DD"T"HH24:MI:SSOF') else null end)),'[]'::jsonb)
  into v_holds from resident_hold_event h where h.resident_id = p_resident_id;

  for prof in select * from billing_profile where resident_id = p_resident_id and status='active' loop
    select * into al from payer_alias where id = prof.payer_alias_id;
    if not found then v_skip := v_skip || jsonb_build_object('payer_name',prof.payer_name,'reason','no payer alias'); continue; end if;
    if al.billing_type = 'calendar_based' then
      v_skip := v_skip || jsonb_build_object('payer_name',al.alias,'reason','calendar_based/prepaid — already billed in advance'); continue; end if;
    if al.billing_type <> 'usage_based' then
      v_skip := v_skip || jsonb_build_object('payer_name',al.alias,'reason',format('unsupported billing_type %s',al.billing_type)); continue; end if;

    if al.invoice_schedule in ('15th_and_last','semi_monthly') then
      v_cycle := case when extract(day from p_transfer_date) <= 15 then date_trunc('month',p_transfer_date)::date
                      else (date_trunc('month',p_transfer_date) + interval '15 days')::date end;
    else v_cycle := date_trunc('month',p_transfer_date)::date; end if;

    v_lapse_cut := public.billing_profile_lapse_last_owed_day(prof.id);
    if v_lapse_cut is null then
      v_ps0 := greatest(v_cycle, v_assign_start, coalesce(prof.start_date, date '1900-01-01'));
      v_pe0 := v_last_day;
    else
      select max(period_end) into v_last_billed from accounting_invoice
       where billing_profile_id = prof.id and status <> 'void' and period_end is not null
         and invoice_type is distinct from 'credit_memo' and not coalesce(is_soft_deleted, false);
      -- never reach back before the month billing was paused (older gaps are not this invoice's job)
      v_ps0 := greatest(coalesce(v_last_billed + 1, v_assign_start), v_assign_start, coalesce(prof.start_date, date '1900-01-01'),
                        date_trunc('month', v_lapse_cut)::date);
      v_pe0 := least(v_last_day, v_lapse_cut);
      if v_ps0 > v_pe0 then
        v_skip := v_skip || jsonb_build_object('payer_name',al.alias,'reason',
          format('billing paused for insurance lapse; nothing owed (MasterCare billed through %s)', to_char(v_ps0 - 1,'YYYY-MM-DD')),
          'lapse_owed_through',to_char(v_lapse_cut,'YYYY-MM-DD'));
        continue;
      end if;
    end if;
    if v_ps0 > v_pe0 then v_skip := v_skip || jsonb_build_object('payer_name',al.alias,'reason',format('invalid period %s > %s',v_ps0,v_pe0)); continue; end if;
    v_next := v_ps0;
    while v_next <= v_pe0 loop
    v_ps := v_next;
    v_pe := least(v_pe0, (date_trunc('month', v_next) + interval '1 month - 1 day')::date);
    v_next := v_pe + 1;
    if exists (select 1 from accounting_invoice where billing_profile_id=prof.id and payer_alias_id=al.id
               and facility_id=p_old_facility_id and period_start=v_ps and period_end=v_pe and status<>'void') then
      v_skip := v_skip || jsonb_build_object('payer_name',al.alias,'reason',format('duplicate — invoice exists for %s–%s',v_ps,v_pe)); continue; end if;

    v_dim := extract(day from (date_trunc('month',v_ps)+interval '1 month - 1 day'))::int;
    v_daily := case when prof.rate_type='daily' then prof.rate_amount else prof.rate_amount/v_dim end;
    v_hold := apply_transfer_hold_adjustment(v_ps, v_pe, v_holds, al.hold_adjustment_type, v_daily);
    v_amount := (v_hold->>'amount')::numeric; v_bd := (v_hold->>'billable_days')::numeric; v_adj := (v_hold->>'adjusted')::boolean;

    -- OVERLAP GUARD (new): any other invoice on this profile+payer that shares a day with
    -- this one means the days are already billed. Do not create, void or credit anything.
    if public.invoice_period_overlap(prof.id, al.id, v_ps, v_pe) then
      v_alert_id := public.invoice_overlap_alert_raise(prof.id, p_resident_id, p_old_facility_id, v_old_llc,
                      v_ps, v_pe, v_amount, 'transfer final invoice', al.alias);
      select coalesce(jsonb_agg(jsonb_build_object('invoice_number', o.invoice_number, 'period_start', o.period_start,
               'period_end', o.period_end, 'total', o.total, 'status', o.status) order by o.period_start, o.invoice_number), '[]'::jsonb),
             string_agg(format('%s (%s to %s, $%s)', o.invoice_number, o.period_start, o.period_end,
                               to_char(o.total, 'FM999999990.00')), '; ' order by o.period_start, o.invoice_number)
        into v_blockers, v_blockers_txt
        from public.invoice_period_overlaps(prof.id, al.id, v_ps, v_pe) o;
      v_msg := format('Final invoice NOT created for %s (%s to %s, $%s): those days are already on invoice %s. Nothing was voided or credited. Accounting has been alerted to review.',
                      al.alias, v_ps, v_pe, to_char(v_amount, 'FM999999990.00'), v_blockers_txt);
      v_overlaps := v_overlaps + 1;
      v_msgs := case when v_msgs = '' then v_msg else v_msgs || ' ' || v_msg end;
      v_skip := v_skip || jsonb_build_object('payer_name',al.alias,'reason',v_msg,'overlap',true,
        'would_be_period_start',to_char(v_ps,'YYYY-MM-DD'),'would_be_period_end',to_char(v_pe,'YYYY-MM-DD'),
        'would_be_amount',v_amount,'blocking_invoices',v_blockers,'alert_id',v_alert_id);
      continue;
    end if;

    v_terms := coalesce(al.payment_terms_days, case prof.pay_terms when 'due_on_receipt' then 0 when 'net_10' then 10 when 'net_15' then 15
         when 'net_30' then 30 when 'net_45' then 45 when 'net_60' then 60 when 'net_90' then 90 else 30 end);
    v_due := p_issue_date + v_terms;
    v_email := nullif(coalesce(prof.billing_contact_email, prof.payer_email, al.invoice_email, res.responsible_party_email, ''),'');

    v_number := claim_invoice_number(v_old_llc, extract(year from p_issue_date)::int);
    -- DELIVERY SETTING (new, see transfer_invoice_delivery_mode()): 'auto_send' is the unchanged behaviour.
    insert into accounting_invoice (llc_id, facility_id, resident_id, billing_profile_id, payer_alias_id,
      number, date, due_date, period_start, period_end, subtotal, tax, total, balance, amount_paid,
      status, invoice_type, delivery_status, delivery_email, scheduled_send_at, notes, last_edited_at)
    values (v_old_llc, p_old_facility_id, p_resident_id, prof.id, al.id,
      v_number, p_issue_date, v_due, v_ps, v_pe, v_amount, 0, v_amount, v_amount, 0,
      'open','standard', case when v_email is not null and v_mode = 'auto_send' then 'queued' else 'not_sent' end, v_email,
      case when v_email is not null and v_mode = 'auto_send' then now()+interval '15 minutes' else null end,
      format('Final invoice — resident relocated to %s on %s. %s | service %s to %s | %sd%s%s',
             coalesce(v_new_name,'another facility'),
             to_char(p_transfer_date,'MM/DD/YYYY'),
             al.alias, v_ps, v_pe, v_bd,
             case when prof.rate_type='daily' then format(' @ $%s/d', to_char(v_daily,'FM999990.00')) else '' end,
             case when v_adj then ' (hold-adjusted)' else '' end),
      now()) returning id into v_inv_id;

    insert into invoice_line_item (invoice_id, resident_id, description, charge_type, quantity, unit_price, amount, period_start, period_end)
    values (v_inv_id, p_resident_id,
      format('%s – %s | %s | relocated to %s on %s | %sd%s',
             v_ps, v_pe, al.alias, coalesce(v_new_name,'another facility'),
             to_char(p_transfer_date,'MM/DD/YYYY'), v_bd,
             case when prof.rate_type='daily' then format(' @ $%s/d', to_char(v_daily,'FM999990.00')) else '' end),
      'room_and_board', v_bd, round(v_daily,2), v_amount, v_ps, v_pe);

    v_gen := v_gen || jsonb_build_object('invoice_number',v_number,'payer_name',al.alias,
      'period_start',to_char(v_ps,'YYYY-MM-DD'),'period_end',to_char(v_pe,'YYYY-MM-DD'),
      'billable_days',v_bd,'amount',v_amount,'hold_adjusted',v_adj,'llc_id',v_old_llc,
      'relocated_to',v_new_name,'relocated_on',to_char(p_transfer_date,'MM/DD/YYYY'),
      'issue_date',to_char(p_issue_date,'YYYY-MM-DD'),'due_date',to_char(v_due,'YYYY-MM-DD'))
      || case when v_lapse_cut is not null then jsonb_build_object('lapse_owed_through',to_char(v_lapse_cut,'YYYY-MM-DD')) else '{}'::jsonb end;
    end loop;
  end loop;

  return jsonb_build_object('success',true,'resident_id',p_resident_id,'old_facility',v_old_name,
    'relocated_to',v_new_name,'old_llc_id',v_old_llc,'transfer_date',to_char(p_transfer_date,'YYYY-MM-DD'),
    'issue_date',to_char(p_issue_date,'YYYY-MM-DD'),
    'invoices_generated',jsonb_array_length(v_gen),'invoices_skipped',jsonb_array_length(v_skip),
    'invoices_overlap_skipped',v_overlaps,'message',case when v_overlaps > 0 then v_msgs else null end,
    'generated',v_gen,'skipped',v_skip);
end; $function$;

CREATE OR REPLACE FUNCTION public.advance_next_invoice_date(p_invoice_date date, p_freq text, p_is_reverse boolean, p_anchor_date date DEFAULT NULL::date)
 RETURNS date
 LANGUAGE plpgsql
 IMMUTABLE
AS $function$
declare v_d int := extract(day from p_invoice_date)::int;
        v_m int := extract(month from p_invoice_date)::int;
        v_y int := extract(year from p_invoice_date)::int;
        v_nm int; v_ny int; v_ld int;
begin
  if p_freq = '30_day' then return p_invoice_date + 30; end if;
  if not p_is_reverse then
    if p_freq = 'semi_monthly' then
      if v_d <= 15 then return make_date(v_y,v_m,1) + (v_d + 14); end if;
      v_nm := v_m+1; v_ny := v_y; if v_nm>12 then v_nm:=1; v_ny:=v_ny+1; end if;
      return make_date(v_ny,v_nm, v_d - 15);
    end if;
    v_nm := v_m+1; v_ny := v_y; if v_nm>12 then v_nm:=1; v_ny:=v_ny+1; end if;
    v_ld := extract(day from (make_date(v_ny,v_nm,1) + interval '1 month - 1 day'))::int;
    return make_date(v_ny,v_nm, least(v_d, v_ld));
  end if;
  if p_freq = 'semi_monthly' then
    if v_d = 15 then
      v_ld := extract(day from (make_date(v_y,v_m,1) + interval '1 month - 1 day'))::int;
      return make_date(v_y,v_m,v_ld);
    end if;
    v_nm := v_m+1; v_ny := v_y; if v_nm>12 then v_nm:=1; v_ny:=v_ny+1; end if;
    return make_date(v_ny,v_nm,15);
  end if;
  v_nm := v_m+1; v_ny := v_y; if v_nm>12 then v_nm:=1; v_ny:=v_ny+1; end if;
  v_ld := extract(day from (make_date(v_ny,v_nm,1) + interval '1 month - 1 day'))::int;
  return make_date(v_ny,v_nm,v_ld);
end; $function$;

CREATE OR REPLACE FUNCTION public.compute_billing_period(p_invoice_date date, p_freq text, p_is_reverse boolean, p_anchor_date date DEFAULT NULL::date)
 RETURNS jsonb
 LANGUAGE plpgsql
 IMMUTABLE
AS $function$
declare v_d int := extract(day from p_invoice_date)::int;
        v_m int := extract(month from p_invoice_date)::int;
        v_y int := extract(year from p_invoice_date)::int;
        v_nm int; v_ny int; v_ld int; v_ps date; v_pe date;
        v_anchor date; v_offset int; v_k int;
begin
  if p_freq = '30_day' then
    v_anchor := coalesce(p_anchor_date, p_invoice_date);
    v_offset := p_invoice_date - v_anchor;
    v_k := floor(v_offset::numeric / 30);
    v_ps := v_anchor + (30 * v_k);
    v_pe := v_ps + 29;
    return jsonb_build_object('period_start', to_char(v_ps,'YYYY-MM-DD'), 'period_end', to_char(v_pe,'YYYY-MM-DD'));
  end if;
  if not p_is_reverse then
    if p_freq = 'semi_monthly' then
      if v_d <= 15 then
        v_ld := extract(day from (make_date(v_y,v_m,1) + interval '1 month - 1 day'))::int;
        v_ps := make_date(v_y,v_m,16); v_pe := make_date(v_y,v_m,v_ld);
      else
        v_nm := v_m+1; v_ny := v_y; if v_nm>12 then v_nm:=1; v_ny:=v_ny+1; end if;
        v_ps := make_date(v_ny,v_nm,1); v_pe := make_date(v_ny,v_nm,15);
      end if;
    else
      v_nm := v_m+1; v_ny := v_y; if v_nm>12 then v_nm:=1; v_ny:=v_ny+1; end if;
      v_ld := extract(day from (make_date(v_ny,v_nm,1) + interval '1 month - 1 day'))::int;
      v_ps := make_date(v_ny,v_nm,1); v_pe := make_date(v_ny,v_nm,v_ld);
    end if;
  else
    v_pe := p_invoice_date;
    if p_freq = 'semi_monthly' then
      v_ps := case when v_d <= 15 then make_date(v_y,v_m,1) else make_date(v_y,v_m,16) end;
    else
      v_ps := make_date(v_y,v_m,1);
    end if;
  end if;
  return jsonb_build_object('period_start', to_char(v_ps,'YYYY-MM-DD'), 'period_end', to_char(v_pe,'YYYY-MM-DD'));
end; $function$;
