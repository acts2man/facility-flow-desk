-- Final MasterCare bill after an insurance-lapse pause (owner decision 2026-12-26).
--
-- Rule: when a resident whose MasterCare billing was paused for an insurance lapse
-- ("Pause billing now", coverage_lapse_pause_billing) is discharged or moves to another
-- home, the final bill covers only days MasterCare still owes: unbilled days up to the
-- day before billing was paused. If every owed day is already billed, no final bill is
-- made and the skip says so.
--
-- Before this, discharge_resident() looped over every status='active' profile and billed
-- from the last invoice through the discharge date, including every paused day; the
-- transfer final invoice billed the transfer month whether or not it was paused.
--
-- Changes (bodies are the live ones read 2026-12-26, md5 60b9c559... / 2ea143a4...,
-- plus only the lines marked "lapse pause"):
--   * new public.billing_profile_lapse_last_owed_day(profile) -> date or null
--   * discharge_resident(): bill through least(bill_through, last owed day)
--   * generate_transfer_final_invoice(): for a lapse-paused profile, bill its unbilled days
--     at the old home from the day after its last invoice through least(transfer day - 1,
--     last owed day), one invoice per calendar month. Every other profile: one slice,
--     exactly as before.
-- Nothing is backfilled and no existing invoice is touched.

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

revoke all on function public.billing_profile_lapse_last_owed_day(uuid) from public, anon;
grant execute on function public.billing_profile_lapse_last_owed_day(uuid) to authenticated, service_role;

comment on function public.billing_profile_lapse_last_owed_day(uuid) is
  'Last day MasterCare owes on a lapse-paused profile (day before the pause, Pacific); NULL if not lapse-paused. Used by discharge and transfer final invoices.';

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
end; $function$
;

