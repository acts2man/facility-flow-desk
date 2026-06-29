CREATE OR REPLACE FUNCTION public.generate_discharge_final_invoice(p_profile_id uuid, p_period_start date, p_period_end date, p_discharge_status text DEFAULT 'discharged'::text, p_run_date date DEFAULT NULL::date, p_discharge_date date DEFAULT NULL::date)
 RETURNS jsonb
 LANGUAGE plpgsql
AS $function$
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
  if exists (select 1 from accounting_invoice where billing_profile_id=p_profile_id and status<>'void'
             and period_start is not null and period_end is not null and period_start<=p_period_end and period_end>=p_period_start) then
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
end; $function$
