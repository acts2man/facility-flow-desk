-- Billing Alerts clean-up (2026-12-24).
--
-- Writes system_alert and two billing_profile email fields only. No invoice is created,
-- changed or deleted; no next_invoice_date, cycle, schedule or amount changes. Nothing is
-- deleted. resolved_by = 'System'.
--
-- 1. reconcile_billing_dates() (the daily "billing date check", cron 11:30 UTC, observe mode)
--    a. Kaiser / Sutter bill in rolling 30-day periods, but the check walked calendar
--       months for them, so it raised false "may be incorrect" alerts with month-end
--       dates (Richard Ortega: stored 2027-01-14 is right, alert said 2027-02-28). For
--       those two payers the expected date is now the day after the last billed period.
--       Both payers are alert-only in this function, so no date is ever written for them.
--    b. Its observe / verify alerts never closed. They now close on the next run once the
--       check no longer raises that exact alert (profile back in sync, profile stopped,
--       or a newer date superseded it). Skipped when any profile errored in the run.
-- 2. resolve_settled_invoice_alerts(): daily (13:45 UTC) closes
--    - invoice_no_email ("requires manual collection") once the invoice is paid, void,
--      or delivered (emailed or marked delivered by hand);
--    - invoice_past_due_notice_failed once the invoice is paid, void or has no balance.
-- 3. Two billing profiles held a note in the payer email box ("resident",
--    "Pays for Self - Connect with Admin"), so every past-due notice tried to email it and
--    failed 5 times. The text moves to the profile's notes and the email box is cleared.
--    Those residents' invoices still go to manual delivery, as they do today.

-- ── 1. reconcile_billing_dates ───────────────────────────────────────────────────────
do $mig$
declare
  v_def text := pg_get_functiondef('public.reconcile_billing_dates(date,text)'::regprocedure);
  v_new text;
  n1 text := $n$v_details jsonb := '[]'::jsonb; v_gap_result jsonb := null;$n$;
  r1 text := $n$v_details jsonb := '[]'::jsonb; v_gap_result jsonb := null;
  v_keys text[] := '{}'::text[]; v_closed int := 0;$n$;
  n2 text := $n$      v_cursor := v_seed; v_iter := 0; v_converged := false; v_expected := null;
      loop
        v_iter := v_iter + 1; exit when v_iter > 600;$n$;
  r2 text := $n$      v_cursor := v_seed; v_iter := 0; v_converged := false; v_expected := null;
      -- Kaiser / Sutter bill rolling 30-day periods: the next date is the day after the last billed period.
      if al.canonical in ('kaiser', 'sutter') then
        select max(i.period_end) + 1 into v_expected from accounting_invoice i
         where i.billing_profile_id = prof.id and i.status <> 'void' and i.period_start is not null and i.period_end is not null;
        v_converged := v_expected is not null;
      end if;
      loop
        exit when v_converged;
        v_iter := v_iter + 1; exit when v_iter > 600;$n$;
  n3 text := $n$        on conflict do nothing;
        v_alerted := v_alerted + 1;$n$;
  r3 text := $n$        on conflict do nothing;
        v_keys := v_keys || v_ctx;
        v_alerted := v_alerted + 1;$n$;
  n4 text := $n$        v_would := v_would + 1;$n$;
  r4 text := $n$        v_keys := v_keys || v_ctx;
        v_would := v_would + 1;$n$;
  n5 text := $n$      v_errors := v_errors + 1; v_details := v_details || jsonb_build_object('profile_id', prof.id, 'error', SQLERRM);
    end;
  end loop;$n$;
  r5 text := $n$      v_errors := v_errors + 1; v_details := v_details || jsonb_build_object('profile_id', prof.id, 'error', SQLERRM);
    end;
  end loop;

  -- Close earlier observe / verify alerts this run no longer raises (back in sync, profile
  -- stopped, or superseded by a newer date). Skipped when any profile errored.
  if v_errors = 0 then
    update system_alert
       set resolved_at = now(), resolved_by = 'System',
           resolved_notes = 'No longer flagged by the daily billing date check', updated_at = now()
     where resolved_at is null
       and alert_type in ('billing_date_reconcile_observe', 'billing_date_reconcile_verify')
       and not (context_key = any(v_keys));
    get diagnostics v_closed = row_count;
  end if;$n$;
  n6 text := $n$'errors', v_errors, 'details', v_details,$n$;
  r6 text := $n$'errors', v_errors, 'alerts_closed', v_closed, 'details', v_details,$n$;
  needle text; i int;
  needles text[];
begin
  if md5((select prosrc from pg_proc where oid = 'public.reconcile_billing_dates(date,text)'::regprocedure))
     <> 'c282e29faf3db987bee18cd5e4d3dbab' then
    raise exception 'reconcile_billing_dates changed since this migration was written; refusing to patch';
  end if;
  needles := array[n1, n2, n3, n4, n5, n6];
  for i in 1 .. array_length(needles, 1) loop
    needle := needles[i];
    if (length(v_def) - length(replace(v_def, needle, ''))) / length(needle) <> 1 then
      raise exception 'reconcile_billing_dates patch %: expected exactly one match', i;
    end if;
  end loop;
  v_new := replace(v_def, n1, r1);
  v_new := replace(v_new, n2, r2);
  v_new := replace(v_new, n3, r3);
  v_new := replace(v_new, n4, r4);
  v_new := replace(v_new, n5, r5);
  v_new := replace(v_new, n6, r6);
  execute v_new;
end
$mig$;

revoke all on function public.reconcile_billing_dates(date, text) from public, anon;

-- ── 2. settled invoice alerts ────────────────────────────────────────────────────────
create or replace function public.resolve_settled_invoice_alerts(p_dry_run boolean default true)
returns jsonb
language plpgsql
security definer
set search_path = public, pg_temp
as $$
declare
  v_no_email uuid[];
  v_past_due uuid[];
begin
  select coalesce(array_agg(a.id), '{}') into v_no_email
    from public.system_alert a
    join public.accounting_invoice i on a.context_key = 'invoice_no_email_' || i.id::text
   where a.resolved_at is null and a.alert_type = 'invoice_no_email'
     and (i.status in ('paid', 'void') or coalesce(i.is_soft_deleted, false)
          or i.delivery_status in ('sent', 'manual_delivered') or i.delivered_at is not null);

  select coalesce(array_agg(a.id), '{}') into v_past_due
    from public.system_alert a
    join public.accounting_invoice i on a.context_key = 'invoice_past_due_notice_failed_' || i.id::text
   where a.resolved_at is null and a.alert_type = 'invoice_past_due_notice_failed'
     and (i.status in ('paid', 'void') or coalesce(i.is_soft_deleted, false) or coalesce(i.balance, 0) <= 0);

  if not p_dry_run then
    update public.system_alert
       set resolved_at = now(), resolved_by = 'System',
           resolved_notes = 'Invoice is paid, void or already delivered', updated_at = now()
     where id = any(v_no_email) and resolved_at is null;
    update public.system_alert
       set resolved_at = now(), resolved_by = 'System',
           resolved_notes = 'Invoice is paid, void or has no balance left', updated_at = now()
     where id = any(v_past_due) and resolved_at is null;
  end if;

  return jsonb_build_object('dry_run', p_dry_run,
    'invoice_no_email', cardinality(v_no_email), 'invoice_past_due_notice_failed', cardinality(v_past_due));
end;
$$;

revoke all on function public.resolve_settled_invoice_alerts(boolean) from public, anon, authenticated;

select cron.schedule(
  'resolve-settled-invoice-alerts',
  '45 13 * * *',
  $$select public.resolve_settled_invoice_alerts(false)$$
);

-- ── 3. notes stored in the payer email box ───────────────────────────────────────────
update public.billing_profile
   set notes = concat_ws(E'\n', nullif(btrim(notes), ''),
                 'Payer email box said "' || payer_email || '" (moved here 2026-12-24; not an email address).'),
       payer_email = null,
       updated_at = now()
 where id in ('3c1ecaba-752f-470a-9c3c-d58f85385c99', 'fe5b1eba-c617-41f3-ac8f-5c57dd09c7cd')
   and payer_email in ('resident', 'Pays for Self - Connect with Admin');

-- Run both once now so the stale alerts close today.
select public.resolve_settled_invoice_alerts(false);
select public.reconcile_billing_dates();
