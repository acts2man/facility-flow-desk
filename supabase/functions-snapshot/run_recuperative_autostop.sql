CREATE OR REPLACE FUNCTION public.run_recuperative_autostop(p_run_date date DEFAULT NULL::date)
 RETURNS jsonb
 LANGUAGE plpgsql
AS $function$
declare
  v_run date := coalesce(p_run_date, (now() at time zone 'America/Los_Angeles')::date);
  r record; prof billing_profile%rowtype; al payer_alias%rowtype; res resident%rowtype;
  v_earliest date; v_days int; v_day90 date; v_last_end date;
  v_ub_start date; v_ub_end date; v_ub_days int;
  v_fac_id uuid; v_fac_name text; v_llc text; v_daily numeric;
  v_holds jsonb; v_hold jsonb; v_amount numeric; v_adjdays numeric; v_was boolean;
  v_terms int; v_due date; v_email text; v_number text; v_inv_id uuid; v_final_num text;
  v_processed int := 0; v_invoiced int := 0; v_out jsonb := '[]'::jsonb;
begin
  for r in
    select distinct resident_id from billing_profile where status = 'active' and billing_type = 'recuperative'
  loop
    select min(coalesce(recoup_start_date, start_date)) into v_earliest
    from billing_profile
    where resident_id = r.resident_id and billing_type = 'recuperative'
      and coalesce(recoup_start_date, start_date) is not null;
    if v_earliest is null then continue; end if;

    v_days := (v_run - v_earliest) + 1;
    if v_days < 90 then continue; end if;

    select * into prof from billing_profile
    where resident_id = r.resident_id and billing_type = 'recuperative' and status = 'active'
    order by coalesce(recoup_start_date, start_date) asc, id asc limit 1;
    select * into al from payer_alias where id = prof.payer_alias_id;
    select * into res from resident where id = r.resident_id;
    v_day90 := v_earliest + 89;
    v_final_num := null; v_amount := null;

    select max(period_end) into v_last_end from accounting_invoice
    where billing_profile_id = prof.id and status <> 'void' and period_end is not null;

    if v_last_end is not null and v_last_end < v_day90 then
      v_ub_start := v_last_end + 1; v_ub_end := v_day90; v_ub_days := (v_ub_end - v_ub_start) + 1;
      if v_ub_days > 0 and not exists (
           select 1 from accounting_invoice where billing_profile_id = prof.id
           and period_start = v_ub_start and period_end = v_ub_end and status <> 'void') then

        select f.id, f.name, f.llc_id into v_fac_id, v_fac_name, v_llc from facility f where f.id = res.assigned_facility_id;
        if v_fac_id is null then
          select f.id, f.name, f.llc_id into v_fac_id, v_fac_name, v_llc
          from assignment a join bed b on a.bed_id=b.id join room rm on b.room_id=rm.id join facility f on rm.facility_id=f.id
          where a.resident_id = prof.resident_id and a.start_date <= v_ub_end and (a.end_date is null or a.end_date >= v_ub_start)
          order by a.start_date desc limit 1;
        end if;

        if v_llc is not null then
          v_daily := case when prof.rate_type = 'daily' then prof.rate_amount else prof.rate_amount / 30 end;
          select coalesce(jsonb_agg(jsonb_build_object(
            'hold_start', to_char(h.hold_start at time zone 'America/Los_Angeles','YYYY-MM-DD"T"HH24:MI:SS'),
            'hold_end', case when h.hold_end is not null then to_char(h.hold_end at time zone 'America/Los_Angeles','YYYY-MM-DD"T"HH24:MI:SS') else null end,
            'hold_reason', h.hold_reason)), '[]'::jsonb)
          into v_holds from resident_hold_event h where h.resident_id = prof.resident_id and h.status in ('active','returned');

          v_hold := apply_hold_adjustment(v_ub_start, v_ub_end, v_ub_days, v_holds, coalesce(al.hold_adjustment_type,'none'), v_daily);
          v_amount := (v_hold->>'adjusted_amount')::numeric; v_adjdays := (v_hold->>'adjusted_days')::numeric; v_was := (v_hold->>'was_adjusted')::boolean;

          v_terms := coalesce(al.payment_terms_days,
            case prof.pay_terms when 'due_on_receipt' then 0 when 'net_10' then 10 when 'net_15' then 15
                 when 'net_30' then 30 when 'net_45' then 45 when 'net_60' then 60 when 'net_90' then 90 else 30 end);
          v_due := v_run + v_terms;
          v_email := nullif(coalesce(prof.billing_contact_email, prof.payer_email, al.invoice_email, res.responsible_party_email, ''), '');

          v_number := claim_invoice_number(v_llc, extract(year from v_run)::int);
          insert into accounting_invoice (llc_id, facility_id, resident_id, billing_profile_id, payer_alias_id,
            number, date, due_date, period_start, period_end, subtotal, tax, total, balance, amount_paid,
            status, invoice_type, delivery_status, delivery_email, scheduled_send_at, notes, last_edited_at)
          values (v_llc, v_fac_id, prof.resident_id, prof.id, prof.payer_alias_id,
            v_number, v_run, v_due, v_ub_start, v_ub_end, v_amount, 0, v_amount, v_amount, 0,
            'open', 'standard', case when v_email is not null then 'queued' else 'not_sent' end, v_email,
            case when v_email is not null then now() + interval '15 minutes' else null end,
            format('Final invoice — Recuperative auto-stop at Day 90 — %s%s',
                   case when v_was then format('%s/%sd (hold-adj)', v_adjdays, v_ub_days) else format('%sd', v_ub_days) end,
                   case when prof.rate_type='daily' then format(' @ $%s/d', to_char(v_daily,'FM999990.00')) else '' end),
            now()) returning id into v_inv_id;

          insert into invoice_line_item (invoice_id, resident_id, description, charge_type, quantity, unit_price, amount, period_start, period_end)
          values (v_inv_id, prof.resident_id,
            format('%s–%s | Recuperative Day-90 final | %s', v_ub_start, v_ub_end,
                   case when v_was then format('%sd', v_adjdays) else format('%sd', v_ub_days) end),
            'room_and_board', case when v_was then v_adjdays else v_ub_days end, round(v_daily,2), v_amount, v_ub_start, v_ub_end);

          v_invoiced := v_invoiced + 1; v_final_num := v_number;
        end if;
      end if;
    end if;

    update billing_profile set billing_active = false, recurring_enabled = false, status = 'ended', end_date = v_day90
    where id = prof.id;
    v_processed := v_processed + 1;
    v_out := v_out || jsonb_build_object('resident', res.first_name || ' ' || res.last_name, 'days_used', v_days,
      'day90', to_char(v_day90,'YYYY-MM-DD'), 'final_invoice', v_final_num, 'final_amount', v_amount, 'profile_status', 'ended');
  end loop;

  return jsonb_build_object('run_date', to_char(v_run,'YYYY-MM-DD'), 'processed', v_processed,
    'final_invoices', v_invoiced, 'results', v_out);
end; $function$
