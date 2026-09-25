-- ============================================================================
-- Bed-lease residents: SSC never bills the private-pay portion.
--
-- For any resident whose placement_type = 'bed_lease', the "Resident's Portion"
-- is collected by the leasing care home directly. SSC keeps the billing profile
-- for record so history and reporting stay intact, but the recurring engine,
-- the admission catch-up, and any hand-created private-pay invoice for that
-- resident are all blocked below. Program-funded payers (MasterCare Recuperative
-- and Long-Term, CalAIM, etc.) are untouched.
--
-- WHAT HAPPENED (2026-09-18 → 2026-09-20)
--   Daryl Alston (bed_lease, Good Hope Care Home) had a Private Pay (Resident's
--   Portion) billing_profile created with recurring_enabled=true. The recurring
--   engine picked it up two days later and generated LLC0013-INV-2026-0036 for
--   $1,128.55. The invoice was already soft-deleted by hand before this
--   migration; recurring on Daryl's profile was already turned off by hand too.
--
-- SOURCE OF TRUTH FOR THE FUNCTION BODIES
--   Every CREATE OR REPLACE below was built from the LIVE definition
--   (pg_get_functiondef in project ntkmjjfjlipdqxkykrtw on 2026-09-25), NOT
--   from supabase/functions-snapshot/*. The snapshot for
--   generate_invoices_for_profile was stale — it was missing the 90-day
--   recuperative cap block (v_win_ps / v_win_pe / v_recup_stop /
--   recuperative_stop_date()). Rebuilding from the snapshot would have
--   silently reverted MasterCare Recuperative billing to bill past the 90-day
--   cap. The bodies below are byte-for-byte the live functions with a single
--   bed-lease guard added.
--
-- WHAT THIS LAYERS IN
--   1. run_recurring_billing() now skips bed-lease private-pay profiles and
--      writes ONE audit_log row per skipped profile per run.
--   2. generate_invoices_for_profile() and generate_admission_catchup_for_profile()
--      each refuse a bed-lease private-pay call, with a reason string that
--      shows up in the run's results.
--   3. A BEFORE INSERT/UPDATE trigger on billing_profile forces
--      recurring_enabled=false and next_invoice_date=NULL whenever the profile
--      is private_pay and the resident is bed_lease. UI paths can be missed;
--      the trigger cannot be.
--   4. One-time data touch: Ofalia Stanley's active PP profile carried a stale
--      next_invoice_date (2026-06-20) with recurring already off. NULL it so it
--      does not read as "due" anywhere.
--   5. v_delivery_queue now excludes soft-deleted invoices. Daryl's soft-deleted
--      invoice was still surfacing there because the view never checked
--      is_soft_deleted.
-- ============================================================================


-- ── 1. Recurring engine: skip bed-lease private pay, log the skip ───────────
--
-- Body is the LIVE public.run_recurring_billing() with:
--   • declare: v_bed_lease_skipped int := 0;
--   • loop select: LEFT JOIN resident to fetch billing_type + placement_type
--   • new branch inside the loop that skips bed-lease private-pay profiles,
--     writes one audit_log row per skip, and appends a "not created" result
--   • return jsonb: adds a skipped_bed_lease_private_pay counter
-- Nothing else changes.

CREATE OR REPLACE FUNCTION public.run_recurring_billing(p_run_date date DEFAULT NULL::date, p_budget_seconds integer DEFAULT 240)
 RETURNS jsonb
 LANGUAGE plpgsql
AS $function$
declare
  v_run date := coalesce(p_run_date, (now() at time zone 'America/Los_Angeles')::date);
  v_start timestamptz := clock_timestamp();
  prof record; v_res jsonb;
  v_candidates int := 0; v_processed int := 0; v_created int := 0;
  v_skipped int := 0; v_bed_lease_skipped int := 0;
  v_errors int := 0; v_remaining int := 0;
  v_partial boolean := false; v_results jsonb := '[]'::jsonb;
begin
  select count(*) into v_candidates from billing_profile
   where recurring_enabled = true and status = 'active' and billing_active = true
     and next_invoice_date is not null and next_invoice_date <= v_run;

  for prof in
    select bp.id, bp.resident_id, bp.billing_type, r.placement_type
      from billing_profile bp
      left join resident r on r.id = bp.resident_id
     where bp.recurring_enabled = true and bp.status = 'active' and bp.billing_active = true
       and bp.next_invoice_date is not null and bp.next_invoice_date <= v_run
     order by bp.next_invoice_date, bp.id
  loop
    -- Budget guard: stop processing; remaining keep their date for the next run.
    if extract(epoch from (clock_timestamp() - v_start)) > p_budget_seconds then
      v_partial := true; v_remaining := v_remaining + 1; continue;
    end if;

    -- Bed-lease safety net: for a bed-lease resident, SSC never bills the
    -- private-pay portion. Skip, log, and count separately from the normal
    -- "no new invoice this run" skip.
    if prof.placement_type = 'bed_lease' and prof.billing_type = 'private_pay' then
      v_bed_lease_skipped := v_bed_lease_skipped + 1;
      v_processed := v_processed + 1;
      begin
        insert into audit_log (occurred_at, source, event_category, action,
                               entity_type, entity_id, resident_id, notes)
        values (now(), 'run_recurring_billing', 'billing', 'skipped_bed_lease_private_pay',
                'billing_profile', prof.id::text, prof.resident_id::text,
                format('Skipped: bed-lease resident, private-pay portion is collected by the facility (run_date=%s).', v_run));
      exception when others then
        -- Never let a logging failure derail the run. The counter is still
        -- authoritative for the run summary.
        null;
      end;
      v_results := v_results || jsonb_build_object(
        'profile_id', prof.id,
        'result', jsonb_build_object('created', false, 'reason', 'bed-lease resident: private-pay portion is collected by the facility, not SSC'));
      continue;
    end if;

    -- Per-profile isolation: an error rolls back only this profile's writes.
    begin
      v_res := generate_invoices_for_profile(prof.id, v_run);
      v_processed := v_processed + 1;
      if coalesce((v_res->>'created')::boolean, false) then
        v_created := v_created + coalesce((v_res->>'invoices_created')::int, 1);
      else
        v_skipped := v_skipped + 1;
      end if;
      v_results := v_results || jsonb_build_object('profile_id', prof.id, 'result', v_res);
    exception when others then
      v_errors := v_errors + 1;
      v_results := v_results || jsonb_build_object('profile_id', prof.id, 'error', SQLERRM);
    end;
  end loop;

  return jsonb_build_object(
    'run_date', to_char(v_run, 'YYYY-MM-DD'),
    'candidates', v_candidates,
    'processed', v_processed,
    'invoices_created', v_created,
    'skipped_no_new_invoice', v_skipped,
    'skipped_bed_lease_private_pay', v_bed_lease_skipped,
    'errors', v_errors,
    'partial_completion', v_partial,
    'remaining_unprocessed', v_remaining,
    'elapsed_seconds', round(extract(epoch from (clock_timestamp() - v_start))::numeric, 2),
    'results', v_results);
end; $function$;

COMMENT ON FUNCTION public.run_recurring_billing(date, integer) IS
  'Daily recurring-invoice run (America/Los_Angeles calendar). Walks every '
  'active billing_profile with recurring_enabled=true and next_invoice_date<=run_date '
  'and hands each to generate_invoices_for_profile. Skips private-pay profiles '
  'for residents whose placement_type=''bed_lease'' — those balances are '
  'collected by the leasing care home, never by SSC — and writes one '
  'audit_log row (source=run_recurring_billing, action=skipped_bed_lease_private_pay) '
  'per skip. Budgeted; per-profile exceptions are isolated.';


-- ── 2. Per-profile generator: refuse bed-lease private pay outright ─────────
--
-- Body is the LIVE public.generate_invoices_for_profile() (which INCLUDES the
-- 90-day recuperative cap: v_win_ps / v_win_pe / v_recup_stop /
-- recuperative_stop_date()) with ONE addition — a bed-lease guard after the
-- profile-status check, before the kaiser/sutter LOA branch. Nothing else
-- changes. Rebuilding from the snapshot file would have dropped the
-- recuperative cap; this rebuild preserves it exactly.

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
  v_win_ps date; v_win_pe date; v_recup_stop date;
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
      'invoices', v_out, 'next_invoice_date', case when v_next is not null then to_char(v_next,'YYYY-MM-DD') else to_char(prof.next_invoice_date,'YYYY-MM-DD') end);
  end if;

  return jsonb_build_object('created', false, 'reason', format('unsupported billing_type: %s', al.billing_type));
end; $function$;


-- ── 3. Admission catch-up: refuse bed-lease private pay too ─────────────────
--
-- Body is the LIVE public.generate_admission_catchup_for_profile() with the
-- same bed-lease guard added right after loading resident, before the
-- billing_active check. All other lines are byte-for-byte the live definition.

CREATE OR REPLACE FUNCTION public.generate_admission_catchup_for_profile(p_profile_id uuid, p_run_date date DEFAULT NULL::date)
 RETURNS jsonb
 LANGUAGE plpgsql
AS $function$
declare
  v_run date := coalesce(p_run_date, (now() at time zone 'America/Los_Angeles')::date);
  prof billing_profile%rowtype; al payer_alias%rowtype; res resident%rowtype;
  v_catch jsonb; v_ps date; v_pe date; v_days int; v_amount numeric; v_new_nid date;
  v_fac_id uuid; v_fac_name text; v_llc text; v_disp text;
  v_terms int; v_due date; v_email text; v_delivery_status text; v_sched timestamptz;
  v_number text; v_inv_id uuid;
begin
  select * into prof from billing_profile where id = p_profile_id;
  if not found then return jsonb_build_object('created', false, 'reason', 'profile not found'); end if;
  select * into al from payer_alias where id = prof.payer_alias_id;
  if not found then return jsonb_build_object('created', false, 'reason', 'payer_alias not found'); end if;
  select * into res from resident where id = prof.resident_id;

  -- Bed-lease safety net: for a bed-lease resident, SSC never bills the
  -- private-pay portion — no catch-up stub either.
  if res.placement_type = 'bed_lease' and prof.billing_type = 'private_pay' then
    return jsonb_build_object('created', false,
      'reason', 'bed-lease resident: private-pay portion is collected by the facility, not SSC');
  end if;

  if coalesce(prof.billing_active, true) = false then
    return jsonb_build_object('created', false, 'reason', 'billing_active=false (imported, not yet live)'); end if;
  if prof.start_date is null then return jsonb_build_object('created', false, 'reason', 'no start_date'); end if;
  if prof.start_date > v_run then return jsonb_build_object('created', false, 'reason', 'start_date is in the future'); end if;

  -- Only calendar_based payers get a prorated stub.
  if al.billing_type <> 'calendar_based' then
    return jsonb_build_object('created', false, 'reason', 'usage_based admission billed by recurring run segments — no stub'); end if;

  -- Idempotency: any non-void invoice on this profile means the stub is already handled.
  if exists (select 1 from accounting_invoice where billing_profile_id = p_profile_id and status <> 'void') then
    return jsonb_build_object('created', false, 'reason', 'invoices already exist for this profile'); end if;

  v_catch := compute_admission_catchup(
    prof.start_date, prof.next_invoice_date, prof.rate_type, prof.rate_amount,
    coalesce(prof.recurring_frequency, 'monthly'), al.billing_period_direction,
    prof.activation_mode, al.move_in_proration_allowed, false, v_run, al.alias);

  if not coalesce((v_catch->>'has_catchup')::boolean, false) then
    return jsonb_build_object('created', false, 'reason', v_catch->>'reason'); end if;

  v_ps := (v_catch->>'period_start')::date; v_pe := (v_catch->>'period_end')::date;
  v_days := (v_catch->>'days')::int; v_amount := (v_catch->>'amount')::numeric;
  v_new_nid := (v_catch->>'next_invoice_date')::date;

  -- Facility: move-in facility (resident.assigned_facility_id), fallback to assignment on start_date.
  select f.id, f.name, f.llc_id into v_fac_id, v_fac_name, v_llc from facility f where f.id = res.assigned_facility_id;
  if v_fac_id is null then
    select f.id, f.name, f.llc_id into v_fac_id, v_fac_name, v_llc
    from assignment a join bed b on a.bed_id=b.id join room rm on b.room_id=rm.id join facility f on rm.facility_id=f.id
    where a.resident_id = prof.resident_id and a.start_date <= prof.start_date and (a.end_date is null or a.end_date >= prof.start_date)
    order by a.start_date desc limit 1;
  end if;
  if v_fac_id is null then return jsonb_build_object('created', false, 'reason', 'cannot resolve facility'); end if;

  v_terms := coalesce(al.payment_terms_days,
    case prof.pay_terms when 'due_on_receipt' then 0 when 'net_10' then 10 when 'net_15' then 15
         when 'net_30' then 30 when 'net_45' then 45 when 'net_60' then 60 when 'net_90' then 90 else 30 end);
  v_due := v_run + v_terms;

  v_email := nullif(coalesce(prof.billing_contact_email, prof.payer_email, res.responsible_party_email, ''), '');
  if al.requires_manual_portal_upload or al.manual_only then v_delivery_status := 'portal_required'; v_email := null; v_sched := null;
  elsif v_email is not null then v_delivery_status := 'queued'; v_sched := now() + interval '15 minutes';
  else v_delivery_status := 'manual_delivery_required'; v_sched := null; end if;

  v_number := claim_invoice_number(v_llc, extract(year from v_run)::int);
  insert into accounting_invoice (llc_id, facility_id, resident_id, billing_profile_id, payer_alias_id,
    number, date, due_date, period_start, period_end, subtotal, tax, total, balance, amount_paid,
    status, invoice_type, delivery_status, delivery_email, scheduled_send_at, notes, last_edited_at)
  values (v_llc, v_fac_id, prof.resident_id, p_profile_id, prof.payer_alias_id,
    v_number, v_run, v_due, v_ps, v_pe, v_amount, 0, v_amount, v_amount, 0,
    'open', 'prorated_admission', v_delivery_status, v_email, v_sched,
    format('Prorated admission invoice — %s | %s to %s | %sd', al.alias, v_ps, v_pe, v_days),
    now()) returning id into v_inv_id;

  v_disp := regexp_replace(coalesce(v_fac_name, ''), '^#\d+\s*', '');
  insert into invoice_line_item (invoice_id, resident_id, description, charge_type, quantity, unit_price, amount, period_start, period_end)
  values (v_inv_id, prof.resident_id, format('%s–%s | %s | Prorated admission (%sd)', v_ps, v_pe, v_disp, v_days),
    'room_and_board', v_days, round(case when prof.rate_type='monthly' then prof.rate_amount/30 else prof.rate_amount end, 2),
    v_amount, v_ps, v_pe);

  -- Converge next_invoice_date so the first FULL period bills normally afterward.
  update billing_profile set next_invoice_date = v_new_nid where id = p_profile_id;

  return jsonb_build_object('created', true, 'invoice_type', 'prorated_admission', 'invoice_number', v_number,
    'amount', v_amount, 'days', v_days, 'period_start', to_char(v_ps,'YYYY-MM-DD'), 'period_end', to_char(v_pe,'YYYY-MM-DD'),
    'due_date', to_char(v_due,'YYYY-MM-DD'), 'facility', v_fac_name, 'llc_id', v_llc,
    'delivery_status', v_delivery_status, 'next_invoice_date', to_char(v_new_nid,'YYYY-MM-DD'));
end; $function$;


-- ── 4. Trigger: force recurring off on bed-lease private-pay writes ─────────
--
-- The UI locks apply to every code path we know about, but a script, a future
-- import, or a hand-written UPDATE will bypass them. This trigger runs BEFORE
-- INSERT / UPDATE on billing_profile and cannot be bypassed.
--
-- Scope: only rewrites recurring_enabled and next_invoice_date, and only when
-- the profile is private_pay AND the resident is bed_lease. All other billing
-- fields are left alone. MasterCare / program billing on bed-lease residents
-- is unaffected.

CREATE OR REPLACE FUNCTION public.trg_billing_profile_bed_lease_private_pay_guard()
 RETURNS trigger
 LANGUAGE plpgsql
AS $function$
declare
  v_placement text;
begin
  if NEW.billing_type is distinct from 'private_pay' then
    return NEW;
  end if;

  select placement_type into v_placement from public.resident where id = NEW.resident_id;
  if v_placement is distinct from 'bed_lease' then
    return NEW;
  end if;

  if NEW.recurring_enabled is distinct from false then
    NEW.recurring_enabled := false;
  end if;
  if NEW.next_invoice_date is not null then
    NEW.next_invoice_date := null;
  end if;

  return NEW;
end; $function$;

DROP TRIGGER IF EXISTS billing_profile_bed_lease_private_pay_guard ON public.billing_profile;
CREATE TRIGGER billing_profile_bed_lease_private_pay_guard
BEFORE INSERT OR UPDATE ON public.billing_profile
FOR EACH ROW EXECUTE FUNCTION public.trg_billing_profile_bed_lease_private_pay_guard();

COMMENT ON FUNCTION public.trg_billing_profile_bed_lease_private_pay_guard() IS
  'Server-side safety net for the bed-lease private-pay rule: SSC never bills '
  'the Resident''s Portion for a bed-lease resident. Before every INSERT / '
  'UPDATE on billing_profile, if the row is private_pay AND the resident''s '
  'placement_type = ''bed_lease'', force recurring_enabled=false and '
  'next_invoice_date=NULL. All other columns are left alone; program-funded '
  'profiles (MasterCare, CalAIM, …) are untouched.';


-- ── 5. One-time data cleanup: Ofalia Stanley's stale next_invoice_date ──────
--
-- billing_profile 18873255-62c8-44c1-9834-7f9608f5fa74 is Ofalia Stanley's
-- active Private Pay (Resident's Portion). recurring_enabled is already false,
-- but next_invoice_date was left at 2026-06-20, which reads as "due" anywhere
-- next_invoice_date is surfaced. NULL it — nothing else on her account is
-- touched. If someone re-enables recurring later, the trigger above will
-- immediately null it again (correctly).

UPDATE public.billing_profile
   SET next_invoice_date = NULL,
       updated_at = now()
 WHERE id = '18873255-62c8-44c1-9834-7f9608f5fa74'
   AND billing_type = 'private_pay'
   AND next_invoice_date IS NOT NULL;


-- ── 6. Delivery queue: hide soft-deleted invoices ───────────────────────────
--
-- Daryl's soft-deleted invoice was still surfacing in the manual-delivery
-- queue because the view never checked is_soft_deleted. A soft-delete should
-- take it out of everywhere it was queued to go out.

CREATE OR REPLACE VIEW public.v_delivery_queue AS
 SELECT ai.id AS invoice_id,
    ai.number,
    ai.delivery_status,
    ai.date,
    ai.due_date,
    ai.period_start,
    ai.period_end,
    ai.total,
    ai.balance,
    ai.pdf_url,
    ((r.first_name || ' '::text) || r.last_name) AS resident,
    regexp_replace(COALESCE(f.name, ''::text), '^#\d+\s*'::text, ''::text) AS facility,
    ai.llc_id,
    pa.alias AS payer,
    pa.canonical AS payer_canonical,
    ai.portal_alert_sent
   FROM accounting_invoice ai
     LEFT JOIN resident r ON r.id = ai.resident_id
     LEFT JOIN facility f ON f.id = ai.facility_id
     LEFT JOIN payer_alias pa ON pa.id = ai.payer_alias_id
  WHERE (ai.delivery_status = ANY (ARRAY['portal_required'::text, 'manual_delivery_required'::text]))
    AND ai.status <> 'void'::text
    AND ai.is_legacy_import = false
    AND COALESCE(ai.invoice_type, 'standard'::text) <> 'credit_memo'::text
    AND COALESCE(ai.is_soft_deleted, false) = false
  ORDER BY ai.due_date, ai.number;

COMMENT ON VIEW public.v_delivery_queue IS
  'Manual-delivery queue: portal_required + manual_delivery_required invoices, '
  'excluding void, credit memos, legacy imports, and (as of 2026-09-25) '
  'soft-deleted invoices.';


NOTIFY pgrst, 'reload schema';
