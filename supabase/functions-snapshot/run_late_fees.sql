CREATE OR REPLACE FUNCTION public.run_late_fees(p_run_date date DEFAULT NULL::date)
 RETURNS jsonb
 LANGUAGE plpgsql
AS $function$
declare
  v_run date := coalesce(p_run_date, (now() at time zone 'America/Los_Angeles')::date);
  inv record; prof billing_profile%rowtype;
  v_grace int; v_fee numeric; v_cutoff date;
  v_applied int := 0; v_skipped int := 0; v_out jsonb := '[]'::jsonb;
begin
  for inv in
    select * from accounting_invoice
    where status in ('open','overdue') and coalesce(late_fee_applied, false) = false
      and due_date is not null and billing_profile_id is not null
  loop
    select * into prof from billing_profile where id = inv.billing_profile_id;
    if not found or not coalesce(prof.late_fee_enabled, false) then v_skipped := v_skipped + 1; continue; end if;

    v_grace := coalesce(prof.grace_period_days, 5);
    v_fee := coalesce(prof.late_fee_amount, 100);
    v_cutoff := inv.due_date + v_grace;
    if v_run <= v_cutoff then v_skipped := v_skipped + 1; continue; end if;  -- grace not elapsed

    insert into invoice_line_item (invoice_id, resident_id, description, charge_type, quantity, unit_price, amount, period_start, period_end)
    values (inv.id, inv.resident_id, 'Late Fee', 'other', 1, v_fee, v_fee, inv.period_start, inv.period_end);

    update accounting_invoice set
      subtotal = coalesce(subtotal, 0) + v_fee,
      total    = coalesce(total, 0) + v_fee,
      balance  = coalesce(balance, 0) + v_fee,
      late_fee_applied = true,
      delivery_status = 'queued',
      scheduled_send_at = now() + interval '15 minutes',
      last_edited_at = now()
    where id = inv.id;

    v_applied := v_applied + 1;
    v_out := v_out || jsonb_build_object('invoice_number', inv.number, 'late_fee', v_fee, 'new_total', coalesce(inv.total,0) + v_fee);
  end loop;

  return jsonb_build_object('run_date', to_char(v_run,'YYYY-MM-DD'), 'applied', v_applied, 'skipped', v_skipped, 'details', v_out);
end; $function$
