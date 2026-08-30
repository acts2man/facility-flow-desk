-- ============================================================================
-- RECUPERATIVE 90-DAY CAP GUARD  (Part 2 of 2)
--
-- ⛔ APPLY 20260830000000_invoice_counter_self_heal.sql FIRST. 2c and 2d mint
--    invoices and must run on top of the healed claim_invoice_number.
--
-- ⛔ REQUIRES OPERATOR AUTHORIZATION. It reissues two PROTECTED billing paths:
--    run_recuperative_autostop and generate_invoices_for_profile.
--
-- ── WHAT THIS FIXES ─────────────────────────────────────────────────────────
-- MasterCare Recuperative is capped at 90 days, but nothing enforced the cap
-- as a CEILING:
--
--   2a  run_recuperative_autostop took v_stop := coalesce(authorization_exp_date,
--       start+89) — so an authorization running LONGER than 90 days pushed the
--       stop date PAST the cap. Kenneth Ginnings: recoup start 2026-04-23 (day
--       90 = 2026-07-21) with authorization_exp_date 2026-07-22, i.e. one day
--       past the cap. All four currently-active recuperative profiles have the
--       same shape (auth exp one day past their cap).
--
--   2b  generate_invoices_for_profile had no cap check at all. autostop is a
--       SCHEDULED job, so between the cap and the next autostop run the
--       recurring engine kept minting recuperative invoices. Kenneth was billed
--       for 2026-07-01..15, 07-16..31 and 08-01..15 THROUGH THE ENGINE; all
--       three were voided by hand on 2026-08-24. The engine must self-enforce.
--
--   2c  Nothing stopped a resident from carrying an active MC Recuperative AND
--       an active MC Long-Term profile at the same time. Kenneth converted to
--       Long-Term on 2026-06-23 while the recuperative profile stayed active —
--       that parallel pair is what produced the July double-billing (see the
--       void reason on LLC0007-INV-2026-0024/0044/0046).
--
--   2d  When a recuperative ends with no Long-Term to take over, the wrap
--       packet with MasterCare was tracked nowhere.
--
-- ── DESIGN NOTE: ONE DEFINITION OF DAY 90 ───────────────────────────────────
-- 2a and 2b both need "where does this resident's recuperative coverage end?".
-- Rather than writing the LEAST() twice and letting the two drift apart, both
-- call the new recuperative_stop_date(). It returns NULL for every
-- non-recuperative profile, so 2b's block is inert for all other billing.
--
-- ── COMPOSES WITH PR #701 ───────────────────────────────────────────────────
-- generate_invoices_for_profile below is #701's post-merge body (extracted
-- verbatim from 20260829120000_usage_based_billing_gap_closure.sql, lines
-- 110-313) with exactly TWO edits — one declaration line and the cap block that
-- narrows the segment window's END. #701's BILLING-START CLIP (v_win_ps) is
-- byte-for-byte intact and still governs the window's START; the cap only ever
-- pulls the END in. Nothing else in this file touches #701's work:
-- reconcile_billing_dates, reconcile_billing_gaps,
-- anchor_usage_based_next_invoice_date, the activation trigger and the
-- roll-forward guard are all untouched.
--
-- ⚠ SCOPE NOTE FOR THE REVIEWER: the brief asked 2b to "refuse to create any
--   recup invoice with period_start > (recoup_start + 89)". That refusal is
--   implemented exactly. The window END clip (v_win_pe) is one step BEYOND the
--   literal ask and is called out here so it can be dropped if unwanted: the
--   refusal alone leaves a period that STRADDLES day 90 billing in full (for
--   Kenneth, 07-16..07-31 against a 07-21 cap would still over-bill 10 days),
--   which is the same "over-billed through the engine" defect 2b exists to
--   close. With the clip that period bills 07-16..07-21 and stops.
-- ============================================================================


-- ────────────────────────────────────────────────────────────────────────────
-- 2a (part 1) — ONE definition of where recuperative coverage ends
--
--   stop = LEAST( COALESCE(authorization_exp_date, earliest + 89), earliest + 89 )
--
-- i.e. the 90-day cap is a HARD ceiling; an authorization may end recuperative
-- EARLIER, never later. `earliest` is the earliest recuperative start on record
-- for the resident across EVERY recuperative profile (matching what
-- run_recuperative_autostop already computed) so that a re-authorization or a
-- second profile cannot restart the 90-day clock.
--
-- Returns NULL for a profile that is not recuperative, or that has no
-- derivable start — callers treat NULL as "no cap applies".
-- ────────────────────────────────────────────────────────────────────────────
create or replace function public.recuperative_stop_date(p_profile_id uuid)
returns date
language plpgsql
stable
as $function$
declare
  v_prof     billing_profile%rowtype;
  v_earliest date;
begin
  select * into v_prof from billing_profile where id = p_profile_id;
  if not found or v_prof.billing_type <> 'recuperative' then
    return null;
  end if;

  select min(coalesce(bp.recoup_start_date, bp.start_date))
    into v_earliest
  from billing_profile bp
  where bp.resident_id = v_prof.resident_id
    and bp.billing_type = 'recuperative'
    and coalesce(bp.recoup_start_date, bp.start_date) is not null;

  if v_earliest is null then
    return null;
  end if;

  return least(coalesce(v_prof.authorization_exp_date, v_earliest + 89), v_earliest + 89);
end;
$function$;


-- ────────────────────────────────────────────────────────────────────────────
-- 2c — PARALLEL-MASTERCARE GUARD
--
-- No resident may carry an active MC Recuperative and an active MC Long-Term
-- profile billing the same month. When both exist, the recuperative is the one
-- that ends: status 'ended', recurring off, end_date = (Long-Term start - 1).
-- This is exactly the repair that was applied to Kenneth Ginnings by hand
-- (recup end_date 2026-06-22, Long-Term start 2026-06-23).
--
-- Keyed on payer_alias.canonical rather than billing_profile.billing_type
-- because canonical is the payer's identity; the two agree on all 261 live
-- MasterCare profiles, so either basis picks the same rows today.
--
-- Degenerate case: a Long-Term starting on or before the recuperative's own
-- start_date would give an end_date before start_date. greatest() floors it at
-- start_date (a zero-length recuperative) rather than writing an inverted range.
--
-- Idempotent: once ended, the profile no longer matches status = 'active'.
-- ────────────────────────────────────────────────────────────────────────────
create or replace function public.end_recuperative_on_long_term_overlap(p_run_date date default null::date)
returns jsonb
language plpgsql
as $function$
declare
  v_run  date := coalesce(p_run_date, (now() at time zone 'America/Los_Angeles')::date);
  r      record;
  v_end  date;
  v_n    int   := 0;
  v_out  jsonb := '[]'::jsonb;
begin
  for r in
    select rec.id            as recup_id,
           rec.start_date    as recup_start,
           res.first_name || ' ' || res.last_name as resident,
           (select min(lt.start_date)
              from billing_profile lt
              join payer_alias la on la.id = lt.payer_alias_id
             where lt.resident_id = rec.resident_id
               and lt.status = 'active'
               and la.canonical = 'mastercare_long_term'
               and lt.start_date is not null) as lt_start
    from billing_profile rec
    join payer_alias ra on ra.id = rec.payer_alias_id and ra.canonical = 'mastercare_recuperative'
    join resident res   on res.id = rec.resident_id
    where rec.status = 'active'
  loop
    if r.lt_start is null then
      continue;
    end if;

    v_end := greatest(r.lt_start - 1, coalesce(r.recup_start, r.lt_start - 1));

    update billing_profile
       set status            = 'ended',
           recurring_enabled = false,
           billing_active    = false,
           end_date          = v_end
     where id = r.recup_id;

    v_n   := v_n + 1;
    v_out := v_out || jsonb_build_object(
      'resident',        r.resident,
      'recup_profile_id', r.recup_id,
      'long_term_start', to_char(r.lt_start, 'YYYY-MM-DD'),
      'recup_end_date',  to_char(v_end, 'YYYY-MM-DD'));
  end loop;

  return jsonb_build_object('run_date', to_char(v_run, 'YYYY-MM-DD'), 'ended', v_n, 'results', v_out);
end;
$function$;


-- ────────────────────────────────────────────────────────────────────────────
-- 2b — THE ENGINE SELF-ENFORCES THE CAP
-- (#701's body, +1 declaration line, +1 guard block. See the header.)
-- ────────────────────────────────────────────────────────────────────────────
CREATE OR REPLACE FUNCTION public.generate_invoices_for_profile(p_profile_id uuid, p_run_date date DEFAULT NULL::date)
 RETURNS jsonb
 LANGUAGE plpgsql
AS $function$
declare
  v_run date := coalesce(p_run_date, (now() at time zone 'America/Los_Angeles')::date);
  prof billing_profile%rowtype; al payer_alias%rowtype; res resident%rowtype;
  v_is_reverse boolean; v_freq text; v_invoice_date date;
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

  if al.canonical in ('kaiser','sutter') then
    if coalesce(prof.invoices_generated, 0) >= coalesce(prof.max_invoices, al.max_invoices, 2) then
      return jsonb_build_object('created', false, 'reason', 'LOA complete (max invoices generated)'); end if;
    return generate_loa_invoice(p_profile_id, coalesce(prof.invoices_generated, 0) + 1, v_run);
  end if;

  v_is_reverse := (al.billing_period_direction = 'reverse');
  v_freq := coalesce(prof.recurring_frequency, 'monthly');
  v_invoice_date := prof.next_invoice_date;
  if v_invoice_date is null then return jsonb_build_object('created', false, 'reason', 'no next_invoice_date'); end if;
  v_period := compute_billing_period(v_invoice_date, v_freq, v_is_reverse);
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
      v_next := advance_next_invoice_date(prof.next_invoice_date, v_freq, v_is_reverse);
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
    v_next := advance_next_invoice_date(prof.next_invoice_date, v_freq, v_is_reverse);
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

    -- ── BILLING-START CLIP ────────────────────────────────────────────────
    -- Assignment is the source of truth for OCCUPANCY, and the segment builder
    -- clips to the assignment. But a period that STRADDLES this profile's
    -- billing start — every first period of a payer conversion, e.g. MC
    -- Recuperative -> MC Long-Term, where the bed assignment opened months
    -- earlier — must bill from the day THIS payer's billing began, not from the
    -- day the resident moved in. Without the clip the first period of every
    -- converted profile silently over-bills the payer for the days before
    -- start_date (Durutamata: a $6,400 full June instead of the correct $3,200
    -- for 06-16..06-30). The calendar_based branch above already refuses a
    -- period that opens before start_date; usage_based had no equivalent.
    --
    -- No effect on any period starting on or after start_date — i.e. on every
    -- period after the first. v_daily is deliberately NOT recomputed: it stays
    -- on the full period length so the clipped days prorate at the payer's own
    -- daily rate (6400/30 x 15d = 3200.00, which is the amount these invoices
    -- were remediated to by hand).
    v_win_ps := greatest(v_ps, coalesce(prof.start_date, v_ps));
    v_win_pe := v_pe;

    -- ── RECUPERATIVE 90-DAY HARD CAP (Part 2b) ────────────────────────────
    -- MasterCare Recuperative is capped at 90 days. run_recuperative_autostop
    -- enforces that on the PROFILE, but it is a scheduled job: between the cap
    -- and the next autostop run the recurring engine happily kept minting
    -- recuperative invoices, and it billed Kenneth Ginnings for 2026-07-01..15,
    -- 07-16..31 and 08-01..15 THROUGH THIS FUNCTION (all three later voided by
    -- hand). The engine must therefore enforce the cap itself rather than
    -- trusting another job to have run first.
    --
    -- recuperative_stop_date() is the SAME expression run_recuperative_autostop
    -- now uses (Part 2a), so the engine and the autostop can never disagree
    -- about where day 90 falls. It returns NULL for every non-recuperative
    -- profile, which makes this whole block a no-op for them.
    v_recup_stop := recuperative_stop_date(p_profile_id);
    if v_recup_stop is not null then
      -- Whole period past the cap: refuse. Deliberately does NOT advance
      -- next_invoice_date — a refusal must stay visible in the run output
      -- rather than silently rolling the profile forward.
      if v_win_ps > v_recup_stop then
        return jsonb_build_object('created', false, 'path', 'usage_based',
          'reason', format('recuperative coverage ended %s — period %s..%s is entirely past the 90-day cap',
                           v_recup_stop, v_win_ps, v_pe),
          'recup_stop_date', to_char(v_recup_stop, 'YYYY-MM-DD'));
      end if;
      -- Period straddles the cap: bill only through it. The partial that
      -- results is exactly the period run_recuperative_autostop would have
      -- minted as its final invoice, so whichever runs first, the other finds
      -- the period already covered and does not duplicate it.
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

      -- Auto-apply the resident's held cash on account so the invoice that gets
      -- emailed shows the NET amount due. Idempotent; guards on same LLC + payer.
      perform apply_held_cash_to_invoice(v_inv_id);

      v_created := v_created + 1;
      v_out := v_out || jsonb_build_object('invoice_number', v_number, 'llc_id', v_seg_llc, 'facility', v_seg_facname,
        'period_start', to_char(v_seg_ps,'YYYY-MM-DD'), 'period_end', to_char(v_seg_pe,'YYYY-MM-DD'),
        'days', v_seg_days, 'billed_days', v_adjdays, 'amount', v_amount, 'hold_adjusted', v_was);
    end loop;

    if v_real > 0 and (v_created + v_covered) = v_real then
      v_next := advance_next_invoice_date(prof.next_invoice_date, v_freq, v_is_reverse);
      update billing_profile set next_invoice_date = v_next where id = p_profile_id;
    end if;

    return jsonb_build_object('created', v_created > 0, 'path', 'usage_based',
      'period', format('%s → %s', v_ps, v_pe), 'segments_total', v_real,
      'invoices_created', v_created, 'invoices_preexisting', v_covered,
      'invoices', v_out, 'next_invoice_date', case when v_next is not null then to_char(v_next,'YYYY-MM-DD') else to_char(prof.next_invoice_date,'YYYY-MM-DD') end);
  end if;

  return jsonb_build_object('created', false, 'reason', format('unsupported billing_type: %s', al.billing_type));
end; $function$;



-- ────────────────────────────────────────────────────────────────────────────
-- 2a (part 2) + 2c wiring + 2d — run_recuperative_autostop
--
-- This is the LIVE body (pg_get_functiondef, 2026-08-30) with four edits:
--   1. v_stop now comes from recuperative_stop_date() — the 90-day HARD cap.
--   2. v_stop_basis reports 'day90_cap' when the cap governs (auth absent, or
--      auth later than the cap); 'authorization_exp_date' only when the
--      authorization genuinely ends coverage EARLIER.
--   3. A 2c pre-pass runs before the main loop, so a resident who converted to
--      Long-Term has the recuperative closed at the conversion rather than
--      waiting for its own day 90.
--   4. 2d: ending a recuperative with no active Long-Term opens an RSC
--      follow-up task.
-- All existing final-invoice logic — the last_end/stop gap, the segment
-- idempotency check, facility derivation, hold adjustment, terms, delivery
-- routing and claim_invoice_number — is unchanged.
--
-- The note text on the final invoice reads "Day 90" for any basis other than
-- 'authorization_exp_date', so it stays correct under the renamed basis.
-- ────────────────────────────────────────────────────────────────────────────
CREATE OR REPLACE FUNCTION public.run_recuperative_autostop(p_run_date date DEFAULT NULL::date)
 RETURNS jsonb
 LANGUAGE plpgsql
AS $function$
declare
  v_run date := coalesce(p_run_date, (now() at time zone 'America/Los_Angeles')::date);
  r record; prof billing_profile%rowtype; al payer_alias%rowtype; res resident%rowtype;
  v_earliest date; v_days int; v_stop date; v_last_end date;
  v_ub_start date; v_ub_end date; v_ub_days int;
  v_fac_id uuid; v_fac_name text; v_llc text; v_daily numeric;
  v_holds jsonb; v_hold jsonb; v_amount numeric; v_adjdays numeric; v_was boolean;
  v_terms int; v_due date; v_email text; v_number text; v_inv_id uuid; v_final_num text;
  v_stop_basis text;
  v_parallel jsonb; v_has_lt boolean; v_task_made boolean; v_tasks int := 0;
  v_processed int := 0; v_invoiced int := 0; v_out jsonb := '[]'::jsonb;
begin
  -- 2c PRE-PASS — close any recuperative that is running in parallel with an
  -- active MasterCare Long-Term BEFORE the day-90 loop looks at it. A profile
  -- ended here drops out of the loop below (it selects status = 'active'),
  -- which is the intended handoff: Long-Term owns the month from its start.
  v_parallel := end_recuperative_on_long_term_overlap(v_run);

  for r in
    select distinct resident_id from billing_profile where status = 'active' and billing_type = 'recuperative'
  loop
    select min(coalesce(recoup_start_date, start_date)) into v_earliest
    from billing_profile
    where resident_id = r.resident_id and billing_type = 'recuperative'
      and coalesce(recoup_start_date, start_date) is not null;
    if v_earliest is null then continue; end if;

    select * into prof from billing_profile
    where resident_id = r.resident_id and billing_type = 'recuperative' and status = 'active'
    order by coalesce(recoup_start_date, start_date) asc, id asc limit 1;
    select * into al from payer_alias where id = prof.payer_alias_id;
    select * into res from resident where id = r.resident_id;

    -- 2a — 90-day HARD cap. An authorization can end recuperative EARLIER than
    -- day 90; it can never extend it past day 90.
    v_stop := recuperative_stop_date(prof.id);
    if v_stop is null then continue; end if;
    v_stop_basis := case
      when prof.authorization_exp_date is not null
       and prof.authorization_exp_date <= v_earliest + 89 then 'authorization_exp_date'
      else 'day90_cap' end;

    -- Not yet at the stop date? skip.
    if v_run < v_stop then continue; end if;

    v_days := (v_stop - v_earliest) + 1;
    v_final_num := null; v_amount := null;

    select max(period_end) into v_last_end from accounting_invoice
    where billing_profile_id = prof.id and status <> 'void' and period_end is not null;

    if v_last_end is not null and v_last_end < v_stop then
      v_ub_start := v_last_end + 1; v_ub_end := v_stop; v_ub_days := (v_ub_end - v_ub_start) + 1;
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

          -- Part 1's self-healing claim: never collides, always advances
          -- invoice_sequence.
          v_number := claim_invoice_number(v_llc, extract(year from v_run)::int);
          insert into accounting_invoice (llc_id, facility_id, resident_id, billing_profile_id, payer_alias_id,
            number, date, due_date, period_start, period_end, subtotal, tax, total, balance, amount_paid,
            status, invoice_type, delivery_status, delivery_email, scheduled_send_at, notes, last_edited_at)
          values (v_llc, v_fac_id, prof.resident_id, prof.id, prof.payer_alias_id,
            v_number, v_run, v_due, v_ub_start, v_ub_end, v_amount, 0, v_amount, v_amount, 0,
            'open', 'standard', case when v_email is not null then 'queued' else 'not_sent' end, v_email,
            case when v_email is not null then now() + interval '15 minutes' else null end,
            format('Final invoice — Recuperative auto-stop at %s — %s%s',
                   case when v_stop_basis = 'authorization_exp_date' then 'authorization end' else 'Day 90' end,
                   case when v_was then format('%s/%sd (hold-adj)', v_adjdays, v_ub_days) else format('%sd', v_ub_days) end,
                   case when prof.rate_type='daily' then format(' @ $%s/d', to_char(v_daily,'FM999990.00')) else '' end),
            now()) returning id into v_inv_id;

          insert into invoice_line_item (invoice_id, resident_id, description, charge_type, quantity, unit_price, amount, period_start, period_end)
          values (v_inv_id, prof.resident_id,
            format('%s-%s | Recuperative final | %s', v_ub_start, v_ub_end,
                   case when v_was then format('%sd', v_adjdays) else format('%sd', v_ub_days) end),
            'room_and_board', case when v_was then v_adjdays else v_ub_days end, round(v_daily,2), v_amount, v_ub_start, v_ub_end);

          v_invoiced := v_invoiced + 1; v_final_num := v_number;
        end if;
      end if;
    end if;

    update billing_profile set billing_active = false, recurring_enabled = false, status = 'ended', end_date = v_stop
    where id = prof.id;

    -- 2d — EXPIRY WORKFLOW. Recuperative just ended and nothing is taking over:
    -- the wrap packet with MasterCare needs a human. (Uncovered days themselves
    -- are already reported by Lost Income / Revenue at Risk — this task is
    -- about the packet, not the revenue.)
    -- Idempotent per scheduler rule #10: re-running never opens a second task
    -- for the same profile while one is still open.
    v_has_lt := exists (
      select 1 from billing_profile lt
      join payer_alias la on la.id = lt.payer_alias_id
      where lt.resident_id = prof.resident_id
        and lt.status = 'active'
        and la.canonical = 'mastercare_long_term');
    v_task_made := false;

    if not v_has_lt then
      if not exists (
        select 1 from task t
        where t.source_entity_type = 'billing_profile'
          and t.source_entity_id   = prof.id
          and t.task_type          = 'recup_wrap_followup'
          and t.status not in ('approved','cancelled')
      ) then
        insert into task (
          title, description, acceptance_criteria, status, source, priority,
          task_type, due_date, resident_id, facility_id,
          source_entity_type, source_entity_id
        ) values (
          format('RSC: Follow up on wrap packet with MasterCare — %s',
                 trim(coalesce(res.first_name,'') || ' ' || coalesce(res.last_name,''))),
          format('Recuperative coverage ended %s (%s). No active MasterCare Long-Term profile exists for this resident, so nothing is billing from %s forward. Confirm the wrap packet with MasterCare and either start Long-Term or record the discharge/denial decision.',
                 to_char(v_stop,'YYYY-MM-DD'),
                 case when v_stop_basis = 'authorization_exp_date' then 'authorization end' else '90-day cap' end,
                 to_char(v_stop + 1,'YYYY-MM-DD')),
          'Wrap packet outcome recorded with MasterCare: either a Long-Term authorization is on file and an active MC Long-Term billing profile covers this resident from the day after recuperative ended, or a documented denial / discharge decision is attached to this task.',
          'pending', 'auto', 'high',
          'recup_wrap_followup', v_run + 3, prof.resident_id, res.assigned_facility_id,
          'billing_profile', prof.id
        );
        v_tasks := v_tasks + 1; v_task_made := true;
      end if;
    end if;

    v_processed := v_processed + 1;
    v_out := v_out || jsonb_build_object('resident', res.first_name || ' ' || res.last_name, 'days_used', v_days,
      'stop_date', to_char(v_stop,'YYYY-MM-DD'), 'stop_basis', v_stop_basis,
      'final_invoice', v_final_num, 'final_amount', v_amount, 'profile_status', 'ended',
      'long_term_active', v_has_lt, 'wrap_task_created', v_task_made);
  end loop;

  return jsonb_build_object('run_date', to_char(v_run,'YYYY-MM-DD'), 'processed', v_processed,
    'final_invoices', v_invoiced, 'wrap_tasks_created', v_tasks,
    'parallel_mastercare', v_parallel, 'results', v_out);
end; $function$;
