CREATE OR REPLACE FUNCTION public.generate_loa_invoice(p_profile_id uuid, p_invoice_number integer, p_run_date date DEFAULT NULL::date)
 RETURNS jsonb
 LANGUAGE plpgsql
AS $function$
declare
  v_run date := coalesce(p_run_date, (now() at time zone 'America/Los_Angeles')::date);
  prof billing_profile%rowtype; al payer_alias%rowtype; res resident%rowtype;
  v_canon text; v_max int; v_gen int;
  v_ps date; v_pe date; v_amount numeric; v_terms int; v_due date;
  v_fac_id uuid; v_fac_name text; v_llc text; v_disp text;
  v_delivery_status text; v_email text; v_sched timestamptz;
  v_notes text; v_approver text; v_po text; v_po_note text;
  v_number text; v_inv_id uuid; v_new_count int; v_new_nid date;
begin
  select * into prof from billing_profile where id = p_profile_id;
  if not found then return jsonb_build_object('created', false, 'reason', 'profile not found'); end if;
  select * into al from payer_alias where id = prof.payer_alias_id;
  if not found then return jsonb_build_object('created', false, 'reason', 'payer_alias not found'); end if;
  select * into res from resident where id = prof.resident_id;
  v_canon := al.canonical;
  v_max := coalesce(prof.max_invoices, al.max_invoices, 2);
  v_gen := coalesce(prof.invoices_generated, 0);

  -- LOA expiration guard.
  if prof.authorization_exp_date is not null and v_run > prof.authorization_exp_date then
    return jsonb_build_object('created', false, 'reason', format('LOA expired on %s — renew to resume', prof.authorization_exp_date)); end if;

  -- Invoice 2 hold deferral.
  if p_invoice_number = 2 and coalesce(prof.hold_services, false)
     and exists (select 1 from resident_hold_event where resident_id = prof.resident_id and status = 'active') then
    return jsonb_build_object('created', false, 'reason', 'active hold — Invoice 2 deferred, will retry'); end if;

  -- Periods anchored to move-in.
  if p_invoice_number = 1 then v_ps := prof.start_date; v_pe := prof.start_date + 29;
  else v_ps := prof.start_date + 30; v_pe := prof.start_date + 59; end if;

  -- Idempotency.
  if exists (select 1 from accounting_invoice where billing_profile_id = p_profile_id
             and period_start = v_ps and period_end = v_pe and status <> 'void') then
    return jsonb_build_object('created', false, 'reason', format('invoice already exists for %s–%s', v_ps, v_pe)); end if;

  v_amount := prof.rate_amount;
  v_terms := coalesce(al.payment_terms_days, 30);
  v_due := v_run + v_terms;

  -- Facility: assignment active on period_start, else earliest assignment, else resident.assigned_facility_id.
  select f.id, f.name, f.llc_id into v_fac_id, v_fac_name, v_llc
  from assignment a join bed b on a.bed_id=b.id join room rm on b.room_id=rm.id join facility f on rm.facility_id=f.id
  where a.resident_id = prof.resident_id and a.start_date <= v_ps and (a.end_date is null or a.end_date >= v_ps)
  order by a.start_date desc limit 1;
  if v_fac_id is null then
    select f.id, f.name, f.llc_id into v_fac_id, v_fac_name, v_llc
    from assignment a join bed b on a.bed_id=b.id join room rm on b.room_id=rm.id join facility f on rm.facility_id=f.id
    where a.resident_id = prof.resident_id order by a.start_date asc limit 1;
  end if;
  if v_fac_id is null then
    select f.id, f.name, f.llc_id into v_fac_id, v_fac_name, v_llc from facility f where f.id = res.assigned_facility_id;
  end if;
  if v_fac_id is null then return jsonb_build_object('created', false, 'reason', 'cannot resolve facility'); end if;
  if v_llc is null then return jsonb_build_object('created', false, 'reason', 'cannot resolve LLC'); end if;

  v_disp := regexp_replace(coalesce(v_fac_name, ''), '^#\d+\s*', '');

  -- Delivery + notes by payer.
  if v_canon = 'sutter' then
    v_email := 'S3vendorinvoices@sutterhealth.org';
    v_delivery_status := 'queued'; v_sched := now() + interval '15 minutes';
    v_approver := coalesce(nullif(btrim(prof.approver_name), ''), 'Valentino Walker');
    v_po := nullif(btrim(prof.purchase_order_number), '');
    v_po_note := case when v_po is not null then format(' | PO: %s', v_po) else '' end;
    v_notes := format('Sutter LOA Invoice %s of %s — %s | %s to %s | Flat rate $%s | Approver: %s%s',
                      p_invoice_number, v_max, v_disp, v_ps, v_pe, to_char(v_amount,'FM999990.00'), v_approver, v_po_note);
  else
    v_email := nullif(coalesce(prof.billing_contact_email, prof.payer_email, ''), '');
    v_delivery_status := 'portal_required'; v_sched := null;
    v_notes := format('Kaiser LOA Invoice %s of %s — %s | %s to %s | Flat rate $%s',
                      p_invoice_number, v_max, v_disp, v_ps, v_pe, to_char(v_amount,'FM999990.00'));
  end if;

  v_number := claim_invoice_number(v_llc, extract(year from v_run)::int);
  insert into accounting_invoice (llc_id, facility_id, resident_id, billing_profile_id, payer_alias_id,
    number, date, due_date, period_start, period_end, subtotal, tax, total, balance, amount_paid,
    status, invoice_type, delivery_status, delivery_email, scheduled_send_at, notes, last_edited_at)
  values (v_llc, v_fac_id, prof.resident_id, p_profile_id, prof.payer_alias_id,
    v_number, v_run, v_due, v_ps, v_pe, v_amount, 0, v_amount, v_amount, 0,
    'open', 'standard', v_delivery_status, v_email, v_sched, v_notes, now())
  returning id into v_inv_id;

  insert into invoice_line_item (invoice_id, resident_id, description, charge_type, quantity, unit_price, amount, period_start, period_end)
  values (v_inv_id, prof.resident_id,
    format('%s LOA Invoice %s — %s | %s–%s | Flat rate', initcap(v_canon), p_invoice_number, v_disp, v_ps, v_pe),
    'room_and_board', 1, v_amount, v_amount, v_ps, v_pe);

  v_new_count := v_gen + 1;
  update billing_profile set
    invoices_generated = v_new_count,
    next_invoice_date = case when p_invoice_number = 1 then prof.start_date + 30 else prof.next_invoice_date end,
    billing_active = case when p_invoice_number = 2 then false else prof.billing_active end
  where id = p_profile_id;

  return jsonb_build_object('created', true, 'path', 'loa', 'canonical', v_canon, 'loa_invoice', p_invoice_number,
    'invoice_number', v_number, 'amount', v_amount,
    'period_start', to_char(v_ps,'YYYY-MM-DD'), 'period_end', to_char(v_pe,'YYYY-MM-DD'),
    'due_date', to_char(v_due,'YYYY-MM-DD'), 'facility', v_fac_name, 'llc_id', v_llc,
    'delivery_status', v_delivery_status, 'delivery_email', v_email,
    'invoices_generated', v_new_count, 'billing_active', (p_invoice_number < 2),
    'next_invoice_date', to_char(case when p_invoice_number = 1 then prof.start_date + 30 else prof.next_invoice_date end,'YYYY-MM-DD'));
end; $function$
