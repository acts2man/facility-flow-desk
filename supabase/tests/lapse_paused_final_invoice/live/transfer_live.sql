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

    v_ps := greatest(v_cycle, v_assign_start, coalesce(prof.start_date, date '1900-01-01'));
    v_pe := v_last_day;
    if v_ps > v_pe then v_skip := v_skip || jsonb_build_object('payer_name',al.alias,'reason',format('invalid period %s > %s',v_ps,v_pe)); continue; end if;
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
      'issue_date',to_char(p_issue_date,'YYYY-MM-DD'),'due_date',to_char(v_due,'YYYY-MM-DD'));
  end loop;

  return jsonb_build_object('success',true,'resident_id',p_resident_id,'old_facility',v_old_name,
    'relocated_to',v_new_name,'old_llc_id',v_old_llc,'transfer_date',to_char(p_transfer_date,'YYYY-MM-DD'),
    'issue_date',to_char(p_issue_date,'YYYY-MM-DD'),
    'invoices_generated',jsonb_array_length(v_gen),'invoices_skipped',jsonb_array_length(v_skip),
    'invoices_overlap_skipped',v_overlaps,'message',case when v_overlaps > 0 then v_msgs else null end,
    'generated',v_gen,'skipped',v_skip);
end; $function$
;
