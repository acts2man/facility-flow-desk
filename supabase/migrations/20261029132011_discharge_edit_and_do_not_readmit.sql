-- ============================================================================
-- Edit discharge + Do Not Readmit (2026-10-29)
--
-- Corrects record DATES after a discharge and surfaces reminders. Nothing here
-- re-runs final invoicing, re-activates a billing profile, or changes an
-- invoice, PNI balance, hold or payout amount. The original discharge stands.
--
--   1. resident discharge / Do Not Readmit columns — ADD COLUMN IF NOT EXISTS,
--      transcribed from production's catalog (they were added by hand and are
--      in no committed file). No-op on production.
--   2. discharge_resident(...) — production text byte for byte (same md5 as
--      20261006203449) plus ONE added block after the resident update: close
--      the current resident_stay row (discharge_date, discharge_reason,
--      is_current = false).
--   3. create_discharge_billing_review_task() — its body moves verbatim into
--      create_discharge_billing_review_task_for(resident) (new.* -> p_res.*,
--      returns the task id); the trigger function now just calls it. Same
--      behaviour for the existing trigger.
--   4-5. trg_resident_discharge_date_changed — note + accounting task +
--      bed-lease action task when the date moves on a discharged resident.
--   6. edit_resident_discharge(...) — the Edit discharge dialog's one RPC.
--   7. Do Not Readmit: set_/clear_resident_do_not_readmit, can_remove_do_not_
--      readmit(), and a guard trigger (reason required, who/when stamped, only
--      Executive Director / App Manager may remove).
--
-- No backfill: the 43 discharged residents whose stay is still open are left
-- for a separate, reviewed data fix.
-- ============================================================================

-- ════════════════════════════════════════════════════════════════════════════
-- 1. Columns (production types; preview branches may lack them)
-- ════════════════════════════════════════════════════════════════════════════
alter table public.resident add column if not exists discharge_date date;
alter table public.resident add column if not exists discharge_type text;
alter table public.resident add column if not exists discharge_reason text;
alter table public.resident add column if not exists do_not_readmit boolean not null default false;
alter table public.resident add column if not exists do_not_readmit_reason text;
alter table public.resident add column if not exists do_not_readmit_set_by text;
alter table public.resident add column if not exists do_not_readmit_set_at timestamp with time zone;

-- ════════════════════════════════════════════════════════════════════════════
-- 2. discharge_resident — production text + the stay close
-- ════════════════════════════════════════════════════════════════════════════
CREATE OR REPLACE FUNCTION public.discharge_resident(p_resident_id uuid, p_discharge_date date, p_discharge_type text DEFAULT 'discharged'::text, p_bill_through date DEFAULT NULL::date, p_reason text DEFAULT NULL::text)
 RETURNS jsonb
 LANGUAGE plpgsql
AS $function$
declare
  res resident%rowtype; prof billing_profile%rowtype; v_al payer_alias%rowtype;
  v_bill_through date; v_status text; v_last_billed date; v_period_start date;
  v_month date; v_slice_start date; v_slice_end date; v_inv jsonb;
  v_invoices jsonb := '[]'::jsonb; v_skipped jsonb := '[]'::jsonb;
  v_profiles_off int := 0; v_assign_closed int := 0; v_beds_freed int := 0;
  v_holds_closed int := 0; v_alerts_resolved int := 0; v_hold_end timestamptz;
begin
  if p_resident_id is null or p_discharge_date is null then
    return jsonb_build_object('success',false,'reason','resident_id and discharge_date required'); end if;
  select * into res from resident where id = p_resident_id;
  if not found then return jsonb_build_object('success',false,'reason','resident not found'); end if;
  v_bill_through := coalesce(p_bill_through, p_discharge_date);
  v_status := case when lower(coalesce(p_discharge_type,'')) like '%deceas%' then 'deceased' else 'discharged' end;

  for prof in select * from billing_profile where resident_id = p_resident_id and status='active' loop
    select * into v_al from payer_alias where id = prof.payer_alias_id;
    if coalesce(prof.rate_amount,0) <= 0 then
      v_skipped := v_skipped || jsonb_build_object('payer',prof.payer_name,'reason','zero-rate (Charity/Subsidy)');
    elsif coalesce(v_al.manual_only,false) then
      v_skipped := v_skipped || jsonb_build_object('payer',prof.payer_name,'reason','manual_only payer');
    elsif coalesce(v_al.billing_type,'')='calendar_based' or coalesce(v_al.prepaid,false) then
      v_skipped := v_skipped || jsonb_build_object('payer',prof.payer_name,'reason','calendar_based/prepaid — billed in advance');
    else
      select max(period_end) into v_last_billed from accounting_invoice
        where billing_profile_id=prof.id and status<>'void' and period_end is not null;
      v_period_start := coalesce(v_last_billed + 1, prof.start_date);
      if prof.start_date is not null and v_period_start < prof.start_date then v_period_start := prof.start_date; end if;
      if v_period_start is not null and v_period_start <= v_bill_through then
        v_month := date_trunc('month',v_period_start)::date;
        while v_month <= v_bill_through loop
          v_slice_start := greatest(v_period_start, v_month);
          v_slice_end   := least(v_bill_through, (v_month + interval '1 month - 1 day')::date);
          if v_slice_start <= v_slice_end then
            v_inv := generate_discharge_final_invoice(prof.id, v_slice_start, v_slice_end, p_discharge_type, (now() at time zone 'America/Los_Angeles')::date, p_discharge_date);
            v_invoices := v_invoices || jsonb_build_object('payer',prof.payer_name,'result',v_inv);
          end if;
          v_month := (v_month + interval '1 month')::date;
        end loop;
      else
        v_skipped := v_skipped || jsonb_build_object('payer',prof.payer_name,'reason','nothing unbilled through bill_through');
      end if;
    end if;
  end loop;

  update bed set status='vacant', updated_at=now()
   where id in (select bed_id from assignment where resident_id=p_resident_id and status='active');
  get diagnostics v_beds_freed = row_count;
  update assignment set end_date=p_discharge_date, status='completed', updated_at=now()
   where resident_id=p_resident_id and status='active';
  get diagnostics v_assign_closed = row_count;
  update billing_profile set billing_active=false, status='inactive', end_date=p_discharge_date
   where resident_id=p_resident_id and status='active';
  get diagnostics v_profiles_off = row_count;
  update resident set status=v_status,
                      discharge_date=p_discharge_date,
                      discharge_type=p_discharge_type,
                      discharge_reason=p_reason
   where id=p_resident_id;

  -- ADDED 2026-10-29: close the current stay so Stay History shows the
  -- discharge date and reason instead of "Current". Same convention as the
  -- earlier backfill (discharge_date set + is_current = false). Only the open
  -- stay is touched; a stay that is already closed belongs to an earlier
  -- discharge and is left alone.
  update resident_stay
     set discharge_date   = p_discharge_date,
         discharge_reason = coalesce(nullif(trim(p_reason), ''), p_discharge_type),
         is_current       = false,
         updated_at       = now()
   where resident_id = p_resident_id
     and is_current;

  -- ADDED: close any open hold. Last covered day = discharge date, end of day Pacific.
  v_hold_end := ((p_discharge_date + 1)::timestamp at time zone 'America/Los_Angeles') - interval '1 second';
  update resident_hold_event h
     set status     = 'closed',
         hold_end   = greatest(v_hold_end, h.hold_start),
         return_notes = concat_ws(' | ', nullif(h.return_notes,''),
                        'Auto-closed by discharge ('||v_status||') effective '||to_char(p_discharge_date,'YYYY-MM-DD')),
         updated_at = now()
   where h.resident_id = p_resident_id
     and h.status = 'active';
  get diagnostics v_holds_closed = row_count;

  -- ADDED: resolve any open alerts for this resident.
  update system_alert
     set resolved_at    = now(),
         resolved_by    = 'auto_discharge',
         resolved_notes = 'Auto-resolved: resident '||v_status||' effective '||to_char(p_discharge_date,'YYYY-MM-DD'),
         updated_at     = now()
   where resident_id = p_resident_id
     and resolved_at is null;
  get diagnostics v_alerts_resolved = row_count;

  return jsonb_build_object('success',true,'resident_id',p_resident_id,
    'discharge_date',to_char(p_discharge_date,'YYYY-MM-DD'),'bill_through',to_char(v_bill_through,'YYYY-MM-DD'),
    'status_set',v_status,'reason',p_reason,'assignments_closed',v_assign_closed,
    'beds_freed',v_beds_freed,'profiles_deactivated',v_profiles_off,
    'holds_closed',v_holds_closed,'alerts_resolved',v_alerts_resolved,
    'invoices',v_invoices,'skipped',v_skipped);
end; $function$;


-- ════════════════════════════════════════════════════════════════════════════
-- 3. Discharge billing review, callable. Body verbatim from
--    20260910150000 (= production, md5 e44dac00…) with new.* -> p_res.* and
--    the final `return null` -> `return v_task` (NULL when it already existed
--    or was suppressed).
-- ════════════════════════════════════════════════════════════════════════════
create or replace function public.create_discharge_billing_review_task_for(p_res public.resident)
returns uuid
language plpgsql
security definer
set search_path to 'public'
as $fn$
declare
  v_today          date := (now() at time zone 'America/Los_Angeles')::date;
  v_discharge_date date;
  v_period         text;
  v_resident_name  text;
  v_facility_name  text;
  v_cfg_email      text;
  v_assignee       uuid;
  v_email          text;
  v_fallback       boolean := false;
  v_priority       text := 'normal';
  v_due            date;
  v_task           uuid;
  v_title          text;
  v_desc           text;
  v_ac             text;
  v_lines          text := '';
  v_final_line     text := '';
  v_pni            numeric := 0;
  v_active_prof    integer := 0;
  v_open_count     integer := 0;
  r                record;
  v_period_days    integer;
  v_billable_days  integer;
  v_corrected      numeric;
begin
  -- Escape hatch for bulk imports / migrations.
  if lower(coalesce(current_setting('app.suppress_discharge_task', true), '')) in ('on','1','true','yes') then
    return null;
  end if;

  -- Prefer the trustworthy field (resident.discharge_date); today only as a last resort.
  v_discharge_date := coalesce(p_res.discharge_date, v_today);
  v_period         := to_char(v_discharge_date, 'YYYY-MM-DD');
  v_resident_name  := trim(coalesce(p_res.first_name,'') || ' ' || coalesce(p_res.last_name,''));

  select f.name into v_facility_name from public.facility f where f.id = p_res.assigned_facility_id;

  -- ── Assignee: configured accounting seat, else the platform owner + warning ──
  select c.value into v_cfg_email from public.app_config c
   where c.key = 'task_department_default_accounting';
  if nullif(trim(coalesce(v_cfg_email,'')),'') is not null then
    select up.id, up.email into v_assignee, v_email
      from public.user_profile up
     where lower(up.email) = lower(trim(v_cfg_email))
       and coalesce(up.is_active, false)
     limit 1;
  end if;
  if v_assignee is null then
    v_fallback := true;
    select up.id, up.email into v_assignee, v_email
      from public.functional_assignment fa
      join public.user_profile up on lower(up.email) = lower(fa.user_email)
     where lower(fa.assigned_role) = 'app_manager'
       and coalesce(up.is_active, false)
     order by up.created_at, lower(up.email)
     limit 1;
  end if;

  -- ── Open / overdue invoices, with the rule that applies to each ─────────────
  for r in
    select i.number, i.period_start, i.period_end, i.total, i.balance,
           coalesce(pa.canonical, '(unknown alias)') as alias,
           pa.billing_period_direction as direction,
           coalesce(pa.prepaid,false) as prepaid, pa.billing_type
      from public.accounting_invoice i
      left join public.payer_alias pa on pa.id = i.payer_alias_id
     where i.resident_id = p_res.id
       and i.status in ('open','overdue')
       and coalesce(i.is_soft_deleted,false) = false
       and coalesce(i.balance,0) > 0
     order by i.period_start
  loop
    v_open_count := v_open_count + 1;
    if r.direction = 'reverse' then
      if r.period_start > v_discharge_date then
        -- Whole period is beyond discharge — arrears should not have billed it.
        v_priority := 'high';
        v_lines := v_lines
          || format(E'  • %s — %s to %s — $%s (bal $%s) — %s [REVERSE/arrears]\n',
                    r.number, r.period_start, r.period_end,
                    to_char(r.total,'FM999999990.00'), to_char(r.balance,'FM999999990.00'), r.alias)
          || format(E'      → WRONG: entire period is after the discharge date (%s). Corrected amount should be $0.00 — confirm and prorate/credit.\n',
                    v_discharge_date);
      elsif r.period_end > v_discharge_date then
        -- Period spans discharge — should be clipped to the discharge date.
        v_priority := 'high';
        v_period_days   := (r.period_end - r.period_start) + 1;
        v_billable_days := (v_discharge_date - r.period_start) + 1;
        v_corrected     := round(r.total * v_billable_days::numeric / nullif(v_period_days,0), 2);
        v_lines := v_lines
          || format(E'  • %s — %s to %s — $%s (bal $%s) — %s [REVERSE/arrears]\n',
                    r.number, r.period_start, r.period_end,
                    to_char(r.total,'FM999999990.00'), to_char(r.balance,'FM999999990.00'), r.alias)
          || format(E'      → SHOULD BE PRORATED to the discharge date (%s): %s of %s days billable. Corrected amount ≈ $%s (was $%s).\n',
                    v_discharge_date, v_billable_days, v_period_days,
                    to_char(v_corrected,'FM999999990.00'), to_char(r.total,'FM999999990.00'));
      else
        -- Arrears within the stay — correct.
        v_lines := v_lines
          || format(E'  • %s — %s to %s — $%s (bal $%s) — %s [REVERSE/arrears, within stay — OK]\n',
                    r.number, r.period_start, r.period_end,
                    to_char(r.total,'FM999999990.00'), to_char(r.balance,'FM999999990.00'), r.alias);
      end if;
    elsif r.direction = 'forward' then
      v_lines := v_lines
        || format(E'  • %s — %s to %s — $%s (bal $%s) — %s [FORWARD/prepaid — STANDS under no-refund policy unless a refund is requested]\n',
                  r.number, r.period_start, r.period_end,
                  to_char(r.total,'FM999999990.00'), to_char(r.balance,'FM999999990.00'), r.alias);
    else
      v_lines := v_lines
        || format(E'  • %s — %s to %s — $%s (bal $%s) — %s [alias/direction unknown — review manually]\n',
                  r.number, r.period_start, r.period_end,
                  to_char(r.total,'FM999999990.00'), to_char(r.balance,'FM999999990.00'), r.alias);
    end if;
  end loop;

  if v_open_count = 0 then
    v_lines := E'  • (none)\n';
  end if;

  -- ── The final invoice discharge generated, if any ───────────────────────────
  select format(E'  %s — %s to %s — $%s (status %s)\n',
                i.number, i.period_start, i.period_end, to_char(i.total,'FM999999990.00'), i.status)
    into v_final_line
    from public.accounting_invoice i
   where i.resident_id = p_res.id
     and coalesce(i.is_soft_deleted,false) = false
     and (i.notes ilike 'Final invoice%' or i.period_end = v_discharge_date)
   order by i.created_at desc
   limit 1;
  if v_final_line is null then v_final_line := E'  (none found)\n'; end if;

  -- ── Open PNI balance (deposits − purchases; excludes voided/deleted) ─────────
  select coalesce(sum(case when txn_type = 'deposit' then amount
                           when txn_type = 'purchase' then -amount
                           else 0 end), 0)
    into v_pni
    from public.pni_transaction
   where resident_id = p_res.id and deleted_at is null and voided_at is null;

  -- ── Is recurring billing actually off? ──────────────────────────────────────
  select count(*) into v_active_prof
    from public.billing_profile
   where resident_id = p_res.id and coalesce(billing_active, false) = true;
  if v_active_prof > 0 then
    v_priority := 'high';
  end if;

  -- ── Compose ────────────────────────────────────────────────────────────────
  v_title := format('Verify final billing — %s — %s — %s %s',
                    v_resident_name, coalesce(v_facility_name,'(facility?)'),
                    p_res.status, v_discharge_date);

  v_desc :=
       format(E'Resident %s (%s) was set to "%s" effective %s.\n', v_resident_name, coalesce(v_facility_name,'?'), p_res.status, v_discharge_date)
    || E'Discharge billing was left for a human to confirm. Nothing below has been changed automatically.\n\n'
    || E'RULE (source: payer_alias.billing_period_direction):\n'
    || E'  • FORWARD/prepaid → an invoice already issued for a period after discharge STANDS (billed in advance; no refund unless requested).\n'
    || E'  • REVERSE/arrears → billing must run only THROUGH the discharge date; anything past it should be prorated.\n'
    || E'  NOTE: move_out_proration_allowed is NOT read by any billing code today — do not rely on the payer-alias checkbox.\n\n'
    || format(E'OPEN / OVERDUE INVOICES (%s):\n', v_open_count) || v_lines || E'\n'
    || E'FINAL INVOICE GENERATED AT DISCHARGE:\n' || v_final_line || E'\n'
    || format(E'OPEN PNI BALANCE: $%s%s\n\n', to_char(v_pni,'FM999999990.00'),
              case when v_pni <> 0 then ' — settle / refund per policy.' else ' — nothing to settle.' end)
    || case when v_active_prof > 0
            then format(E'RECURRING BILLING: ⚠ %s billing profile(s) still marked active — verify recurring billing is stopped.\n', v_active_prof)
            else E'RECURRING BILLING: off (all billing profiles deactivated).\n'
       end;

  v_ac :=
       E'Each open invoice above reviewed; every FORWARD/prepaid invoice confirmed to stand under the no-refund policy '
    || E'(or a refund explicitly requested and actioned); every REVERSE/arrears invoice extending past the discharge date '
    || E'corrected to the prorated amount; PNI balance settled; recurring billing confirmed off. Outcome noted on this task.';

  v_due := greatest(v_discharge_date, v_today) + 3;

  -- ── Create the task (idempotent: one review per resident) ───────────────────
  -- verification_period is intentionally left NULL: a CHECK constraint reserves
  -- it for insurance_verification tasks. v_period is used only in the audit text.
  v_task := null;
  insert into public.task (
    task_type, source, source_entity_type, source_entity_id,
    resident_id, facility_id, client_name, department,
    title, description, acceptance_criteria,
    due_date, status, priority, assigned_to, assigned_by,
    last_activity_at)
  values (
    'discharge_billing_review', 'auto', 'resident', p_res.id,
    p_res.id, p_res.assigned_facility_id, v_resident_name, 'accounting',
    v_title, v_desc, v_ac,
    v_due, 'pending', v_priority, v_assignee, null,
    now())
  on conflict (source_entity_id)
    where task_type = 'discharge_billing_review'
  do nothing
  returning id into v_task;

  -- Already exists for this discharge (re-fire / race) — nothing more to do.
  if v_task is null then
    return null;
  end if;

  insert into public.task_event (task_id, event, to_status, actor_id, detail)
  values (v_task, 'created', 'pending', null,
          format('discharge billing review · %s · priority %s · assigned to %s',
                 v_period, v_priority, coalesce(v_email,'(unassigned)')));

  if v_fallback then
    insert into public.task_event (task_id, event, actor_id, detail)
    values (v_task, 'routing_warning', null,
            'task_department_default_accounting does not name an active user — assigned to the platform owner instead');
  end if;

  -- In-app alert for the assignee, same shape the Tasks page writes, so the
  -- send-alert-task-emails digest folds it in (no per-task email storm).
  if v_assignee is not null
     and not exists (select 1 from public.system_alert a
                      where a.context_key = 'task_assigned_' || v_task::text and a.resolved_at is null) then
    insert into public.system_alert (
      alert_type, alert_domain, severity, assigned_to_user_id,
      title, description, action_url, context_key,
      source_entity_type, source_entity_id, triggered_by_action, escalation_status,
      task_id, resident_id, facility_id, promotable)
    values (
      'task_assigned', 'task', case when v_priority = 'high' then 'warning' else 'info' end, v_assignee::text,
      'New task: ' || v_title || ' (due ' || v_due::text || ')',
      'Done when: ' || v_ac,
      '/tasks?task=' || v_task::text, 'task_assigned_' || v_task::text,
      'task', v_task, 'discharge_billing_review', 'none',
      v_task, p_res.id, p_res.assigned_facility_id, false);
  end if;

  return v_task;
end;
$fn$;

revoke all on function public.create_discharge_billing_review_task_for(public.resident) from public, anon, authenticated;

create or replace function public.create_discharge_billing_review_task()
returns trigger
language plpgsql
security definer
set search_path to 'public'
as $fn$
begin
  perform public.create_discharge_billing_review_task_for(new);
  return null;
end;
$fn$;

-- ════════════════════════════════════════════════════════════════════════════
-- 4. Who is acting — a readable label for notes and task lines.
--    The signed-in user's name (else email), else 'system'. Internal.
-- ════════════════════════════════════════════════════════════════════════════
create or replace function public.discharge_actor_label()
returns text
language sql
stable
security definer
set search_path to 'public', 'pg_temp'
as $fn$
  select coalesce(
    (select coalesce(
              nullif(trim(coalesce(up.first_name, '') || ' ' || coalesce(up.last_name, '')), ''),
              nullif(trim(up.display_name), ''),
              up.email)
       from public.user_profile up
      where up.id = auth.uid()),
    nullif(auth.jwt() ->> 'email', ''),
    'system');
$fn$;

revoke all on function public.discharge_actor_label() from public, anon, authenticated;

-- ════════════════════════════════════════════════════════════════════════════
-- 5. Discharge date changed on an already-discharged resident.
--
--    Fires on EVERY path that moves resident.discharge_date while the resident
--    stays discharged/deceased (the Edit discharge dialog, a direct edit, a
--    blank date filled in later). It does NOT fire on the discharge itself
--    (status flips in the same UPDATE; the two existing triggers own that) and
--    not on reactivation (status goes to active).
--
--    It only writes reminders: one Administrative note, the accounting review
--    task (reopened / created), and a bed-lease action task. It never touches
--    an invoice, a billing profile's status, a hold, PNI or a payout.
--
--    Bulk escape hatch, same as the discharge billing review:
--      select set_config('app.suppress_discharge_task', 'on', true);
-- ════════════════════════════════════════════════════════════════════════════
create or replace function public.resident_discharge_date_changed()
returns trigger
language plpgsql
security definer
set search_path to 'public', 'pg_temp'
as $fn$
declare
  v_today     date := (now() at time zone 'America/Los_Angeles')::date;
  v_actor     text := public.discharge_actor_label();
  v_actor_id  uuid;
  v_old       text := coalesce(to_char(old.discharge_date, 'MM/DD/YYYY'), 'blank');
  v_new       text := coalesce(to_char(new.discharge_date, 'MM/DD/YYYY'), 'blank');
  v_res       text;
  v_line      text;
  v_task      record;
  v_to_status text;
  v_high      boolean := false;
  v_rate      record;
  v_desc      text;
begin
  if lower(coalesce(current_setting('app.suppress_discharge_task', true), '')) in ('on','1','true','yes') then
    return null;
  end if;

  select up.id into v_actor_id from public.user_profile up where up.id = auth.uid();
  v_res := coalesce(nullif(trim(coalesce(new.first_name,'') || ' ' || coalesce(new.last_name,'')), ''), 'resident');

  -- ── a. Administrative note ────────────────────────────────────────────────
  insert into public.resident_note (resident_id, llc_id, note_type, body, author_user_id, pinned)
  values (new.id, new.llc_id, 'administrative',
          format('Discharge date changed from %s to %s by %s. Reason: %s.',
                 v_old, v_new, v_actor, coalesce(nullif(trim(new.discharge_reason), ''), '—')),
          v_actor_id, false);

  -- ── b. Accounting: discharge billing review ───────────────────────────────
  v_line := format('DISCHARGE DATE CHANGED %s → %s on %s by %s. Re-verify final billing against the new date.',
                   v_old, v_new, to_char(v_today, 'MM/DD/YYYY'), v_actor);

  select t.id, t.status, t.title, t.due_date, t.assigned_to into v_task
    from public.task t
   where t.task_type = 'discharge_billing_review' and t.source_entity_id = new.id
   limit 1;

  if v_task.id is null then
    -- Same task the discharge trigger creates, computed from the new date.
    perform public.create_discharge_billing_review_task_for(new);
    select t.id, t.status, t.title, t.due_date, t.assigned_to into v_task
      from public.task t
     where t.task_type = 'discharge_billing_review' and t.source_entity_id = new.id
     limit 1;
  end if;

  if v_task.id is not null then
    -- Same rule as create_discharge_billing_review_task: high when an open
    -- arrears invoice runs past the discharge date, or billing is still on.
    if new.discharge_date is not null then
      select exists (
               select 1
                 from public.accounting_invoice i
                 join public.payer_alias pa on pa.id = i.payer_alias_id
                where i.resident_id = new.id
                  and i.status in ('open','overdue')
                  and coalesce(i.is_soft_deleted, false) = false
                  and coalesce(i.balance, 0) > 0
                  and pa.billing_period_direction = 'reverse'
                  and i.period_end > new.discharge_date)
          or exists (
               select 1 from public.billing_profile bp
                where bp.resident_id = new.id and coalesce(bp.billing_active, false))
        into v_high;
    end if;

    v_to_status := case when v_task.status in ('approved','submitted','cancelled') then 'pending' else v_task.status end;

    update public.task t
       set description      = v_line || E'\n\n' || coalesce(t.description, ''),
           status           = v_to_status,
           closed_at        = case when v_to_status <> v_task.status then null else t.closed_at end,
           priority         = case when v_high then 'high' else t.priority end,
           last_activity_at = now()
     where t.id = v_task.id;

    insert into public.task_event (task_id, event, from_status, to_status, actor_id, detail)
    values (v_task.id, 'discharge_date_changed', v_task.status, v_to_status, v_actor_id, v_line);

    if v_task.assigned_to is not null
       and not exists (select 1 from public.system_alert a
                        where a.context_key = 'task_assigned_' || v_task.id::text and a.resolved_at is null) then
      insert into public.system_alert (
        alert_type, alert_domain, severity, assigned_to_user_id,
        title, description, action_url, context_key,
        source_entity_type, source_entity_id, triggered_by_action, escalation_status,
        task_id, resident_id, facility_id, promotable)
      values (
        'task_assigned', 'task', case when v_high then 'warning' else 'info' end, v_task.assigned_to::text,
        'Discharge date changed: ' || v_task.title || ' (due ' || coalesce(v_task.due_date::text, '—') || ')',
        v_line,
        '/tasks?task=' || v_task.id::text, 'task_assigned_' || v_task.id::text,
        'task', v_task.id, 'discharge_date_changed', 'none',
        v_task.id, new.id, new.assigned_facility_id, false);
    end if;
  end if;

  -- ── c. Bed lease: never re-run Stop Payouts; ask a person to ─────────────
  -- stop_bed_lease_payouts ends the rate (status 'ended', effective_end =
  -- move-out + 1), so after a discharge the rate stopped at the OLD date is the
  -- 'ended' one; a rate still active means payouts were never stopped.
  select r.id, r.status, r.facility_id, f.name as home
    into v_rate
    from public.bed_lease_payout_rate r
    left join public.facility f on f.id = r.facility_id
   where r.resident_id = new.id
     and (   (r.status = 'active' and r.effective_end is null)
          or (old.discharge_date is not null and r.status = 'ended'
              and r.effective_end = old.discharge_date + 1))
   order by (r.status = 'active') desc, r.effective_start desc
   limit 1;

  if v_rate.id is not null then
    v_desc := case when v_rate.status = 'active'
      then format('Discharge date changed %s → %s — bed-lease payouts to %s are STILL RUNNING (they were not stopped at discharge). '
                  || 'Open Bed Lease → %s → Stop Payouts with the new date and check for overpayment.',
                  v_old, v_new, coalesce(v_rate.home, 'the home'), coalesce(v_rate.home, 'home'))
      else format('Discharge date changed %s → %s — bed-lease payouts were stopped at the old date. '
                  || 'Open Bed Lease → %s → Stop Payouts with the new date and check for overpayment.',
                  v_old, v_new, coalesce(v_rate.home, 'home'))
    end;
    insert into public.task (title, description, acceptance_criteria, due_date, status, priority, assigned_to,
      resident_id, facility_id, source, source_entity_type, source_entity_id, created_at, updated_at, last_activity_at)
    values (format('ACTION NEEDED: discharge date changed %s → %s — %s', v_old, v_new, v_res),
      v_desc,
      'Payouts end at the new discharge date; any month paid past it is recovered or noted.',
      v_today, 'pending', 'high', '7c46209b-2489-4f63-a2eb-8dacb8e0f1a0'::uuid,
      new.id, v_rate.facility_id, 'auto', 'resident', new.id, now(), now(), now());
  end if;

  return null;
end;
$fn$;

revoke all on function public.resident_discharge_date_changed() from public, anon, authenticated;

create or replace trigger trg_resident_discharge_date_changed
  after update of discharge_date on public.resident
  for each row
  when (old.discharge_date is distinct from new.discharge_date
        and new.status in ('discharged','deceased')
        and coalesce(old.status, '') in ('discharged','deceased'))
  execute function public.resident_discharge_date_changed();

-- ════════════════════════════════════════════════════════════════════════════
-- 6. Edit discharge — one transaction, all or nothing.
--
--    SECURITY INVOKER on purpose: the same people who can run
--    discharge_resident (any signed-in login; RLS on resident / resident_stay /
--    assignment / billing_profile is authenticated_all) can correct one.
--
--    Writes ONLY: resident.discharge_date/type/reason, the latest resident_stay
--    row, and — when the OLD date was not blank — assignment.end_date
--    (status completed, end_date = old date) and billing_profile.end_date
--    (status inactive, end_date = old date). Never bed, hold, invoice, PNI or
--    payout rows; never a billing profile's status or billing_active.
-- ════════════════════════════════════════════════════════════════════════════
create or replace function public.edit_resident_discharge(
  p_resident_id    uuid,
  p_discharge_date date,
  p_discharge_type text,
  p_reason         text default null)
returns jsonb
language plpgsql
security invoker
set search_path to 'public', 'pg_temp'
as $fn$
declare
  c_types      text[] := array['transferred','hospital','higher_level_of_care','family','deceased','other'];
  v_today      date := (now() at time zone 'America/Los_Angeles')::date;
  v_res        public.resident%rowtype;
  v_stay       record;
  v_type       text := nullif(trim(coalesce(p_discharge_type, '')), '');
  v_reason     text := nullif(trim(coalesce(p_reason, '')), '');
  v_old        date;
  v_assign     int := 0;
  v_profiles   int := 0;
  v_stays      int := 0;
  v_overlaps   int := 0;
begin
  if p_resident_id is null then
    raise exception 'Resident is required.' using errcode = '22023';
  end if;
  if p_discharge_date is null then
    raise exception 'Discharge date is required.' using errcode = '22023';
  end if;
  if p_discharge_date > v_today then
    raise exception 'Discharge date % is in the future.', to_char(p_discharge_date, 'MM/DD/YYYY') using errcode = '22023';
  end if;
  if v_type is null then
    raise exception 'Discharge type is required.' using errcode = '22023';
  end if;

  select * into v_res from public.resident where id = p_resident_id for update;
  if not found then
    raise exception 'Resident not found.' using errcode = 'P0002';
  end if;
  if v_res.status not in ('discharged','deceased','voluntary_left','evicted') then
    raise exception 'Only a discharged resident''s discharge can be edited (status is %).', v_res.status using errcode = '22023';
  end if;
  if not (v_type = any(c_types)) and v_type is distinct from v_res.discharge_type then
    raise exception 'Unknown discharge type "%".', v_type using errcode = '22023';
  end if;
  if v_type = 'deceased' and v_res.status <> 'deceased' then
    raise exception 'Type "Deceased" needs the resident''s status to be deceased; editing a discharge does not change status.' using errcode = '22023';
  end if;

  select s.id, s.move_in_date into v_stay
    from public.resident_stay s
   where s.resident_id = p_resident_id
   order by s.stay_number desc, s.created_at desc
   limit 1;
  if v_stay.move_in_date is not null and p_discharge_date < v_stay.move_in_date then
    raise exception 'Discharge date % is before this stay''s move-in date %.',
      to_char(p_discharge_date, 'MM/DD/YYYY'), to_char(v_stay.move_in_date, 'MM/DD/YYYY') using errcode = '22023';
  end if;

  v_old := v_res.discharge_date;

  -- c. Move the end dates written by the original discharge — only when there
  --    was an old date to match on.
  if v_old is not null and v_old <> p_discharge_date then
    if exists (select 1 from public.assignment a
                where a.resident_id = p_resident_id and a.status = 'completed'
                  and a.end_date = v_old and a.start_date > p_discharge_date) then
      raise exception 'Discharge date % is before the start of the placement that ended on %.',
        to_char(p_discharge_date, 'MM/DD/YYYY'), to_char(v_old, 'MM/DD/YYYY') using errcode = '22023';
    end if;
    if exists (select 1 from public.billing_profile bp
                where bp.resident_id = p_resident_id and bp.status = 'inactive'
                  and bp.end_date = v_old and bp.start_date > p_discharge_date) then
      raise exception 'Discharge date % is before the start of a billing profile that ended on %.',
        to_char(p_discharge_date, 'MM/DD/YYYY'), to_char(v_old, 'MM/DD/YYYY') using errcode = '22023';
    end if;

    -- Report (do not block) when a later date makes this placement overlap
    -- someone placed in the same bed after the original discharge.
    select count(*) into v_overlaps
      from public.assignment a
      join public.assignment o on o.bed_id = a.bed_id and o.resident_id <> a.resident_id
     where a.resident_id = p_resident_id and a.status = 'completed' and a.end_date = v_old
       and o.start_date <= p_discharge_date and coalesce(o.end_date, 'infinity'::date) >= a.start_date
       and o.start_date > v_old;

    update public.assignment
       set end_date = p_discharge_date
     where resident_id = p_resident_id and status = 'completed' and end_date = v_old;
    get diagnostics v_assign = row_count;

    update public.billing_profile
       set end_date = p_discharge_date
     where resident_id = p_resident_id and status = 'inactive' and end_date = v_old;
    get diagnostics v_profiles = row_count;
  end if;

  -- b. Close (or correct) the latest stay.
  if v_stay.id is not null then
    update public.resident_stay
       set discharge_date   = p_discharge_date,
           discharge_reason = coalesce(v_reason, v_type),
           is_current       = false,
           updated_at       = now()
     where id = v_stay.id;
    get diagnostics v_stays = row_count;
  end if;

  -- a. The resident row last, so trg_resident_discharge_date_changed sees the
  --    corrected stay / assignment / profile rows.
  update public.resident
     set discharge_date   = p_discharge_date,
         discharge_type   = v_type,
         discharge_reason = v_reason
   where id = p_resident_id;

  return jsonb_build_object(
    'success', true,
    'resident_id', p_resident_id,
    'old_discharge_date', v_old,
    'new_discharge_date', p_discharge_date,
    'date_changed', v_old is distinct from p_discharge_date,
    'stays_updated', v_stays,
    'assignments_moved', v_assign,
    'profiles_moved', v_profiles,
    'bed_overlaps', v_overlaps);
end;
$fn$;

revoke all on function public.edit_resident_discharge(uuid, date, text, text) from public, anon;
grant execute on function public.edit_resident_discharge(uuid, date, text, text) to authenticated;

-- ════════════════════════════════════════════════════════════════════════════
-- 7. Do Not Readmit
--
--    Setting: any signed-in login (same as today — resident is
--    authenticated_all); a reason is required and who/when is stamped by the
--    database, whatever the client sends.
--    Removing: primary functional role executive_director or app_manager
--    only, through clear_resident_do_not_readmit() (writes an Administrative
--    note). A direct client write that clears the flag is refused.
--    SECURITY DEFINER writers (reactivate_resident's existing override) are
--    not checked here — same convention as guard_user_profile_role_email.
-- ════════════════════════════════════════════════════════════════════════════
create or replace function public.can_remove_do_not_readmit()
returns boolean
language sql
stable
security definer
set search_path to 'public', 'pg_temp'
as $fn$
  select exists (
    select 1
    from public.user_profile up
    join public.functional_assignment fa on lower(fa.user_email) = lower(up.email)
    where up.id = auth.uid()
      and up.is_active
      and fa.assigned_role in ('executive_director', 'app_manager')
  );
$fn$;

revoke all on function public.can_remove_do_not_readmit() from public, anon;
grant execute on function public.can_remove_do_not_readmit() to authenticated;

create or replace function public.resident_do_not_readmit_guard()
returns trigger
language plpgsql
set search_path to 'public', 'pg_temp'
as $fn$
begin
  -- Only API requests as a signed-in (or anonymous) user are checked.
  if current_user not in ('authenticated', 'anon') then
    return new;
  end if;

  if coalesce(old.do_not_readmit, false) and not coalesce(new.do_not_readmit, false) then
    raise exception 'Only an Executive Director or App Manager can remove a Do Not Readmit flag, using Remove flag (which records why).'
      using errcode = '42501';
  end if;

  if coalesce(new.do_not_readmit, false) then
    if nullif(trim(coalesce(new.do_not_readmit_reason, '')), '') is null
       and (not coalesce(old.do_not_readmit, false)
            or new.do_not_readmit_reason is distinct from old.do_not_readmit_reason) then
      raise exception 'A reason is required to flag a resident Do Not Readmit.' using errcode = '22023';
    end if;
    if not coalesce(old.do_not_readmit, false) then
      new.do_not_readmit_set_by := coalesce(nullif(auth.jwt() ->> 'email', ''), new.do_not_readmit_set_by);
      new.do_not_readmit_set_at := now();
    end if;
  end if;
  return new;
end;
$fn$;

revoke all on function public.resident_do_not_readmit_guard() from public, anon, authenticated;

create or replace trigger trg_resident_do_not_readmit_guard
  before update of do_not_readmit, do_not_readmit_reason, do_not_readmit_set_by, do_not_readmit_set_at
  on public.resident
  for each row
  execute function public.resident_do_not_readmit_guard();

create or replace function public.set_resident_do_not_readmit(p_resident_id uuid, p_reason text)
returns jsonb
language plpgsql
security invoker
set search_path to 'public', 'pg_temp'
as $fn$
declare
  v_reason text := nullif(trim(coalesce(p_reason, '')), '');
  v_flag   boolean;
  v_row    record;
begin
  if v_reason is null then
    raise exception 'A reason is required to flag a resident Do Not Readmit.' using errcode = '22023';
  end if;
  select do_not_readmit into v_flag from public.resident where id = p_resident_id for update;
  if not found then
    raise exception 'Resident not found.' using errcode = 'P0002';
  end if;
  if coalesce(v_flag, false) then
    raise exception 'This resident is already flagged Do Not Readmit.' using errcode = '22023';
  end if;

  update public.resident
     set do_not_readmit        = true,
         do_not_readmit_reason = v_reason,
         do_not_readmit_set_by = coalesce(nullif(auth.jwt() ->> 'email', ''), 'system'),
         do_not_readmit_set_at = now()
   where id = p_resident_id
  returning do_not_readmit_set_by, do_not_readmit_set_at into v_row;

  return jsonb_build_object('success', true, 'resident_id', p_resident_id,
    'set_by', v_row.do_not_readmit_set_by, 'set_at', v_row.do_not_readmit_set_at);
end;
$fn$;

revoke all on function public.set_resident_do_not_readmit(uuid, text) from public, anon;
grant execute on function public.set_resident_do_not_readmit(uuid, text) to authenticated;

create or replace function public.clear_resident_do_not_readmit(p_resident_id uuid, p_reason text)
returns jsonb
language plpgsql
security definer
set search_path to 'public', 'pg_temp'
as $fn$
declare
  v_reason   text := nullif(trim(coalesce(p_reason, '')), '');
  v_res      public.resident%rowtype;
  v_actor_id uuid;
  v_actor    text := public.discharge_actor_label();
  v_when     text := to_char(now() at time zone 'America/Los_Angeles', 'MM/DD/YYYY HH12:MI AM');
begin
  if not public.can_remove_do_not_readmit() then
    raise exception 'Only an Executive Director or App Manager can remove a Do Not Readmit flag.' using errcode = '42501';
  end if;
  if v_reason is null then
    raise exception 'A reason is required to remove a Do Not Readmit flag.' using errcode = '22023';
  end if;
  select * into v_res from public.resident where id = p_resident_id for update;
  if not found then
    raise exception 'Resident not found.' using errcode = 'P0002';
  end if;
  if not coalesce(v_res.do_not_readmit, false) then
    raise exception 'This resident is not flagged Do Not Readmit.' using errcode = '22023';
  end if;

  update public.resident
     set do_not_readmit        = false,
         do_not_readmit_reason = null,
         do_not_readmit_set_by = null,
         do_not_readmit_set_at = null
   where id = p_resident_id;

  select up.id into v_actor_id from public.user_profile up where up.id = auth.uid();
  insert into public.resident_note (resident_id, llc_id, note_type, body, author_user_id, pinned)
  values (p_resident_id, v_res.llc_id, 'administrative',
          format('Do Not Readmit flag removed by %s on %s PT. Reason: %s. Flag had been set by %s on %s with reason: %s.',
                 v_actor, v_when, v_reason,
                 coalesce(v_res.do_not_readmit_set_by, 'unknown'),
                 coalesce(to_char(v_res.do_not_readmit_set_at at time zone 'America/Los_Angeles', 'MM/DD/YYYY'), 'unknown date'),
                 coalesce(nullif(trim(v_res.do_not_readmit_reason), ''), '—')),
          v_actor_id, false);

  return jsonb_build_object('success', true, 'resident_id', p_resident_id, 'removed_by', v_actor);
end;
$fn$;

revoke all on function public.clear_resident_do_not_readmit(uuid, text) from public, anon;
grant execute on function public.clear_resident_do_not_readmit(uuid, text) to authenticated;

notify pgrst, 'reload schema';
