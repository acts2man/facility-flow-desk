-- Billing Alerts clean-up (2026-12-24).
--
-- Writes system_alert and two billing_profile email fields only. No invoice is created,
-- changed or deleted; no next_invoice_date, cycle, schedule or amount changes. Nothing is
-- deleted. resolved_by = 'System'.
--
-- 1. reconcile_billing_dates() (the daily "billing date check", cron 11:30 UTC, observe mode)
--    a. Kaiser / Sutter bill in rolling 30-day periods, but the check walked calendar
--       months for them, so it raised false "may be incorrect" alerts with month-end
--       dates (R.O.: stored 2027-01-14 is right, alert said 2027-02-28). For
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

-- ── 4. every alert that still needs a person gets an open task with an active owner ──
-- Runs after the clean-up above, so only alerts that are still open get a task. One task
-- per alert (task.source_entity_id = the alert id; an alert cannot carry task_id here
-- because idx_system_alert_task_once keeps that for the task's own "task assigned" alert).
-- Accounting work goes to coverage_lapse_accounting_assignee(), resident-services work to
-- weekly_insurance_rsc_assignee() (both pick by role, never by name).
do $tasks$
declare
  r       record;
  v_due   date := (now() at time zone 'America/Los_Angeles')::date + 3;
  v_acct  uuid; v_acct_fb boolean;
  v_rsc   uuid; v_rsc_fb  boolean;
  v_who   uuid; v_fb boolean;
  v_type  text; v_title text; v_desc text; v_accept text;
  v_name  text; v_inv text;
  v_task  uuid;
begin
  -- weekend due date moves to Monday
  v_due := v_due + case extract(isodow from v_due)::int when 6 then 2 when 7 then 1 else 0 end;
  select a.user_id, a.is_fallback into v_acct, v_acct_fb from public.coverage_lapse_accounting_assignee() a limit 1;
  select a.user_id, a.is_fallback into v_rsc, v_rsc_fb from public.weekly_insurance_rsc_assignee() a limit 1;

  for r in
    select a.* from public.system_alert a
     where a.resolved_at is null and a.alert_domain = 'billing'
       and a.alert_type in ('invoice_no_email', 'invoice_past_due_notice_failed', 'revised_sba_needed', 'ils_auth_expiry')
     order by a.created_at
  loop
    select nullif(btrim(regexp_replace(coalesce(re.first_name, '') || ' ' || coalesce(re.last_name, ''), '\s+', ' ', 'g')), '')
      into v_name from public.resident re where re.id = r.resident_id;
    v_name := coalesce(v_name, 'resident');
    v_inv := null;
    if r.alert_type in ('invoice_no_email', 'invoice_past_due_notice_failed') then
      select i.number into v_inv from public.accounting_invoice i
       where i.id::text = regexp_replace(r.context_key, '^invoice_(no_email|past_due_notice_failed)_', '');
    end if;
    v_task := null;

    if r.alert_type = 'ils_auth_expiry' then
      -- An open renewal task already exists for this resident: give it an active owner.
      select t.id into v_task from public.task t
       where t.resident_id = r.resident_id and t.task_type = 'auth_renewal'
         and t.status not in ('approved', 'cancelled')
       order by t.created_at desc limit 1;
      if v_task is not null then
        if not exists (select 1 from public.task t join public.user_profile u on u.id = t.assigned_to
                        where t.id = v_task and u.is_active) and v_rsc is not null then
          update public.task
             set assigned_to = v_rsc,
                 reviewer_id = case when reviewer_id is null or reviewer_id = assigned_to then v_rsc else reviewer_id end,
                 last_activity_at = now()
           where id = v_task;
          insert into public.task_event (task_id, event, actor_id, detail)
          values (v_task, 'reassigned', null, 'System: the previous owner''s login is inactive; moved to the active resident services coordinator');
        end if;
        continue;
      end if;
    end if;

    if exists (select 1 from public.task t where t.source_entity_type = 'system_alert' and t.source_entity_id = r.id) then
      continue;
    end if;

    if r.alert_type = 'invoice_no_email' then
      v_type := 'billing_manual_delivery'; v_who := v_acct; v_fb := v_acct_fb;
      v_title := 'Deliver invoice by hand: ' || v_name || coalesce(' (' || v_inv || ')', '');
      v_desc := 'This invoice could not be emailed because no billing email is on file. Mail or hand it to the payer, '
             || 'or add a billing email on the resident''s billing profile and send it from the invoice. Then mark it delivered.';
      v_accept := 'The invoice is marked delivered (or paid), and a billing email is on file if the payer has one.';
    elsif r.alert_type = 'invoice_past_due_notice_failed' then
      v_type := 'billing_manual_delivery'; v_who := v_acct; v_fb := v_acct_fb;
      v_title := 'Send past-due notice by hand: ' || v_name || coalesce(' (' || v_inv || ')', '');
      v_desc := 'The automatic past-due notice for this invoice could not be emailed (no usable email on file). '
             || 'Contact the payer about the balance by mail or phone, log it as a Billing-Collections note, '
             || 'and add a billing email on the profile if the payer has one.';
      v_accept := 'The payer was contacted and a Billing-Collections note says how and when.';
    elsif r.alert_type = 'revised_sba_needed' then
      v_type := 'revised_sba_upload'; v_who := v_rsc; v_fb := v_rsc_fb;
      v_title := 'Upload revised SBA after transfer: ' || v_name;
      v_desc := 'This resident transferred homes. Get the revised SBA for the new home, upload it under Compliance, '
             || 'and send the rate to the accountant if it changed.';
      v_accept := 'The revised SBA is uploaded and the accountant has the rate.';
    else
      v_type := 'auth_renewal'; v_who := v_rsc; v_fb := v_rsc_fb;
      v_title := 'Renew expired authorization: ' || v_name;
      v_desc := 'The payer authorization (LOA) on file has expired. Get the renewed authorization, upload it, '
             || 'and update the dates on the billing profile so billing can continue.';
      v_accept := 'The renewed authorization is uploaded and the billing profile dates are updated.';
    end if;

    perform public.weekly_insurance_raise_task(
      v_type, r.resident_id, public.weekly_insurance_resident_home(r.resident_id), v_name,
      v_title, v_desc, v_accept, v_due, v_who, 'system_alert', r.id,
      'Raised from a Billing Alert (billing alerts review)', coalesce(v_fb, false));
  end loop;
end
$tasks$;

-- ── 5. one check for the accountant: an ILS month that was never billed ───────────────
-- Resident 3e0ad673 (ILS profile e1ad4dc3): June 2026 is billed nowhere (QuickBooks stops
-- at May, the CRM starts in July). This task asks the accountant to REPORT what ILS approved;
-- it creates no invoice. Billing June or leaving it unbilled is Leadership's decision.
do $one$
declare
  v_res  constant uuid := '3e0ad673-2c38-4389-980f-62436fbaf37d';
  v_who  uuid; v_fb boolean;
  v_due  date := (now() at time zone 'America/Los_Angeles')::date + 3;
  v_name text;
begin
  v_due := v_due + case extract(isodow from v_due)::int when 6 then 2 when 7 then 1 else 0 end;
  if not exists (select 1 from public.billing_profile where id = 'e1ad4dc3-d457-4a72-bad6-eddc90ab8203' and resident_id = v_res)
     or exists (select 1 from public.task where task_type = 'billing_unbilled_month_check' and resident_id = v_res) then
    return;
  end if;
  select a.user_id, a.is_fallback into v_who, v_fb from public.coverage_lapse_accounting_assignee() a limit 1;
  select btrim(coalesce(first_name, '') || ' ' || coalesce(last_name, '')) into v_name from public.resident where id = v_res;
  perform public.weekly_insurance_raise_task(
    'billing_unbilled_month_check', v_res, public.weekly_insurance_resident_home(v_res), v_name,
    'Check ILS approval for June 2026: ' || v_name,
    'June 2026 (ILS, $4,020) was never invoiced: QuickBooks stops at the May invoice and the CRM starts in July. '
      || 'The authorization on file starts 2026-08-01. Please check with ILS:' || E'\n'
      || '1. Did ILS approve June 2026, and for what dates and amount?' || E'\n'
      || '2. Two $4,020 payments are posted on 2026-10-15 with almost the same check number '
      || '(01-00000000045828 on LLC0001-INV-2026-0167 and 01-0000000004582 on LLC0001-INV-2026-0051). '
      || 'They may be one check entered twice. Check whether one of them was really for June.' || E'\n'
      || 'Do NOT create an invoice or move a payment. Report what you find in a note on the resident; '
      || 'Leadership decides whether June is billed.',
    'A note on the resident says what ILS approved for June 2026 and whether the two Oct 15 payments are one check or two.',
    v_due, v_who, 'billing_profile', 'e1ad4dc3-d457-4a72-bad6-eddc90ab8203'::uuid,
    'Raised from the billing alerts review', coalesce(v_fb, false));
end
$one$;
