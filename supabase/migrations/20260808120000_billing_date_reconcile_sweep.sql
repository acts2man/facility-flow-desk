-- ============================================================================
-- billing-date-reconcile — daily sweep that keeps billing_profile.next_invoice_date
-- in sync with the invoices that actually exist.
-- ============================================================================
-- WHY
-- next_invoice_date is the *bill date*; the period it covers is derived from it
-- by compute_billing_period(). Manual bill-ahead and invoice deletion both move
-- the invoice set without moving that date, so the recurring engine ends up
-- either double-billing a period it already billed, or silently skipping a
-- period whose invoice was removed.
--
-- CORE RULE
-- For an active recurring profile, next_invoice_date should equal the bill date
-- of the FIRST period that has no non-void invoice yet. This self-heals both
-- directions:
--   * billed ahead (Sept billed early)  -> date advances to Oct's bill date
--   * future invoice deleted (Sept gone) -> date rolls back to Sept's bill date
--
-- HOW THE EXPECTED DATE IS DERIVED (reuses the existing date math — nothing new)
--   seed    := compute_next_invoice_date_from_start(start_date, alias schedule, period days)
--   period  := compute_billing_period(cursor, frequency, is_reverse)
--   advance := advance_next_invoice_date(cursor, frequency, is_reverse)
-- ...walking forward from the seed to the first period no non-void invoice
-- overlaps. That mirrors how generate_invoices_for_profile derives the next date
-- after a period (advance_next_invoice_date on the same freq/direction inputs),
-- and its "period already covered" overlap test. NOTHING in the protected
-- billing files is modified — this function only reads them.
--
-- PER-PAYER BEHAVIOR (resolved via payer_alias.canonical, NOT billing_type —
-- ASC is calendar_based but is deliberately alert-only)
--   private_pay, private_pay_full_private_pay, ils, alta -> AUTO-CORRECT
--   mastercare_recuperative                              -> AUTO-CORRECT, clamped
--                                                           to the 90-day recoup
--                                                           cap + auth expiry
--   kaiser, sutter                                       -> ALERT ONLY, never
--                                                           changed (LOA re-enable
--                                                           belongs to the Renew
--                                                           LOA modal lane)
--   everything else (mastercare_long_term, calaim, asc,
--   charity_subsidy, any future alias)                   -> ALERT ONLY
--
-- OBSERVE MODE (ships safe)
-- app_config key 'billing_date_reconcile_mode':
--   'observe' (default) — compute every correction, write the alert + audit row,
--                         but DO NOT touch next_invoice_date.
--   'apply'             — perform the auto-corrections. Alert-only payers stay
--                         alert-only in BOTH modes.
-- Flip it with:
--   update app_config set value='apply', updated_at=now()
--    where key='billing_date_reconcile_mode';
-- ============================================================================

-- ── Observe/apply flag ───────────────────────────────────────────────────────
-- Seeded to 'observe' and left alone on re-run, so re-applying this migration
-- can never silently re-arm real writes on a database already set to 'apply'.
insert into app_config (key, value, updated_at)
values ('billing_date_reconcile_mode', 'observe', now())
on conflict (key) do nothing;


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
    'details',             v_details);
end;
$function$;

comment on function public.reconcile_billing_dates(date, text) is
  'Daily reconcile of billing_profile.next_invoice_date against the invoices that '
  'actually exist. Calendar payers + MC Recuperative auto-correct (apply mode only, '
  'clamped to auth/recoup hard stops); Kaiser, Sutter and every other payer are '
  'alert-only. Mode comes from app_config key billing_date_reconcile_mode '
  '(observe|apply). Reads the protected billing functions'' helpers; modifies none '
  'of them, and never creates or deletes an invoice.';

revoke execute on function public.reconcile_billing_dates(date, text) from public, anon;
grant  execute on function public.reconcile_billing_dates(date, text) to authenticated, service_role;


-- ── pg_cron job ──────────────────────────────────────────────────────────────
-- 11:30 UTC, deliberately clear of the other billing jobs:
--   12:30 UTC run-recuperative-autostop
--   13:00 UTC run-recurring-billing
-- Reconcile lands BEFORE both, so the recurring run sees an already-corrected
-- date on the same day rather than acting on a stale one. Direct-SQL command,
-- matching the run-recurring-billing / run-collections-automation cron pattern
-- (net.http_post is only used here for edge functions).
create extension if not exists pg_cron;

do $$
begin
  -- Idempotent (re)install: never leave two sweeps racing each other.
  if exists (select 1 from cron.job where jobname = 'billing-date-reconcile') then
    perform cron.unschedule('billing-date-reconcile');
  end if;

  perform cron.schedule(
    'billing-date-reconcile',
    '30 11 * * *',
    'select public.reconcile_billing_dates();'
  );
end
$$;

-- ── Teardown (uncomment and run to stop the sweep) ───────────────────────────
-- select cron.unschedule('billing-date-reconcile');

-- ── Observability ────────────────────────────────────────────────────────────
-- Job + last runs:
--   select * from cron.job where jobname = 'billing-date-reconcile';
--   select * from cron.job_run_details
--     where jobid = (select jobid from cron.job where jobname = 'billing-date-reconcile')
--     order by start_time desc limit 20;
-- Dry-run the sweep by hand without touching the configured mode:
--   select public.reconcile_billing_dates(null, 'observe');
-- What it proposed / did:
--   select * from system_alert
--     where alert_type like 'billing_date_reconcile%' and resolved_at is null
--     order by triggered_at desc;
--   select * from billing_audit_log
--     where action like 'billing_date_reconcile%' order by performed_at desc limit 50;
