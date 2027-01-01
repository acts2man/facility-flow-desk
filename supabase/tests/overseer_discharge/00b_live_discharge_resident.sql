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
end; $function$
;
grant execute on function public.discharge_resident(uuid, date, text, date, text) to authenticated;
