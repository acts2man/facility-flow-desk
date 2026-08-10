-- ============================================================================
-- unbilled-since-start — the companion sweep to billing-date-reconcile.
-- ============================================================================
-- WHY THIS EXISTS
-- reconcile_billing_dates() answers "is next_invoice_date pointing at the right
-- period?". It cannot answer "was this profile ever billed from its start_date?"
-- because it bails before it ever gets there:
--
--     select min(i.period_start) into v_first_ps ... ;
--     if v_first_ps is null then <skip> end if;          -- zero-invoice profile
--     ...
--     if v_pe < v_first_ps then <advance, ignore> end if; -- pre-first-invoice
--
-- Both skips are deliberate and CORRECT for that function — rolling a
-- never-billed profile backwards is how you re-bill history, and legacy
-- profiles carry un-invoiced pre-go-live history that must never be re-billed.
-- The cost is that two real failure modes are invisible to it:
--
--   A. ZERO-INVOICE PROFILE. A backdated profile created after the run that
--      would have billed it. Observed 2026-08-07: three MC Long-Term profiles
--      backdated to June/July authorization starts, each written with
--      next_invoice_date = 2026-08-31. The 7/31 run had already fired, so the
--      backdated window was never billed and nothing looks back at it.
--   B. PRE-FIRST-INVOICE GAP. The profile has invoices, but the earliest one
--      starts after start_date, so the opening window was silently dropped.
--
-- and a third, which shares the same root cause (start_date is not a boundary
-- anywhere in the usage_based path — derive_usage_based_segments clips to the
-- assignment chain, never to profile.start_date):
--
--   C. BILLED BEFORE START. A period that opened before start_date billed in
--      FULL to the payer. Observed on four MC Long-Term profiles whose first
--      auto-generated invoice covers the whole calendar month containing a
--      mid-month authorization start.
--
-- WHAT THIS FUNCTION DOES
-- Detects all three and writes system_alert + billing_audit_log rows. It is
-- ALERT-ONLY and unconditionally so:
--   * it never creates, voids or edits an invoice
--   * it never writes next_invoice_date
--   * it has no observe/apply switch, because there is no "apply" — deciding
--     what a payer is owed for an unbilled window is a human decision.
-- It therefore does NOT read billing_date_reconcile_mode and cannot be armed
-- into a writing mode by flipping that flag.
--
-- WHAT IT DELIBERATELY DOES NOT DO
-- It does not use authorization_start_date as the billable floor. On the
-- 2026-06-03 go-live import ~90 profiles carry an authorization_start_date
-- months or years before start_date (start_date = 2026-06-01, the CRM go-live);
-- that history was billed in QuickBooks. start_date is the CRM's billable
-- floor and the only safe one.
--
-- CROSS-PAYER AWARENESS (the Ginnings case)
-- A resident who converts MasterCare Recuperative -> MasterCare Long-Term has a
-- window that IS billed, just on the sibling profile. Kenneth Ginnings' MC LT
-- profile starts 2026-06-23 with a first invoice on 2026-07-01; 06-23..06-30 is
-- covered by MC Recuperative invoice LLC0007-INV-2026-0022. Billing that window
-- again on the LT profile would be a DOUBLE-BILL of the same payer.
-- So every gap alert is annotated with any overlapping coverage from ANOTHER
-- profile in the SAME payer_alias.category, and is downgraded to 'warning'
-- (likely payer conversion) when such coverage exists. Coverage from a
-- different category is NOT treated as covering: Private Pay (Resident's
-- Portion) is a companion payer that shares the bed-day with the primary, not a
-- substitute for it.
--
-- ⚠ APPLY PATH — DO NOT `supabase db push` THIS FILE.
-- As of 2026-08-10 the live migration table (latest row: 20260807150542) is NOT
-- a faithful record of what is deployed:
--   * 20260808120000_billing_date_reconcile_sweep.sql has NO migration row, yet
--     its objects ARE live (reconcile_billing_dates + cron job 'billing-date-
--     reconcile') — it was applied out-of-band.
--   * 20260731120000_atomic_discharge_resident.sql HAS no migration row and is
--     NOT live (discharge_resident still carries the old 5-arg signature and
--     generate_discharge_final_invoices does not exist).
-- A `db push` would therefore replay the discharge rewrite, dropping the live
-- 5-arg discharge_resident and swapping in an unreviewed signature. Apply THIS
-- file the same way the reconcile sweep was applied — directly, on its own —
-- until that file is reconciled. See docs/MIGRATION_STATE_2026-08-10.md.
-- This file is standalone and idempotent (create or replace + guarded cron
-- reinstall); it touches nothing the discharge migration touches.
-- ============================================================================

create or replace function public.detect_unbilled_since_start(
  p_run_date   date default null,
  p_floor_date date default null   -- optional look-back floor; null = no floor
) returns jsonb
language plpgsql
security definer
set search_path to 'public'
as $function$
declare
  v_run   date := coalesce(p_run_date, (now() at time zone 'America/Los_Angeles')::date);
  prof    record;
  al      payer_alias%rowtype;
  v_resident_name text;
  v_payer text;
  v_is_reverse boolean;
  v_freq  text;
  v_cap   int;
  v_seed  date;
  v_cursor date;
  v_horizon date;
  v_period jsonb;
  v_ps date;
  v_pe date;
  v_iter int;
  v_floor date;
  v_window_start date;
  v_covered datemultirange;
  v_uncovered datemultirange;
  v_gap_days int;
  v_first_gap date;
  v_sibling text;
  v_severity text;
  v_ctx text;
  v_changes text;
  v_early record;
  v_pending_ps date;
  v_scanned int := 0;
  v_skipped int := 0;
  v_clean int := 0;
  v_gap_alerts int := 0;
  v_early_alerts int := 0;
  v_pending_alerts int := 0;
  v_errors int := 0;
  v_details jsonb := '[]'::jsonb;
begin
  for prof in
    select bp.*
    from billing_profile bp
    where bp.status = 'active'
      and bp.recurring_enabled = true
      and bp.billing_active = true
      and coalesce(bp.is_soft_deleted, false) = false
    order by bp.start_date nulls last, bp.id
  loop
    v_scanned := v_scanned + 1;

    -- Per-profile isolation: one bad profile must not abort the sweep.
    begin
      select * into al from payer_alias where id = prof.payer_alias_id;
      if not found then
        v_skipped := v_skipped + 1;
        continue;
      end if;

      -- ── GUARDRAILS (same set reconcile_billing_dates uses) ─────────────────
      -- A bounded profile is winding down; its window is a human decision.
      if prof.end_date is not null then
        v_skipped := v_skipped + 1; continue;
      end if;

      -- Discharged / not currently placed: Assignment is the source of truth.
      if not exists (
        select 1 from assignment a
        where a.resident_id = prof.resident_id
          and a.start_date <= v_run
          and (a.end_date is null or a.end_date >= v_run)
      ) then
        v_skipped := v_skipped + 1; continue;
      end if;

      -- On hold: hold math owns the billing window while the resident is out.
      if exists (
        select 1 from resident_hold_event h
        where h.resident_id = prof.resident_id and h.status = 'active'
      ) then
        v_skipped := v_skipped + 1; continue;
      end if;

      if prof.authorization_exp_date is not null
         and prof.authorization_exp_date < v_run then
        v_skipped := v_skipped + 1; continue;
      end if;

      v_cap := coalesce(prof.max_invoices, al.max_invoices,
                        case when al.canonical in ('kaiser', 'sutter') then 2 end);
      if v_cap is not null and coalesce(prof.invoices_generated, 0) >= v_cap then
        v_skipped := v_skipped + 1; continue;
      end if;

      -- start_date is the billable floor. No start_date, nothing to check.
      if prof.start_date is null or prof.start_date > v_run then
        v_skipped := v_skipped + 1; continue;
      end if;

      v_is_reverse := (al.billing_period_direction = 'reverse');
      v_freq       := coalesce(prof.recurring_frequency, 'monthly');
      v_resident_name := null;
      select nullif(trim(coalesce(r.first_name,'') || ' ' || coalesce(r.last_name,'')), '')
        into v_resident_name from resident r where r.id = prof.resident_id;
      v_resident_name := coalesce(v_resident_name, 'resident ' || prof.resident_id::text);
      v_payer := coalesce(al.alias, al.canonical, prof.payer_name, 'unknown payer');

      -- ── HORIZON: end of the last period that has actually CLOSED ───────────
      -- Never flag a period still in flight. Walk the profile's own schedule
      -- with the same helpers the engine and the reconcile sweep use, and keep
      -- the last period_end strictly before today.
      v_seed := coalesce(
        compute_next_invoice_date_from_start(prof.start_date, al.invoice_schedule, al.billing_period_days),
        prof.next_invoice_date);
      if v_seed is null then
        v_skipped := v_skipped + 1; continue;
      end if;

      v_cursor  := v_seed;
      v_horizon := null;
      v_pending_ps := null;
      v_iter    := 0;
      loop
        v_iter := v_iter + 1;
        exit when v_iter > 600;   -- 50 years of monthly periods; a real runaway
        v_period := compute_billing_period(v_cursor, v_freq, v_is_reverse);
        v_ps := (v_period->>'period_start')::date;
        v_pe := (v_period->>'period_end')::date;
        exit when v_ps > v_run;                -- period has not opened yet
        if v_pe < v_run then
          v_horizon := v_pe;                   -- closed period
        else
          v_pending_ps := v_ps;                -- the period currently in flight
          exit;
        end if;
        v_cursor := advance_next_invoice_date(v_cursor, v_freq, v_is_reverse);
      end loop;

      -- ── CHECK C: pending over-bill on the period now in flight ─────────────
      -- start_date lands INSIDE the open period. derive_usage_based_segments
      -- clips to the assignment chain only, so the upcoming run bills the whole
      -- period — including days before the payer's authorization began.
      if v_pending_ps is not null
         and al.billing_type = 'usage_based'
         and prof.start_date > v_pending_ps
         and not exists (
           select 1 from accounting_invoice i
           where i.billing_profile_id = prof.id and i.status <> 'void'
             and i.period_start is not null and i.period_end is not null
             and i.period_start <= i.period_end
             and i.period_start <= v_pending_ps and i.period_end >= v_pending_ps)
      then
        v_ctx := 'unbilled_since_start_pending_overbill:' || prof.id::text
              || ':' || to_char(v_pending_ps, 'YYYY-MM-DD');
        insert into system_alert (
          alert_type, alert_domain, severity, notify_roles, context_key,
          title, description, action_url, triggered_at,
          resident_id, source_entity_type, source_entity_id, escalation_status)
        values (
          'unbilled_since_start_pending_overbill', 'billing', 'warning',
          array['accounting_manager', 'executive_director'], v_ctx,
          format('Upcoming invoice for %s (%s) will bill from %s, before the %s start date.',
                 v_resident_name, v_payer, to_char(v_pending_ps,'YYYY-MM-DD'),
                 to_char(prof.start_date,'YYYY-MM-DD')),
          format('The open billing period starts %s but this profile is only billable from %s. '
              || 'Segments are derived from the assignment chain and are not clipped to the '
              || 'profile start date, so the next run will bill the full period — roughly %s '
              || 'unauthorized day(s). Review before the run.',
                 to_char(v_pending_ps,'YYYY-MM-DD'), to_char(prof.start_date,'YYYY-MM-DD'),
                 (prof.start_date - v_pending_ps)),
          '/residents/' || prof.resident_id::text, now(),
          prof.resident_id, 'billing_profile', prof.id::text, 'none')
        on conflict do nothing;
        v_pending_alerts := v_pending_alerts + 1;
      end if;

      -- ── CHECK B: a period that opened before start_date was already billed ──
      select i.number, i.period_start, i.period_end, i.total, i.status, i.balance
        into v_early
      from accounting_invoice i
      where i.billing_profile_id = prof.id
        and i.status <> 'void'
        and i.period_start is not null and i.period_end is not null
        and i.period_start <= i.period_end
        and i.period_start < prof.start_date
        and i.period_end  >= prof.start_date
      order by i.period_start
      limit 1;

      if found then
        v_ctx := 'unbilled_since_start_billed_before_start:' || prof.id::text
              || ':' || coalesce(v_early.number, to_char(v_early.period_start,'YYYY-MM-DD'));
        insert into system_alert (
          alert_type, alert_domain, severity, notify_roles, context_key,
          title, description, action_url, triggered_at,
          resident_id, source_entity_type, source_entity_id, escalation_status)
        values (
          'unbilled_since_start_billed_before_start', 'billing', 'critical',
          array['accounting_manager', 'executive_director'], v_ctx,
          format('Invoice %s for %s (%s) bills from %s, before the %s start date.',
                 coalesce(v_early.number,'(no number)'), v_resident_name, v_payer,
                 to_char(v_early.period_start,'YYYY-MM-DD'),
                 to_char(prof.start_date,'YYYY-MM-DD')),
          format('Invoice %s covers %s to %s (total $%s, status %s, balance $%s) but this profile '
              || 'is only billable from %s — roughly %s day(s) billed before the start date. '
              || 'Verify against the payer authorization; a credit or corrected invoice may be owed.',
                 coalesce(v_early.number,'(no number)'),
                 to_char(v_early.period_start,'YYYY-MM-DD'), to_char(v_early.period_end,'YYYY-MM-DD'),
                 to_char(v_early.total, 'FM999999990.00'), v_early.status,
                 to_char(v_early.balance, 'FM999999990.00'),
                 to_char(prof.start_date,'YYYY-MM-DD'),
                 (prof.start_date - v_early.period_start)),
          '/residents/' || prof.resident_id::text, now(),
          prof.resident_id, 'billing_profile', prof.id::text, 'none')
        on conflict do nothing;
        v_early_alerts := v_early_alerts + 1;
      end if;

      -- ── CHECK A: uncovered days between start_date and the horizon ─────────
      if v_horizon is null or v_horizon < prof.start_date then
        v_clean := v_clean + 1;   -- no period has closed yet; nothing owed
        continue;
      end if;

      v_floor := coalesce(p_floor_date,
                          (select nullif(c.value,'')::date from app_config c
                            where c.key = 'unbilled_since_start_floor_date'));
      v_window_start := greatest(prof.start_date, coalesce(v_floor, prof.start_date));
      if v_window_start > v_horizon then
        v_clean := v_clean + 1; continue;
      end if;

      -- Inverted period_start/period_end rows exist in legacy imported data and
      -- would raise on daterange(); they are excluded rather than allowed to
      -- abort the profile.
      select coalesce(range_agg(daterange(i.period_start, i.period_end, '[]')), '{}'::datemultirange)
        into v_covered
      from accounting_invoice i
      where i.billing_profile_id = prof.id
        and i.status <> 'void'
        and i.period_start is not null and i.period_end is not null
        and i.period_start <= i.period_end;

      v_uncovered := daterange(v_window_start, v_horizon, '[]')::datemultirange - v_covered;

      if isempty(v_uncovered) then
        v_clean := v_clean + 1; continue;
      end if;

      select coalesce(sum(upper(x) - lower(x)), 0) into v_gap_days
      from unnest(v_uncovered) x;
      v_first_gap := lower(v_uncovered);

      -- Sibling coverage in the SAME payer category => likely payer conversion.
      select string_agg(distinct al2.alias, ', ')
        into v_sibling
      from accounting_invoice i2
      join billing_profile bp2 on bp2.id = i2.billing_profile_id
      join payer_alias    al2 on al2.id = bp2.payer_alias_id
      where i2.resident_id = prof.resident_id
        and i2.status <> 'void'
        and bp2.id <> prof.id
        and al2.category is not distinct from al.category
        and i2.period_start is not null and i2.period_end is not null
        and i2.period_start <= i2.period_end
        and daterange(i2.period_start, i2.period_end, '[]')::datemultirange && v_uncovered;

      v_severity := case when v_sibling is not null then 'warning' else 'critical' end;

      v_ctx := 'unbilled_since_start:' || prof.id::text
            || ':' || to_char(v_first_gap, 'YYYY-MM-DD') || ':' || v_gap_days::text;
      insert into system_alert (
        alert_type, alert_domain, severity, notify_roles, context_key,
        title, description, action_url, triggered_at,
        resident_id, source_entity_type, source_entity_id, escalation_status)
      values (
        'unbilled_since_start', 'billing', v_severity,
        array['accounting_manager', 'executive_director'], v_ctx,
        format('%s (%s) has %s unbilled day(s) since %s.',
               v_resident_name, v_payer, v_gap_days, to_char(prof.start_date,'YYYY-MM-DD')),
        format('No non-void invoice on this profile covers %s. Profile is billable from %s; '
            || 'the last closed billing period ended %s.%s No invoice was created — confirm the '
            || 'amount owed and bill it by hand.',
               v_uncovered::text, to_char(prof.start_date,'YYYY-MM-DD'), to_char(v_horizon,'YYYY-MM-DD'),
               case when v_sibling is not null
                    then format(' NOTE: %s already has invoices overlapping this window for the same '
                             || 'payer category — this is most likely a payer conversion, not a gap. '
                             || 'Billing it again would double-bill.', v_sibling)
                    else '' end),
        '/residents/' || prof.resident_id::text, now(),
        prof.resident_id, 'billing_profile', prof.id::text, 'none')
      on conflict do nothing;
      v_gap_alerts := v_gap_alerts + 1;

      -- One audit row per distinct gap, not one per day the sweep runs.
      v_changes := jsonb_build_object(
        'unbilled_window', v_uncovered::text,
        'start_date',      to_char(prof.start_date,'YYYY-MM-DD'),
        'horizon',         to_char(v_horizon,'YYYY-MM-DD'),
        'days',            v_gap_days)::text;

      if not exists (
        select 1 from billing_audit_log b
        where b.entity_id = prof.id::text
          and b.action = 'unbilled_since_start'
          and b.field_changes = v_changes
      ) then
        insert into billing_audit_log (
          resident_id, entity_type, entity_id, action, field_changes,
          performed_by, performed_at, notes)
        values (
          prof.resident_id::text, 'billing_profile', prof.id::text,
          'unbilled_since_start', v_changes,
          'system:unbilled-since-start', now(),
          format('%s (%s): %s unbilled day(s) %s since start_date %s.%s',
                 v_resident_name, v_payer, v_gap_days, v_uncovered::text,
                 to_char(prof.start_date,'YYYY-MM-DD'),
                 case when v_sibling is not null
                      then format(' Overlapping same-category coverage from %s — likely payer conversion.', v_sibling)
                      else '' end));
      end if;

      v_details := v_details || jsonb_build_object(
        'profile_id',        prof.id,
        'resident',          v_resident_name,
        'payer',             v_payer,
        'start_date',        to_char(prof.start_date,'YYYY-MM-DD'),
        'horizon',           to_char(v_horizon,'YYYY-MM-DD'),
        'unbilled_window',   v_uncovered::text,
        'unbilled_days',     v_gap_days,
        'same_category_coverage', v_sibling,
        'severity',          v_severity);

    exception when others then
      v_errors := v_errors + 1;
      v_details := v_details || jsonb_build_object('profile_id', prof.id, 'error', SQLERRM);
    end;
  end loop;

  return jsonb_build_object(
    'run_date',                to_char(v_run, 'YYYY-MM-DD'),
    'floor_date',              to_char(v_floor, 'YYYY-MM-DD'),
    'profiles_scanned',        v_scanned,
    'skipped_guardrails',      v_skipped,
    'fully_billed',            v_clean,
    'unbilled_gap_alerts',     v_gap_alerts,
    'billed_before_start_alerts', v_early_alerts,
    'pending_overbill_alerts', v_pending_alerts,
    'errors',                  v_errors,
    'details',                 v_details);
end;
$function$;

comment on function public.detect_unbilled_since_start(date, date) is
  'Daily alert-only sweep for billing windows the reconcile sweep cannot see: '
  'profiles never billed since start_date (zero-invoice or pre-first-invoice '
  'gaps), periods already billed from before start_date, and periods in flight '
  'that will over-bill because usage_based segments are not clipped to '
  'start_date. Uses start_date (never authorization_start_date) as the billable '
  'floor so pre-go-live history is not re-billed, and annotates gaps with '
  'overlapping coverage from another profile in the same payer category to '
  'avoid flagging payer conversions as gaps. Creates no invoices and never '
  'writes next_invoice_date.';

revoke execute on function public.detect_unbilled_since_start(date, date) from public, anon;
grant  execute on function public.detect_unbilled_since_start(date, date) to authenticated, service_role;


-- ── pg_cron job ──────────────────────────────────────────────────────────────
-- 11:45 UTC — after billing-date-reconcile (11:30) so both sweeps report
-- against the same pre-run state, and well before run-recurring-billing (13:00).
create extension if not exists pg_cron;

do $$
begin
  -- Idempotent (re)install: never leave two sweeps racing each other.
  if exists (select 1 from cron.job where jobname = 'unbilled-since-start') then
    perform cron.unschedule('unbilled-since-start');
  end if;

  perform cron.schedule(
    'unbilled-since-start',
    '45 11 * * *',
    'select public.detect_unbilled_since_start();'
  );
end
$$;

-- ── Teardown (uncomment and run to stop the sweep) ───────────────────────────
-- select cron.unschedule('unbilled-since-start');

-- ── Observability ────────────────────────────────────────────────────────────
--   select public.detect_unbilled_since_start();            -- run it by hand
--   select public.detect_unbilled_since_start(null, '2026-06-01');  -- with floor
--   select * from system_alert
--     where alert_type like 'unbilled_since_start%' and resolved_at is null
--     order by severity, triggered_at desc;
--   select * from billing_audit_log
--     where action = 'unbilled_since_start' order by performed_at desc limit 50;
