-- Rollback of 20261230010600_hospital_pause_and_payer_invoice_form.sql.
-- Puts back the four live function bodies read 2026-12-29 and removes the payer. Refuses while anything is billed to it.
begin;
do $$
begin
  if exists (select 1 from public.billing_profile b join public.payer_alias a on a.id = b.payer_alias_id where a.canonical = 'a_voice_for_seniors')
     or exists (select 1 from public.accounting_invoice i join public.payer_alias a on a.id = i.payer_alias_id where a.canonical = 'a_voice_for_seniors') then
    raise exception 'A Voice for Seniors has billing profiles or invoices; move them first';
  end if;
end $$;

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

delete from public.accounting_customer where id = 'c1c9d0de-6f0b-4b52-9d7d-3f1f6a2e5b72';
delete from public.payer_alias where id = 'c1c9d0de-6f0b-4b52-9d7d-3f1f6a2e5b71';
update public.system_alert set resolved_at = now(), resolved_by = 'System', resolved_notes = 'Check removed.', updated_at = now()
 where alert_type = 'hospital_days_after_bill' and resolved_at is null;
drop trigger if exists trg_hospital_hold_billed_period_alert on public.resident_hold_event;
drop function if exists public.hospital_hold_billed_period_alert();
drop function if exists public.payer_invoice_form_data(uuid);
drop function if exists public.resident_hold_days_json(uuid);
drop function if exists public.hospital_unpaid_days(date, date, jsonb);
drop function if exists public.hospital_stays(jsonb);
alter table public.payer_alias drop column if exists invoice_cc_emails;
alter table public.payer_alias drop column if exists invoice_form_template;
commit;
