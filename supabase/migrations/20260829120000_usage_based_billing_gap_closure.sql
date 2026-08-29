-- ============================================================================
-- usage-based billing gap closure
--
-- ⛔ REQUIRES OPERATOR AUTHORIZATION BEFORE IT IS APPLIED. It reissues three
--    PROTECTED billing paths — generate_invoices_for_profile (CHANGE 0),
--    generate_admission_catchup_for_profile and activate_resident (CHANGE 1).
--    See BILLING_GUARDRAIL.md and the PR body. Every other object here is new.
--
--   0. BILLING-START CLIP — the usage_based segment window is clipped at the
--                            profile's own start_date, so a period straddling
--                            the billing start bills from that start and not
--                            from the (older) bed assignment.
--   1. ACTIVATION ANCHOR   — a usage_based profile activated with a backdated
--                            start_date anchors next_invoice_date at its FIRST
--                            UNBILLED period, never at "this month".
--   2. ROLL-FORWARD GUARD  — next_invoice_date can never jump over a period
--                            that has no non-void invoice.
--   3. BACKWARD RECONCILE  — reconcile_billing_dates gains gap DETECTION (all
--                            modes) and gap BACK-BILLING (apply mode).
-- ============================================================================
-- INCIDENT THIS CLOSES
-- Salanieta Durutamata, Vera Farris and Walter Tweedie were activated on
-- 2026-08-07 on MasterCare Long-Term (usage_based, last_day_of_month, reverse)
-- with billing start dates of 2026-06-16, 2026-07-09 and 2026-07-22. All three
-- rows were INSERTed with next_invoice_date = 2026-08-31 — the last day of the
-- month the activation happened in, i.e. anchored on "today" rather than on the
-- profile's own start_date. The bill dates their start dates imply (2026-06-30,
-- 2026-07-31, 2026-07-31) were therefore never on the calendar, and the
-- recurring run — which only ever bills the single period sitting at
-- next_invoice_date — had nothing to make it look back. June and July went
-- unbilled and silent until a human noticed. (The 2026-08-10 automation touch
-- on those three rows changed only authorization_exp_date; audit_log shows it
-- never wrote next_invoice_date. The forward-skip guard below is still added:
-- it is the invariant that makes this class of hole impossible regardless of
-- which writer introduces it.)
--
-- WHY THE EXISTING SWEEPS MISSED IT
--   * generate_admission_catchup_for_profile() bails out for usage_based
--     ("billed by recurring run segments — no stub") and, on that path, leaves
--     next_invoice_date exactly as the creating client wrote it.
--   * reconcile_billing_dates() skips any profile with zero invoices and, for
--     the rest, ignores every period ending before the FIRST invoice — so it is
--     structurally blind to unbilled history. It only ever corrected forward.
--
-- NO BILLING MATH CHANGES. The period math (compute_billing_period), the
-- advance math (advance_next_invoice_date), the seed math
-- (compute_next_invoice_date_from_start), the segment math
-- (derive_usage_based_segments), the hold math (apply_hold_adjustment) and
-- claim_invoice_number() are READ and REUSED verbatim. Back-billing a gap is
-- literally "point the existing engine at the missing bill date and let it
-- run". The one edit inside the engine itself is CHANGE 0's window clip, which
-- is a no-op on every period that opens on or after the profile's start_date —
-- i.e. on every period except a conversion's first one.
-- ============================================================================


-- ── Config keys (all seeded safe; existing values are never overwritten) ─────
insert into app_config (key, value, updated_at) values
  -- observe | apply — gap BACK-BILLING. Separate from billing_date_reconcile_mode
  -- on purpose: flipping the date sweep to 'apply' must not silently start
  -- writing invoices.
  ('billing_gap_backbill_mode', 'observe', now()),
  -- How far back a gap may be back-billed. Older gaps are reported, never billed.
  ('billing_gap_max_lookback_months', '12', now()),
  -- today | period — the `date`/`due_date` stamped on a back-billed invoice.
  -- 'today' (default) keeps a back-bill from landing pre-overdue and tripping
  -- collections/late fees the moment it is written. 'period' dates it at the
  -- bill date the period should have fired on.
  ('billing_gap_backbill_date_basis', 'today', now()),
  -- Ceiling on invoices one reconcile run may back-bill, across all profiles.
  ('billing_gap_max_backbill_per_run', '25', now()),
  -- enforce | strict | observe | off — see enforce_no_unbilled_skip() below.
  ('billing_roll_forward_guard', 'enforce', now())
on conflict (key) do nothing;



-- ============================================================================
-- CHANGE 0 — BILLING-START CLIP ON THE usage_based SEGMENT WINDOW
--
--   ⛔ THIS REISSUES A PROTECTED BILLING PATH (generate_invoices_for_profile,
--      the live recurring engine). It is included because CHANGE 1 is unsafe
--      without it, and it must be applied in the SAME transaction as CHANGE 1.
--      See the PR body: this needs the operator's explicit authorization before
--      it is applied. Affected aliases: MasterCare Long-Term, MasterCare
--      Recuperative (the only usage_based aliases with a derivable schedule).
--
-- WHY IT IS NOT OPTIONAL
-- CHANGE 1 anchors a backdated usage_based profile at its first unbilled
-- period. For all three residents in this incident that period straddles the
-- billing start, because they CONVERTED from MC Recuperative and their bed
-- assignments opened months earlier (Durutamata assigned 2026-03-10, billing
-- starts 2026-06-16). The usage_based branch of the engine derives its segments
-- purely from assignments and has no start_date guard at all — so anchoring
-- without this clip would bill a full June at $6,400 instead of the correct
-- $3,200 for 06-16..06-30. The clip makes the engine reproduce, to the cent,
-- the three invoices that were remediated by hand:
--   Durutamata 06-16..06-30  6400/30 x 15 = 3,200.00
--   Farris     07-09..07-31  6500/31 x 23 = 4,822.58
--   Tweedie    07-22..07-31  5757.80/31 x 10 = 1,857.35
--
-- The body below is the LIVE definition (pg_get_functiondef, byte-identical to
-- supabase/functions-snapshot/generate_invoices_for_profile.sql on 2026-08-29);
-- the marked block and one variable declaration are the only edits. The daily
-- rate, the period math, the hold adjustment, invoice numbering, delivery
-- routing, held-cash application and the next_invoice_date advance are all
-- untouched. end_date semantics are deliberately left alone.
-- ============================================================================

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
  v_win_ps date;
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
    v_segments := derive_usage_based_segments(v_win_ps, v_pe, v_assignments, null, null, null);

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

-- ============================================================================
-- billing_expected_periods — the one shared answer to "which periods SHOULD
-- this profile have billed, and which of them actually are billed?"
--
-- Walks the profile's own schedule from the bill date its start_date implies
-- (compute_next_invoice_date_from_start) forward, one period at a time
-- (advance_next_invoice_date), emitting every period from the start date
-- through the run date PLUS the first period after the run date (so callers can
-- ask "where should the cursor sit now?" and get an answer even when nothing is
-- outstanding).
--
-- `billed` uses OVERLAP, not exact match — the same coverage test
-- generate_invoices_for_profile uses on the calendar path — so a usage_based
-- period that a mid-month transfer split into two segment invoices reads as
-- covered rather than being re-billed.
-- ============================================================================
create or replace function public.billing_expected_periods(
  p_profile_id      uuid,
  p_run_date        date default null,
  p_lookback_months int  default null
) returns table (
  bill_date    date,
  period_start date,
  period_end   date,
  billed       boolean,
  is_due       boolean,
  in_window    boolean
)
language plpgsql
stable
security definer
set search_path to 'public'
as $function$
declare
  v_run   date := coalesce(p_run_date, (now() at time zone 'America/Los_Angeles')::date);
  v_look  int  := coalesce(
                    p_lookback_months,
                    nullif((select c.value from app_config c
                             where c.key = 'billing_gap_max_lookback_months'), '')::int,
                    12);
  prof    billing_profile%rowtype;
  al      payer_alias%rowtype;
  v_rev   boolean;
  v_freq  text;
  v_seed  date;
  v_floor date;
  v_cur   date;
  v_period jsonb;
  v_ps    date;
  v_pe    date;
  v_iter  int := 0;
begin
  select * into prof from billing_profile where id = p_profile_id;
  if not found or prof.start_date is null then return; end if;

  select * into al from payer_alias where id = prof.payer_alias_id;
  if not found then return; end if;

  -- Manual-schedule aliases (Kaiser, Sutter, CalAIM, Charity) have no derivable
  -- calendar. They are invoiced by hand / by the LOA lane; never guess for them.
  v_seed := compute_next_invoice_date_from_start(prof.start_date, al.invoice_schedule, al.billing_period_days);
  if v_seed is null then return; end if;

  v_rev   := (al.billing_period_direction = 'reverse');
  v_freq  := coalesce(prof.recurring_frequency, 'monthly');
  v_floor := greatest(prof.start_date, (v_run - make_interval(months => v_look))::date);

  v_cur := v_seed;
  loop
    v_iter := v_iter + 1;
    exit when v_iter > 600;              -- 50 years of monthly periods: a runaway

    v_period := compute_billing_period(v_cur, v_freq, v_rev);
    v_ps := (v_period->>'period_start')::date;
    v_pe := (v_period->>'period_end')::date;

    -- A bounded profile stops at its end_date.
    exit when prof.end_date is not null and v_ps > prof.end_date;

    -- Periods that close before billing began are not expected at all.
    if v_pe >= prof.start_date then
      bill_date    := v_cur;
      period_start := v_ps;
      period_end   := v_pe;
      billed := exists (
        select 1 from accounting_invoice i
        where i.billing_profile_id = p_profile_id
          and i.status <> 'void'
          and i.period_start is not null
          and i.period_end   is not null
          and i.period_start <= v_pe
          and i.period_end   >= v_ps);
      is_due    := (v_cur <= v_run);
      in_window := (v_pe >= v_floor);
      return next;
    end if;

    exit when v_cur > v_run;             -- emit exactly one period past the run date
    v_cur := advance_next_invoice_date(v_cur, v_freq, v_rev);
  end loop;
  return;
end;
$function$;

comment on function public.billing_expected_periods(uuid, date, int) is
  'Every billing period a profile is expected to have invoiced, from the bill date '
  'its start_date implies through the run date (plus one period past it), each row '
  'flagged with whether a non-void invoice overlaps it. Read-only; reuses the locked '
  'period/advance/seed math. Shared by the activation anchor, the roll-forward guard '
  'and the reconcile gap sweep.';

revoke execute on function public.billing_expected_periods(uuid, date, int) from public, anon;
grant  execute on function public.billing_expected_periods(uuid, date, int) to authenticated, service_role;


-- ── The bill date of the first period with no non-void invoice ───────────────
create or replace function public.first_unbilled_bill_date(
  p_profile_id uuid,
  p_run_date   date default null
) returns date
language sql
stable
security definer
set search_path to 'public'
as $function$
  select min(p.bill_date)
  from billing_expected_periods(p_profile_id, p_run_date) p
  where not p.billed;
$function$;

comment on function public.first_unbilled_bill_date(uuid, date) is
  'Bill date of the earliest period this profile has not invoiced — the date '
  'next_invoice_date should be sitting on. Null when the schedule is not derivable.';

revoke execute on function public.first_unbilled_bill_date(uuid, date) from public, anon;
grant  execute on function public.first_unbilled_bill_date(uuid, date) to authenticated, service_role;


-- ============================================================================
-- CHANGE 1 — ACTIVATION ANCHOR
--
-- A usage_based profile has no admission stub: generate_admission_catchup_for_profile
-- deliberately declines to write one because the recurring run bills those
-- periods as assignment segments. That only works if next_invoice_date starts at
-- the FIRST period the profile owes — which is what this does. It only ever
-- moves the date EARLIER (to the first unbilled period); it can never push a
-- date forward, so it cannot itself open a gap.
--
-- Deliberately NOT anchored:
--   * existing_resident_import / legacy imports — their pre-CRM history is
--     un-invoiced ON PURPOSE (billed out of QuickBooks); anchoring back would
--     re-bill it.
--   * Kaiser / Sutter — LOA lane, max_invoices, manual schedule.
--   * calendar_based — unchanged; the admission stub path still owns them.
-- ============================================================================
create or replace function public.anchor_usage_based_next_invoice_date(
  p_profile_id uuid,
  p_run_date   date    default null,
  p_dry_run    boolean default false
) returns jsonb
language plpgsql
security definer
set search_path to 'public'
as $function$
declare
  v_run    date := coalesce(p_run_date, (now() at time zone 'America/Los_Angeles')::date);
  prof     billing_profile%rowtype;
  al       payer_alias%rowtype;
  v_first  date;
  v_stored date;
  v_name   text;
begin
  select * into prof from billing_profile where id = p_profile_id;
  if not found then
    return jsonb_build_object('anchored', false, 'reason', 'profile not found'); end if;

  select * into al from payer_alias where id = prof.payer_alias_id;
  if not found then
    return jsonb_build_object('anchored', false, 'reason', 'payer_alias not found'); end if;

  if al.billing_type <> 'usage_based' then
    return jsonb_build_object('anchored', false, 'reason', 'not usage_based — admission stub path owns this profile'); end if;
  if al.canonical in ('kaiser', 'sutter') then
    return jsonb_build_object('anchored', false, 'reason', 'LOA payer — invoices are issued by the LOA lane'); end if;
  if prof.status <> 'active' or coalesce(prof.recurring_enabled, false) = false
     or coalesce(prof.billing_active, true) = false then
    return jsonb_build_object('anchored', false, 'reason', 'profile is not an active recurring profile'); end if;
  if coalesce(prof.is_soft_deleted, false) then
    return jsonb_build_object('anchored', false, 'reason', 'profile is soft-deleted'); end if;
  if prof.start_date is null then
    return jsonb_build_object('anchored', false, 'reason', 'no start_date'); end if;
  if prof.start_date > v_run then
    return jsonb_build_object('anchored', false, 'reason', 'start_date is in the future'); end if;
  if prof.activation_mode = 'existing_resident_import'
     or coalesce(prof.is_legacy_import, false) or coalesce(prof.is_imported, false) then
    return jsonb_build_object('anchored', false, 'reason', 'imported profile — pre-CRM history is intentionally un-invoiced'); end if;

  v_first  := first_unbilled_bill_date(p_profile_id, v_run);
  v_stored := prof.next_invoice_date;

  if v_first is null then
    return jsonb_build_object('anchored', false, 'reason', 'no derivable schedule for this alias'); end if;

  -- Backwards-only. A stored date that is already at (or before) the first
  -- unbilled period is correct or conservative; leave it alone.
  if v_stored is not null and v_stored <= v_first then
    return jsonb_build_object('anchored', false, 'reason', 'already anchored at or before the first unbilled period',
      'next_invoice_date', to_char(v_stored, 'YYYY-MM-DD'),
      'first_unbilled', to_char(v_first, 'YYYY-MM-DD')); end if;

  if p_dry_run then
    return jsonb_build_object('anchored', false, 'dry_run', true,
      'would_set', to_char(v_first, 'YYYY-MM-DD'),
      'from', to_char(v_stored, 'YYYY-MM-DD')); end if;

  update billing_profile
     set next_invoice_date = v_first,
         updated_at = now()
   where id = p_profile_id;

  select nullif(trim(coalesce(r.first_name, '') || ' ' || coalesce(r.last_name, '')), '')
    into v_name from resident r where r.id = prof.resident_id;
  v_name := coalesce(v_name, 'resident ' || prof.resident_id::text);

  insert into billing_audit_log (
    resident_id, entity_type, entity_id, action, field_changes,
    performed_by, performed_at, notes)
  values (
    prof.resident_id::text, 'billing_profile', p_profile_id::text,
    'usage_based_activation_anchor',
    jsonb_build_object('next_invoice_date', jsonb_build_object(
      'from', to_char(v_stored, 'YYYY-MM-DD'), 'to', to_char(v_first, 'YYYY-MM-DD')))::text,
    'system:usage-based-activation-anchor', now(),
    format('%s (%s) activated with billing start %s: next invoice date anchored %s -> %s '
        || 'so the recurring run bills every period from the start date forward.',
           v_name, coalesce(al.alias, al.canonical), to_char(prof.start_date, 'YYYY-MM-DD'),
           coalesce(to_char(v_stored, 'YYYY-MM-DD'), '(none)'), to_char(v_first, 'YYYY-MM-DD')));

  return jsonb_build_object('anchored', true,
    'from', to_char(v_stored, 'YYYY-MM-DD'),
    'to',   to_char(v_first, 'YYYY-MM-DD'),
    'start_date', to_char(prof.start_date, 'YYYY-MM-DD'),
    'payer', coalesce(al.alias, al.canonical));
end;
$function$;

comment on function public.anchor_usage_based_next_invoice_date(uuid, date, boolean) is
  'Anchors a usage_based profile''s next_invoice_date at its first unbilled period '
  'so a backdated activation bills every missed period forward. Moves the date '
  'EARLIER only; never touches calendar_based, LOA or imported profiles.';

revoke execute on function public.anchor_usage_based_next_invoice_date(uuid, date, boolean) from public, anon;
grant  execute on function public.anchor_usage_based_next_invoice_date(uuid, date, boolean) to authenticated, service_role;


-- ── Anchor on INSERT ─────────────────────────────────────────────────────────
-- Every creation path lands here: the Activation Wizard (which INSERTs the
-- billing_profile row straight from the client — this is the path that produced
-- the three unbilled profiles), activate_resident(), the Add Profile dialog and
-- any import script. Fixing it at the table is the only fix that covers them all.
-- Never raises: a profile must be creatable even if anchoring fails.
create or replace function public.anchor_usage_based_on_profile_insert()
returns trigger
language plpgsql
security definer
set search_path to 'public'
as $function$
begin
  begin
    perform anchor_usage_based_next_invoice_date(new.id);
  exception when others then
    -- Never block profile creation on the anchor.
    insert into system_alert (
      alert_type, alert_domain, severity, notify_roles, context_key,
      title, description, action_url, triggered_at,
      resident_id, source_entity_type, source_entity_id, escalation_status)
    values (
      'usage_based_anchor_failed', 'billing', 'warning',
      array['accounting_manager'], 'usage_based_anchor_failed:' || new.id::text,
      'Could not anchor the first invoice date on a new billing profile.',
      format('anchor_usage_based_next_invoice_date failed: %s. Check next_invoice_date by hand '
          || 'before the next recurring run.', SQLERRM),
      '/residents/' || new.resident_id::text, now(),
      new.resident_id, 'billing_profile', new.id::text, 'none')
    on conflict do nothing;
  end;
  return null;
end;
$function$;

drop trigger if exists trg_anchor_usage_based_on_insert on public.billing_profile;
create trigger trg_anchor_usage_based_on_insert
  after insert on public.billing_profile
  for each row
  execute function public.anchor_usage_based_on_profile_insert();


-- ============================================================================
-- CHANGE 2 — ROLL-FORWARD GUARD
--
-- next_invoice_date may never step OVER a period that has no non-void invoice.
-- The normal engine advance is unaffected: after a period is invoiced, the next
-- bill date has nothing unbilled between it and the old one.
--
-- Modes (app_config 'billing_roll_forward_guard'):
--   enforce (default) — block a forward move that jumps over an unbilled period
--                       inside the jump window [old, new); ALERT (but allow) when
--                       the only unbilled period is BEHIND the current date.
--   strict            — additionally block while any due period behind the
--                       current date is unbilled. Freezes the profile until the
--                       gap is back-billed; on this database that would today
--                       freeze 8 profiles carrying an old gap, so it is not the
--                       default.
--   observe           — never block; alert only.
--   off               — disabled.
--
-- Escape hatch for deliberate repositioning (the reconcile back-bill lane uses
-- it): select set_config('billing.allow_unbilled_skip', 'on', true);
-- ============================================================================
create or replace function public.enforce_no_unbilled_skip()
returns trigger
language plpgsql
security definer
set search_path to 'public'
as $function$
declare
  v_run     date := (now() at time zone 'America/Los_Angeles')::date;
  v_mode    text := lower(coalesce(nullif((select c.value from app_config c
                                            where c.key = 'billing_roll_forward_guard'), ''), 'enforce'));
  v_skipped date;
  v_behind  date;
  v_name    text;
  v_payer   text;
  v_blocked boolean := false;
  v_ctx     text;
begin
  if v_mode = 'off' then return new; end if;
  if coalesce(current_setting('billing.allow_unbilled_skip', true), 'off') = 'on' then return new; end if;

  -- Forward moves only. A null -> date anchor and any backward correction are
  -- always allowed (they can only reduce the amount of unbilled time).
  if new.next_invoice_date is null or old.next_invoice_date is null then return new; end if;
  if new.next_invoice_date <= old.next_invoice_date then return new; end if;

  -- Only a live recurring profile has a schedule worth defending.
  if new.status <> 'active' or coalesce(new.recurring_enabled, false) = false
     or coalesce(new.billing_active, true) = false
     or coalesce(new.is_soft_deleted, false) then
    return new;
  end if;

  -- Imported profiles carry intentionally un-invoiced pre-CRM history.
  if new.activation_mode = 'existing_resident_import'
     or coalesce(new.is_legacy_import, false) or coalesce(new.is_imported, false) then
    return new;
  end if;

  -- Unbilled period being stepped over by THIS move.
  select min(p.bill_date) into v_skipped
  from billing_expected_periods(new.id, v_run) p
  where not p.billed
    and p.bill_date >= old.next_invoice_date
    and p.bill_date <  new.next_invoice_date;

  -- Unbilled period already behind the cursor (a pre-existing gap).
  select min(p.bill_date) into v_behind
  from billing_expected_periods(new.id, v_run) p
  where not p.billed and p.is_due and p.bill_date < old.next_invoice_date;

  if v_skipped is null and v_behind is null then return new; end if;

  v_blocked := (v_mode = 'enforce' and v_skipped is not null)
            or (v_mode = 'strict'  and (v_skipped is not null or v_behind is not null));

  select nullif(trim(coalesce(r.first_name, '') || ' ' || coalesce(r.last_name, '')), '')
    into v_name from resident r where r.id = new.resident_id;
  v_name  := coalesce(v_name, 'resident ' || new.resident_id::text);
  v_payer := coalesce(new.payer_name, 'unknown payer');

  v_ctx := 'billing_roll_forward_unbilled:' || new.id::text
        || ':' || to_char(coalesce(v_skipped, v_behind), 'YYYY-MM-DD');

  insert into system_alert (
    alert_type, alert_domain, severity, notify_roles, context_key,
    title, description, action_url, triggered_at,
    resident_id, source_entity_type, source_entity_id, escalation_status)
  values (
    case when v_blocked then 'billing_roll_forward_blocked' else 'billing_unbilled_period_detected' end,
    'billing',
    case when v_blocked then 'critical' else 'warning' end,
    array['accounting_manager', 'executive_director'], v_ctx,
    case when v_blocked
         then format('Billing date for %s (%s) was NOT advanced — %s has no invoice.',
                     v_name, v_payer, to_char(coalesce(v_skipped, v_behind), 'YYYY-MM-DD'))
         else format('%s (%s) has an unbilled period at %s.',
                     v_name, v_payer, to_char(coalesce(v_behind, v_skipped), 'YYYY-MM-DD')) end,
    format('A move of next_invoice_date from %s to %s was seen.%s%s Run '
        || 'select reconcile_billing_dates(null, null, ''observe'') to see the gap, and back-bill it '
        || 'with gap mode ''apply''.',
           to_char(old.next_invoice_date, 'YYYY-MM-DD'), to_char(new.next_invoice_date, 'YYYY-MM-DD'),
           case when v_skipped is not null
                then format(' It would have stepped over the unbilled period billing on %s.',
                            to_char(v_skipped, 'YYYY-MM-DD')) else '' end,
           case when v_behind is not null
                then format(' An earlier period billing on %s is also unbilled.',
                            to_char(v_behind, 'YYYY-MM-DD')) else '' end),
    '/residents/' || new.resident_id::text, now(),
    new.resident_id, 'billing_profile', new.id::text, 'none')
  on conflict do nothing;

  if v_blocked then
    insert into billing_audit_log (
      resident_id, entity_type, entity_id, action, field_changes,
      performed_by, performed_at, notes)
    values (
      new.resident_id::text, 'billing_profile', new.id::text,
      'billing_roll_forward_blocked',
      jsonb_build_object('next_invoice_date', jsonb_build_object(
        'from', to_char(old.next_invoice_date, 'YYYY-MM-DD'),
        'rejected', to_char(new.next_invoice_date, 'YYYY-MM-DD')))::text,
      'system:roll-forward-guard', now(),
      format('Refused to advance %s (%s) past the unbilled period billing on %s; date held at %s.',
             v_name, v_payer, to_char(coalesce(v_skipped, v_behind), 'YYYY-MM-DD'),
             to_char(old.next_invoice_date, 'YYYY-MM-DD')));

    -- Hold the date. The write itself is not rejected: an engine mid-run must
    -- not lose the rest of its work over this.
    new.next_invoice_date := old.next_invoice_date;
  end if;

  return new;
end;
$function$;

drop trigger if exists trg_enforce_no_unbilled_skip on public.billing_profile;
create trigger trg_enforce_no_unbilled_skip
  before update of next_invoice_date on public.billing_profile
  for each row
  execute function public.enforce_no_unbilled_skip();

-- ============================================================================
-- CHANGE 1 (cont.) — the two creation-path functions, reissued with the
-- usage_based anchor wired in. Both bodies are the LIVE definitions
-- (pg_get_functiondef, verified byte-identical to supabase/functions-snapshot/
-- modulo line endings on 2026-08-29); the marked blocks are the only edits.
-- No billing math, no invoice write, no calendar_based behaviour changes.
-- ============================================================================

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
  v_number text; v_inv_id uuid; v_anchor jsonb;
begin
  select * into prof from billing_profile where id = p_profile_id;
  if not found then return jsonb_build_object('created', false, 'reason', 'profile not found'); end if;
  select * into al from payer_alias where id = prof.payer_alias_id;
  if not found then return jsonb_build_object('created', false, 'reason', 'payer_alias not found'); end if;
  select * into res from resident where id = prof.resident_id;

  if coalesce(prof.billing_active, true) = false then
    return jsonb_build_object('created', false, 'reason', 'billing_active=false (imported, not yet live)'); end if;
  if prof.start_date is null then return jsonb_build_object('created', false, 'reason', 'no start_date'); end if;
  if prof.start_date > v_run then return jsonb_build_object('created', false, 'reason', 'start_date is in the future'); end if;

  -- Only calendar_based payers get a prorated stub. A usage_based admission is
  -- billed as assignment segments by the recurring run — which bills exactly the
  -- ONE period sitting at next_invoice_date, so it can only pick up a backdated
  -- admission if that date is anchored at the first period the profile owes.
  -- Anchoring it here (instead of returning and leaving whatever the creating
  -- client wrote) is what closes the "activated with a forward date, back
  -- periods never bill" hole. No invoice is written on this path — unchanged.
  if al.billing_type <> 'calendar_based' then
    v_anchor := anchor_usage_based_next_invoice_date(p_profile_id, v_run);
    return jsonb_build_object('created', false,
      'reason', 'usage_based admission billed by recurring run segments — no stub',
      'anchor', v_anchor,
      'next_invoice_date', coalesce(v_anchor->>'to',
                                    to_char(prof.next_invoice_date, 'YYYY-MM-DD')));
  end if;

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

CREATE OR REPLACE FUNCTION public.activate_resident(p_resident_id uuid, p_payer_alias_id uuid, p_activation_mode text DEFAULT 'new_move_in'::text, p_billing_start_date date DEFAULT NULL::date, p_rate_amount numeric DEFAULT NULL::numeric, p_pay_terms text DEFAULT NULL::text, p_authorization_start_date date DEFAULT NULL::date, p_authorization_exp_date date DEFAULT NULL::date, p_billing_contact_name text DEFAULT NULL::text, p_billing_contact_email text DEFAULT NULL::text, p_billing_contact_phone text DEFAULT NULL::text, p_payer_email text DEFAULT NULL::text, p_rp_name text DEFAULT NULL::text, p_rp_phone text DEFAULT NULL::text, p_rp_email text DEFAULT NULL::text, p_medi_cal_cin text DEFAULT NULL::text, p_secondary_type text DEFAULT NULL::text, p_secondary_amount numeric DEFAULT NULL::numeric, p_secondary_billing_start date DEFAULT NULL::date, p_run_date date DEFAULT NULL::date, p_dry_run boolean DEFAULT true)
 RETURNS jsonb
 LANGUAGE plpgsql
AS $function$
declare
  v_run        date := coalesce(p_run_date, (now() at time zone 'America/Los_Angeles')::date);
  al           payer_alias%rowtype;
  res          resident%rowtype;
  v_move_in    date;
  v_mode       text := case when p_activation_mode = 'existing_resident_import'
                            then 'existing_resident_import' else 'new_move_in' end;
  v_import     boolean := (v_mode = 'existing_resident_import');
  v_bstart     date;
  v_is_recup   boolean; v_is_lt boolean; v_is_charity boolean; v_is_loa boolean; v_is_kaiser boolean;
  v_rate_type  text; v_rate numeric; v_pay_terms text; v_freq text; v_recurring boolean;
  v_nid        date; v_btype text; v_catch_path text;
  v_primary_id uuid; v_catch jsonb;
  v_sec_type   text; v_sec_alias payer_alias%rowtype;
  v_sec_start  date; v_sec_nid date; v_sec_id uuid; v_sec_plan jsonb := null; v_sec_catch jsonb := null;
  v_party      jsonb;
begin
  select * into res from resident where id = p_resident_id;
  if not found then return jsonb_build_object('ok',false,'error','resident not found'); end if;

  select * into al from payer_alias where id = p_payer_alias_id;
  if not found then return jsonb_build_object('ok',false,'error','payer_alias not found'); end if;

  select a.start_date into v_move_in
  from assignment a
  where a.resident_id = p_resident_id and a.status = 'active'
  order by a.start_date desc limit 1;
  if v_move_in is null then
    return jsonb_build_object('ok',false,'error','no active assignment — resident is not placed in a bed');
  end if;

  v_is_recup   := al.canonical = 'mastercare_recuperative';
  v_is_lt      := al.canonical = 'mastercare_long_term';
  v_is_charity := al.canonical = 'charity_subsidy';
  v_is_loa     := al.max_invoices is not null;
  v_is_kaiser  := al.canonical = 'kaiser';

  if v_is_lt and coalesce(p_secondary_type,'charity') = 'private_pay'
     and coalesce(p_secondary_amount,0) <= 0 then
    return jsonb_build_object('ok',false,'error','MC Long-Term private_pay secondary requires p_secondary_amount > 0');
  end if;

  v_bstart := case when v_import then coalesce(p_billing_start_date, v_move_in) else v_move_in end;

  v_rate := coalesce(p_rate_amount, al.default_rate,
                     case when v_is_recup then 202.70 when v_is_charity then 0 else null end);
  if v_rate is null then
    return jsonb_build_object('ok',false,'error','rate_amount required (no default on alias)');
  end if;
  if v_rate <= 0 and not v_is_charity then
    return jsonb_build_object('ok',false,'error','rate_amount must be > 0 for a billable payer');
  end if;

  v_rate_type := case when v_is_recup then 'daily' else 'monthly' end;
  v_pay_terms := coalesce(p_pay_terms,
                          case when coalesce(al.payment_terms_days,30)=0 then 'due_on_receipt'
                               else 'net_'||coalesce(al.payment_terms_days,30)::text end);
  v_freq      := case when al.invoice_schedule = '15th_and_last' then 'semi_monthly' else 'monthly' end;
  v_recurring := coalesce(al.automation_enabled, false);

  v_btype := case al.canonical
               when 'mastercare_recuperative' then 'recuperative'
               when 'mastercare_long_term'    then 'long_term'
               when 'asc' then 'long_term' when 'alta' then 'long_term'
               when 'calaim' then 'long_term' when 'ils' then 'long_term'
               when 'kaiser' then 'other' when 'sutter' then 'other'
               when 'charity_subsidy' then 'supplemental'
               else 'private_pay' end;

  v_nid := compute_next_invoice_date_from_start(v_bstart, al.invoice_schedule, al.billing_period_days);
  if v_import and al.invoice_schedule = '20th_of_month' then
    v_nid := (date_trunc('month', v_bstart)::date - interval '1 month')::date + 19;
  end if;

  v_catch_path := case
    when v_is_charity then 'none (charity $0)'
    when v_is_loa and v_is_kaiser and not v_import then 'loa_invoice_1'
    when v_is_loa then 'none (manual LOA later)'
    when al.billing_type = 'calendar_based' then 'admission_catchup_stub'
    -- usage_based: no stub invoice, but the first-period anchor must be set so
    -- the recurring run bills every period from billing start forward.
    else 'usage_based_anchor' end;

  v_party := jsonb_strip_nulls(jsonb_build_object(
    'responsible_party_name', p_rp_name, 'responsible_party_phone', p_rp_phone,
    'responsible_party_email', p_rp_email, 'medi_cal_cin', p_medi_cal_cin));

  if v_is_lt then
    v_sec_type := coalesce(p_secondary_type, 'charity');
    if v_sec_type = 'private_pay' then
      select * into v_sec_alias from payer_alias where canonical='private_pay' and active limit 1;
      v_sec_start := case when v_import and p_secondary_billing_start is not null
                          then p_secondary_billing_start else v_bstart end;
      v_sec_nid := compute_next_invoice_date_from_start(v_sec_start, v_sec_alias.invoice_schedule, v_sec_alias.billing_period_days);
      if v_import and v_sec_alias.invoice_schedule = '20th_of_month' then
        v_sec_nid := (date_trunc('month', v_sec_start)::date - interval '1 month')::date + 19;
      end if;
      v_sec_plan := jsonb_build_object('type','private_pay','payer',v_sec_alias.alias,'rate',p_secondary_amount,
        'start_date',v_sec_start,'next_invoice_date',v_sec_nid,'recurring',true,'catch_up','admission_catchup_stub');
    else
      select * into v_sec_alias from payer_alias where canonical='charity_subsidy' and active limit 1;
      v_sec_plan := jsonb_build_object('type','charity','payer',v_sec_alias.alias,'rate',0,
        'start_date',v_bstart,'next_invoice_date',null,'recurring',false,'catch_up','none');
    end if;
  end if;

  -- ── DRY RUN ──────────────────────────────────────────────────────
  if p_dry_run then
    return jsonb_build_object('ok',true,'dry_run',true,
      'resident', res.first_name||' '||res.last_name, 'run_date', v_run,
      'resident_party_writes', v_party,
      'primary', jsonb_build_object(
        'payer',al.alias,'canonical',al.canonical,'activation_mode',v_mode,
        'move_in_date',v_move_in,'billing_start_date',v_bstart,'rate_type',v_rate_type,'rate_amount',v_rate,
        'pay_terms',v_pay_terms,'recurring_enabled',v_recurring,'recurring_frequency',v_freq,
        'next_invoice_date',v_nid,'billing_type',v_btype,
        'authorization_required',coalesce(al.authorization_required,false),
        'recoup_start_date', case when v_is_recup then v_move_in else null end,
        'catch_up_action',v_catch_path),
      'secondary', v_sec_plan);
  end if;

  -- ── REAL RUN ─────────────────────────────────────────────────────
  if exists (select 1 from billing_profile
             where resident_id=p_resident_id and payer_alias_id=p_payer_alias_id and status='active') then
    return jsonb_build_object('ok',false,'error','an active profile already exists for this resident + payer');
  end if;

  -- Persist responsible party + CIN BEFORE the profile insert, so the catch-up's
  -- responsible_party_email fallback resolves on the first invoice. coalesce
  -- keeps existing values when a param is null (never wipes).
  if v_party <> '{}'::jsonb then
    update resident set
      responsible_party_name  = coalesce(p_rp_name, responsible_party_name),
      responsible_party_phone = coalesce(p_rp_phone, responsible_party_phone),
      responsible_party_email = coalesce(p_rp_email, responsible_party_email),
      medi_cal_cin            = coalesce(p_medi_cal_cin, medi_cal_cin)
    where id = p_resident_id;
  end if;

  insert into billing_profile (
    resident_id, payer_alias_id, payer_name, payer_type, payer_email, billing_type,
    billing_contact_name, billing_contact_email, billing_contact_phone,
    rate_type, rate_amount, pay_terms, start_date, status, billing_active,
    recurring_enabled, recurring_frequency, next_invoice_date, activation_mode,
    authorization_required, authorization_start_date, authorization_exp_date,
    recoup_start_date, billing_setup_complete
  ) values (
    p_resident_id, p_payer_alias_id, al.alias, al.canonical, p_payer_email, v_btype,
    coalesce(p_billing_contact_name, al.alias), p_billing_contact_email, p_billing_contact_phone,
    v_rate_type, v_rate, v_pay_terms, v_bstart, 'active', true,
    v_recurring, v_freq, v_nid, v_mode,
    coalesce(al.authorization_required,false), p_authorization_start_date, p_authorization_exp_date,
    case when v_is_recup then v_move_in else null end, true
  ) returning id into v_primary_id;

  if v_catch_path = 'loa_invoice_1' then
    perform generate_loa_invoice(v_primary_id, 1, v_run);
    v_catch := jsonb_build_object('action','loa_invoice_1','status','requested');
  elsif v_catch_path = 'admission_catchup_stub' then
    v_catch := generate_admission_catchup_for_profile(v_primary_id, v_run);
  elsif v_catch_path = 'usage_based_anchor' then
    v_catch := jsonb_build_object('action', 'usage_based_anchor', 'status', 'no_invoice',
      'anchor', anchor_usage_based_next_invoice_date(v_primary_id, v_run));
  else
    v_catch := jsonb_build_object('action',v_catch_path,'status','no_invoice');
  end if;

  if v_is_lt then
    if v_sec_type = 'private_pay' then
      insert into billing_profile (
        resident_id, payer_alias_id, payer_name, payer_type, billing_type, billing_contact_name,
        rate_type, rate_amount, pay_terms, start_date, status, billing_active,
        recurring_enabled, recurring_frequency, next_invoice_date, activation_mode, billing_setup_complete
      ) values (
        p_resident_id, v_sec_alias.id, 'Private Pay (Resident''s Portion)', v_sec_alias.canonical, 'private_pay',
        coalesce(p_billing_contact_name,'Resident'), 'monthly', p_secondary_amount,
        case when coalesce(v_sec_alias.payment_terms_days,30)=0 then 'due_on_receipt'
             else 'net_'||coalesce(v_sec_alias.payment_terms_days,30)::text end,
        v_sec_start, 'active', true, coalesce(v_sec_alias.automation_enabled,true), 'monthly',
        v_sec_nid, v_mode, true
      ) returning id into v_sec_id;
      v_sec_catch := generate_admission_catchup_for_profile(v_sec_id, v_run);
    else
      insert into billing_profile (
        resident_id, payer_alias_id, payer_name, payer_type, billing_type, billing_contact_name,
        rate_type, rate_amount, pay_terms, start_date, status, billing_active,
        recurring_enabled, recurring_frequency, next_invoice_date, activation_mode, billing_setup_complete
      ) values (
        p_resident_id, v_sec_alias.id, v_sec_alias.alias, v_sec_alias.canonical, 'supplemental',
        coalesce(p_billing_contact_name,'Resident'), 'monthly', 0,
        case when coalesce(v_sec_alias.payment_terms_days,30)=0 then 'due_on_receipt'
             else 'net_'||coalesce(v_sec_alias.payment_terms_days,30)::text end,
        v_bstart, 'active', true, coalesce(v_sec_alias.automation_enabled,false), 'monthly',
        null, v_mode, true
      ) returning id into v_sec_id;
      v_sec_catch := jsonb_build_object('action','none','status','charity_no_invoice');
    end if;
  end if;

  return jsonb_build_object('ok',true,'dry_run',false,
    'primary_profile_id', v_primary_id, 'next_invoice_date', v_nid,
    'resident_party_writes', v_party,
    'primary_catch_up', v_catch, 'secondary_profile_id', v_sec_id, 'secondary_catch_up', v_sec_catch);
end;
$function$;

-- ============================================================================
-- CHANGE 3 — BACKWARD RECONCILE (gap detection + back-billing)
--
-- reconcile_billing_dates() only ever looked FORWARD: it walks to the first
-- period with no invoice and moves next_invoice_date there, but it (a) skips any
-- profile with zero invoices outright and (b) ignores every period that ends
-- before that profile's FIRST invoice. Both rules exist to protect legacy
-- imports from being re-billed, and together they make it structurally unable to
-- see an unbilled period behind the cursor — which is exactly the shape of the
-- Salanieta / Vera / Walter hole.
--
-- This is the missing backward pass. For every active recurring profile it
-- computes each period from start_date to the run date and reports the ones with
-- no non-void invoice. In apply mode it back-bills them through the SAME engine
-- that would have billed them on the day: it points next_invoice_date at the
-- missing bill date, calls generate_invoices_for_profile(), and restores the
-- cursor afterwards. calendar_based gets its full-period invoice, usage_based
-- gets its per-assignment segments at the payer's proration and hold rules.
-- Nothing here re-implements billing math.
--
-- MODE (app_config 'billing_gap_backbill_mode', or the p_mode argument):
--   observe (default) — detect, alert, audit. No invoice is written, no date is
--                       touched.
--   apply             — back-bill eligible gaps, then re-point the cursor at the
--                       first period that is still unbilled. A profile whose
--                       forward schedule was already correct ends the run with
--                       the same next_invoice_date it started with.
--
-- NEVER back-billed (reported only):
--   * imported / legacy profiles (pre-CRM history is un-invoiced on purpose)
--   * Kaiser / Sutter (LOA lane) and every manual-schedule alias
--   * a discharged / currently unplaced resident, or one on an active hold
--   * anything past authorization_exp_date, or past the MC Recuperative
--     90-day recoup cap
--   * gaps older than billing_gap_max_lookback_months (default 12)
-- ============================================================================
create or replace function public.reconcile_billing_gaps(
  p_run_date     date default null,
  p_mode         text default null,
  p_max_backbill int  default null
) returns jsonb
language plpgsql
security definer
set search_path to 'public'
as $function$
declare
  v_run   date := coalesce(p_run_date, (now() at time zone 'America/Los_Angeles')::date);
  v_mode  text := lower(coalesce(
                    nullif(p_mode, ''),
                    nullif((select c.value from app_config c
                             where c.key = 'billing_gap_backbill_mode'), ''),
                    'observe'));
  v_basis text := lower(coalesce(
                    nullif((select c.value from app_config c
                             where c.key = 'billing_gap_backbill_date_basis'), ''),
                    'today'));
  v_budget int := coalesce(
                    p_max_backbill,
                    nullif((select c.value from app_config c
                             where c.key = 'billing_gap_max_backbill_per_run'), '')::int,
                    25);
  prof    record;
  al      payer_alias%rowtype;
  gap     record;
  v_name  text;
  v_payer text;
  v_stop  date;
  v_saved date;
  v_final date;
  v_block text;
  v_res   jsonb;
  v_stub  jsonb;
  v_gap_list jsonb;
  v_gap_periods int;
  v_out_of_window int;
  v_made  int;
  v_failed int;
  v_changes text;
  v_ctx   text;
  v_scanned int := 0;
  v_skipped int := 0;
  v_clean   int := 0;
  v_with_gaps int := 0;
  v_total_gaps int := 0;
  v_total_out int := 0;
  v_backbilled int := 0;
  v_backbill_failed int := 0;
  v_blocked int := 0;
  v_errors int := 0;
  v_details jsonb := '[]'::jsonb;
begin
  if v_mode not in ('observe', 'apply') then
    raise exception 'billing_gap_backbill_mode must be observe or apply, got: %', v_mode;
  end if;

  for prof in
    select bp.*
    from billing_profile bp
    where bp.status = 'active'
      and bp.recurring_enabled = true
      and bp.billing_active = true
      and coalesce(bp.is_soft_deleted, false) = false
      and bp.start_date is not null
      and bp.start_date <= v_run
    order by bp.start_date, bp.id
  loop
    v_scanned := v_scanned + 1;

    -- Per-profile isolation: an error rolls back only this profile's writes.
    begin
      select * into al from payer_alias where id = prof.payer_alias_id;
      if not found then
        v_skipped := v_skipped + 1; continue; end if;

      -- LOA payers are invoiced by generate_loa_invoice against max_invoices,
      -- not by a calendar. Manual-schedule aliases have no derivable periods
      -- (billing_expected_periods returns nothing for them anyway).
      if al.canonical in ('kaiser', 'sutter')
         or al.invoice_schedule is null or al.invoice_schedule = 'manual' then
        v_skipped := v_skipped + 1; continue; end if;

      -- Imported profiles: the un-invoiced months before the CRM are deliberate.
      if prof.activation_mode = 'existing_resident_import'
         or coalesce(prof.is_legacy_import, false) or coalesce(prof.is_imported, false) then
        v_skipped := v_skipped + 1; continue; end if;

      -- ── DETECT ────────────────────────────────────────────────────────────
      select
        coalesce(jsonb_agg(jsonb_build_object(
          'bill_date',    to_char(p.bill_date, 'YYYY-MM-DD'),
          'period_start', to_char(p.period_start, 'YYYY-MM-DD'),
          'period_end',   to_char(p.period_end, 'YYYY-MM-DD'),
          'in_window',    p.in_window) order by p.bill_date) filter (where true), '[]'::jsonb),
        count(*) filter (where p.in_window),
        count(*) filter (where not p.in_window)
      into v_gap_list, v_gap_periods, v_out_of_window
      from billing_expected_periods(prof.id, v_run) p
      where not p.billed and p.is_due;

      if coalesce(v_gap_periods, 0) = 0 and coalesce(v_out_of_window, 0) = 0 then
        v_clean := v_clean + 1; continue; end if;

      v_with_gaps  := v_with_gaps + 1;
      v_total_gaps := v_total_gaps + coalesce(v_gap_periods, 0);
      v_total_out  := v_total_out + coalesce(v_out_of_window, 0);

      select nullif(trim(coalesce(r.first_name, '') || ' ' || coalesce(r.last_name, '')), '')
        into v_name from resident r where r.id = prof.resident_id;
      v_name  := coalesce(v_name, 'resident ' || prof.resident_id::text);
      v_payer := coalesce(al.alias, al.canonical, prof.payer_name, 'unknown payer');

      -- ── ELIGIBILITY FOR BACK-BILLING ──────────────────────────────────────
      v_block := null;
      if prof.end_date is not null then
        v_block := 'profile has an end_date — the wind-down window is a human decision';
      elsif coalesce(prof.rate_amount, 0) <= 0 then
        v_block := 'profile has no billable rate';
      elsif not exists (
        select 1 from assignment a
        where a.resident_id = prof.resident_id
          and a.start_date <= v_run
          and (a.end_date is null or a.end_date >= v_run)) then
        v_block := 'resident is not currently placed — the discharge/final-invoice lane owns this';
      elsif exists (
        select 1 from resident_hold_event h
        where h.resident_id = prof.resident_id and h.status = 'active') then
        v_block := 'resident is on an active hold — hold math owns the billing window';
      elsif prof.authorization_exp_date is not null and prof.authorization_exp_date < v_run then
        v_block := 'authorization expired';
      elsif coalesce(prof.max_invoices, al.max_invoices) is not null
            and coalesce(prof.invoices_generated, 0) >= coalesce(prof.max_invoices, al.max_invoices) then
        v_block := 'max invoices reached';
      end if;

      -- Hard stop: never back-bill a period that starts past the authorization,
      -- or past the MC Recuperative 90-day recoup cap. least() ignores nulls.
      v_stop := least(
        prof.authorization_exp_date,
        case when al.canonical = 'mastercare_recuperative' and prof.recoup_start_date is not null
             then prof.recoup_start_date + 90 end);

      -- Reset every per-profile scratch value. These are function-scoped, so a
      -- leftover v_final from the previous profile would otherwise be reported as
      -- THIS profile's restored date (a blocked profile appeared to have had its
      -- date moved when nothing was written).
      v_made := 0; v_failed := 0; v_saved := prof.next_invoice_date;
      v_final := null; v_stub := null; v_res := null;

      if v_mode = 'apply' and v_block is null and v_backbilled < v_budget then
        -- The cursor is repositioned deliberately here; exempt these writes from
        -- the roll-forward guard for the duration of this profile.
        perform set_config('billing.allow_unbilled_skip', 'on', true);

        -- A calendar_based profile that never billed anything is missing its
        -- PRORATED ADMISSION stub (start_date through the day before its first
        -- full period), not just whole periods. That invoice belongs to
        -- generate_admission_catchup_for_profile — the same call activation
        -- makes — so hand it back to that path rather than approximating it
        -- here. It carries its own guards (proration allowed, activation mode,
        -- no prior invoice) and converges next_invoice_date itself; the period
        -- loop below then re-reads the ledger and only fills what it left.
        if al.billing_type = 'calendar_based' and not exists (
             select 1 from accounting_invoice i
             where i.billing_profile_id = prof.id and i.status <> 'void')
        then
          v_stub := generate_admission_catchup_for_profile(prof.id, v_run);
          if coalesce((v_stub->>'created')::boolean, false) then
            v_made       := v_made + 1;
            v_backbilled := v_backbilled + 1;
            insert into billing_audit_log (
              resident_id, entity_type, entity_id, action, field_changes,
              performed_by, performed_at, notes)
            values (
              prof.resident_id::text, 'billing_profile', prof.id::text,
              'billing_gap_backbilled', v_stub::text,
              'system:billing-gap-reconcile', now(),
              format('Back-billed the missing prorated admission invoice (%s–%s) for %s (%s): %s',
                     v_stub->>'period_start', v_stub->>'period_end', v_name, v_payer,
                     v_stub->>'invoice_number'));
          end if;
        end if;

        for gap in
          select p.bill_date, p.period_start, p.period_end
          from billing_expected_periods(prof.id, v_run) p
          where not p.billed and p.is_due and p.in_window
          order by p.bill_date
        loop
          exit when v_backbilled >= v_budget;
          if v_stop is not null and gap.period_start > v_stop then
            continue;
          end if;


          update billing_profile
             set next_invoice_date = gap.bill_date, updated_at = now()
           where id = prof.id;

          v_res := generate_invoices_for_profile(
                     prof.id,
                     case when v_basis = 'period' then gap.bill_date else v_run end);

          if coalesce((v_res->>'created')::boolean, false) then
            v_made       := v_made + coalesce((v_res->>'invoices_created')::int, 1);
            v_backbilled := v_backbilled + coalesce((v_res->>'invoices_created')::int, 1);

            insert into billing_audit_log (
              resident_id, entity_type, entity_id, action, field_changes,
              performed_by, performed_at, notes)
            values (
              prof.resident_id::text, 'billing_profile', prof.id::text,
              'billing_gap_backbilled',
              jsonb_build_object('period', jsonb_build_object(
                'bill_date',    to_char(gap.bill_date, 'YYYY-MM-DD'),
                'period_start', to_char(gap.period_start, 'YYYY-MM-DD'),
                'period_end',   to_char(gap.period_end, 'YYYY-MM-DD')))::text,
              'system:billing-gap-reconcile', now(),
              format('Back-billed the unbilled %s–%s period for %s (%s): %s',
                     to_char(gap.period_start, 'YYYY-MM-DD'), to_char(gap.period_end, 'YYYY-MM-DD'),
                     v_name, v_payer, coalesce(v_res->>'invoices', v_res->>'invoice_number', v_res::text)));
          else
            v_failed := v_failed + 1;
            v_backbill_failed := v_backbill_failed + 1;
            v_gap_list := v_gap_list || jsonb_build_object(
              'bill_date', to_char(gap.bill_date, 'YYYY-MM-DD'),
              'backbill_failed', coalesce(v_res->>'reason', 'no invoice created'));
          end if;
        end loop;

        -- Restore the forward cursor. With every gap filled this lands back on
        -- the profile's own schedule — the same date it started the run with
        -- when that date was already correct. If any gap could NOT be filled the
        -- stored date is left exactly as it was: parking the engine on a period
        -- it cannot bill would stall the profile permanently.
        if v_failed = 0 then
          v_final := coalesce(first_unbilled_bill_date(prof.id, v_run), v_saved);
        else
          v_final := v_saved;
        end if;
        update billing_profile
           set next_invoice_date = v_final, updated_at = now()
         where id = prof.id
           and next_invoice_date is distinct from v_final;

        perform set_config('billing.allow_unbilled_skip', 'off', true);
      elsif v_block is not null then
        v_blocked := v_blocked + 1;
      end if;

      -- ── REPORT ────────────────────────────────────────────────────────────
      v_changes := jsonb_build_object('unbilled_periods', v_gap_list)::text;
      v_ctx := 'billing_gap:' || prof.id::text || ':' || coalesce(v_gap_list->0->>'bill_date', 'none');

      insert into system_alert (
        alert_type, alert_domain, severity, notify_roles, context_key,
        title, description, action_url, triggered_at,
        resident_id, source_entity_type, source_entity_id, escalation_status)
      values (
        case when v_made > 0 then 'billing_gap_backbilled' else 'billing_gap_detected' end,
        'billing',
        case when v_made > 0 then 'info' else 'warning' end,
        array['accounting_manager', 'executive_director'], v_ctx,
        case when v_made > 0
             then format('Back-billed %s missed period(s) for %s (%s).', v_made, v_name, v_payer)
             else format('%s (%s) has %s billing period(s) with no invoice.',
                         v_name, v_payer, coalesce(v_gap_periods, 0) + coalesce(v_out_of_window, 0)) end,
        format('Billing start %s. Unbilled period(s): %s.%s%s%s',
               to_char(prof.start_date, 'YYYY-MM-DD'),
               coalesce((select string_agg(format('%s→%s', e->>'period_start', e->>'period_end'), ', ')
                         from jsonb_array_elements(v_gap_list) e), 'none'),
               case when v_out_of_window > 0
                    then format(' %s of them are older than the back-bill window and will only ever be reported.',
                                v_out_of_window) else '' end,
               case when v_block is not null
                    then format(' Not back-billed automatically: %s.', v_block) else '' end,
               case when v_mode = 'observe'
                    then ' Observe mode — no invoice was written. Set app_config '
                      || '''billing_gap_backbill_mode'' to ''apply'' to let the sweep bill these.'
                    else '' end),
        '/residents/' || prof.resident_id::text, now(),
        prof.resident_id, 'billing_profile', prof.id::text, 'none')
      on conflict do nothing;

      -- One audit row per distinct gap set, not one per day.
      if v_mode = 'observe' and not exists (
        select 1 from billing_audit_log b
        where b.entity_id = prof.id::text
          and b.action = 'billing_gap_observe'
          and b.field_changes = v_changes
      ) then
        insert into billing_audit_log (
          resident_id, entity_type, entity_id, action, field_changes,
          performed_by, performed_at, notes)
        values (
          prof.resident_id::text, 'billing_profile', prof.id::text,
          'billing_gap_observe', v_changes,
          'system:billing-gap-reconcile', now(),
          format('Observe mode — %s (%s) has %s unbilled period(s) from billing start %s. '
              || 'No invoice was written.',
                 v_name, v_payer, coalesce(v_gap_periods, 0) + coalesce(v_out_of_window, 0),
                 to_char(prof.start_date, 'YYYY-MM-DD')));
      end if;

      v_details := v_details || jsonb_build_object(
        'profile_id',       prof.id,
        'resident',         v_name,
        'payer',            v_payer,
        'billing_type',     al.billing_type,
        'start_date',       to_char(prof.start_date, 'YYYY-MM-DD'),
        'next_invoice_date_before', to_char(v_saved, 'YYYY-MM-DD'),
        'next_invoice_date_after',  to_char(coalesce(v_final, v_saved), 'YYYY-MM-DD'),
        'gap_periods',      v_gap_list,
        'gaps_in_window',   coalesce(v_gap_periods, 0),
        'gaps_out_of_window', coalesce(v_out_of_window, 0),
        'invoices_backbilled', v_made,
        'backbill_blocked', v_block);

    exception when others then
      v_errors := v_errors + 1;
      perform set_config('billing.allow_unbilled_skip', 'off', true);
      -- Surface it. A profile that cannot be back-billed is money that stays
      -- unbilled; counting it in the return payload alone means nobody sees it.
      -- (The live database currently trips this on LLC-0003 / LLC-0005 /
      -- LLC-0008, whose invoice_sequence.last_seq sits one behind the highest
      -- number already used, so claim_invoice_number hands back a duplicate —
      -- a pre-existing fault this sweep only reveals. See the PR notes.)
      insert into system_alert (
        alert_type, alert_domain, severity, notify_roles, context_key,
        title, description, action_url, triggered_at,
        resident_id, source_entity_type, source_entity_id, escalation_status)
      values (
        'billing_gap_reconcile_error', 'billing', 'warning',
        array['accounting_manager'], 'billing_gap_reconcile_error:' || prof.id::text,
        'Billing gap sweep could not process a profile.',
        format('reconcile_billing_gaps failed on this profile: %s. Its next_invoice_date was '
            || 'left untouched; any unbilled period on it is still unbilled.', SQLERRM),
        '/residents/' || prof.resident_id::text, now(),
        prof.resident_id, 'billing_profile', prof.id::text, 'none')
      on conflict do nothing;
      v_details := v_details || jsonb_build_object('profile_id', prof.id, 'error', SQLERRM);
    end;
  end loop;

  return jsonb_build_object(
    'run_date',              to_char(v_run, 'YYYY-MM-DD'),
    'mode',                  v_mode,
    'date_basis',            v_basis,
    'profiles_scanned',      v_scanned,
    'skipped_not_eligible',  v_skipped,
    'no_gaps',               v_clean,
    'profiles_with_gaps',    v_with_gaps,
    'gap_periods',           v_total_gaps,
    'gap_periods_out_of_window', v_total_out,
    'invoices_backbilled',   v_backbilled,
    'backbill_failed',       v_backbill_failed,
    'backbill_blocked',      v_blocked,
    'errors',                v_errors,
    'details',               v_details);
end;
$function$;

comment on function public.reconcile_billing_gaps(date, text, int) is
  'Backward pass for the billing sweep: finds every period from a profile''s '
  'start_date to today that has no non-void invoice, reports it, and (apply mode) '
  'back-bills it through generate_invoices_for_profile so each payer gets its own '
  'path — calendar_based a full-period invoice, usage_based its per-assignment '
  'segments at the payer''s proration and hold rules. Handles zero-invoice '
  'profiles by anchoring on start_date. Never disturbs a correctly scheduled '
  'next_invoice_date. Mode from app_config billing_gap_backbill_mode.';

revoke execute on function public.reconcile_billing_gaps(date, text, int) from public, anon;
grant  execute on function public.reconcile_billing_gaps(date, text, int) to authenticated, service_role;


-- ============================================================================
-- reconcile_billing_dates — reissued so the daily sweep also runs the backward
-- pass. The forward date-correction logic below is UNCHANGED, character for
-- character, from 20260808120000_billing_date_reconcile_sweep.sql (verified
-- byte-identical against the live definition on 2026-08-29); the only edits are
-- the v_gap_result declaration, the reconcile_billing_gaps() call before the
-- return, and the 'gaps' key on the returned payload.
--
-- NOTE ON DRIFT: the copy currently live in the database is this same logic
-- re-applied in a hand-compacted form (whitespace and comments only — verified
-- statement for statement on 2026-08-29 against pg_get_functiondef). Applying
-- this file restores the repository's documented text and adds the delta; no
-- behaviour of the forward pass changes either way. The (date, text)
-- signature is deliberately kept, so the existing
--   select public.reconcile_billing_dates();
-- pg_cron job at 11:30 UTC keeps working untouched and picks the backward pass
-- up on its next firing.
-- ============================================================================

create or replace function public.reconcile_billing_dates(
  p_run_date date default null,
  p_mode     text default null
) returns jsonb
language plpgsql
security definer
set search_path to 'public'
as $function$
declare
  v_run   date := coalesce(p_run_date, (now() at time zone 'America/Los_Angeles')::date);
  v_mode  text := lower(coalesce(
                    nullif(p_mode, ''),
                    (select c.value from app_config c where c.key = 'billing_date_reconcile_mode'),
                    'observe'));
  prof    record;
  al      payer_alias%rowtype;
  v_resident_name text;
  v_payer text;
  v_is_reverse boolean;
  v_freq  text;
  v_cap   int;
  v_first_ps date;
  v_seed  date;
  v_cursor date;
  v_expected date;
  v_stored date;
  v_period jsonb;
  v_ps date;
  v_pe date;
  v_iter int;
  v_converged boolean;
  v_stop date;
  v_reason text;
  v_action text;
  v_orphans int;
  v_orphan_amt numeric;
  v_changes text;
  v_ctx text;
  v_scanned int := 0;
  v_skipped int := 0;
  v_in_sync int := 0;
  v_corrected int := 0;
  v_would int := 0;
  v_alerted int := 0;
  v_orphan_alerts int := 0;
  v_errors int := 0;
  v_details jsonb := '[]'::jsonb;
  v_gap_result jsonb := null;
begin
  if v_mode not in ('observe', 'apply') then
    raise exception 'billing_date_reconcile_mode must be observe or apply, got: %', v_mode;
  end if;

  for prof in
    select bp.*
    from billing_profile bp
    where bp.status = 'active'
      and bp.recurring_enabled = true
      and bp.billing_active = true
      and coalesce(bp.is_soft_deleted, false) = false
    order by bp.next_invoice_date nulls last, bp.id
  loop
    v_scanned := v_scanned + 1;

    -- Per-profile isolation: an error rolls back only this profile's writes.
    begin
      select * into al from payer_alias where id = prof.payer_alias_id;
      if not found then
        v_skipped := v_skipped + 1;
        continue;
      end if;

      -- ── HARD GUARDRAILS ────────────────────────────────────────────────────
      -- A bounded profile is winding down; its remaining billing window is a
      -- human decision, not ours.
      if prof.end_date is not null then
        v_skipped := v_skipped + 1;
        continue;
      end if;

      -- Discharged / not currently placed: Assignment is the source of truth.
      if not exists (
        select 1 from assignment a
        where a.resident_id = prof.resident_id
          and a.start_date <= v_run
          and (a.end_date is null or a.end_date >= v_run)
      ) then
        v_skipped := v_skipped + 1;
        continue;
      end if;

      -- On hold: hold math owns the billing window while the resident is out.
      if exists (
        select 1 from resident_hold_event h
        where h.resident_id = prof.resident_id
          and h.status = 'active'
      ) then
        v_skipped := v_skipped + 1;
        continue;
      end if;

      -- Authorization already expired.
      if prof.authorization_exp_date is not null
         and prof.authorization_exp_date < v_run then
        v_skipped := v_skipped + 1;
        continue;
      end if;

      -- Cap reached (Kaiser/Sutter LOAs default to 2 when nothing else is set).
      v_cap := coalesce(prof.max_invoices, al.max_invoices,
                        case when al.canonical in ('kaiser', 'sutter') then 2 end);
      if v_cap is not null and coalesce(prof.invoices_generated, 0) >= v_cap then
        v_skipped := v_skipped + 1;
        continue;
      end if;

      -- ── DERIVE THE EXPECTED BILL DATE ──────────────────────────────────────
      v_stored     := prof.next_invoice_date;
      v_is_reverse := (al.billing_period_direction = 'reverse');
      v_freq       := coalesce(prof.recurring_frequency, 'monthly');

      -- Void invoices are ignored entirely when finding what has been billed.
      select min(i.period_start) into v_first_ps
      from accounting_invoice i
      where i.billing_profile_id = prof.id
        and i.status <> 'void'
        and i.period_start is not null
        and i.period_end is not null;

      -- Nothing billed yet — the admission catch-up sweeps own this profile,
      -- not us. Rolling a never-billed profile backwards is how you re-bill
      -- history.
      if v_first_ps is null then
        v_skipped := v_skipped + 1;
        continue;
      end if;

      -- Manual-schedule aliases (Kaiser/Sutter/CalAIM) return null here; falling
      -- back to the stored date makes the walk forward-only for them, which is
      -- all an alert-only payer needs and cannot invent a bogus rollback.
      v_seed := coalesce(
        compute_next_invoice_date_from_start(prof.start_date, al.invoice_schedule, al.billing_period_days),
        v_stored);
      if v_seed is null then
        v_skipped := v_skipped + 1;
        continue;
      end if;

      v_cursor    := v_seed;
      v_iter      := 0;
      v_converged := false;
      v_expected  := null;

      loop
        v_iter := v_iter + 1;
        exit when v_iter > 600;   -- 50 years of monthly periods; a real runaway

        v_period := compute_billing_period(v_cursor, v_freq, v_is_reverse);
        v_ps := (v_period->>'period_start')::date;
        v_pe := (v_period->>'period_end')::date;

        -- Ignore everything that ends before the profile's FIRST real invoice.
        -- Legacy/imported profiles carry un-invoiced history that must never be
        -- re-billed just because no invoice row exists for it.
        if v_pe < v_first_ps then
          v_cursor := advance_next_invoice_date(v_cursor, v_freq, v_is_reverse);
          continue;
        end if;

        -- First period no non-void invoice overlaps. Overlap (not exact match)
        -- mirrors the calendar path's coverage test and is the conservative
        -- choice for usage_based profiles, whose segments subdivide a period
        -- after a transfer — a partially-billed period counts as covered rather
        -- than being re-billed.
        if not exists (
          select 1 from accounting_invoice i
          where i.billing_profile_id = prof.id
            and i.status <> 'void'
            and i.period_start is not null
            and i.period_end is not null
            and i.period_start <= v_pe
            and i.period_end   >= v_ps
        ) then
          v_expected  := v_cursor;
          v_converged := true;
          exit;
        end if;

        v_cursor := advance_next_invoice_date(v_cursor, v_freq, v_is_reverse);
      end loop;

      -- Never guess a date the walk could not derive.
      if not v_converged then
        v_skipped := v_skipped + 1;
        v_details := v_details || jsonb_build_object(
          'profile_id', prof.id, 'action', 'skipped', 'reason', 'walk_did_not_converge');
        continue;
      end if;

      if v_stored is not distinct from v_expected then
        v_in_sync := v_in_sync + 1;
        continue;
      end if;

      v_reason := case
                    when v_stored is null    then 'missing-date'
                    when v_expected > v_stored then 'billed-ahead'
                    else 'future-invoice-removed'
                  end;

      select nullif(trim(coalesce(r.first_name, '') || ' ' || coalesce(r.last_name, '')), '')
        into v_resident_name
      from resident r where r.id = prof.resident_id;
      v_resident_name := coalesce(v_resident_name, 'resident ' || prof.resident_id::text);
      v_payer := coalesce(al.alias, al.canonical, prof.payer_name, 'unknown payer');

      -- ── ORPHANED PAYMENT CHECK (rollback only) ─────────────────────────────
      -- A hard-deleted invoice leaves its payment rows pointing at an invoice_id
      -- that no longer resolves. Separate concern from the date — the date is
      -- still fixed per the rules below.
      v_orphans := 0;
      v_orphan_amt := 0;
      if v_reason = 'future-invoice-removed' then
        select count(*), coalesce(sum(p.amount), 0)
          into v_orphans, v_orphan_amt
        from accounting_payment p
        where p.resident_id = prof.resident_id
          and coalesce(p.is_soft_deleted, false) = false
          and p.invoice_id is not null
          and not exists (select 1 from accounting_invoice i where i.id = p.invoice_id);

        if v_orphans > 0 then
          insert into system_alert (
            alert_type, alert_domain, severity, notify_roles, context_key,
            title, description, action_url, triggered_at,
            resident_id, source_entity_type, source_entity_id, escalation_status)
          values (
            'billing_date_reconcile_orphan_payment', 'billing', 'critical',
            array['accounting_manager', 'executive_director'],
            'billing_date_reconcile_orphan_payment:' || prof.id::text,
            format('Deleted invoice for %s had a payment attached — review orphaned payment.',
                   v_resident_name),
            format('%s payment row(s) totalling $%s reference an invoice that no longer exists. '
                || 'The recurring date was reconciled separately; this payment still needs to be '
                || 'reallocated or reversed by hand.',
                   v_orphans, to_char(v_orphan_amt, 'FM999999990.00')),
            '/residents/' || prof.resident_id::text, now(),
            prof.resident_id, 'billing_profile', prof.id::text, 'none')
          on conflict do nothing;
          v_orphan_alerts := v_orphan_alerts + 1;
        end if;
      end if;

      -- ── ROUTE BY PAYER ─────────────────────────────────────────────────────
      v_action := case
                    when al.canonical in ('private_pay', 'private_pay_full_private_pay',
                                          'ils', 'alta')     then 'auto'
                    when al.canonical = 'mastercare_recuperative' then 'auto'
                    else 'alert'
                  end;

      -- Hard stop. Recuperative adds the 90-day recoup cap on top of auth expiry.
      -- least() ignores nulls, so an unset bound simply drops out.
      v_stop := least(
        prof.authorization_exp_date,
        case when al.canonical = 'mastercare_recuperative' and prof.recoup_start_date is not null
             then prof.recoup_start_date + 90 end);

      -- Never move the date to or past a stop the profile is not allowed to bill
      -- through. When in doubt, alert instead of change.
      if v_action = 'auto' and v_stop is not null and v_expected >= v_stop then
        v_action := 'alert_capped';
      end if;

      v_changes := jsonb_build_object(
        'next_invoice_date', jsonb_build_object(
          'from', to_char(v_stored, 'YYYY-MM-DD'),
          'to',   to_char(v_expected, 'YYYY-MM-DD')))::text;

      if v_action in ('alert', 'alert_capped') then
        -- ALERT ONLY — the date is never touched, in observe or apply.
        v_ctx := 'billing_date_reconcile_verify:' || prof.id::text
              || ':' || to_char(v_expected, 'YYYY-MM-DD');
        insert into system_alert (
          alert_type, alert_domain, severity, notify_roles, context_key,
          title, description, action_url, triggered_at,
          resident_id, source_entity_type, source_entity_id, escalation_status)
        values (
          'billing_date_reconcile_verify', 'billing', 'warning',
          array['accounting_manager', 'executive_director'], v_ctx,
          format('Recurring date for %s (%s) may be incorrect — please verify.',
                 v_resident_name, v_payer),
          format('Stored next invoice date is %s; the first period with no non-void invoice '
              || 'bills on %s (%s).%s This payer is never auto-corrected — change it by hand '
              || 'if it is wrong.',
                 coalesce(to_char(v_stored, 'YYYY-MM-DD'), '(none)'),
                 to_char(v_expected, 'YYYY-MM-DD'), v_reason,
                 case when v_action = 'alert_capped'
                      then format(' The computed date is at or past this profile''s hard stop of %s, '
                               || 'so it was left alone.', to_char(v_stop, 'YYYY-MM-DD'))
                      else '' end),
          '/residents/' || prof.resident_id::text, now(),
          prof.resident_id, 'billing_profile', prof.id::text, 'none')
        on conflict do nothing;
        v_alerted := v_alerted + 1;

      elsif v_mode = 'observe' then
        -- OBSERVE — compute and record, change nothing.
        v_ctx := 'billing_date_reconcile_observe:' || prof.id::text
              || ':' || to_char(v_expected, 'YYYY-MM-DD');
        insert into system_alert (
          alert_type, alert_domain, severity, notify_roles, context_key,
          title, description, action_url, triggered_at,
          resident_id, source_entity_type, source_entity_id, escalation_status)
        values (
          'billing_date_reconcile_observe', 'billing', 'info',
          array['accounting_manager'], v_ctx,
          format('Would change billing cycle for %s (%s) %s -> %s.',
                 v_resident_name, v_payer,
                 coalesce(to_char(v_stored, 'YYYY-MM-DD'), '(none)'),
                 to_char(v_expected, 'YYYY-MM-DD')),
          format('Observe mode — no change was made (reason: %s). Set app_config '
              || '''billing_date_reconcile_mode'' to ''apply'' to let this sweep correct it.',
                 v_reason),
          '/residents/' || prof.resident_id::text, now(),
          prof.resident_id, 'billing_profile', prof.id::text, 'none')
        on conflict do nothing;

        -- One audit row per distinct proposed change, not one per day.
        if not exists (
          select 1 from billing_audit_log b
          where b.entity_id = prof.id::text
            and b.action = 'billing_date_reconcile_observe'
            and b.field_changes = v_changes
        ) then
          insert into billing_audit_log (
            resident_id, entity_type, entity_id, action, field_changes,
            performed_by, performed_at, notes)
          values (
            prof.resident_id::text, 'billing_profile', prof.id::text,
            'billing_date_reconcile_observe', v_changes,
            'system:billing-date-reconcile', now(),
            format('Would change billing cycle for %s (%s) %s -> %s (reason: %s).',
                   v_resident_name, v_payer,
                   coalesce(to_char(v_stored, 'YYYY-MM-DD'), '(none)'),
                   to_char(v_expected, 'YYYY-MM-DD'), v_reason));
        end if;
        v_would := v_would + 1;

      else
        -- APPLY — auto-correct.
        update billing_profile
           set next_invoice_date = v_expected,
               updated_at = now()
         where id = prof.id;

        insert into billing_audit_log (
          resident_id, entity_type, entity_id, action, field_changes,
          performed_by, performed_at, notes)
        values (
          prof.resident_id::text, 'billing_profile', prof.id::text,
          'billing_date_reconcile', v_changes,
          'system:billing-date-reconcile', now(),
          format('Billing cycle for %s (%s) auto-corrected %s -> %s (reason: %s).',
                 v_resident_name, v_payer,
                 coalesce(to_char(v_stored, 'YYYY-MM-DD'), '(none)'),
                 to_char(v_expected, 'YYYY-MM-DD'), v_reason));

        v_ctx := 'billing_date_reconcile_applied:' || prof.id::text
              || ':' || to_char(v_expected, 'YYYY-MM-DD');
        insert into system_alert (
          alert_type, alert_domain, severity, notify_roles, context_key,
          title, description, action_url, triggered_at,
          resident_id, source_entity_type, source_entity_id, escalation_status)
        values (
          'billing_date_reconcile_applied', 'billing', 'info',
          array['accounting_manager'], v_ctx,
          format('Billing cycle for %s (%s) auto-corrected %s -> %s (reason: %s).',
                 v_resident_name, v_payer,
                 coalesce(to_char(v_stored, 'YYYY-MM-DD'), '(none)'),
                 to_char(v_expected, 'YYYY-MM-DD'), v_reason),
          format('next_invoice_date now points at the first period with no non-void invoice. '
              || 'No invoice was created by this sweep.'),
          '/residents/' || prof.resident_id::text, now(),
          prof.resident_id, 'billing_profile', prof.id::text, 'none')
        on conflict do nothing;
        v_corrected := v_corrected + 1;
      end if;

      v_details := v_details || jsonb_build_object(
        'profile_id', prof.id,
        'resident',   v_resident_name,
        'payer',      v_payer,
        'stored',     to_char(v_stored, 'YYYY-MM-DD'),
        'expected',   to_char(v_expected, 'YYYY-MM-DD'),
        'reason',     v_reason,
        'action',     v_action,
        'applied',    (v_action = 'auto' and v_mode = 'apply'),
        'hard_stop',  to_char(v_stop, 'YYYY-MM-DD'),
        'orphaned_payments', v_orphans);

    exception when others then
      v_errors := v_errors + 1;
      v_details := v_details || jsonb_build_object('profile_id', prof.id, 'error', SQLERRM);
    end;
  end loop;

  -- ── BACKWARD PASS ──────────────────────────────────────────────────────────
  -- Everything above is the FORWARD pass: it moves next_invoice_date onto the
  -- first period no invoice covers. It cannot see a period behind the cursor
  -- that was never billed, and it skips zero-invoice profiles entirely. The
  -- backward pass below is what finds those. It runs in its own mode
  -- (app_config 'billing_gap_backbill_mode', 'observe' until deliberately
  -- flipped) so this sweep going to 'apply' never starts writing invoices by
  -- itself. Isolated: a failure in the gap pass never fails the date pass.
  begin
    v_gap_result := reconcile_billing_gaps(v_run, null, null);
  exception when others then
    v_errors := v_errors + 1;
    v_gap_result := jsonb_build_object('error', SQLERRM);
  end;

  return jsonb_build_object(
    'run_date',            to_char(v_run, 'YYYY-MM-DD'),
    'mode',                v_mode,
    'profiles_scanned',    v_scanned,
    'skipped_guardrails',  v_skipped,
    'already_in_sync',     v_in_sync,
    'corrected',           v_corrected,
    'would_correct',       v_would,
    'alert_only',          v_alerted,
    'orphan_payment_alerts', v_orphan_alerts,
    'errors',              v_errors,
    'details',             v_details,
    'gaps',                v_gap_result);
end;
$function$;

-- ── Comment refresh on the reissued sweep ───────────────────────────────────
comment on function public.reconcile_billing_dates(date, text) is
  'Daily billing sweep. FORWARD pass: reconciles billing_profile.next_invoice_date '
  'against the invoices that exist (calendar payers + MC Recuperative auto-correct '
  'in apply mode, clamped to auth/recoup hard stops; Kaiser, Sutter and every other '
  'payer alert-only; mode from app_config billing_date_reconcile_mode). BACKWARD '
  'pass: delegates to reconcile_billing_gaps() to find and (in its own apply mode) '
  'back-bill periods that were never invoiced. Reads the protected billing '
  'functions'' helpers; modifies none of them.';

revoke execute on function public.reconcile_billing_dates(date, text) from public, anon;
grant  execute on function public.reconcile_billing_dates(date, text) to authenticated, service_role;

-- ── Operating notes ─────────────────────────────────────────────────────────
-- The existing pg_cron job is untouched and still reads:
--   select public.reconcile_billing_dates();   -- 30 11 * * * (11:30 UTC)
-- It now runs both passes. Both ship in observe mode.
--
-- Dry-run the backward pass by hand without touching the configured mode:
--   select public.reconcile_billing_gaps(null, 'observe');
-- Look at one profile's period ledger:
--   select * from billing_expected_periods('<profile-uuid>');
--   select public.first_unbilled_bill_date('<profile-uuid>');
-- What it found / did:
--   select * from system_alert
--     where alert_type in ('billing_gap_detected', 'billing_gap_backbilled',
--                          'billing_roll_forward_blocked', 'billing_unbilled_period_detected')
--       and resolved_at is null order by triggered_at desc;
--   select * from billing_audit_log
--     where action in ('billing_gap_observe', 'billing_gap_backbilled',
--                      'usage_based_activation_anchor', 'billing_roll_forward_blocked')
--     order by performed_at desc limit 50;
--
-- FLIP TO APPLY (back-bills real invoices — review the observe output first):
--   update app_config set value = 'apply', updated_at = now()
--    where key = 'billing_gap_backbill_mode';
-- Back out:
--   update app_config set value = 'observe', updated_at = now()
--    where key = 'billing_gap_backbill_mode';
--
-- Loosen or disable the roll-forward guard:
--   update app_config set value = 'observe', updated_at = now()   -- alert, never block
--    where key = 'billing_roll_forward_guard';                    -- 'off' disables it
-- One-off bypass inside a session (same transaction only):
--   select set_config('billing.allow_unbilled_skip', 'on', true);
--
-- Teardown of the pieces this migration adds:
--   drop trigger if exists trg_anchor_usage_based_on_insert on public.billing_profile;
--   drop trigger if exists trg_enforce_no_unbilled_skip     on public.billing_profile;
