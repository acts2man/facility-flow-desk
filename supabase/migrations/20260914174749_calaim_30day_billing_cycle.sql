-- CalAIM ASC (payer_alias.canonical = 'calaim') ONLY: switch from calendar-month
-- billing to a flat 30-day cycle anchored to billing_profile.authorization_start_date
-- (fallback: start_date). Every other payer (ILS, MasterCare, Private Pay, Kaiser,
-- Sutter, Alta, ...) keeps its existing period shape byte-identical — this migration
-- only ADDS a '30_day' branch guarded by frequency/canonical checks; it never changes
-- the 'monthly' / 'semi_monthly' code paths.

-- 1. Allow the new frequency value.
ALTER TABLE billing_profile DROP CONSTRAINT billing_profile_recurring_frequency_check;
ALTER TABLE billing_profile ADD CONSTRAINT billing_profile_recurring_frequency_check
  CHECK (recurring_frequency = ANY (ARRAY['monthly'::text, 'semi_monthly'::text, 'weekly'::text, 'daily'::text, '30_day'::text]));

-- 2. compute_billing_period: add an optional anchor-date param and a '30_day'
--    fixed-length branch. p_anchor_date defaults to NULL so every existing 3-arg
--    call site (monthly/semi_monthly) is unaffected. The old 3-arg signature is
--    dropped first — CREATE OR REPLACE with an added parameter creates a second,
--    ambiguous overload rather than replacing it, which breaks every 3-arg caller.
DROP FUNCTION IF EXISTS public.compute_billing_period(date, text, boolean);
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

-- 3. advance_next_invoice_date: same optional anchor param (unused — once a
--    profile is re-anchored onto the 30-day grid, +30 days always lands on the
--    next grid boundary), plus the '30_day' step. Old 3-arg signature dropped
--    first for the same reason as above.
DROP FUNCTION IF EXISTS public.advance_next_invoice_date(date, text, boolean);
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

-- 4. generate_invoices_for_profile: derive the anchor (authorization_start_date,
--    fallback start_date) and pass it through to compute_billing_period /
--    advance_next_invoice_date. For every payer other than CalAIM, recurring_frequency
--    stays 'monthly'/'semi_monthly'/etc, so v_anchor_date is computed but never used —
--    behavior is byte-identical to before this migration.
CREATE OR REPLACE FUNCTION public.generate_invoices_for_profile(p_profile_id uuid, p_run_date date DEFAULT NULL::date)
 RETURNS jsonb
 LANGUAGE plpgsql
AS $function$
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
  v_prorate boolean; v_holdtype text; v_hold jsonb; v_adjdays numeric; v_was boolean;
  v_real int := 0; v_created int := 0; v_covered int := 0; v_out jsonb := '[]'::jsonb;
begin
  select * into prof from billing_profile where id = p_profile_id;
  if not found then return jsonb_build_object('created', false, 'reason', 'profile not found'); end if;
  select * into al from payer_alias where id = prof.payer_alias_id;
  if not found then return jsonb_build_object('created', false, 'reason', 'payer_alias not found'); end if;
  select * into res from resident where id = prof.resident_id;
  if prof.status <> 'active' then
    return jsonb_build_object('created', false, 'reason', format('profile status=%s (must be active)', prof.status)); end if;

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
    if exists (select 1 from accounting_invoice where billing_profile_id = p_profile_id and status <> 'void'
               and period_start is not null and period_end is not null and period_start <= v_pe and period_end >= v_ps) then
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
    -- Auto-apply the resident's held cash on account so the invoice that gets
    -- emailed shows the NET amount due. Idempotent; guards on same LLC + payer.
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

    v_segments := derive_usage_based_segments(v_ps, v_pe, v_assignments, null, null, null);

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

      -- Auto-apply the resident's held cash on account so the invoice that gets
      -- emailed shows the NET amount due. Idempotent; guards on same LLC + payer.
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
      'invoices', v_out, 'next_invoice_date', case when v_next is not null then to_char(v_next,'YYYY-MM-DD') else to_char(prof.next_invoice_date,'YYYY-MM-DD') end);
  end if;

  return jsonb_build_object('created', false, 'reason', format('unsupported billing_type: %s', al.billing_type));
end; $function$;

-- 5. Wire on for active CalAIM ASC profiles only: switch frequency to '30_day' and
--    re-anchor next_invoice_date onto the auth-date 30-day grid, forward-only
--    (never back-dated, so no already-elapsed period gets re-cut). If a profile's
--    next_invoice_date already sits exactly on a grid boundary this is a no-op.
--    Profiles with next_invoice_date IS NULL (not yet billing) are left untouched —
--    there's nothing to re-anchor.
UPDATE billing_profile bp
SET recurring_frequency = '30_day'
FROM payer_alias pa
WHERE bp.payer_alias_id = pa.id
  AND pa.canonical = 'calaim'
  AND bp.status = 'active';

UPDATE billing_profile bp
SET next_invoice_date = coalesce(bp.authorization_start_date, bp.start_date)
      + (30 * ceil( (bp.next_invoice_date - coalesce(bp.authorization_start_date, bp.start_date))::numeric / 30 ))::int
FROM payer_alias pa
WHERE bp.payer_alias_id = pa.id
  AND pa.canonical = 'calaim'
  AND bp.status = 'active'
  AND bp.next_invoice_date IS NOT NULL
  AND coalesce(bp.authorization_start_date, bp.start_date) IS NOT NULL;
