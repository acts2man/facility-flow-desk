-- Two causes of profiles that silently stop billing (found 2026-12-16, live read + rolled-back runs).
--
-- 1. enforce_no_unbilled_skip (roll-forward guard): counted the not-yet-due period that the NEW
--    next_invoice_date itself bills as "skipped", so a profile whose date sat one day past its
--    schedule could never advance (private-pay profile 247a97ea, blocked nightly since 2026-11-24;
--    its January invoice would not have been created). Now only an unbilled period that starts
--    before the period the new date bills counts. Everything else is the live body unchanged.
--
-- 2. generate_invoices_for_profile, usage_based path: a period that ends before the profile's
--    start_date produced zero segments, so the date never advanced and nothing was raised
--    (MasterCare Long-Term profile c41edca6, stuck on 2026-10-31 with start 2026-11-01). Now the
--    date steps forward one period. The calendar path and every other line are the live body
--    unchanged (live md5(prosrc) before this change: 5d3ffe3691313d5c2cc48024bc0148b9).

create or replace function public.enforce_no_unbilled_skip()
 returns trigger
 language plpgsql
 security definer
 set search_path to 'public', 'pg_temp'
as $function$
declare
  v_run date := (now() at time zone 'America/Los_Angeles')::date;
  v_mode text := lower(coalesce(nullif((select c.value from app_config c where c.key='billing_roll_forward_guard'), ''), 'enforce'));
  v_skipped date; v_behind date; v_new_ps date; v_name text; v_payer text; v_blocked boolean := false; v_ctx text;
begin
  if v_mode = 'off' then return new; end if;
  if coalesce(current_setting('billing.allow_unbilled_skip', true), 'off') = 'on' then return new; end if;
  if new.next_invoice_date is null or old.next_invoice_date is null then return new; end if;
  if new.next_invoice_date <= old.next_invoice_date then return new; end if;
  if new.status <> 'active' or coalesce(new.recurring_enabled, false) = false
     or coalesce(new.billing_active, true) = false or coalesce(new.is_soft_deleted, false) then
    return new; end if;
  if new.activation_mode = 'existing_resident_import'
     or coalesce(new.is_legacy_import, false) or coalesce(new.is_imported, false) then
    return new; end if;

  -- The period the NEW date will bill is not skipped by the move (it is billed on that date).
  -- Only an unbilled period that STARTS before that one is stepped over. Without this, a profile
  -- whose date sits a day past its schedule (e.g. the 21st on a 20th schedule) was held forever:
  -- the not-yet-due next period counted as "skipped" and the date could never move.
  select (compute_billing_period(new.next_invoice_date, coalesce(new.recurring_frequency, 'monthly'),
            al.billing_period_direction = 'reverse', coalesce(new.authorization_start_date, new.start_date))->>'period_start')::date
    into v_new_ps from payer_alias al where al.id = new.payer_alias_id;

  select min(p.bill_date) into v_skipped from billing_expected_periods(new.id, v_run) p
  where not p.billed and p.bill_date >= old.next_invoice_date and p.bill_date < new.next_invoice_date
    and (v_new_ps is null or p.period_start < v_new_ps);
  select min(p.bill_date) into v_behind from billing_expected_periods(new.id, v_run) p
  where not p.billed and p.is_due and p.bill_date < old.next_invoice_date;

  if v_skipped is null and v_behind is null then return new; end if;
  v_blocked := (v_mode = 'enforce' and v_skipped is not null)
            or (v_mode = 'strict' and (v_skipped is not null or v_behind is not null));

  select nullif(trim(coalesce(r.first_name, '') || ' ' || coalesce(r.last_name, '')), '')
    into v_name from resident r where r.id = new.resident_id;
  v_name := coalesce(v_name, 'resident ' || new.resident_id::text);
  v_payer := coalesce(new.payer_name, 'unknown payer');
  v_ctx := 'billing_roll_forward_unbilled:' || new.id::text || ':' || to_char(coalesce(v_skipped, v_behind), 'YYYY-MM-DD');

  insert into system_alert (alert_type, alert_domain, severity, notify_roles, context_key,
    title, description, action_url, triggered_at, resident_id, source_entity_type, source_entity_id, escalation_status)
  values (
    case when v_blocked then 'billing_roll_forward_blocked' else 'billing_unbilled_period_detected' end,
    'billing', case when v_blocked then 'critical' else 'warning' end,
    array['accounting_manager', 'executive_director'], v_ctx,
    case when v_blocked then format('Billing date for %s (%s) was NOT advanced — %s has no invoice.', v_name, v_payer, to_char(coalesce(v_skipped, v_behind), 'YYYY-MM-DD'))
         else format('%s (%s) has an unbilled period at %s.', v_name, v_payer, to_char(coalesce(v_behind, v_skipped), 'YYYY-MM-DD')) end,
    format('A move of next_invoice_date from %s to %s was seen.%s%s Run select reconcile_billing_dates(null, null, ''observe'') to see the gap, and back-bill it with gap mode ''apply''.',
           to_char(old.next_invoice_date, 'YYYY-MM-DD'), to_char(new.next_invoice_date, 'YYYY-MM-DD'),
           case when v_skipped is not null then format(' It would have stepped over the unbilled period billing on %s.', to_char(v_skipped, 'YYYY-MM-DD')) else '' end,
           case when v_behind is not null then format(' An earlier period billing on %s is also unbilled.', to_char(v_behind, 'YYYY-MM-DD')) else '' end),
    '/residents/' || new.resident_id::text, now(), new.resident_id, 'billing_profile', new.id::text, 'none')
  on conflict do nothing;

  if v_blocked then
    insert into billing_audit_log (resident_id, entity_type, entity_id, action, field_changes, performed_by, performed_at, notes)
    values (new.resident_id::text, 'billing_profile', new.id::text, 'billing_roll_forward_blocked',
      jsonb_build_object('next_invoice_date', jsonb_build_object('from', to_char(old.next_invoice_date, 'YYYY-MM-DD'), 'rejected', to_char(new.next_invoice_date, 'YYYY-MM-DD')))::text,
      'system:roll-forward-guard', now(),
      format('Refused to advance %s (%s) past the unbilled period billing on %s; date held at %s.',
             v_name, v_payer, to_char(coalesce(v_skipped, v_behind), 'YYYY-MM-DD'), to_char(old.next_invoice_date, 'YYYY-MM-DD')));
    new.next_invoice_date := old.next_invoice_date;
  end if;
  return new;
end; $function$;

revoke all on function public.enforce_no_unbilled_skip() from public, anon;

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
