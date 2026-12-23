-- Admission catch-up: retry once the move-in date arrives (owner decision 2026-12-14, TKT-01066).
--
-- THE GAP. The Activation Wizard runs activate_resident(), which calls generate_admission_catchup_for_profile() once, at
-- activation. When a resident is activated BEFORE their move-in date, that call refuses with "start_date is in the future"
-- (compute_admission_catchup) and nothing ever calls it again. The first partial period (move-in through the day before the
-- first standard period) is never invoiced unless someone makes it by hand. Live cases: move-in 2026-10-23 activated
-- 2026-10-22 (made by hand on 10-30), move-in 2026-10-15 activated 2026-10-13 (run by hand on 10-31).
--
-- THE FIX. One daily step, before the recurring billing run (13:00 UTC), that runs the EXISTING
-- generate_admission_catchup_for_profile() for profiles whose move-in date has now arrived. Nothing about how the stub is
-- priced, numbered, dated or delivered changes: that function is not touched. It is the same call the wizard makes, made
-- again on a later day.
--
-- WHO IT TOUCHES - deliberately narrow, every condition re-checked here even where the called function checks it too:
--   * billing profile active, billing_active, recurring_enabled, not soft-deleted, not an import (activation_mode
--     'existing_resident_import', is_imported, is_legacy_import);
--   * payer billing_type 'calendar_based', an automatic invoice_schedule (not null / 'manual'), proration not refused;
--   * the profile was created BEFORE its start date (Pacific) - i.e. activated ahead of move-in, the one case that fails;
--   * start date has arrived and is at most 45 days ago (an older miss is the billing-gap sweep's job, not this one);
--   * next_invoice_date is set and the rate is above zero;
--   * no non-void invoice on the profile at all (the same idempotency rule the stub function uses);
--   * the resident is currently placed and not on an active hold.
-- Read on live 2026-12-14: zero profiles qualify today, so merging this writes no invoice.
--
-- Every invoice it makes gets one billing_audit_log row and one info alert to accounting_manager / executive_director.
-- p_dry_run defaults to TRUE and writes nothing.

create or replace function public.run_pending_admission_catchups(p_run_date date default null, p_dry_run boolean default true)
returns jsonb
language plpgsql
security invoker
set search_path = public, pg_temp
as $$
declare
  v_run date := coalesce(p_run_date, (now() at time zone 'America/Los_Angeles')::date);
  prof record;
  v_res jsonb;
  v_made int := 0; v_considered int := 0; v_refused int := 0; v_errors int := 0;
  v_details jsonb := '[]'::jsonb;
begin
  for prof in
    select bp.id, bp.resident_id, bp.start_date, pa.alias,
           nullif(trim(coalesce(r.first_name, '') || ' ' || coalesce(r.last_name, '')), '') as resident_name
    from billing_profile bp
    join payer_alias pa on pa.id = bp.payer_alias_id
    join resident r on r.id = bp.resident_id
    where bp.status = 'active'
      and bp.billing_active = true
      and bp.recurring_enabled = true
      and coalesce(bp.is_soft_deleted, false) = false
      and bp.activation_mode is distinct from 'existing_resident_import'
      and coalesce(bp.is_imported, false) = false
      and coalesce(bp.is_legacy_import, false) = false
      and pa.billing_type = 'calendar_based'
      and pa.invoice_schedule is not null and pa.invoice_schedule <> 'manual'
      and pa.move_in_proration_allowed is distinct from false
      and coalesce(pa.manual_only, false) = false
      and bp.start_date is not null
      and bp.start_date <= v_run
      and bp.start_date >= v_run - 45
      and (bp.created_at at time zone 'America/Los_Angeles')::date < bp.start_date
      and bp.next_invoice_date is not null
      and coalesce(bp.rate_amount, 0) > 0
      and not exists (select 1 from accounting_invoice i where i.billing_profile_id = bp.id and i.status <> 'void')
      and exists (select 1 from assignment a where a.resident_id = bp.resident_id
                    and a.start_date <= v_run and (a.end_date is null or a.end_date >= v_run))
      and not exists (select 1 from resident_hold_event h where h.resident_id = bp.resident_id and h.status = 'active')
    order by bp.start_date, bp.id
  loop
    v_considered := v_considered + 1;
    if p_dry_run then
      v_details := v_details || jsonb_build_object('profile_id', prof.id, 'payer', prof.alias,
        'start_date', to_char(prof.start_date, 'YYYY-MM-DD'), 'would_run', true);
      continue;
    end if;
    begin
      v_res := generate_admission_catchup_for_profile(prof.id, v_run);
      if coalesce((v_res->>'created')::boolean, false) then
        v_made := v_made + 1;
        insert into billing_audit_log (resident_id, entity_type, entity_id, action, field_changes, performed_by, performed_at, notes)
        values (prof.resident_id::text, 'billing_profile', prof.id::text, 'admission_catchup_retried', v_res::text,
          'system:admission-catchup-retry', now(),
          format('Move-in date arrived: made the prorated admission invoice %s (%s to %s, %s) that could not be made at activation.',
            v_res->>'invoice_number', v_res->>'period_start', v_res->>'period_end', v_res->>'amount'));
        insert into system_alert (alert_type, alert_domain, severity, notify_roles, context_key, title, description, action_url,
          triggered_at, resident_id, source_entity_type, source_entity_id, escalation_status)
        values ('admission_catchup_retried', 'billing', 'info', array['accounting_manager', 'executive_director'],
          'admission_catchup_retried:' || prof.id::text,
          format('Prorated admission invoice made for %s (%s).', coalesce(prof.resident_name, 'a resident'), prof.alias),
          format('The resident was activated before their move-in date, so the first partial period could not be invoiced then. '
                 'It was invoiced on the move-in date instead: %s, %s to %s, $%s.',
                 v_res->>'invoice_number', v_res->>'period_start', v_res->>'period_end', v_res->>'amount'),
          '/residents/' || prof.resident_id::text, now(), prof.resident_id, 'billing_profile', prof.id::text, 'none')
        on conflict do nothing;
      else
        v_refused := v_refused + 1;
      end if;
      v_details := v_details || jsonb_build_object('profile_id', prof.id, 'result', v_res);
    exception when others then
      v_errors := v_errors + 1;
      v_details := v_details || jsonb_build_object('profile_id', prof.id, 'error', left(SQLERRM, 300));
    end;
  end loop;
  return jsonb_build_object('run_date', to_char(v_run, 'YYYY-MM-DD'), 'dry_run', p_dry_run, 'considered', v_considered,
    'invoices_made', v_made, 'refused', v_refused, 'errors', v_errors, 'details', v_details);
end;
$$;

comment on function public.run_pending_admission_catchups(date, boolean) is
  'Daily: runs generate_admission_catchup_for_profile for calendar-based profiles activated before move-in whose move-in '
  'date has now arrived and that have no invoice yet. Dry run by default. Cron admission-catchup-retry-daily (12:40 UTC).';

revoke all on function public.run_pending_admission_catchups(date, boolean) from public, anon, authenticated;
grant execute on function public.run_pending_admission_catchups(date, boolean) to service_role;

-- Daily at 12:40 UTC (4:40 / 5:40 AM Pacific), 20 minutes before run-recurring-billing-daily.
do $$
begin
  if exists (select 1 from cron.job where jobname = 'admission-catchup-retry-daily') then
    return;
  end if;
  perform cron.schedule('admission-catchup-retry-daily', '40 12 * * *',
    $job$select public.run_pending_admission_catchups(null, false);$job$);
end $$;
